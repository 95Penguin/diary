import assert from 'node:assert/strict';
import test from 'node:test';
import { URLSearchParams } from 'node:url';

import { searchEntrySummaries } from '../src/database/entry-search.ts';
import { migrateDatabase } from '../src/database/migrate.ts';
import { statisticsWindow } from '../src/database/statistics-range.ts';
import { getStatisticsOverview } from '../src/database/statistics-repository.ts';
import { encodeEntryDateRange, localDateKey } from '../src/utils/entry-time-range.ts';
import {
  initialReviewYear, monthDay, moveAnchor, rangeDays, reviewMonthIndex, reviewMonths, summarySearchFilters,
} from '../src/utils/summary-period.ts';
import { createTestDatabase } from './sqlite-test-adapter.mjs';

test('review accepts a past year and falls back to this year for invalid or future routes', () => {
  assert.equal(initialReviewYear('2024', 2026), 2024);
  for (const value of ['2027', '2024年', '2024.5', '0240', ['2024'], undefined, 2024]) {
    assert.equal(initialReviewYear(value, 2026), 2026);
  }
});

test('moving from the 31st or leap day never skips the adjacent period or mutates the anchor', () => {
  const january = new Date(2024, 0, 31, 12);
  assert.deepEqual(moveAnchor('month', january, 1), new Date(2024, 1, 1, 12));
  assert.deepEqual(moveAnchor('month', january, -1), new Date(2023, 11, 1, 12));
  assert.deepEqual(january, new Date(2024, 0, 31, 12));
  assert.deepEqual(moveAnchor('month', new Date(2025, 2, 31), -1), new Date(2025, 1, 1));
  assert.deepEqual(moveAnchor('year', new Date(2024, 1, 29), 1), new Date(2025, 0, 1));
  assert.deepEqual(moveAnchor('week', new Date(2024, 11, 30, 12), 1), new Date(2025, 0, 6, 12));
});

test('month navigation stops at the local cutoff and includes the last day of completed months', () => {
  const anchor = new Date(2024, 0, 1);
  const trend = Array.from({ length: 12 }, (_, i) => ({
    key: '2024-' + String(i + 1).padStart(2, '0'), entries: 0, followUps: 0, media: 0,
  }));
  const through = asOf => reviewMonths({ range: statisticsWindow('year', anchor, 0, asOf), trend });
  const months = through(new Date(2024, 2, 10, 12));
  assert.deepEqual(months.map(item => item.key), ['2024-01', '2024-02', '2024-03']);
  assert.deepEqual(months[1].start, new Date(2024, 1, 1));
  assert.deepEqual(months[1].end, new Date(2024, 1, 29, 23, 59, 59, 999));
  assert.equal(months[2].month, 3);
  assert.deepEqual(months[2].end, new Date(2024, 2, 10, 23, 59, 59, 999));
  assert.equal(monthDay(localDateKey(months[2].end)), '3月10日');
  assert.equal(through(new Date(2024, 1, 29)).length, 2);
  const full = through(new Date(2025, 0, 1));
  assert.equal(full.length, 12);
  assert.equal(localDateKey(full.at(-1).end), '2024-12-31');
});

test('explicit month wins, otherwise choose latest writing, then latest reply, then January', () => {
  const months = [
    { key: '2024-01', entries: 1, followUps: 0 },
    { key: '2024-02', entries: 0, followUps: 0 },
    { key: '2024-03', entries: 2, followUps: 0 },
    { key: '2024-04', entries: 0, followUps: 3 },
  ];
  assert.equal(reviewMonthIndex(months, '2024-02'), 1);
  assert.equal(reviewMonthIndex(months, null), 2);
  assert.equal(reviewMonthIndex(months, '2023-04'), 2);
  assert.equal(reviewMonthIndex(months.map(item => ({ ...item, entries: 0 })), null), 3);
  assert.equal(reviewMonthIndex(months.map(item => ({ ...item, entries: 0, followUps: 0 })), null), 0);
  assert.equal(reviewMonthIndex([], null), 0);
});

test('invalid ranges cannot broaden a ranking search and unknown categories keep only the date filter', () => {
  const time = 'range:2024-01-01:2024-02-29';
  for (const invalid of [undefined, [time], 'today', 'range:2024-03-01:2024-02-29', 'range:2023-01-01:2023-02-29']) {
    assert.deepEqual(summarySearchFilters(invalid, 'tag', '花'), {});
  }
  for (const [kind, value] of [['tag', '  '], ['weather', '晴'], ['mood', ['平静']], ['__proto__', 'x']]) {
    assert.deepEqual(summarySearchFilters(time, kind, value), { time });
  }
});

test('annual ranking links round-trip time, kind and value to the same SQLite search results', async t => {
  const db = createTestDatabase();
  t.after(() => db.close());
  await migrateDatabase(db);
  const tag = '春天 #1+2', location = '南街 / A&B', mood = '期待 + 开心';
  for (const [id, date] of [
    ['before', new Date(2023, 11, 31, 23, 59)],
    ['first', new Date(2024, 0, 1)],
    ['other', new Date(2024, 1, 3)],
    ['deleted', new Date(2024, 1, 9)],
    ['last', new Date(2024, 1, 29, 23, 59, 59, 999)],
    ['future', new Date(2024, 2, 1)],
  ]) {
    const stamp = date.toISOString();
    await db.runAsync(
      `INSERT INTO entries(id, content, occurred_at, created_at, updated_at, deleted_at, location_name, mood)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?)`, id, '记录', stamp, stamp, stamp,
      id === 'deleted' ? stamp : null, id === 'first' ? null : location, id === 'last' ? null : mood,
    );
    if (id !== 'other') await db.runAsync('INSERT INTO entry_tags(entry_id, label) VALUES(?, ?)', id, tag);
  }

  const { current } = await getStatisticsOverview(db, { period: 'year', asOf: new Date(2024, 1, 29, 12) });
  const { start, end } = rangeDays(current.range);
  const time = encodeEntryDateRange(localDateKey(start), localDateKey(end));
  assert.equal(time, 'range:2024-01-01:2024-02-29');
  for (const [kind, ranking, expected] of [
    ['tag', current.rankings.tags, ['last', 'first']],
    ['location', current.rankings.locations, ['last', 'other']],
    ['mood', current.rankings.moods, ['other', 'first']],
  ]) {
    const [{ label: value, count }] = ranking;
    const params = new URLSearchParams(new URLSearchParams({ time, kind, value }).toString());
    const filters = summarySearchFilters(params.get('time'), params.get('kind'), params.get('value'));
    assert.deepEqual(filters, { time, [kind]: value });
    const { results } = await searchEntrySummaries(db, '', { filters });
    assert.equal(results.length, count);
    assert.deepEqual(results.map(item => item.entry.id), expected);
  }
});
