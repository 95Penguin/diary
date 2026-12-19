import assert from 'node:assert/strict';
import test from 'node:test';
import { createTestDatabase } from './sqlite-test-adapter.mjs';
import { migrateDatabase } from '../src/database/migrate.ts';
import { createJournalExport, importJournalBackup } from '../src/database/backup-repository.ts';
import { parseJournalBackup } from '../src/utils/backup-import.ts';

const when = '2026-08-15T02:20:00.000Z';
const pair = { leftId: 'a', rightId: 'b', updatedAt: when, deleted: false };
function backup(links = [pair], ids = ['a', 'b']) {
  return {
    version: 18, format: 'shishi-journal', timezone: 'Asia/Shanghai', exportedAt: when,
    entries: ids.map(id => ({
      id, content: '测试', createdAt: when, updatedAt: when, occurredAt: when, deletedAt: null,
    })),
    followUps: [], tags: [], images: [], entryLinks: links,
  };
}
const parse = value => parseJournalBackup(JSON.stringify(value));

async function setup(t) {
  const db = createTestDatabase();
  t.after(() => db.close());
  await migrateDatabase(db);
  return db;
}

test('v18 requires well-formed pairs, referenced endpoints and valid optional drafts', () => {
  assert.deepEqual(parse(backup()), backup());
  assert.deepEqual(parse({ ...backup(), drafts: [] }).drafts, []);
  for (const value of [
    { ...backup(), version: 16 }, { ...backup(), version: 17, drafts: [] },
    { ...backup(), drafts: 'wrong' }, { ...backup(), drafts: [{ id: 'broken' }] },
    { ...backup(), entryLinks: undefined }, backup(null), backup([]), backup([null]),
    backup([pair, { ...pair, deleted: true }]),
    backup([{ ...pair, rightId: 'a' }]),
    backup([{ ...pair, leftId: 'b', rightId: 'a' }]),
    backup([{ ...pair, rightId: 'unknown', deleted: true }]),
    backup([{ ...pair, updatedAt: '2026-02-30T00:00:00.000Z' }]),
    backup([{ ...pair, updatedAt: 'invalid' }]), backup([{ ...pair, deleted: '0' }]),
  ]) {
    assert.throws(() => parse(value), /invalid-backup/);
  }
});

test('SQLite order is preserved for imported Unicode identifiers and links to trashed entries', async t => {
  const db = await setup(t);
  const ids = ['entry-\ue000', 'entry-🌿'];
  const source = backup([{ ...pair, leftId: ids[0], rightId: ids[1] }], ids);
  source.entries[0].deletedAt = when;
  await importJournalBackup(db, parse(source));
  assert.deepEqual(parse(await createJournalExport(db)).entryLinks, source.entryLinks);
});

test('unlink wins ties, survives old imports, and permits an explicit newer relink independently of body edits', async t => {
  const db = await setup(t);
  const source = backup();
  const removed = backup([{ ...pair, deleted: true }]);
  const later = backup([{ ...pair, updatedAt: '2026-08-15T02:20:00.001Z' }]);
  const newerEntry = { ...source.entries[0], content: '本地新记录', updatedAt: '2026-10-12T04:30:00.000Z' };
  await importJournalBackup(db, { ...source, entries: [newerEntry, source.entries[1]] });
  assert.equal((await importJournalBackup(db, removed)).updatedEntryLinks, 1);
  const unlinked = parse(await createJournalExport(db));
  assert.equal(unlinked.version, 18);
  assert.deepEqual(unlinked.entryLinks, removed.entryLinks);

  const target = await setup(t);
  await importJournalBackup(target, unlinked);
  for (const older of [removed, source, backup([{ ...pair, updatedAt: '2026-06-01T00:00:00.000Z' }])]) {
    assert.equal((await importJournalBackup(target, older)).updatedEntryLinks, 0);
  }
  await importJournalBackup(target, parse({ ...source, version: 16, entryLinks: undefined }));
  await importJournalBackup(target, parse({ ...source, version: 17, entryLinks: undefined, drafts: [] }));
  await importJournalBackup(target, parse({
    ...source, version: 16, entries: [], entryLinks: undefined,
    sleepRecords: [{ id: 'sleep', nightDate: '2026-08-14', occurredAt: when, createdAt: when, updatedAt: when }],
  }));
  assert.deepEqual((await createJournalExport(target)).entryLinks, removed.entryLinks);
  assert.equal((await importJournalBackup(target, later)).updatedEntryLinks, 1);
  assert.equal((await importJournalBackup(target, removed)).updatedEntryLinks, 0);
  const restored = await createJournalExport(target);
  assert.deepEqual(restored.entryLinks, later.entryLinks);
  assert.equal(restored.entries.find(item => item.id === 'a').content, newerEntry.content);
});

test('multi-page link import rolls back all rows on a later failure and is idempotent on retry', async t => {
  const db = await setup(t);
  const ids = Array.from({ length: 301 }, (_, i) => 'b' + i);
  const source = parse(backup(ids.map(rightId => ({ ...pair, rightId })), ['a', ...ids]));
  await db.execAsync(`CREATE TRIGGER interrupt_link BEFORE INSERT ON entry_links WHEN new.right_id = 'b300'
    BEGIN SELECT RAISE(ABORT, 'interrupted'); END`);
  await assert.rejects(importJournalBackup(db, source), /interrupted/);
  const empty = await createJournalExport(db);
  assert.equal(empty.entries.length, 0);
  assert.equal(empty.entryLinks, undefined);
  assert.equal(empty.version, 16);
  await db.execAsync('DROP TRIGGER interrupt_link');
  assert.equal((await importJournalBackup(db, source)).updatedEntryLinks, ids.length);
  assert.equal((await importJournalBackup(db, source)).updatedEntryLinks, 0);
  const restored = parse(await createJournalExport(db));
  assert.equal(restored.entryLinks.length, ids.length);
  await assert.rejects(importJournalBackup(db, backup([{ ...pair, rightId: 'b1' }])), /invalid-backup/);
});
