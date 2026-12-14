import assert from 'node:assert/strict';
import test from 'node:test';

import {
  countEntriesForLocalDate, countEntriesMatchingFilters, createJournalExport, getEntry, getEntryCard,
  listCalendarMonthCounts, listEntries, listEntriesForDate, listEntryMonthIndex,
  listEntryPage, listFavoriteEntryPage, listNewerEntryPage, searchEntrySummaries,
} from '../src/database/journal-repository.ts';
import { readSleepBackup } from '../src/database/sleep-repository.ts';
import { backupProgress } from '../src/utils/backup-operation.ts';
import { migrateDatabase } from '../src/database/migrate.ts';
import { dateKey, formatTime, weekdayLabel } from '../src/utils/date.ts';
import { buildHeatmapGrid, buildMemoryInsights } from '../src/utils/memory-insights.ts';
import { createTestDatabase } from './sqlite-test-adapter.mjs';

async function setup(t) {
  const db = createTestDatabase();
  t.after(() => db.close());
  await migrateDatabase(db);
  return db;
}

async function add(db, id, time, text = '散步到海边', created = time) {
  await db.runAsync('INSERT INTO entries(id, occurred_at, content, created_at, updated_at) VALUES(?, ?, ?, ?, ?)',
    id, time, text, created, created);
}

test('search and timeline seek by all three sort keys, including ties and a new row between pages', async (t) => {
  const db = await setup(t);
  const stamp = '2026-10-11T00:00:00.000Z';
  for (const id of ['c', 'a', 'b', 'd']) await add(db, id, stamp);
  await add(db, 'e', stamp, '散步到海边', '2026-10-12T00:00:00.000Z');
  const first = await listEntryPage(db, { limit: 2 });
  const found = await searchEntrySummaries(db, '散步到海边', { limit: 2 });
  assert.deepEqual(found.nextCursor, first.nextCursor);
  assert.deepEqual(found.results.map((hit) => hit.entry.id), ['e', 'd']);
  await add(db, 'new', '2026-10-13T00:00:00.000Z');
  const cursor = first.nextCursor;
  const older = await listEntryPage(db, { cursor, limit: 3 });
  assert.deepEqual(older.entries.map((entry) => entry.id), ['c', 'b', 'a']);
  assert.equal(older.nextCursor, null);
  for (const query of ['散步', '散步到海边', '']) {
    const result = await searchEntrySummaries(db, query, { cursor, limit: 3, filters: { followUp: 'no' } });
    assert.deepEqual(result.results.map((hit) => hit.entry.id), ['c', 'b', 'a']);
    assert.equal(result.nextCursor, null);
    assert.equal(result.hasMore, false);
  }
  const newer = await listNewerEntryPage(db, { cursor, limit: 1 });
  assert.equal(newer.entries[0].id, 'e');
  assert.equal((await listNewerEntryPage(db, { cursor: newer.nextCursor })).entries[0].id, 'new');
});

test('local date queries agree across offsets, midnight, leap days and daylight saving', async (t) => {
  const db = await setup(t);
  const stamps = [
    '2026-01-01T00:00:00+14:00', '2025-12-31T22:30:00-09:00', '2026-01-02T02:00:00+08:00',
    '2024-02-29T23:59:59.999Z', '2024-03-01T00:00:00.000Z', '2024-02-15T12:00:00Z',
    '2024-03-10T01:59:59-08:00', '2024-03-10T03:00:00-07:00', '2024-11-03T01:30:00-08:00',
    '2024-11-03T01:30:00-07:00', new Date(2026, 0, 1).toISOString(), new Date(2026, 0, 2).toISOString(),
  ];
  const months = new Map();
  for (const [index, stamp] of stamps.entries()) {
    await add(db, String(index), stamp);
    const month = dateKey(stamp).slice(0, 7);
    months.set(month, (months.get(month) ?? 0) + 1);
  }
  assert.deepEqual(await listEntryMonthIndex(db), [...months.keys()].sort().reverse().map((key) => ({ key, count: months.get(key) })));
  for (const day of new Set(stamps.map(dateKey))) {
    const [year, month, d] = day.split('-').map(Number);
    const start = new Date(year, month - 1, d).toISOString();
    const end = new Date(year, month - 1, d + 1).toISOString();
    const expected = stamps.filter((stamp) => dateKey(stamp) === day).sort();
    const filters = { time: 'range:' + day + ':' + day };
    assert.deepEqual(await listCalendarMonthCounts(db, start, end), { [day]: expected.length });
    assert.deepEqual((await listEntriesForDate(db, day)).map((item) => item.occurredAt), expected);
    assert.equal(await countEntriesForLocalDate(db, year, month, d), expected.length);
    assert.equal(await countEntriesMatchingFilters(db, filters, '散步'), expected.length);
    assert.equal((await listEntryPage(db, { filters })).entries.length, expected.length);
  }
});

test('list cards bound payload size and leave full text, media, tags and replies in details', async (t) => {
  const db = await setup(t);
  const stamp = new Date(2026, 9, 11, 12).toISOString();
  await add(db, 'journal', stamp, '字'.repeat(2000));
  await db.execAsync(`
    UPDATE entries SET favorited_at = created_at;
    INSERT INTO entry_images(id, entry_id, uri, sort_order, created_at)
      VALUES ('b', 'journal', 'second', 0, '2026'), ('a', 'journal', 'first', 0, '2026');
    INSERT INTO entry_tags(entry_id, label) VALUES('journal', '周末');
    INSERT INTO follow_ups(id, entry_id, content, created_at, updated_at, deleted_at)
      VALUES ('x', 'journal', '旧', '2026', '2026', NULL), ('y', 'journal', '新', '2026', '2026', NULL),
             ('z', 'journal', '已删除', '2027', '2027', '2027');
    INSERT INTO follow_up_images(id, follow_up_id, uri, created_at) VALUES('pic', 'y', 'image', '2026');
  `);
  const filtered = await getEntryCard(db, 'journal', { tag: '周末' });
  assert.equal(await getEntryCard(db, 'journal', { tag: '其他' }), null);
  for (const card of [filtered, (await listEntriesForDate(db, dateKey(stamp), 'card'))[0],
    (await listFavoriteEntryPage(db, { mode: 'card' })).entries[0], (await listEntryPage(db)).entries[0]]) {
    assert.equal(card.content.length, 500);
    assert.deepEqual(card.followUps.map((f) => f.id), ['y']);
    assert.equal(card.followUpCount, 2);
    assert.deepEqual(card.images.map((i) => i.id), ['a']);
  }
  const detail = await getEntry(db, 'journal');
  assert.deepEqual((await listEntriesForDate(db, dateKey(stamp)))[0], detail);
  assert.deepEqual((await listFavoriteEntryPage(db)).entries[0], detail);
  assert.equal(detail.content.length, 2000);
  assert.equal(detail.images.length, 2);
  assert.deepEqual(detail.tags, ['周末']);
  assert.equal(detail.followUps.length, 2);
  assert.equal(detail.followUps.find((f) => f.id === 'y').images[0].id, 'pic');
});

test('large single-day imports and full exports load in bounded batches without missing rows', async (t) => {
  const db = await setup(t);
  await db.execAsync(`
    WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n + 1 FROM seq WHERE n < 1001)
    INSERT INTO entries(id, content, occurred_at, created_at, updated_at)
    SELECT n, '测试', '2024-07-01T12:00:00Z', '2024', '2024' FROM seq;
    INSERT INTO entry_tags(entry_id, label) VALUES('999','测试');
  `);
  const query = db.getAllAsync;
  db.getAllAsync = (sql, ...args) => {
    assert.ok(args.flat().length <= 500);
    return query(sql, ...args);
  };
  const cards = await listEntriesForDate(db, dateKey('2024-07-01T12:00:00Z'), 'card');
  assert.equal(new Set(cards.map((entry) => entry.id)).size, 1001);
  const full = await listEntries(db);
  assert.equal(full.length, 1001);
  assert.deepEqual(full.find((e) => e.id === '999').tags, ['测试']);
});

test('memory totals span year boundaries and count future days only in the heatmap', () => {
  const entries = [[2025, 11, 26], [2025, 11, 27], [2026, 0, 2], [2026, 0, 2], [2026, 0, 3], [2024, 1, 29]]
    .map(([y, m, d], i) => ({ id: String(i), occurredAt: new Date(y, m, d, 18).toISOString(), imageCount: i }));
  const report = buildMemoryInsights(entries, new Date(2026, 0, 2, 12));
  assert.deepEqual(report.weekMetric, { count: 3, media: 6 });
  assert.deepEqual(report.monthMetric, { count: 2, media: 5 });
  assert.deepEqual(report.years, [2024, 2025, 2026]);
  assert.equal(report.days.get(2024).get('2-29'), 1);
  assert.equal(report.days.get(2026).get('1-2'), 2);
  assert.equal(report.counts.get(2026), 3);
  const { weeks, monthStarts } = buildHeatmapGrid(2024);
  assert.equal(weeks.flat().filter((day) => day.getFullYear() === 2024).length, 366);
  assert.equal(monthStarts.length, 12);
  assert.ok(weeks.every((week) => week.length === 7 && week[0].getDay() === 1));
});

test('timeline formats local midnight and weekday in Chinese', () => {
  const stamp = new Date(2026, 9, 26, 0, 5).toISOString();
  assert.equal(formatTime(stamp), '00:05');
  assert.equal(weekdayLabel(stamp), '星期一');
});

test('sleep correction reads only sleep tables and preserves tombstones in the same format as a full ZIP', async (t) => {
  const db = await setup(t);
  await add(db, 'private', '2026-01-01T00:00:00.000Z');
  await db.execAsync(`
    INSERT INTO sleep_records VALUES ('s', '2026-01-01', '2026-01-01T16:12:00Z', '2026-01-01T16:12:00Z', '2026-01-01T16:12:00Z');
    INSERT INTO sleep_record_deletions VALUES ('old', '2026-01-01T00:12:00Z');
  `);
  const full = await createJournalExport(db);
  const queries = [];
  const sleep = await readSleepBackup({
    getAllAsync: (sql) => { queries.push(sql); return db.getAllAsync(sql); },
  });
  assert.deepEqual(sleep, { sleepRecords: full.sleepRecords, sleepRecordDeletions: full.sleepRecordDeletions });
  assert.equal(sleep.sleepRecordDeletions[0].id, 'old');
  assert.equal(queries.length, 2);
  assert.ok(queries.every((sql) => /FROM sleep_record/.test(sql)));
});

test('backup progress coalesces rapid events and reports the final item immediately', (t) => {
  let now = 100;
  t.mock.method(Date, 'now', () => now);
  const updates = [];
  const report = backupProgress((event) => updates.push(event), '媒体', '整理', 0.1, 0.9);
  for (let i = 1; i <= 998; i++) report(i, 1000);
  now += 100;
  report(999, 1000);
  report(1000, 1000);
  assert.deepEqual(updates.map((item) => item.label), ['媒体 1/1000', '媒体 999/1000', '媒体 1000/1000']);
  assert.equal(updates.at(-1).value, 0.9);
  report(0, 0);
  assert.deepEqual(updates.at(-1), { label: '整理', value: 0.9 });
});
