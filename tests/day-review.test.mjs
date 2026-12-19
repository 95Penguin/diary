import assert from 'node:assert/strict';
import test from 'node:test';

import { migrateDatabase } from '../src/database/migrate.ts';
import { getDayReview, listDayMoments } from '../src/database/day-review.ts';
import { createSleepRecord } from '../src/database/sleep-repository.ts';
import { getStatisticsOverview } from '../src/database/statistics-repository.ts';
import { createTimePixelCategory, getTimePixelSnapshot, saveTimePixelRange } from '../src/database/time-pixel-repository.ts';
import { buildPixelGroups, pixelDistribution, pixelGridRows } from '../src/utils/time-pixel-display.ts';
import { pixelDayRoute, reviewDate, reviewRange, reviewRoute, shiftDay, summaryRoute } from '../src/utils/review-navigation.ts';
import { createTestDatabase } from './sqlite-test-adapter.mjs';

const key = '2024-02-29';
const at = hour => new Date(2024, 1, 29, hour).toISOString();

async function setup(t) {
  const db = createTestDatabase();
  t.after(() => db.close());
  await migrateDatabase(db);
  return db;
}

async function entry(db, id, stamp) {
  await db.runAsync('INSERT INTO entries (id, content, occurred_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    id, id, stamp, at(11), at(11));
}

async function reply(db, id, parent, stamp) {
  await db.runAsync('INSERT INTO follow_ups (id, entry_id, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    id, parent, id, stamp, stamp);
}

test('day detail uses local boundaries, keeps replies to older entries and skips deleted and suppressed previews', async t => {
  const db = await setup(t);
  await entry(db, 'old', at(-1));
  await entry(db, 'first', at(0));
  await entry(db, 'hidden', at(1));
  await entry(db, 'deleted', at(2));
  await entry(db, 'next', at(24));
  await db.runAsync("UPDATE entries SET location_name='书店', latitude=30, longitude=120 WHERE id='first'");
  await db.runAsync("INSERT INTO memory_suppressed_entries VALUES ('hidden', ?)", at(3));
  await db.runAsync("UPDATE entries SET deleted_at=? WHERE id='deleted'", at(4));
  for (const id of ['old', 'deleted', 'hidden', 'first']) await reply(db, 'reply-' + id, id, at(23));
  await db.runAsync("UPDATE follow_ups SET deleted_at=? WHERE id='reply-first'", at(23));
  await createSleepRecord(db, at(25));
  const day = await getDayReview(db, key);
  assert.deepEqual([day.entries, day.replies, day.mapped], [2, 2, 1]);
  assert.equal(day.sleep.occurredAt, at(25));
  assert.equal((await getTimePixelSnapshot(db)).settings, null);
  const { items, next } = await listDayMoments(db, key, null);
  assert.deepEqual(items.map(v => [v.id, v.followUpId]), [['old', 'reply-old'], ['first', undefined]]);
  assert.equal(next, null);
  await assert.rejects(getDayReview(db, '2024-02-31'), /invalid-day/);
});

test('mixed pagination with equal timestamps and shared entry and reply IDs is stable', async t => {
  const db = await setup(t);
  for (let i = 0; i < 30; i++) {
    const id = 'item' + i;
    await entry(db, id, at(9));
    await reply(db, id, id, at(9));
  }
  const a = await listDayMoments(db, key, null);
  const b = await listDayMoments(db, key, a.next);
  const c = await listDayMoments(db, key, b.next);
  assert.deepEqual([a.items.length, b.items.length, c.items.length, c.next], [24, 24, 12, null]);
  assert.equal(new Set([...a.items, ...b.items, ...c.items].map(item => item.kind + item.id)).size, 60);
});

test('local time slots use occurrence instead of write time, excluding deleted records and follow-ups', async t => {
  const db = await setup(t);
  for (const hour of [0, 5, 6, 12, 13, 17, 18, 23]) await entry(db, String(hour), at(hour));
  await reply(db, 'late', '6', at(23));
  await db.runAsync("UPDATE entries SET deleted_at=? WHERE id='23'", at(23));
  for (const period of ['week', 'month', 'year']) {
    const result = await getStatisticsOverview(db, { period, anchor: new Date(at(12)) });
    assert.deepEqual(result.current.timeSlots, [2, 1, 3, 1]);
    assert.deepEqual(result.previous.timeSlots, [0, 0, 0, 0]);
  }
});

test('day detail reads both layers and a one-day override preserves adjacent dates', async t => {
  const db = await setup(t);
  for (const [kind, name] of [['location', '杭州'], ['stage', '读研']]) {
    const categoryId = await createTimePixelCategory(db, { kind, name, colorToken: 'pine-green' });
    await saveTimePixelRange(db, { categoryId, startDate: '2024-02-25', endDate: '2024-03-02', note: name });
  }
  const categoryId = await createTimePixelCategory(db, { kind: 'location', name: '苏州', colorToken: 'mint-green' });
  await saveTimePixelRange(db, { categoryId, startDate: key, endDate: key, note: '短途旅行' });
  for (const n of [-1, 0, 1]) {
    const day = await getDayReview(db, shiftDay(key, n));
    assert.deepEqual(day.pixels.map(p => p.note), [n ? '杭州' : '短途旅行', '读研']);
  }
});

test('pixel drilldown clips both ends, excludes future dates, and keeps week and month boundaries', () => {
  const settings = Object.freeze({ rangeMode: 'year', selectedYear: 2023, unit: 'day', colorMode: 'location' });
  const snapshot = { ranges: [
    { kind: 'location', startDate: '2023-10-01', endDate: '2024-01-01', categoryId: 'a' },
    { kind: 'location', startDate: '2024-02-15', endDate: '2024-03-25', categoryId: 'b' },
    { kind: 'stage', startDate: '2023-12-30', endDate: '2024-03-02', categoryId: 'c', note: '阶段' },
  ] };
  const focus = { start: '2023-12-30', end: '2024-03-03' };
  const result = buildPixelGroups(snapshot, settings, key, focus);
  assert.deepEqual([result.elapsedDays, result.recordedDays, result.futureDays], [62, 18, 3]);
  assert.deepEqual(pixelDistribution(['a','b','c'].map(id => ({ id })), result.totals, result.elapsedDays)
    .map(item => [item.id, item.days, item.percent]), [['b', 15, 24.2], ['a', 3, 4.8]]);
  const month = buildPixelGroups(snapshot, { ...settings, unit: 'month' }, key, focus);
  assert.equal(month.recordedDays, result.recordedDays);
  assert.equal(month.groups[0].totalDays, 2);
  assert.equal(month.groups.at(-1).totalDays, 3);
  for (const calendar of [true, false]) {
    const rows = pixelGridRows(result.groups, 'day', calendar ? 7 : 16, calendar).flatMap(s => s.data);
    assert.deepEqual(rows.flat(), result.groups);
    for (const row of rows) {
      assert.equal(row[0].key.slice(0, 7), row.at(-1).key.slice(0, 7));
      if (calendar) assert.ok(row.slice(1).every(g => new Date(g.key + 'T12:00:00').getDay() !== 1));
      else assert.ok(row.length <= 16);
    }
  }
});

test('navigation preserves inclusive dates over year boundaries and rejects invalid or future deep links', () => {
  const range = { start: '2023-12-29', end: '2024-01-04' };
  for (const target of ['time-pixels', 'search', 'footprint-map']) {
    assert.deepEqual(reviewRange(reviewRoute(target, range).params.time, key), range);
  }
  assert.equal(reviewRange('range:2024-02-29:2024-03-01', key), null);
  assert.equal(reviewDate('2023-02-29', key), null);
  assert.equal(reviewDate([key], key), null);
  assert.deepEqual(pixelDayRoute(key).params, { day: key });
  assert.deepEqual(reviewRoute('time-pixels', { start: key, end: key }).params, { time: 'range:2024-02-29:2024-02-29' });
  assert.equal(shiftDay('2024-03-10', 1), '2024-03-11');
  assert.deepEqual(summaryRoute('week', key).params, { date: key, period: 'week', year: '2024' });
});
