import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

import { migrateDatabase } from '../src/database/migrate.ts';
import {
  getAnnualReviewMoments, getStatisticsOverview, getStatisticsRange, getStatisticsYearHeatmap,
} from '../src/database/statistics-repository.ts';
import { annualActivity, formatAnnualReview } from '../src/utils/annual-review.ts';
import { createTestDatabase } from './sqlite-test-adapter.mjs';

const day = (key, count = 1) => ({ key, count });
const anchor = new Date(2024, 0, 1);

test('annual activity counts distinct dates, spans leap days and breaks ties at the earliest streak', () => {
  const heatmap = [
    day('2024-03-01'), day('2024-02-29', 7), day('2024-03-02', 0), day('2024-02-28'),
    day('2024-02-29'), day('2024-02-30'), day('2024-03-09'), day('2024-03-10'), day('2024-03-11'),
  ];
  assert.deepEqual(annualActivity(heatmap), {
    activeDays: 6, longestStreak: 3, streakStart: '2024-02-28', streakEnd: '2024-03-01',
    firstDay: '2024-02-28', lastDay: '2024-03-11',
  });
  assert.equal(annualActivity(heatmap.slice(-3)).longestStreak, 3);
  assert.deepEqual(annualActivity([day('2024-01-01', 0)]), {
    activeDays: 0, longestStreak: 0, streakStart: null, streakEnd: null, firstDay: null, lastDay: null,
  });
});

test('Markdown from SQLite includes annual totals and dates without revealing private fields', async (t) => {
  const db = createTestDatabase();
  t.after(() => db.close());
  await migrateDatabase(db);
  for (const date of [new Date(2024, 0, 1, 0, 1), new Date(2024, 0, 2, 22, 17)]) {
    const iso = date.toISOString();
    await db.runAsync(
      'INSERT INTO entries (id, content, occurred_at, created_at, updated_at, mood, location_name) VALUES (?, ?, ?, ?, ?, ?, ?)',
      'private-id-' + iso, '私密正文', iso, iso, iso, '私密心情', '私密地点',
    );
  }
  await db.execAsync(`
    INSERT INTO entry_tags (entry_id, label, sort_order) SELECT id, '私密标签', 0 FROM entries;
    INSERT INTO entry_images (id, entry_id, uri, created_at)
      SELECT 'private-image', id, 'file:///私密.jpg', created_at FROM entries ORDER BY occurred_at DESC LIMIT 1;
  `);
  const { current } = await getStatisticsOverview(db, { period: 'year', anchor });
  const heatmap = await getStatisticsYearHeatmap(db, anchor);
  const moments = await getAnnualReviewMoments(db, anchor);
  const text = formatAnnualReview(current, heatmap, moments);
  assert.match(text, /^# 拾时 · 2024 年度回顾/);
  assert.match(text, /2 条记录，正文共 8 字/);
  assert.match(text, /1 个标签，1 个地点，1 种心情/);
  assert.match(text, /最长连续记录 2 天（1 月 1 日 至 1 月 2 日）/);
  assert.ok(text.includes('| 1 月 | 2 | 2 | 0 | 1 |'));
  assert.ok(text.includes('| 12 月 | 0 | 0 | 0 | 0 |'));
  assert.match(text, /年初一刻 · 1 月 1 日/);
  assert.match(text, /影像最多 · 1 月 2 日，4 字，1 个媒体文件/);
  assert.doesNotMatch(text, /私密|private|file:|22:17|00:01/);
});

function emptySnapshot() {
  return {
    period: 'year', range: getStatisticsRange('year', anchor), trend: [],
    totals: { entries: 0, media: 0, followUps: 0 }, unique: { tags: 0, locations: 0, moods: 0 },
    highlights: { totalCharacters: 0, busiestDay: null },
  };
}

test('partial years end at local midnight exclusive, with no future month rows or arbitrary labels', () => {
  const snapshot = emptySnapshot();
  const empty = formatAnnualReview(snapshot, []);
  assert.doesNotMatch(empty, /连续记录|代表时刻|NaN|null/);
  assert.throws(() => formatAnnualReview({ ...snapshot, period: 'month' }, []), /年度回顾/);
  snapshot.range.end = new Date(2024, 2, 1).toISOString();
  snapshot.trend.push({ key: '2024-03', entries: 555, followUps: 1, media: 2 });
  const text = formatAnnualReview(snapshot, [day('2024-03-01'), day('2024-02-29')], [
    { occurredAt: new Date(2024, 1, 29, 23, 59).toISOString(), label: '私密内容', characters: 22, media: 1 },
    { occurredAt: snapshot.range.end, label: '最长记录', characters: 555, media: 2 },
  ]);
  assert.match(text, /2 月 29 日，22 字，1 个媒体文件/);
  assert.match(text, /最长连续记录 1 天（2 月 29 日）/);
  assert.doesNotMatch(text, /私密|3 月|最长记录|555/);
});

test('sharing requires an explicit call and uses the existing Markdown exporter', async () => {
  const calls = [];
  const modules = {
    './annual-review': { formatAnnualReview },
    './readable-export': { shareReadableExport: (...args) => calls.push(args) },
  };
  const source = readFileSync(new URL('../src/utils/annual-review-export.ts', import.meta.url), 'utf8');
  const api = {};
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports: api, require: (id) => modules[id] });
  const snapshot = emptySnapshot();
  const markdown = formatAnnualReview(snapshot, []);
  assert.deepEqual(calls, []);
  await api.shareAnnualReview(snapshot, []);
  assert.deepEqual(calls, [[markdown, '拾时年度回顾-2024.md', 'text/markdown']]);
});
