import assert from 'node:assert/strict';
import test from 'node:test';

import { migrateDatabase } from '../src/database/migrate.ts';
import {
  getAnnualHighlights,
  getAnnualReviewMoments,
  getStatisticsOverview,
  getStatisticsRange,
  getStatisticsYearOptions,
  getStatisticsYearHeatmap,
} from '../src/database/statistics-repository.ts';
import { countJournalCharacters } from '../src/utils/text.ts';
import { createTestDatabase } from './sqlite-test-adapter.mjs';

function localIso(year, month, day, hour = 12) {
  return new Date(year, month - 1, day, hour).toISOString();
}

async function setup() {
  const db = createTestDatabase();
  await migrateDatabase(db);
  return db;
}

async function insertEntry(db, {
  id,
  occurredAt,
  mood = null,
  location = null,
  deletedAt = null,
  content = `正文-${id}`,
  createdAt = occurredAt,
}) {
  await db.runAsync(
    `INSERT INTO entries (
      id, content, occurred_at, created_at, updated_at, deleted_at, mood, location_name
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    id, content, occurredAt, createdAt, createdAt, deletedAt, mood, location,
  );
}

test('period ranges use local natural week, month and year boundaries', () => {
  const anchor = new Date(2026, 6, 15, 16, 30);
  const week = getStatisticsRange('week', anchor);
  const previousMonth = getStatisticsRange('month', anchor, -1);
  const year = getStatisticsRange('year', anchor);

  assert.equal(new Date(week.start).getDay(), 1);
  assert.equal(new Date(week.start).getDate(), 13);
  assert.equal(new Date(week.end).getDate(), 20);
  assert.equal(new Date(previousMonth.start).getMonth(), 5);
  assert.equal(new Date(previousMonth.end).getMonth(), 6);
  assert.equal(new Date(year.start).getMonth(), 0);
  assert.equal(new Date(year.end).getFullYear(), 2027);
});

test('week and month compare the same local days and keep the full chart axis', async t => {
  const db = await setup();
  t.after(() => db.close());
  for (let day = 1; day <= 35; day++) {
    await insertEntry(db, { id: 'day-' + day, occurredAt: localIso(2026, 5, day) });
  }
  const asOf = new Date(2026, 5, 3, 9);
  for (const period of ['week', 'month']) {
    const { current, previous, comparison } = await getStatisticsOverview(db, {
      period, anchor: new Date(2026, 5, 1), asOf,
    });
    assert.equal(current.totals.entries, 3);
    assert.equal(previous.totals.entries, 3);
    assert.equal(comparison.entries.difference, 0);
    assert.equal(current.range.end, localIso(2026, 6, 4, 0));
    assert.equal(previous.range.end, localIso(2026, 5, period === 'week' ? 28 : 4, 0));
    assert.equal(current.trend.length, period === 'week' ? 7 : 30);
    assert.equal(current.trend[3].entries, 0);
  }
  const historical = await getStatisticsOverview(db, { period: 'month', anchor: new Date(2026, 4, 1), asOf });
  assert.equal(historical.current.totals.entries, 31);
  assert.equal(historical.previous.range.end, localIso(2026, 5, 1, 0));
});

test('current comparisons clamp to February and follow Monday across the new year', async t => {
  const db = await setup();
  t.after(() => db.close());
  for (const year of [2024, 2025]) {
    const march = await getStatisticsOverview(db, { period: 'month', asOf: new Date(year, 2, 30) });
    assert.equal(march.previous.range.end, localIso(year, 3, 1, 0));
    assert.equal(march.current.range.end, localIso(year, 3, 31, 0));
  }
  const week = await getStatisticsOverview(db, { period: 'week', anchor: new Date(2025, 11, 29), asOf: new Date(2026, 0, 1) });
  assert.equal(week.current.range.end, localIso(2026, 1, 2, 0));
  assert.equal(week.previous.range.end, localIso(2025, 12, 26, 0));
  const sunday = await getStatisticsOverview(db, { period: 'week', asOf: new Date(2026, 2, 8, 12) });
  assert.equal(sunday.current.range.end, localIso(2026, 3, 9, 0));
  assert.equal(sunday.previous.range.end, localIso(2026, 3, 2, 0));
});

test('monthly overview aggregates totals, rankings, trend and previous comparison', async (t) => {
  const db = await setup();
  t.after(() => db.close());

  await insertEntry(db, {
    id: 'current-1',
    occurredAt: localIso(2026, 7, 3),
    createdAt: localIso(2026, 7, 3, 23),
    content: '今天走了很远',
    mood: '开心',
    location: '北京',
  });
  await insertEntry(db, {
    id: 'current-2',
    occurredAt: localIso(2026, 7, 4),
    createdAt: localIso(2026, 7, 4, 9),
    content: '短句',
    mood: '开心',
    location: '上海',
  });
  await insertEntry(db, {
    id: 'previous-1',
    occurredAt: localIso(2026, 6, 10),
    mood: '平静',
    location: '北京',
  });
  await insertEntry(db, {
    id: 'deleted',
    occurredAt: localIso(2026, 7, 5),
    mood: '难过',
    location: '广州',
    deletedAt: localIso(2026, 7, 6),
  });

  await db.runAsync(
    'INSERT INTO entry_images (id, entry_id, uri, created_at) VALUES (?, ?, ?, ?)',
    'media-1', 'current-1', 'file:///1.jpg', localIso(2026, 7, 3),
  );
  await db.runAsync(
    'INSERT INTO follow_ups (id, entry_id, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    'follow-1', 'current-1', '后续', localIso(2026, 7, 8), localIso(2026, 7, 8),
  );
  await db.runAsync(
    'INSERT INTO follow_up_images (id, follow_up_id, uri, created_at) VALUES (?, ?, ?, ?)',
    'follow-media-1', 'follow-1', 'file:///2.jpg', localIso(2026, 7, 8),
  );
  await db.runAsync(
    'INSERT INTO entry_tags (entry_id, label, sort_order) VALUES (?, ?, ?), (?, ?, ?), (?, ?, ?)',
    'current-1', '散步', 0,
    'current-2', '散步', 0,
    'current-2', '朋友', 1,
  );

  const result = await getStatisticsOverview(db, {
    period: 'month',
    anchor: new Date(2026, 6, 15),
  });

  assert.deepEqual(result.current.totals, {
    entries: 2,
    media: 2,
    followUps: 1,
    tags: 3,
    locations: 2,
    moods: 2,
  });
  assert.deepEqual(result.current.unique, { tags: 2, locations: 2, moods: 1 });
  assert.deepEqual(result.current.rankings.tags[0], { label: '散步', count: 2 });
  assert.deepEqual(result.current.rankings.moods[0], { label: '开心', count: 2 });
  assert.equal(result.current.highlights.totalCharacters, 8);
  assert.equal(result.current.highlights.latestWritingTime, '23:00');
  assert.deepEqual(result.current.highlights.busiestDay, {
    key: '2026-07-03',
    count: 1,
  });
  assert.deepEqual(result.current.highlights.longestEntry, {
    occurredAt: localIso(2026, 7, 3),
    characters: 6,
  });
  assert.equal(result.current.trend.length, 31);
  assert.equal(result.current.trend.find((item) => item.key.endsWith('-03')).entries, 1);
  assert.equal(result.current.trend.find((item) => item.key.endsWith('-08')).media, 1);
  assert.equal(result.previous.totals.entries, 1);
  assert.deepEqual(result.comparison.entries, {
    current: 2,
    previous: 1,
    difference: 1,
    percentChange: 100,
  });
});

test('comparison reports null percentage when previous period is zero', async (t) => {
  const db = await setup();
  t.after(() => db.close());
  await insertEntry(db, {
    id: 'only-current',
    occurredAt: localIso(2026, 7, 14),
  });
  const result = await getStatisticsOverview(db, {
    period: 'week',
    anchor: new Date(2026, 6, 15),
  });
  assert.equal(result.current.trend.length, 7);
  assert.equal(result.comparison.entries.percentChange, null);
  assert.equal(result.comparison.media.percentChange, 0);
});

test('year overview groups records into natural-month trend buckets', async (t) => {
  const db = await setup();
  t.after(() => db.close());
  await insertEntry(db, {
    id: 'january-entry',
    occurredAt: localIso(2026, 1, 12),
  });
  await insertEntry(db, {
    id: 'july-entry',
    occurredAt: localIso(2026, 7, 24),
  });

  const result = await getStatisticsOverview(db, {
    period: 'year',
    anchor: new Date(2026, 6, 28),
  });

  assert.equal(result.current.totals.entries, 2);
  assert.equal(result.current.trend.length, 12);
  assert.equal(result.current.trend[0].entries, 1);
  assert.equal(result.current.trend[6].entries, 1);
  assert.equal(
    result.current.trend.reduce((total, item) => total + item.entries, 0),
    2,
  );
});

test('year heatmap returns every local day and excludes deleted records', async (t) => {
  const db = await setup();
  t.after(() => db.close());
  await insertEntry(db, {
    id: 'heatmap-entry',
    occurredAt: localIso(2026, 2, 3),
  });
  await insertEntry(db, {
    id: 'deleted-heatmap-entry',
    occurredAt: localIso(2026, 2, 3),
    deletedAt: localIso(2026, 2, 4),
  });

  const heatmap = await getStatisticsYearHeatmap(db, new Date(2026, 6, 28));

  assert.equal(heatmap.length, 365);
  assert.deepEqual(heatmap.find((item) => item.key === '2026-02-03'), {
    key: '2026-02-03',
    count: 1,
  });
});

test('annual review offers continuous years including empty years', async (t) => {
  const db = await setup();
  t.after(() => db.close());
  await insertEntry(db, { id: 'old-year', occurredAt: localIso(2024, 5, 1) });
  const options = await getStatisticsYearOptions(db);
  assert.equal(options[0].year, 2024);
  assert.equal(options[0].count, 1);
  assert.equal(options.at(-1).year, new Date().getFullYear());
  assert.equal(options.find((item) => item.year === 2025).count, 0);
});

test('annual review selects distinct representative moments', async (t) => {
  const db = await setup();
  t.after(() => db.close());
  await insertEntry(db, { id: 'first', occurredAt: localIso(2026, 1, 2), content: '新年开始' });
  await insertEntry(db, { id: 'media-rich', occurredAt: localIso(2026, 2, 2), content: '照片的一天' });
  await insertEntry(db, { id: 'longest', occurredAt: localIso(2026, 3, 2), content: '很长的一段记录内容' });
  await db.runAsync(
    'INSERT INTO entry_images (id, entry_id, uri, created_at) VALUES (?, ?, ?, ?), (?, ?, ?, ?)',
    'media-a', 'media-rich', 'file:///a.jpg', localIso(2026, 2, 2),
    'media-b', 'media-rich', 'file:///b.jpg', localIso(2026, 2, 2),
  );

  const moments = await getAnnualReviewMoments(db, new Date(2026, 6, 1));
  assert.deepEqual(moments.map((item) => [item.id, item.label]), [
    ['first', '年初一刻'], ['media-rich', '影像最多'], ['longest', '最长记录'],
  ]);
  assert.equal(new Set(moments.map((item) => item.id)).size, moments.length);
});

test('monthly picks prioritize favorites, then media, then length, and use one stable first thumbnail', async t => {
  const db = await setup();
  t.after(() => db.close());
  const anchor = new Date(2026, 6, 1);
  const insert = (id, month, content) => insertEntry(db, { id, occurredAt: localIso(2026, month, 1), content });
  await insert('photo', 1, '照片');
  await insert('favorite', 1, '短');
  await insert('media', 2, '');
  await insert('long', 2, '很长很长的二月');
  await insert('c', 3, '很长很长的三月');
  await insert('b', 3, '很长很长的三月');
  await insert('a', 3, '小');
  await insert('reply-photo', 4, '四月');
  await insert('reply-deleted', 4, '删除的后续');
  await db.execAsync(`
    UPDATE entries SET favorited_at = created_at WHERE id = 'favorite';
    INSERT INTO entry_images (id, entry_id, uri, created_at, sort_order) VALUES
      ('1','photo','file:///1','2026',0), ('2','media','file:///2','2026',2),
      ('4','media','file:///4','2026',1), ('3','media','file:///3','2026',1);
    UPDATE entry_images SET media_type = 'video', duration = 12, thumbnail_uri = 'file:///cover' WHERE id = '3';
    INSERT INTO follow_ups (id, entry_id, content, created_at, updated_at, deleted_at) VALUES
      ('f','reply-photo','','2026-04-02','2026-04-02',NULL),
      ('g','reply-deleted','','2026-04-02','2026-04-02','2026-04-03');
    INSERT INTO follow_up_images (id, follow_up_id, uri, created_at) VALUES
      ('f1','f','file:///5','2026'), ('g1','g','file:///6','2026');
  `);
  const { months, moments } = await getAnnualHighlights(db, anchor);
  assert.deepEqual(months.map(m => [m.key, m.id, m.favorite, m.media]), [
    ['2026-01', 'favorite', true, 0], ['2026-02', 'media', false, 3],
    ['2026-03', 'b', false, 0], ['2026-04', 'reply-photo', false, 1],
  ]);
  assert.deepEqual(months[1].thumbnail, {
    mediaType: 'video', uri: 'file:///3', duration: 12, pairedVideoUri: null, thumbnailUri: 'file:///cover',
  });
  assert.equal(months[3].thumbnail, null);
  assert.equal(moments.find(m => m.label === '影像最多').id, 'media');
  assert.deepEqual(await getAnnualReviewMoments(db, anchor), moments);
  assert.deepEqual(await getAnnualHighlights(db, new Date(2023, 0)), { months: [], moments: [] });
});

test('later follow-up photos cannot change a past annual review or reach a partial-year preview', async t => {
  const db = await setup();
  t.after(() => db.close());
  const anchor = new Date(2026, 0, 1);
  await insertEntry(db, { id: 'a', content: '今天', occurredAt: localIso(2026, 1, 1) });
  for (const year of [2026, 2027]) {
    const date = localIso(year, 2, 1);
    await db.runAsync('INSERT INTO follow_ups(id,entry_id,content,created_at,updated_at) VALUES (?,?,?,?,?)',
      'f' + year, 'a', '后续', date, date);
    await db.runAsync('INSERT INTO follow_up_images(id,follow_up_id,uri,created_at) VALUES (?,?,?,?)',
      'i' + year, 'f' + year, 'file:///1', date);
  }
  const partial = await getAnnualHighlights(db, anchor, anchor);
  assert.equal(partial.months[0].media, 0);
  assert.equal(partial.moments[0].media, 0);
  assert.equal((await getAnnualHighlights(db, anchor)).moments[0].media, 1);
});

test('hidden and deleted entries cannot surface as monthly or representative moments', async t => {
  const db = await setup();
  t.after(() => db.close());
  const anchor = new Date(2026, 0, 1);
  await insertEntry(db, { id: 'hidden', content: '隐藏的最长日记', occurredAt: localIso(2026, 1, 1) });
  await insertEntry(db, { id: 'trash', occurredAt: localIso(2026, 1, 2), deletedAt: localIso(2026, 1, 5) });
  await insertEntry(db, { id: 'visible', content: '可见', occurredAt: localIso(2026, 2, 2) });
  await db.execAsync(`
    INSERT INTO memory_suppressed_entries VALUES ('hidden', '2026');
    UPDATE entries SET favorited_at = created_at WHERE id <> 'visible';
    INSERT INTO entry_images (id, entry_id, uri, created_at) VALUES ('1','hidden','file:///hidden','2026');
  `);
  const { months, moments } = await getAnnualHighlights(db, anchor);
  assert.deepEqual(moments.map(m => [m.id, m.label]), [['visible', '年初一刻']]);
  assert.deepEqual(months.map(m => m.id), ['visible']);
  const { current } = await getStatisticsOverview(db, { period: 'year', anchor });
  assert.equal(current.totals.entries, 2);
  assert.equal(current.totals.media, 1);
  assert.equal(current.highlights.totalCharacters, 9);
});

test('statistics agree with detail character counts and do not promote whitespace-only text', async t => {
  const db = await setup();
  t.after(() => db.close());
  const anchor = new Date(2026, 0, 1);
  const whitespace = ' \r\n\t\v\f\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';
  await insertEntry(db, { id: 'blank', content: whitespace.repeat(4), occurredAt: localIso(2026, 1, 1) });
  await insertEntry(db, { id: 'empty', content: '', occurredAt: localIso(2026, 1, 2) });
  const { current } = await getStatisticsOverview(db, { period: 'year', anchor });
  assert.equal(current.highlights.totalCharacters, 0);
  assert.equal(current.highlights.longestEntry, null);
  assert.ok((await getAnnualReviewMoments(db, anchor)).every(m => m.label !== '最长记录'));
  const content = '青山' + whitespace + '🌳🙂';
  const plain = '🍃 放 假\n';
  await insertEntry(db, { id: 'unicode', content, occurredAt: localIso(2026, 1, 3) });
  await insertEntry(db, { id: 'plain', content: plain, occurredAt: localIso(2026, 1, 4) });
  const { highlights } = (await getStatisticsOverview(db, { period: 'year', anchor })).current;
  assert.equal(highlights.totalCharacters, countJournalCharacters(content + plain));
  assert.equal(highlights.longestEntry.characters, countJournalCharacters(content));
  const { months, moments } = await getAnnualHighlights(db, anchor);
  assert.equal(months[0].id, 'unicode');
  assert.equal(moments.find(m => m.label === '最长记录').characters, countJournalCharacters(content));
});

test('year-to-date compares through the same local day, including Feb 29, while keeping full chart axes', async t => {
  const db = await setup();
  t.after(() => db.close());
  const anchor = new Date(2024, 0, 1);
  const asOf = new Date(2024, 1, 29, 9);
  for (const [id, date] of [
    ['prev', localIso(2023, 2, 28, 23)], ['later-prev', localIso(2023, 3, 1, 0)],
    ['leap', localIso(2024, 2, 29, 23)], ['future', localIso(2024, 3, 1, 0)],
    ['next', localIso(2025, 1, 1)],
  ]) await insertEntry(db, { id, occurredAt: date });
  const { current, previous, comparison } = await getStatisticsOverview(db, { period: 'year', anchor, asOf });
  assert.equal(current.range.end, localIso(2024, 3, 1, 0));
  assert.equal(previous.range.end, localIso(2023, 3, 1, 0));
  assert.deepEqual(comparison.entries, { current: 1, previous: 1, difference: 0, percentChange: 0 });
  assert.equal(current.trend.length, 12);
  assert.equal(current.trend[1].entries, 1);
  assert.equal(current.trend[2].entries, 0);
  const map = await getStatisticsYearHeatmap(db, anchor, asOf);
  assert.equal(map.length, 366);
  assert.deepEqual(current.daily, map);
  assert.deepEqual(map.filter(d => d.count), [{ key: '2024-02-29', count: 1 }]);
  assert.deepEqual((await getAnnualHighlights(db, anchor, asOf)).months.map(m => m.id), ['leap']);
  assert.deepEqual(await getStatisticsYearOptions(db, asOf), [{ year: 2023, count: 2 }, { year: 2024, count: 1 }]);
  assert.equal((await getStatisticsOverview(db, { period: 'year', anchor })).current.totals.entries, 2);
  const old = await getStatisticsOverview(db, { period: 'year', anchor: new Date(2023, 3), asOf });
  assert.equal(old.current.totals.entries, 2);
});

test('offset imports belong to the same local period for totals, rankings, calendar, moments and follow-ups', async t => {
  const db = await setup();
  t.after(() => db.close());
  const anchor = new Date(2026, 0, 1);
  function withOffset(stamp, hours) {
    const shifted = new Date(Date.parse(stamp) + hours * 3600000).toISOString().slice(0, -1);
    return shifted + (hours > 0 ? '+' : '-') + Math.abs(hours) + ':00';
  }
  const start = localIso(2026, 1, 1, 0);
  const stamps = [
    ['start', withOffset(start, -12)],
    ['earliest-other', withOffset(localIso(2026, 1, 1, 1), -12)],
    ['before', withOffset(localIso(2025, 12, 31, 23), 14)],
    ['month-end', withOffset(localIso(2026, 1, 31, 23), 14)],
    ['february', withOffset(localIso(2026, 2, 1, 0), -12)],
    ['end', withOffset(localIso(2026, 12, 31, 23), 14)],
    ['next-year', withOffset(localIso(2027, 1, 1, 0), -12)],
  ];
  for (const [id, date] of stamps) {
    await insertEntry(db, { id, occurredAt: date, mood: '晴', location: '家' });
    await db.runAsync('INSERT INTO entry_tags (entry_id, label) VALUES (?, ?)', id, '日常');
    await db.runAsync('INSERT INTO follow_ups(id,entry_id,content,created_at,updated_at) VALUES (?,?,?,?,?)', id, 'start', '后续', date, date);
    await db.runAsync('INSERT INTO entry_images(id,entry_id,uri,created_at) VALUES (?,?,?,?)', id, id, 'file:///1', date);
    await db.runAsync('INSERT INTO follow_up_images(id,follow_up_id,uri,created_at) VALUES (?,?,?,?)', id, id, 'file:///2', date);
  }
  for (const [period, n] of [['month', 3], ['year', 5]]) {
    const { current } = await getStatisticsOverview(db, { period, anchor });
    assert.deepEqual(current.totals, { entries: n, tags: n, moods: n, locations: n, followUps: n, media: n * 2 });
    for (const ranking of Object.values(current.rankings)) assert.equal(ranking[0].count, n);
    for (const key of ['entries', 'media', 'followUps']) {
      assert.equal(current.trend.reduce((total, day) => total + day[key], 0), current.totals[key]);
    }
  }
  const { months, moments } = await getAnnualHighlights(db, anchor);
  assert.deepEqual(months.map(m => m.key), ['2026-01', '2026-02', '2026-12']);
  assert.equal(moments[0].id, 'start');
  assert.equal((await getStatisticsYearHeatmap(db, anchor)).reduce((total, day) => total + day.count, 0), 5);
});

test('a large year only transfers bounded previews of the selected entries', async t => {
  const db = await setup();
  t.after(() => db.close());
  await db.runAsync(`
    WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n < 1200)
    INSERT INTO entries(id,content,occurred_at,created_at,updated_at)
    SELECT printf('%04d',n), ?, printf('2026-%02d-15T12:00:00Z', n%12+1), '2026-01-01', '2026-01-01'
    FROM seq
  `, '🍃'.repeat(500));
  const results = [];
  const query = db.getAllAsync;
  db.getAllAsync = async (...args) => {
    const rows = await query(...args);
    results.push(...rows);
    return rows;
  };
  const { months, moments } = await getAnnualHighlights(db, new Date(2026, 6));
  assert.equal(months.length, 12);
  assert.equal(moments[0].characters, 500);
  assert.ok(results.length <= 15);
  assert.ok(results.every(row => row.content === '🍃'.repeat(160)));
});
