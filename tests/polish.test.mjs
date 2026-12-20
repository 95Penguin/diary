import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createTestDatabase } from './sqlite-test-adapter.mjs';
import { migrateDatabase } from '../src/database/migrate.ts';
import {
  cleanupExpiredTrash, createEntry, createFollowUpWithImages, createJournalExport, deleteEntry, getEntry, getPendingText,
  listEntryPage, listReferencedMediaUris, permanentlyDeleteEntry, searchEntrySummaries, setPendingText,
} from '../src/database/journal-repository.ts';
import { loadReplyDraft, readReplyDraft, saveReplyDraft } from '../src/database/follow-up-draft.ts';
import { listDayMoments } from '../src/database/day-review.ts';
import { runDataHealthCheck } from '../src/database/data-health.ts';
import { buildPixelGroups, pixelGridRows } from '../src/utils/time-pixel-display.ts';
import { noteMarkerColor, TIME_PIXEL_PALETTE } from '../src/utils/time-pixel-colors.ts';
import { summarySearchFilters } from '../src/utils/summary-period.ts';
import { dateKey, formatNightTime, parseLocalDateTime } from '../src/utils/date.ts';
import { subscribeToJournalDataChanges } from '../src/utils/journal-data-events.ts';

async function setup(t) {
  const db = createTestDatabase();
  t.after(() => db.close());
  await migrateDatabase(db);
  return db;
}

// Expo opens and closes a separate native connection for each exclusive write.
async function setupWithSeparateWriter(t) {
  const dir = mkdtempSync(join(tmpdir(), 'shishi-reply-'));
  const path = join(dir, 'test.db');
  const db = createTestDatabase(path);
  t.after(() => { db.close(); rmSync(dir, { recursive: true }); });
  await migrateDatabase(db);
  db.withExclusiveTransactionAsync = async task => {
    const writer = createTestDatabase(path);
    try { await writer.withExclusiveTransactionAsync(task); }
    finally { writer.close(); }
  };
  return db;
}

const occurredAt = new Date(2026, 8, 23, 17, 45).toISOString();
const image = {
  uri: 'file:///pending.jpg', width: 200, height: 300, mediaType: 'image', thumbnailUri: 'file:///preview.jpg',
  metadata: { capturedAt: occurredAt, mimeType: 'image/jpeg', originalFilename: 'camera.jpg' },
};
const draft = { text: '有一条未发的后续', images: [image] };

test('pending reply migrates from text, stays local and survives interruption during send', async t => {
  const db = await setup(t);
  const id = await createEntry(db, { content: '书店', occurredAt });
  await setPendingText(db, 'follow-up', id, '旧版文字');
  const old = await readReplyDraft(db, id);
  assert.deepEqual(old, { text: '旧版文字', images: [] });
  await saveReplyDraft(db, id, old, draft);
  assert.equal(await getPendingText(db, 'follow-up', id), null);
  assert.deepEqual(new Set(await listReferencedMediaUris(db)), new Set([image.uri, image.thumbnailUri]));
  const zip = JSON.stringify(await createJournalExport(db, true));
  for (const field of [draft.text, image.uri, image.metadata.originalFilename]) assert.ok(!zip.includes(field));

  await db.execAsync("CREATE TRIGGER interrupt BEFORE INSERT ON follow_up_images BEGIN SELECT RAISE(ABORT,'interrupted'); END");
  const send = () => createFollowUpWithImages(db, id, draft.text, draft.images, draft);
  await assert.rejects(send, /interrupted/);
  assert.deepEqual(await readReplyDraft(db, id), draft);
  assert.equal((await db.getFirstAsync('SELECT count(*) AS n FROM follow_ups')).n, 0);
  assert.equal((await db.getFirstAsync('SELECT count(*) AS n FROM media_metadata')).n, 0);
  await db.execAsync('DROP TRIGGER interrupt');
  const replyId = await send();
  assert.equal(await readReplyDraft(db, id), null);
  const reply = await db.getFirstAsync('SELECT created_at FROM follow_ups WHERE id=?', replyId);
  const page = await listDayMoments(db, dateKey(reply.created_at), null);
  const moment = page.items.find(item => item.followUpId === replyId);
  assert.equal(moment.thumbnail.thumbnailUri, image.thumbnailUri);
  assert.equal(moment.media, 1);
  await assert.rejects(send, /reply-draft-changed/);
});

test('a connection close error after commit does not prompt a duplicate reply', async t => {
  const db = await setupWithSeparateWriter(t);
  const id = await createEntry(db, { content: '日记', occurredAt });
  const existing = await createFollowUpWithImages(db, id, '已有后续', []);
  const text = { text: '123', images: [] };
  await saveReplyDraft(db, id, null, text);
  const changes = [];
  t.after(subscribeToJournalDataChanges(domains => changes.push([...domains])));
  const send = () => createFollowUpWithImages(db, id, text.text, [], text);
  const transaction = db.withExclusiveTransactionAsync;
  db.withExclusiveTransactionAsync = async task => {
    await transaction(task);
    throw new Error('closeAsync failed');
  };
  const replyId = await send();
  assert.equal(await readReplyDraft(db, id), null);
  await assert.rejects(send, /reply-draft-changed/);
  assert.deepEqual(changes, [['entries', 'media']]);
  const entry = await getEntry(db, id);
  assert.deepEqual(entry.followUps.map(reply => reply.id).sort(), [existing, replyId].sort());
  assert.ok(await db.getFirstAsync("SELECT 1 FROM entry_search WHERE entry_search MATCH '123' AND entry_id = ?", id));
});

test('a rejected close after autosave or clearing a draft is checked on the reader', async t => {
  const db = await setupWithSeparateWriter(t);
  const id = await createEntry(db, { content: '日记', occurredAt });
  const transaction = db.withExclusiveTransactionAsync;
  db.withExclusiveTransactionAsync = async task => {
    await transaction(task);
    throw Error('close failed');
  };
  assert.deepEqual(await saveReplyDraft(db, id, null, draft), draft);
  await assert.rejects(saveReplyDraft(db, id, null, draft), /reply-draft-changed/);
  assert.equal(await saveReplyDraft(db, id, draft, { text: '', images: [] }), null);
  db.withExclusiveTransactionAsync = task => transaction(async txn => {
    await task(txn);
    throw Error('commit failed');
  });
  await assert.rejects(saveReplyDraft(db, id, null, draft), /commit failed/);
  assert.equal(await readReplyDraft(db, id), null);
});

test('corrupt replies retain their original data and attachment references without blocking healthy drafts', async t => {
  const db = await setup(t);
  const id = await createEntry(db, { content: '日记', occurredAt });
  const second = id + ':2';
  await db.runAsync('UPDATE entries SET id=? WHERE id=?', second,
    await createEntry(db, { content: '第二篇', occurredAt }));
  const healthy = await createEntry(db, { content: '第三篇', occurredAt });
  await saveReplyDraft(db, healthy, null, draft);
  const broken = JSON.stringify({ text: '保留文字', images: [image, { uri: 'file:///damaged.jpg' }] });
  const truncated = '{"images":[{"uri":"file:///truncated.jpg"';
  await db.runAsync('INSERT INTO kv_store (key,value) VALUES (?,?),(?,?)',
    'reply-draft:' + id, broken, 'reply-draft:' + second, truncated);
  const retained = new Set([image.uri, image.thumbnailUri, 'file:///damaged.jpg', 'file:///truncated.jpg']);
  assert.deepEqual(new Set(await listReferencedMediaUris(db)), retained);
  assert.deepEqual(await loadReplyDraft(db, id), { recovered: true, draft: { ...draft, text: '保留文字' } });
  assert.deepEqual(await loadReplyDraft(db, second), { recovered: true, draft: null });
  await saveReplyDraft(db, second, null, { text: '可以再写', images: [] });
  assert.deepEqual(new Set(await listReferencedMediaUris(db)), retained);
  const archived = async () => (await db.getAllAsync("SELECT value FROM kv_store WHERE key GLOB 'reply-recovery-*:*'")).map(row => row.value);
  assert.deepEqual(new Set(await archived()), new Set([broken, truncated]));
  assert.ok(!JSON.stringify(await createJournalExport(db, true)).includes('damaged.jpg'));
  await deleteEntry(db, id);
  assert.deepEqual(await permanentlyDeleteEntry(db, id), ['file:///damaged.jpg']);
  assert.deepEqual(await archived(), [truncated]);
  await deleteEntry(db, second);
  await db.runAsync("UPDATE entries SET deleted_at = '2000-01-01' WHERE id = ?", second);
  await cleanupExpiredTrash(db);
  assert.deepEqual(await archived(), []);
});

test('recovery never replaces a draft updated or removed while opening the entry', async t => {
  const db = await setup(t);
  const id = await createEntry(db, { content: '日记', occurredAt });
  const key = 'reply-draft:' + id;
  const transaction = db.withExclusiveTransactionAsync;
  for (const value of [draft, null]) {
    await db.runAsync('INSERT OR REPLACE INTO kv_store (key,value) VALUES (?,?)', key, '{"text":"旧内容"}');
    db.withExclusiveTransactionAsync = async task => {
      if (value) await db.runAsync('UPDATE kv_store SET value=? WHERE key=?', JSON.stringify(value), key);
      else await db.runAsync('DELETE FROM kv_store WHERE key=?', key);
      await transaction(task);
    };
    assert.deepEqual(await loadReplyDraft(db, id), { recovered: false, draft: value });
    assert.deepEqual(await readReplyDraft(db, id), value);
  }
});

test('a failed commit keeps the draft even when an identical reply already exists', async t => {
  const db = await setupWithSeparateWriter(t);
  const id = await createEntry(db, { content: '日记', occurredAt });
  const text = { text: '123', images: [] };
  await createFollowUpWithImages(db, id, text.text, []);
  await saveReplyDraft(db, id, null, text);
  const changes = [];
  t.after(subscribeToJournalDataChanges(domains => changes.push([...domains])));
  const transaction = db.withExclusiveTransactionAsync;
  db.withExclusiveTransactionAsync = task => transaction(async txn => {
    await task(txn);
    throw new Error('commit failed');
  });
  await assert.rejects(createFollowUpWithImages(db, id, text.text, [], text), /commit failed/);
  assert.deepEqual(changes, []);
  assert.deepEqual(await readReplyDraft(db, id), text);
  assert.equal((await db.getFirstAsync('SELECT count(*) AS n FROM follow_ups')).n, 1);
});

test('stale pages cannot overwrite, post or resurrect deleted drafts, including media-only replies', async t => {
  const db = await setup(t);
  const id = await createEntry(db, { content: '日记', occurredAt, locationName: '杭州' });
  assert.equal((await runDataHealthCheck(db, () => true)).pendingLocations, 1);
  const next = { text: '', images: [image] };
  await saveReplyDraft(db, id, null, next);
  await assert.rejects(saveReplyDraft(db, id, null, draft), /reply-draft-changed/);
  await assert.rejects(createFollowUpWithImages(db, id, draft.text, [], draft), /reply-draft-changed/);
  await deleteEntry(db, id);
  assert.equal((await runDataHealthCheck(db, () => true)).pendingLocations, 0);
  await assert.rejects(createFollowUpWithImages(db, id, '', next.images, next), /entry-no-longer-available/);
  assert.deepEqual(await readReplyDraft(db, id), next);
  assert.deepEqual(new Set(await permanentlyDeleteEntry(db, id)), new Set([image.uri, image.thumbnailUri]));
  assert.equal(await readReplyDraft(db, id), null);
  await assert.rejects(saveReplyDraft(db, id, null, draft), /entry-no-longer-available/);
});

test('time slots use local occurrence time, respect date bounds and paginate tied timestamps', async t => {
  const db = await setup(t);
  const time = 'range:2026-09-23:2026-09-23';
  for (const hour of [-1, 0, 5, 6, 11, 12, 17, 18, 23, 24]) {
    await createEntry(db, { content: '时间' + hour, occurredAt: new Date(2026, 8, 23, hour).toISOString() });
  }
  for (let i = 0; i < 4; i++) {
    const filters = summarySearchFilters(time, 'slot', String(i));
    const { results } = await searchEntrySummaries(db, '时间', { filters });
    assert.deepEqual(results.map(r => r.entry.content), ['时间' + (i * 6 + 5), '时间' + (i * 6)]);
  }
  assert.deepEqual(summarySearchFilters(time, 'slot', '4'), { time });
  await db.runAsync(`WITH RECURSIVE ids(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM ids WHERE n<1200)
    INSERT INTO entries(id,content,occurred_at,created_at,updated_at,favorited_at)
    SELECT 'id-'||n,'收藏',?,?,?,? FROM ids`, occurredAt, occurredAt, occurredAt, occurredAt);
  const seen = new Set();
  let cursor = null;
  do {
    const page = await listEntryPage(db, { filters: { time, slot: '2', favorite: 'yes' }, limit: 50, cursor });
    for (const entry of page.entries) {
      assert.ok(!seen.has(entry.id));
      seen.add(entry.id);
    }
    cursor = page.nextCursor;
  } while (cursor);
  assert.equal(seen.size, 1200);
});

test('note markers repeat only at interval starts and month boundaries, without losing the underlying note', () => {
  const snapshot = { ranges: [
    { kind: 'location', categoryId: 'a', startDate: '2026-11-01', endDate: '2027-01-09', note: '跨年' },
    { kind: 'stage', categoryId: 'b', startDate: '2027-01-02', endDate: '2027-01-04', note: '新的阶段' },
  ] };
  const { groups } = buildPixelGroups(snapshot, { unit: 'day', colorMode: 'location' }, '2027-01-05',
    { start: '2026-12-29', end: '2027-01-04' });
  assert.deepEqual(groups.filter(d => d.showNote).map(d => d.key), ['2026-12-29', '2027-01-01', '2027-01-02']);
  assert.ok(groups.every(d => d.hasNote));
  const grid = pixelGridRows(groups, 'day', 7, true);
  assert.equal(grid.length, 1);
  assert.match(grid[0].title, /2026.*2027/);
  assert.deepEqual(grid[0].data, [groups]);
  assert.deepEqual(new Set(TIME_PIXEL_PALETTE.map(c => noteMarkerColor(c.token))), new Set(['#527668', 'rgba(255,255,255,0.82)']));
});

test('the night of December 31 can extend into January 1 without changing the night label', () => {
  assert.equal(formatNightTime('2026-12-31', parseLocalDateTime('2026-12-31 23:59')), '23:59');
  assert.equal(formatNightTime('2026-12-31', parseLocalDateTime('2027-01-01 00:02')), '次日 00:02');
  assert.equal(parseLocalDateTime('2026-02-29 20:00'), null);
});
