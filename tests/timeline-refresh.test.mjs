import assert from 'node:assert/strict';
import test from 'node:test';
import { listEntryPage, listNewerEntryPage, refreshTimelineWindow } from '../src/database/entry-browse.ts';
import { migrateDatabase } from '../src/database/migrate.ts';
import { createTestDatabase } from './sqlite-test-adapter.mjs';

const stamp = '2026-12-19T08:00:00.000Z';
const key = id => ({ occurredAt: stamp, createdAt: stamp, id });

async function setup(t) {
  const db = createTestDatabase();
  t.after(() => db.close());
  await migrateDatabase(db);
  await db.execAsync(`
    WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n < 1000)
    INSERT INTO entries(id, content, occurred_at, created_at, updated_at, favorited_at)
    SELECT printf('%04d', n), '记录', '${stamp}', '${stamp}', '${stamp}', '${stamp}' FROM seq;
  `);
  return db;
}

test('detail return refreshes other cards and both cursors in a deep, filtered timeline window', async t => {
  const db = await setup(t);
  const filters = { favorite: 'yes' };
  await db.execAsync(`
    UPDATE entries SET content = '修改后' WHERE id = '0500';
    UPDATE entries SET favorited_at = NULL WHERE id = '0498';
    UPDATE entries SET deleted_at = created_at WHERE id = '0497';
    INSERT INTO follow_ups(id, entry_id, content, created_at, updated_at)
      VALUES ('reply', '0499', '后续', '2026', '2026');
    UPDATE entries SET occurred_at = '2027' WHERE id = '0496';
  `);
  let reads = 0;
  const counted = { getAllAsync(...args) { reads++; return db.getAllAsync(...args); } };
  const page = await refreshTimelineWindow(counted, { first: key('0500'), size: 999, filters });
  assert.equal(reads, 3);
  assert.equal(page.entries.length, 180);
  assert.equal(page.hasNewer, true);
  assert.deepEqual(page.entries.slice(0, 3).map(e => e.id), ['0500', '0499', '0495']);
  assert.equal(page.entries[0].content, '修改后');
  assert.equal(page.entries[1].followUps[0].content, '后续');
  assert.deepEqual(page.nextCursor, key('0318'));
  const older = await listEntryPage(db, { cursor: page.nextCursor, filters });
  const newer = await listNewerEntryPage(db, { cursor: page.entries[0], filters });
  assert.equal(older.entries[0].id, '0317');
  assert.equal(newer.entries.at(-1).id, '0501');
});

test('return keeps the old boundary after deletion and falls back to the nearest remaining records', async t => {
  const db = await setup(t);
  await db.execAsync("UPDATE entries SET deleted_at = created_at WHERE id = '0500'");
  const same = await refreshTimelineWindow(db, { first: key('0500'), size: 60 });
  assert.equal(same.entries[0].id, '0499');
  assert.equal(same.entries.length, 60);
  await db.execAsync("UPDATE entries SET deleted_at = created_at WHERE id < '0500'");
  const earlier = await refreshTimelineWindow(db, { first: key('0499'), size: 60 });
  assert.equal(earlier.entries[0].id, '0560');
  assert.equal(earlier.entries.at(-1).id, '0501');
  assert.equal(earlier.nextCursor, null);
  assert.equal(earlier.hasNewer, true);
  const empty = await refreshTimelineWindow(db, { first: key('0499'), size: 60, filters: { mood: '无匹配' } });
  assert.deepEqual(empty, { entries: [], nextCursor: null, hasNewer: false });
});

test('latest window includes a linked record newly matching the filter without loading the full journal', async t => {
  const db = await setup(t);
  await db.execAsync("UPDATE entries SET mood = '好' WHERE id = '0001'");
  const options = { first: null, size: 1, filters: { mood: '好' } };
  const before = await refreshTimelineWindow(db, options);
  assert.deepEqual(before.entries.map(e => e.id), ['0001']);
  await db.execAsync("UPDATE entries SET mood = '好' WHERE id = '0900'");
  const after = await refreshTimelineWindow(db, options);
  assert.deepEqual(after.entries.map(e => e.id), ['0900', '0001']);
  assert.equal(after.hasNewer, false);
  assert.equal(after.nextCursor, null);
});
