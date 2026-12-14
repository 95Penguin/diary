import assert from 'node:assert/strict';
import test from 'node:test';
import { createTestDatabase } from './sqlite-test-adapter.mjs';
import { migrateDatabase } from '../src/database/migrate.ts';
import * as journal from '../src/database/journal-repository.ts';
import * as capsules from '../src/database/time-capsule-repository.ts';
import { writeEditState, readEditState } from '../src/database/edit-recovery.ts';
import { checkBackupSpace, checkManifestSize, MAX_MANIFEST_BYTES } from '../src/utils/backup-archive-validation.ts';

const stamp = '2026-09-01T00:00:00.000Z';
const image = { uri: 'file:///photo', width: 12, height: 14, mediaType: 'image', thumbnailUri: 'file:///thumb' };
const draft = { id: 'd', content: '未发布', occurredAt: stamp, tags: ['测试'], mood: null, weather: null, images: [image],
  locationName: '南京', latitude: null, longitude: null, updatedAt: stamp };

async function setup(t, size = 0) {
  const db = createTestDatabase();
  t.after(() => db.close());
  await migrateDatabase(db);
  if (size) await db.runAsync(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n < ?)
    INSERT INTO entries (id, content, occurred_at, created_at, updated_at)
    SELECT CAST(n AS TEXT), '记录' || n, ?, ?, ? FROM seq`, size, stamp, stamp, stamp);
  return db;
}

test('50k ids fit bounded statements, with one timestamp across the selection', async (t) => {
  const db = await setup(t, 50000);
  const ids = await journal.listManagementIds(db, '');
  assert.equal(ids.length, 50000);
  const run = db.runAsync;
  db.runAsync = (sql, ...args) => {
    assert.ok(args.flat().length <= 500);
    return run(sql, ...args);
  };
  await journal.batchSetEntryFavorite(db, ids, true);
  assert.equal((await db.getFirstAsync('SELECT COUNT(*) AS n FROM entries WHERE favorited_at IS NOT NULL')).n, 50000);
  await journal.batchDeleteEntries(db, ids);
  assert.equal((await journal.getJournalStats(db)).deleted, 50000);
  assert.equal((await db.getFirstAsync('SELECT COUNT(DISTINCT deleted_at) AS n FROM entries')).n, 1);
});

test('failure after a successful chunk rolls back all entries and follow-ups', async (t) => {
  const db = await setup(t, 1001);
  const ids = await journal.listManagementIds(db, '');
  await journal.createFollowUp(db, ids[0], '不应删除');
  await db.execAsync(`CREATE TRIGGER fail_late BEFORE UPDATE OF deleted_at ON entries
    WHEN NEW.id = '${ids[800]}' BEGIN SELECT RAISE(ABORT, 'late-error'); END;`);
  await assert.rejects(journal.batchDeleteEntries(db, ids), /late-error/);
  const stats = await journal.getJournalStats(db);
  assert.equal(stats.entries, 1001);
  assert.equal(stats.followUps, 1);
  await journal.batchAddEntryTag(db, ids, '一');
  await journal.batchAddEntryTag(db, ids, '二');
  await journal.batchRemoveEntryTag(db, ids, '一');
  await journal.batchSetEntryLocation(db, ids, '杭州');
  assert.equal((await journal.listManagementIds(db, '杭州')).length, 1001);
  assert.deepEqual((await journal.getEntry(db, ids.at(-1))).tags, ['二']);
});

test('management pagination and select-all agree for literal wildcards, tags, locations and long content', async (t) => {
  const db = await setup(t, 151);
  await db.runAsync('UPDATE entries SET content = ?', '长'.repeat(600) + 'a!%_');
  await journal.batchAddEntryTag(db, ['1'], 'second');
  await journal.batchSetEntryLocation(db, ['2'], 'Second');
  assert.deepEqual((await journal.listManagementIds(db, 'SECOND')).sort(), ['1', '2']);
  assert.deepEqual(await journal.listManagementIds(db, '长%'), []);
  const seen = [];
  let cursor = null;
  do {
    const page = await journal.listManagementPage(db, 'A!%_', cursor);
    assert.ok(page.items.length <= 60 && page.items.every((x) => x.content.length === 320));
    seen.push(...page.items.map((x) => x.id));
    cursor = page.next;
  } while (cursor);
  assert.equal(seen.length, 151);
  assert.deepEqual(seen.sort(), (await journal.listManagementIds(db, 'a!%_')).sort());
});

test('trash spans both groups without leaking capsule body or reporting phantom restores', async (t) => {
  const db = await setup(t, 71);
  await journal.batchDeleteEntries(db, await journal.listManagementIds(db, ''));
  const id = await capsules.createTimeCapsule(db, { title: '标题', content: '隐藏的内容', openAt: '2027-01-01' }, new Date(stamp));
  await capsules.deleteTimeCapsule(db, id);
  const page = await journal.listTrashPage(db);
  assert.equal(page.items[0].content, '标题');
  const next = await journal.listTrashPage(db, page.next);
  assert.equal(new Set([...page.items, ...next.items].map((x) => x.id)).size, 72);
  assert.equal(await journal.restoreEntry(db, '1'), true);
  assert.equal(await journal.restoreEntry(db, '1'), false);
  await db.runAsync("UPDATE entries SET deleted_at = '2001' WHERE deleted_at IS NOT NULL");
  await db.runAsync("UPDATE time_capsules SET deleted_at = '2001'");
  await journal.cleanupExpiredTrash(db);
  await capsules.cleanupExpiredTimeCapsules(db);
  assert.equal(await journal.restoreEntry(db, '2'), false);
  assert.equal(await capsules.restoreTimeCapsule(db, id), false);
  assert.equal((await journal.listTrashPage(db)).items.length, 0);
});

test('draft previews stay bounded and publication rolls back if clearing the draft fails', async (t) => {
  const db = await setup(t);
  for (let n = 0; n < 45; n++) await journal.saveDraft(db, { ...draft, id: String(n), content: '文'.repeat(900), images: [image, image] });
  const first = await journal.listDraftPage(db);
  const second = await journal.listDraftPage(db, first.next);
  assert.equal(new Set([...first.items, ...second.items].map((x) => x.id)).size, 45);
  assert.equal(first.items[0].images.length, 1);
  assert.equal(first.items[0].mediaCount, 2);
  assert.equal(first.items[0].content.length, 320);
  assert.equal((await journal.getDraft(db, '1')).content.length, 900);
  await db.execAsync("CREATE TRIGGER fail_delete BEFORE DELETE ON drafts BEGIN SELECT RAISE(ABORT, 'no-delete'); END;");
  await assert.rejects(journal.createEntryWithDetails(db, draft, [image], [], '1'), /no-delete/);
  assert.equal((await journal.getJournalStats(db)).entries, 0);
  assert.equal(await journal.getDraftCount(db), 45);
  await db.execAsync('DROP TRIGGER fail_delete');
  await journal.createEntryWithDetails(db, draft, [image], [], '1');
  assert.equal(await journal.getDraftCount(db), 44);
  assert.equal((await journal.getJournalStats(db)).entries, 1);
});

test('pending edits keep media alive, survive save failures, and clear only on commit', async (t) => {
  const db = await setup(t, 1);
  const state = { ...draft, locationAddress: '', locationCoordinateChanged: false };
  await writeEditState(db, '1', state);
  assert.deepEqual(await readEditState(db, '1'), state);
  assert.ok((await journal.listReferencedMediaUris(db)).includes(image.thumbnailUri));
  assert.equal((await journal.getEntry(db, '1')).content, '记录1');
  await assert.rejects(journal.updateEntryWithDetails(db, '1', state, [image], ['重复', '重复']));
  assert.deepEqual(await readEditState(db, '1'), state);
  await journal.updateEntryWithDetails(db, '1', state, [image], ['测试']);
  assert.equal(await readEditState(db, '1'), null);
  const grid = await journal.listJournalMedia(db, 'grid');
  assert.equal(grid[0].sourceContent, '');
  assert.equal((await journal.getLibraryPreview(db, grid[0])).sourceContent, state.content);
  await journal.deleteEntry(db, '1');
  await assert.rejects(writeEditState(db, '1', state), /no-longer-available/);
  assert.equal(await journal.getLibraryPreview(db, grid[0]), null);
});

test('manifest and free-space checks handle boundaries without counting media against JSON', () => {
  checkManifestSize(42 * 1024 * 1024);
  checkManifestSize(MAX_MANIFEST_BYTES);
  assert.throws(() => checkManifestSize(MAX_MANIFEST_BYTES + 1), /manifest-too-large/);
  assert.throws(() => checkManifestSize(NaN), /invalid-backup/);
  checkBackupSpace(100, 100);
  assert.throws(() => checkBackupSpace(99, 100), /space-insufficient:1/);
});

test('purging an expired entry keeps media referenced by a different record', async (t) => {
  const db = await setup(t);
  const id = await journal.createEntryWithDetails(db, draft, [image], []);
  await journal.createEntryWithDetails(db, draft, [image], []);
  await db.runAsync("UPDATE entries SET deleted_at = '2001' WHERE id = ?", id);
  assert.deepEqual(await journal.cleanupExpiredTrash(db), []);
  assert.ok((await journal.listReferencedMediaUris(db)).includes(image.uri));
});

test('restore rollback covers earlier insert chunks if a later entry fails', async (t) => {
  const source = await setup(t, 120);
  const backup = await journal.createJournalExport(source);
  const db = await setup(t);
  await db.execAsync(`CREATE TRIGGER reject_entry BEFORE INSERT ON entries
    WHEN NEW.id = '${backup.entries[81].id}' BEGIN SELECT RAISE(ABORT, 'restore-error'); END;`);
  await assert.rejects(journal.importJournalBackup(db, backup), /restore-error/);
  assert.equal((await journal.getJournalStats(db)).entries, 0);
});
