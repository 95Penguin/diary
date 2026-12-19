import assert from 'node:assert/strict';
import test from 'node:test';

import { migrateDatabase } from '../src/database/migrate.ts';
import { getPeriodMoments } from '../src/database/period-moments.ts';
import { getStatisticsRange } from '../src/database/statistics-range.ts';
import { createTestDatabase } from './sqlite-test-adapter.mjs';

const anchor = new Date(2024, 1, 29, 12);
const month = getStatisticsRange('month', anchor);
const week = getStatisticsRange('week', anchor);

function at(day, hour = 12) {
  return new Date(2024, 1, day, hour).toISOString();
}

async function setup(t) {
  const db = createTestDatabase();
  t.after(() => db.close());
  await migrateDatabase(db);
  return db;
}

async function entry(db, id, stamp, { favorite, content = id, deleted, hidden } = {}) {
  await db.runAsync(`
    INSERT INTO entries (id, content, occurred_at, created_at, updated_at, favorited_at, deleted_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `, id, content, stamp, stamp, stamp, favorite ? stamp : null, deleted ? stamp : null);
  if (hidden) await db.runAsync('INSERT INTO memory_suppressed_entries VALUES (?, ?)', id, stamp);
}

async function reply(db, id, parent, stamp, content = id) {
  await db.runAsync(`
    INSERT INTO follow_ups (id, entry_id, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
  `, id, parent, content, stamp, stamp);
}

test('local days include the start and exclude the end of a leap month and cross-month week', async t => {
  const db = await setup(t);
  await entry(db, 'january', new Date(Date.parse(month.start) - 1).toISOString());
  await entry(db, 'first', month.start);
  // An imported timestamp with a different offset still belongs to local Monday.
  const shifted = new Date(Date.parse(week.start) + 8 * 3600_000).toISOString().replace('Z', '+08:00');
  await entry(db, 'monday', shifted);
  await entry(db, 'leap', new Date(Date.parse(month.end) - 1).toISOString());
  await entry(db, 'march', month.end);
  await reply(db, 'sunday', 'january', new Date(Date.parse(week.end) - 1).toISOString());
  await reply(db, 'next-week', 'january', week.end);
  await entry(db, 'next-monday', week.end);

  const list = async range => (await getPeriodMoments(db, range)).map(m => [m.key, m.content]);
  assert.deepEqual(await list(month), [
    ['2024-02-01', 'first'], ['2024-02-26', 'monday'], ['2024-02-29', 'leap'],
  ]);
  assert.deepEqual(await list(week), [
    ['2024-02-26', 'monday'], ['2024-02-29', 'leap'], ['2024-03-01', 'march'], ['2024-03-03', 'sunday'],
  ]);
});

test('one entry per day prefers favorites, then main media, then recency with stable ties', async t => {
  const db = await setup(t);
  await entry(db, 'favorite', at(1, 9), { favorite: true, content: '拾'.repeat(2000) });
  await entry(db, 'photo', at(1, 10));
  await entry(db, 'video', at(2, 11));
  await entry(db, 'new', at(2, 22));
  await entry(db, 'early', at(3, 9));
  await entry(db, 'b', at(3, 16));
  await entry(db, 'a', at(3, 16));
  await reply(db, 'late', 'favorite', at(3, 23));
  await db.runAsync(`
    INSERT INTO entry_images (id, entry_id, uri, sort_order, created_at, media_type, thumbnail_uri, duration)
    VALUES ('photo', 'photo', 'img', 0, ?, 'image', NULL, NULL),
           ('extra', 'video', 'extra', 1, ?, 'image', NULL, NULL),
           ('first', 'video', 'clip', 0, ?, 'video', 'cover', 9)
  `, at(1), at(2), at(2));

  const moments = await getPeriodMoments(db, month);
  assert.deepEqual(moments.map(m => m.id), ['favorite', 'video', 'a']);
  assert.deepEqual(moments[0], {
    key: '2024-02-01', id: 'favorite', kind: 'entry', occurredAt: at(1, 9),
    favorite: true, media: 0, thumbnail: null, content: '拾'.repeat(160),
  });
  assert.equal(moments[1].media, 2);
  assert.deepEqual(moments[1].thumbnail, {
    uri: 'clip', mediaType: 'video', pairedVideoUri: null, duration: 9, thumbnailUri: 'cover',
  });
});

test('hidden and deleted records never surface, including via follow-ups on other dates', async t => {
  const db = await setup(t);
  await entry(db, 'hidden', at(4), { hidden: true, favorite: true });
  await entry(db, 'trashed', at(4), { deleted: true, favorite: true });
  await entry(db, 'visible', at(4, 8));
  await entry(db, 'parent', at(0), { favorite: true });
  await reply(db, 'hidden-reply', 'hidden', at(5));
  await reply(db, 'trashed-reply', 'trashed', at(6));
  await reply(db, 'deleted', 'parent', at(7));
  await db.runAsync("UPDATE follow_ups SET deleted_at = ? WHERE id = 'deleted'", at(8));
  await reply(db, 'earlier', 'parent', at(8, 9));
  await reply(db, 'latest', 'parent', at(8, 10), '续'.repeat(200));
  await db.runAsync(`
    INSERT INTO entry_images (id, entry_id, uri, created_at) VALUES ('main', 'parent', 'old', ?)
  `, at(0));
  await db.runAsync(`
    INSERT INTO follow_up_images (id, follow_up_id, uri, created_at) VALUES ('extra', 'latest', 'new', ?)
  `, at(8));

  const moments = await getPeriodMoments(db, month);
  assert.equal(moments.length, 2);
  assert.equal(moments[0].id, 'visible');
  assert.deepEqual(moments[1], {
    key: '2024-02-08', id: 'parent', kind: 'followUp', followUpId: 'latest', occurredAt: at(8, 10),
    favorite: false, media: 0, thumbnail: null, content: '续'.repeat(160),
  });
  assert.deepEqual(await getPeriodMoments(db, week), []);
});
