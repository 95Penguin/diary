import assert from 'node:assert/strict';
import test from 'node:test';

import { migrateDatabase } from '../src/database/migrate.ts';
import { createSleepRecord, listSleepRecords, sleepNightDate } from '../src/database/sleep-repository.ts';
import {
  missingNights, nearestSleepPoint, recentSleep, shiftNight, sleepClock, sleepReport,
  sleepScale, summarizeSleep, timeOnNight,
} from '../src/utils/sleep-statistics.ts';
import { createTestDatabase } from './sqlite-test-adapter.mjs';

function night(key, hour, minute = 0) {
  const date = timeOnNight(key, hour, minute);
  assert.equal(sleepNightDate(date), key);
  return { nightDate: key, occurredAt: date.toISOString() };
}
function group(start, count, hour, minute = 0) {
  return Array.from({ length: count }, (_, i) => night(shiftNight(start, i), hour, minute));
}

test('local noon is the only break, including afternoon records and overnight averages', () => {
  const average = (a, b) => sleepClock(summarizeSleep([a, b]).average);
  assert.equal(average(night('2026-10-01', 17, 50), night('2026-10-02', 18, 10)), '18:00');
  const pair = summarizeSleep([night('2026-10-01', 23, 50), night('2026-10-02', 0, 10)]);
  assert.equal(sleepClock(pair.average), '00:00');
  assert.equal(sleepClock(pair.median), '00:00');
  assert.equal(pair.deviation, 10);
  assert.equal(pair.earliest.key, '2026-10-01');
  assert.equal(pair.latest.key, '2026-10-02');
  assert.equal(timeOnNight('2026-02-29', 1, 0), null);
  assert.equal(timeOnNight('2026-12-31', 0, 1).getFullYear(), 2027);
  assert.equal(timeOnNight('2026-12-31', 12, 0).getFullYear(), 2026);
});

test('bands have disjoint minute boundaries and weekday uses the night, not the next morning', () => {
  const times = [[22,59],[23,0],[23,59],[0,0],[0,59],[1,0],[1,59],[2,0],[11,59]];
  const sample = summarizeSleep(times.map(([h,m], i) => night(shiftNight('2026-10-01', i), h, m)));
  assert.deepEqual(sample.bands, [1,2,2,2,2]);
  assert.equal(sleepClock(sample.median), '00:59');
  const friday = summarizeSleep([night('2026-10-02', 0, 10), night('2026-10-03', 1, 20)]);
  assert.equal(sleepClock(friday.weekdayAverage), '00:10');
  assert.equal(sleepClock(friday.weekendAverage), '01:20');
});

test('empty periods, one night, incomplete and future nights are never fabricated', () => {
  assert.equal(summarizeSleep([]).average, null);
  assert.equal(sleepClock(null), '—');
  assert.equal(summarizeSleep([night('2024-01-31', 23)]).deviation, null);
  assert.deepEqual(missingNights([], '2024-02-01', '2024-03-31', null, '2024-03-02'), []);
  assert.deepEqual(missingNights([night('2024-02-28', 22)], '2024-02-01', '2024-03-31',
    '2024-02-28', '2024-03-02'), ['2024-02-29', '2024-03-01']);
  const report = sleepReport([], 2024, 2, '2024-03-01', '2024-01-01');
  assert.equal(report.points.length, 29);
  assert.equal(report.gaps.length, 29);
  assert.equal(nearestSleepPoint(report.points, 5), -1);
});

test('rolling windows end on the last completed night until tonight is recorded', () => {
  const records = group('2025-12-02', 30, 23);
  assert.equal(recentSleep(records, '2026-01-01', 30).count, 30);
  assert.equal(recentSleep(records, '2026-01-01', 7).count, 7);
  const fresh = recentSleep([...records, night('2026-01-01', 0, 10)], '2026-01-01', 7);
  assert.equal(fresh.count, 7);
  assert.equal(sleepClock(fresh.average), '23:10');
});

test('unfinished months compare only through the same day, and require seven observations on each side', () => {
  const records = [...group('2025-12-01', 7, 23, 50), ...group('2025-12-08', 24, 4), ...group('2026-01-01', 7, 0, 10)];
  const report = sleepReport(records, 2026, 1, '2026-01-08', '2025-12-01');
  assert.equal(report.previousCount, 7);
  assert.equal(report.difference, 20);
  assert.equal(report.gaps.length, 0);
  assert.equal(sleepReport(records.slice(1), 2026, 1, '2026-01-08', null).difference, null);
  assert.equal(sleepReport(records, 2026, 1, '2026-02-01', null).previousCount, 31);
  assert.equal(sleepReport(records, 2026, 1, '2026-01-06', null).current.count, 6);
});

test('year comparison clamps Feb 29, weights all nights and excludes sparse months from ranking', () => {
  const rows = [...group('2023-02-01', 28, 23), night('2023-03-01', 4),
    ...group('2024-01-01', 7, 23), ...group('2024-02-01', 14, 0), night('2024-03-01', 4)];
  const year = sleepReport(rows, 2024, null, '2024-03-01', '2023-02-01');
  assert.equal(year.previousCount, 29);
  const feb = sleepReport(rows, 2024, null, '2024-02-29', '2023-02-01');
  assert.equal(feb.previousCount, 28);
  assert.equal(feb.difference, 40);
  assert.equal(feb.points.length, 12);
  assert.equal(feb.points[2].value, null);
  assert.equal(year.earliestMonth.month, 1);
  assert.equal(year.latestMonth.month, 2);
  assert.equal(sleepReport(rows.slice(30), 2024, null, '2024-03-01', null).earliestMonth, undefined);
});

test('chart scale fits extreme points, displays gaps and snaps only to recorded dates', () => {
  const { points } = sleepReport([night('2025-12-01', 12), night('2025-12-06', 11, 59)], 2025, 12, '2026-01-01', null);
  assert.equal(points[1].value, null);
  assert.equal(nearestSleepPoint(points, 4.1), 5);
  assert.equal(nearestSleepPoint(points, 0), 0);
  assert.deepEqual(sleepScale(points), { start: 0, span: 1440 });
  assert.equal(sleepScale([points[0]]).span, 120);
});

test('backfill after midnight closes the selected year-end gap without replacing another night', async t => {
  const db = createTestDatabase();
  t.after(() => db.close());
  await migrateDatabase(db);
  for (const key of ['2025-12-30','2026-01-01']) await createSleepRecord(db, night(key, 23).occurredAt);
  const gaps = async () => missingNights(await listSleepRecords(db), '2025-12-30', '2026-01-01', '2025-12-30', '2026-01-02');
  assert.deepEqual(await gaps(), ['2025-12-31']);
  await createSleepRecord(db, night('2025-12-31', 0, 29).occurredAt);
  await assert.rejects(createSleepRecord(db, night('2025-12-31', 22).occurredAt), /UNIQUE/);
  assert.deepEqual(await gaps(), []);
  const records = await listSleepRecords(db);
  assert.equal(records.length, 3);
  assert.equal(records[1].occurredAt, night('2025-12-31', 0, 29).occurredAt);
});
