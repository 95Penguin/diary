import assert from 'node:assert/strict';
import test from 'node:test';

import { createEntry, listEntryPage } from '../src/database/journal-repository.ts';
import { migrateDatabase } from '../src/database/migrate.ts';
import { encodeEntryDateRange, formatEntryDateRange, parseEntryDateRange, parseLocalDateKey } from '../src/utils/entry-time-range.ts';
import { dateKey, formatFullDate, formatListDateTime, formatShortDateTime, groupLabel, occurrenceTimeForDate } from '../src/utils/date.ts';
import { createTestDatabase } from './sqlite-test-adapter.mjs';

test('custom entry ranges reject invalid dates and reversed boundaries', () => {
  assert.equal(parseLocalDateKey('2026-02-29'), null);
  assert.equal(parseLocalDateKey('2026-2-01'), null);
  assert.equal(parseEntryDateRange('range:2026-09-25:2026-09-24'), null);
  assert.equal(parseEntryDateRange('range:2026-09-24:2026-09-25:extra'), null);
  assert.deepEqual(parseEntryDateRange('range:2026-09-24:2026-09-25'), { start: '2026-09-24', end: '2026-09-25' });
  assert.equal(formatEntryDateRange('range:2026-09-24:2026-09-25'), '2026.09.24 — 2026.09.25');
});

test('custom entry ranges include both local boundary days', async (t) => {
  const db = createTestDatabase();
  await migrateDatabase(db);
  t.after(() => db.close());
  const localIso = (year, month, day, hour) => new Date(year, month - 1, day, hour).toISOString();
  await createEntry(db, { content: '范围之前', occurredAt: localIso(2026, 9, 23, 23) });
  await createEntry(db, { content: '开始当天', occurredAt: localIso(2026, 9, 24, 0) });
  await createEntry(db, { content: '结束当天', occurredAt: localIso(2026, 9, 25, 23) });
  await createEntry(db, { content: '范围之后', occurredAt: localIso(2026, 9, 26, 0) });

  const page = await listEntryPage(db, {
    filters: { time: encodeEntryDateRange('2026-09-24', '2026-09-25') },
    limit: 20,
  });

  assert.deepEqual(page.entries.map((entry) => entry.content).sort(), ['开始当天', '结束当天']);
});

test('calendar backfill and day labels handle midnight across years', () => {
  const now = new Date(2027, 0, 1, 0, 10);
  const prior = occurrenceTimeForDate('2026-12-31', now);
  assert.equal(dateKey(prior), '2026-12-31');
  assert.equal(groupLabel(prior, now), '昨天');
  assert.equal(groupLabel(now.toISOString(), now), '今天');
  assert.match(formatShortDateTime(new Date(2001, 5, 14, 12).toISOString()), /2001/);
});

test('list timestamps always show the local year and padded date and time, including today', () => {
  const today = new Date();
  today.setHours(9, 5, 0, 0);
  assert.equal(formatListDateTime(today.toISOString()), dateKey(today.toISOString()).replace(/-/g, '.') + ' 09:05');
  assert.equal(formatListDateTime(new Date(2024, 1, 29, 0, 3).toISOString()), '2024.02.29 00:03');
  assert.equal(formatListDateTime(new Date(2026, 7, 26, 20, 23).toISOString()), '2026.08.26 20:23');
  assert.equal(formatListDateTime(new Date(2027, 0, 1, 0, 0).toISOString()), '2027.01.01 00:00');
  assert.match(formatFullDate(new Date(2026, 7, 26, 20, 23).toISOString(), 'long'), /星期三/);
  assert.match(formatShortDateTime(today.toISOString()), /^今天 /);
});
