import assert from 'node:assert/strict';
import test from 'node:test';

import { migrateDatabase } from '../src/database/migrate.ts';
import { getPeriodDays } from '../src/database/period-days.ts';
import { createSleepRecord } from '../src/database/sleep-repository.ts';
import { getStatisticsOverview } from '../src/database/statistics-repository.ts';
import { comparisonLabels, reviewDays } from '../src/utils/summary-period.ts';
import { createTestDatabase } from './sqlite-test-adapter.mjs';

async function setup(t) {
  const db = createTestDatabase();
  t.after(() => db.close());
  await migrateDatabase(db);
  return db;
}

// Input timestamps have no zone suffix so the fixtures describe the user's local day.
function stamp(local) {
  return new Date(local).toISOString();
}

async function entry(db, id, local) {
  const at = stamp(local);
  await db.runAsync(
    'INSERT INTO entries(id, content, occurred_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    id, id, at, at, at,
  );
}

async function reply(db, parent, id, local) {
  const at = stamp(local);
  await db.runAsync(
    'INSERT INTO follow_ups(id, entry_id, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    id, parent, id, at, at,
  );
}

async function read(db, period, date, through) {
  const anchor = new Date(date + 'T12:00:00');
  const asOf = new Date(through);
  const overview = await getStatisticsOverview(db, { period, anchor, asOf });
  const days = await getPeriodDays(db, period, anchor, asOf);
  return { ...overview, ...days, labels: comparisonLabels(overview) };
}

test('a week spanning New Year selects the latest active day on either side of January 1', async t => {
  const db = await setup(t);
  await entry(db, 'previous', '2024-12-25T23:59:59.999');
  await entry(db, 'past-cutoff', '2024-12-26T00:00:00');
  await entry(db, 'monday', '2024-12-30T00:00:00');
  await reply(db, 'previous', 'tuesday', '2024-12-31T23:58:00');
  await entry(db, 'thursday', '2025-01-02T00:00:00');

  const { current, moments, labels, comparison } = await read(db, 'week', '2024-12-30', '2025-01-01T09:00:00');
  assert.deepEqual(labels, { title: '与上周同期相比', current: '本周', previous: '上周' });
  assert.deepEqual(comparison.entries, { current: 1, previous: 1, difference: 0, percentChange: 0 });
  assert.deepEqual(moments.map(item => item.key), ['2024-12-30', '2024-12-31']);
  const { last, active } = reviewDays(current, null);
  assert.equal(last, '2025-01-01');
  assert.deepEqual(active, { key: '2024-12-31', entries: 0, followUps: 1, media: 0 });
  assert.equal(reviewDays(current, '2024-12-30').active.key, '2024-12-30');
  assert.equal(reviewDays(current, last).active.entries, 0);
  assert.equal(reviewDays(current, last).active.key, last);
  for (const invalid of ['2024-12-29', '2025-01-02', '2025-01-05']) {
    assert.deepEqual(reviewDays(current, invalid).active, active);
  }
  const completed = await read(db, 'week', '2025-01-01', '2025-01-06T00:00:00');
  assert.equal(completed.labels.title, '与上周相比');
  assert.equal(reviewDays(completed.current, null).active.key, '2025-01-02');
});

test('leap month compares through January 29 until March, then includes the whole preceding month', async t => {
  const db = await setup(t);
  await entry(db, 'outside', '2024-01-30T00:00:00');
  await entry(db, 'leap', '2024-02-29T23:59:59.999');
  const february = through => read(db, 'month', '2024-02-01', through);
  const before = await february('2024-02-28T22:00:00');
  assert.deepEqual(before.moments, []);
  assert.equal(reviewDays(before.current, '2024-02-29').active.key, '2024-02-28');
  const leap = await february('2024-02-29T00:00:00');
  assert.deepEqual(leap.labels, { title: '与上月同期相比', current: '本月', previous: '上月' });
  assert.equal(leap.comparison.entries.previous, 0);
  assert.equal(reviewDays(leap.current, null).active.key, leap.moments[0].key);
  assert.equal(leap.moments[0].key, '2024-02-29');
  const completed = await february('2024-03-01T00:00:00');
  assert.equal(completed.labels.title, '与上月相比');
  assert.equal(completed.comparison.entries.previous, 1);
  assert.deepEqual(completed.moments, leap.moments);
});

test('an empty week defaults to the last available day and remains selectable without moments or sleep', async t => {
  const db = await setup(t);
  const { current, moments, sleep, bedtimes } = await read(db, 'week', '2025-04-01', '2025-04-02T00:00:00');
  assert.deepEqual(moments, []);
  assert.equal(sleep, null);
  assert.equal(bedtimes.size, 0);
  const { active, last } = reviewDays(current, null);
  assert.equal(last, '2025-04-02');
  assert.deepEqual(active, { key: last, entries: 0, followUps: 0, media: 0 });
  assert.equal(reviewDays(current, '2025-03-31').active.key, '2025-03-31');
  assert.equal(reviewDays(current, '2025-04-03').active.key, last);
});

test('a reply-only period selects the latest reply day and counts its own media through the cutoff', async t => {
  const db = await setup(t);
  await entry(db, 'old', '2023-08-02T12:00:00');
  await reply(db, 'old', 'earlier', '2025-04-01T18:00:00');
  await reply(db, 'old', 'today', '2025-04-02T23:59:59.999');
  await reply(db, 'old', 'future', '2025-04-03T00:00:00');
  await db.runAsync(
    'INSERT INTO follow_up_images(id, follow_up_id, uri, created_at) VALUES (?, ?, ?, ?)',
    'image', 'today', 'file:///image.jpg', stamp('2025-04-02T23:59:59.999'),
  );
  for (const period of ['week', 'month']) {
    const { current, moments } = await read(db, period, '2025-04-01', '2025-04-02T08:00:00');
    assert.equal(current.totals.entries, 0);
    assert.equal(current.totals.followUps, 2);
    assert.deepEqual(moments.map(item => item.key), ['2025-04-01', '2025-04-02']);
    assert.deepEqual(reviewDays(current, null).active, { key: '2025-04-02', entries: 0, followUps: 1, media: 1 });
  }
});

test('a cross-month week places after-midnight sleep on the correct night and averages across midnight', async t => {
  const db = await setup(t);
  const before = stamp('2024-02-26T00:30:00'); // Sunday night in the preceding week.
  const late = stamp('2024-02-28T23:50:00');
  const early = stamp('2024-03-01T00:10:00');
  const next = stamp('2024-03-04T00:20:00'); // Sunday night in the selected week.
  for (const at of [before, late, early, next]) await createSleepRecord(db, at);

  const week = through => getPeriodDays(db, 'week', new Date(2024, 1, 26), new Date(through));
  const partial = await week('2024-03-01T10:00:00');
  assert.deepEqual(partial.sleep, { count: 2, average: '00:00' });
  assert.deepEqual([...partial.bedtimes], [['2024-02-29', early], ['2024-02-28', late]]);
  const completed = await week('2024-03-04T09:00:00');
  assert.deepEqual(completed.sleep, { count: 3, average: '00:07' });
  assert.equal(completed.bedtimes.get('2024-03-03'), next);
  const february = await getPeriodDays(db, 'month', new Date(2024, 1, 1), new Date(2024, 2, 4));
  assert.equal(february.bedtimes.get('2024-02-29'), early);
  assert.equal(february.bedtimes.get('2024-02-25'), before);
  assert.equal(february.bedtimes.has('2024-03-03'), false);
});

test('the diary day rolls over at local midnight but the last eligible sleep night changes at noon', async t => {
  const db = await setup(t);
  await entry(db, 'day', '2025-01-01T00:01:00');
  await createSleepRecord(db, stamp('2025-01-01T00:12:00'));
  await createSleepRecord(db, stamp('2025-01-01T23:48:00'));
  const morning = await read(db, 'week', '2024-12-30', '2025-01-01T11:59:59.999');
  assert.equal(reviewDays(morning.current, null).active.key, '2025-01-01');
  assert.deepEqual(morning.sleep, { count: 1, average: '00:12' });
  assert.deepEqual([...morning.bedtimes.keys()], ['2024-12-31']);
  const noon = await read(db, 'week', '2024-12-30', '2025-01-01T12:00:00');
  assert.deepEqual(noon.sleep, { count: 2, average: '00:00' });
  assert.deepEqual([...noon.bedtimes.keys()], ['2025-01-01', '2024-12-31']);
  assert.deepEqual(noon.moments, morning.moments);
});
