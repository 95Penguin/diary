import type { SQLiteDatabase } from 'expo-sqlite';

import {
  getStatisticsRange, journalCharacters, statisticsFilter, statisticsWindow,
  type StatisticsPeriod, type StatisticsRange,
} from './statistics-range.ts';

export { getStatisticsRange, type StatisticsPeriod, type StatisticsRange };
export {
  getAnnualHighlights, getAnnualReviewMoments,
  type AnnualHighlights, type AnnualMonthMoment, type AnnualReviewMoment,
} from './annual-highlights.ts';

export type StatisticsTotals = {
  entries: number;
  media: number;
  followUps: number;
  tags: number;
  locations: number;
  moods: number;
};

export type StatisticsUniqueTotals = {
  tags: number;
  locations: number;
  moods: number;
};

export type StatisticsRankingItem = {
  label: string;
  count: number;
};

export type StatisticsTrendItem = {
  key: string;
  entries: number;
  media: number;
  followUps: number;
};

export type StatisticsHeatmapDay = {
  key: string;
  count: number;
};

export type StatisticsYearOption = { year: number; count: number };
export type StatisticsHighlights = {
  totalCharacters: number;
  latestWritingTime: string | null;
  busiestDay: {
    key: string;
    count: number;
  } | null;
  longestEntry: {
    occurredAt: string;
    characters: number;
  } | null;
};

export type StatisticsSnapshot = {
  period: StatisticsPeriod;
  range: StatisticsRange;
  totals: StatisticsTotals;
  unique: StatisticsUniqueTotals;
  rankings: {
    tags: StatisticsRankingItem[];
    locations: StatisticsRankingItem[];
    moods: StatisticsRankingItem[];
  };
  timeSlots: number[];
  highlights: StatisticsHighlights;
  trend: StatisticsTrendItem[];
  daily?: StatisticsHeatmapDay[];
};

export type StatisticsMetricComparison = {
  current: number;
  previous: number;
  difference: number;
  percentChange: number | null;
};

export type StatisticsOverview = {
  current: StatisticsSnapshot;
  previous: StatisticsSnapshot;
  comparison: Record<keyof StatisticsTotals, StatisticsMetricComparison>;
};

type TotalRow = Pick<StatisticsTotals, 'tags' | 'locations' | 'moods'> & {
  uniqueTags: number;
  uniqueLocations: number;
  uniqueMoods: number;
};
type RankingRow = { label: string; count: number };
type TrendRow = { bucket: string; count: number };
type HighlightSummaryRow = {
  midnight: number; morning: number; afternoon: number; evening: number;
  longestAt: string | null;
  longestCharacters: number | null;
  totalCharacters: number;
  latestWritingTime: string | null;
};

const TOTAL_KEYS: (keyof StatisticsTotals)[] = [
  'entries',
  'media',
  'followUps',
  'tags',
  'locations',
  'moods',
];

function getTrendKeys(period: StatisticsPeriod, range: StatisticsRange) {
  const keys: string[] = [];
  const cursor = new Date(range.start);
  const end = new Date(range.end);
  while (cursor < end) {
    if (period === 'year') {
      keys.push(
        `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, '0')}`,
      );
      cursor.setMonth(cursor.getMonth() + 1);
    } else {
      keys.push(
        `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, '0')}-${String(cursor.getDate()).padStart(2, '0')}`,
      );
      cursor.setDate(cursor.getDate() + 1);
    }
  }
  return keys;
}

function mapRanking(rows: RankingRow[]): StatisticsRankingItem[] {
  return rows.map((row) => ({ label: row.label, count: Number(row.count) }));
}

function mapTrend(rows: TrendRow[]) {
  return new Map(rows.map((row) => [row.bucket, Number(row.count)]));
}

async function getSnapshot(
  db: SQLiteDatabase,
  period: StatisticsPeriod,
  range: StatisticsRange,
  rankingLimit: number,
): Promise<StatisticsSnapshot> {
  const { where, params } = statisticsFilter(range);
  const follow = statisticsFilter(range, true);

  const [
    totalRow,
    tagRows,
    locationRows,
    moodRows,
    highlightSummaryRow,
    entryDays,
    replyDays,
  ] = await Promise.all([
    db.getFirstAsync<TotalRow>(
      `WITH records AS MATERIALIZED (
         SELECT e.id, e.location_name, e.mood FROM entries e WHERE ${where}
       ), labels AS (
         SELECT t.label FROM records r JOIN entry_tags t ON t.entry_id = r.id
       )
       SELECT (SELECT COUNT(*) FROM labels) AS tags,
         COUNT(*) FILTER (WHERE TRIM(location_name) <> '') AS locations,
         COUNT(*) FILTER (WHERE TRIM(mood) <> '') AS moods,
         (SELECT COUNT(DISTINCT label) FROM labels) AS uniqueTags,
         COUNT(DISTINCT location_name) FILTER (WHERE TRIM(location_name) <> '') AS uniqueLocations,
         COUNT(DISTINCT mood) FILTER (WHERE TRIM(mood) <> '') AS uniqueMoods
       FROM records`,
      ...params,
    ),
    db.getAllAsync<RankingRow>(
      `SELECT t.label, COUNT(*) AS count
       FROM entry_tags t INNER JOIN entries e ON e.id = t.entry_id
       WHERE ${where}
       GROUP BY t.label ORDER BY count DESC, t.label COLLATE NOCASE LIMIT ?`,
      ...params, rankingLimit,
    ),
    db.getAllAsync<RankingRow>(
      `SELECT e.location_name AS label, COUNT(*) AS count
       FROM entries e
       WHERE ${where}
         AND e.location_name IS NOT NULL AND TRIM(e.location_name) != ''
       GROUP BY e.location_name ORDER BY count DESC, label COLLATE NOCASE LIMIT ?`,
      ...params, rankingLimit,
    ),
    db.getAllAsync<RankingRow>(
      `SELECT e.mood AS label, COUNT(*) AS count
       FROM entries e
       WHERE ${where}
         AND e.mood IS NOT NULL AND TRIM(e.mood) != ''
       GROUP BY e.mood ORDER BY count DESC, label COLLATE NOCASE LIMIT ?`,
      ...params, rankingLimit,
    ),
    db.getFirstAsync<HighlightSummaryRow>(
      `WITH counts AS MATERIALIZED (
         SELECT e.id, e.occurred_at, e.created_at, CAST(strftime('%H', e.occurred_at, 'localtime') AS INTEGER) AS hour, ${journalCharacters} AS characters
         FROM entries e WHERE ${where}
       ), longest AS (
         SELECT occurred_at, characters FROM counts WHERE characters > 0
         ORDER BY characters DESC, julianday(occurred_at), julianday(created_at), id LIMIT 1
       )
       SELECT COALESCE(SUM(characters), 0) AS totalCharacters,
         count(*) FILTER (WHERE hour < 6) AS midnight,
         count(*) FILTER (WHERE hour BETWEEN 6 AND 11) AS morning,
         count(*) FILTER (WHERE hour BETWEEN 12 AND 17) AS afternoon,
         count(*) FILTER (WHERE hour >= 18) AS evening,
         MAX(strftime('%H:%M', created_at, 'localtime')) AS latestWritingTime,
         (SELECT occurred_at FROM longest) AS longestAt,
         (SELECT characters FROM longest) AS longestCharacters
       FROM counts`,
      ...params,
    ),
    db.getAllAsync<TrendRow & { media: number }>(
      `SELECT date(e.occurred_at, 'localtime') AS bucket, COUNT(*) AS count,
         SUM((SELECT COUNT(*) FROM entry_images i WHERE i.entry_id = e.id)) AS media
       FROM entries e WHERE ${where} GROUP BY bucket ORDER BY bucket`,
      ...params,
    ),
    db.getAllAsync<TrendRow & { media: number }>(
      `SELECT date(f.created_at, 'localtime') AS bucket, COUNT(*) AS count,
         SUM((SELECT COUNT(*) FROM follow_up_images i WHERE i.follow_up_id = f.id)) AS media
       FROM follow_ups f JOIN entries e ON e.id = f.entry_id
       WHERE ${follow.where} GROUP BY bucket ORDER BY bucket`,
      ...follow.params,
    ),
  ]);

  // One row per local day feeds counts, the heatmap, busiest day and trend.
  // Preserve the calendar axis even when the query stops at today's cutoff.
  const calendar = getStatisticsRange(period, new Date(range.start));
  const trend = getTrendKeys(period, calendar).map(key => ({ key, entries: 0, media: 0, followUps: 0 }));
  const buckets = new Map(trend.map(item => [item.key, item]));
  const totals: StatisticsTotals = {
    entries: 0, media: 0, followUps: 0,
    tags: Number(totalRow?.tags ?? 0),
    locations: Number(totalRow?.locations ?? 0),
    moods: Number(totalRow?.moods ?? 0),
  };
  let busiestDay: StatisticsHeatmapDay | null = null;
  for (const metric of ['entries', 'followUps'] as const) {
    for (const { bucket, count, media } of metric === 'entries' ? entryDays : replyDays) {
      totals[metric] += count;
      totals.media += media;
      const item = buckets.get(period === 'year' ? bucket.slice(0, 7) : bucket);
      if (item) {
        item[metric] += count;
        item.media += media;
      }
      if (metric === 'entries' && count > (busiestDay?.count ?? 0)) busiestDay = { key: bucket, count };
    }
  }

  return {
    period,
    range,
    totals,
    unique: {
      tags: Number(totalRow?.uniqueTags ?? 0),
      locations: Number(totalRow?.uniqueLocations ?? 0),
      moods: Number(totalRow?.uniqueMoods ?? 0),
    },
    rankings: {
      tags: mapRanking(tagRows),
      locations: mapRanking(locationRows),
      moods: mapRanking(moodRows),
    },
    timeSlots: [highlightSummaryRow?.midnight ?? 0, highlightSummaryRow?.morning ?? 0,
      highlightSummaryRow?.afternoon ?? 0, highlightSummaryRow?.evening ?? 0],
    highlights: {
      totalCharacters: Number(highlightSummaryRow?.totalCharacters ?? 0),
      latestWritingTime: highlightSummaryRow?.latestWritingTime ?? null,
      busiestDay,
      longestEntry: highlightSummaryRow?.longestAt
        ? {
          occurredAt: highlightSummaryRow.longestAt,
          characters: Number(highlightSummaryRow.longestCharacters),
        }
        : null,
    },
    trend,
    ...(period === 'year' ? { daily: heatmapDays(entryDays, calendar) } : {}),
  };
}

function heatmapDays(rows: TrendRow[], calendar: StatisticsRange) {
  const counts = mapTrend(rows);
  return getTrendKeys('month', calendar).map(key => ({ key, count: counts.get(key) ?? 0 }));
}

function compareTotals(current: StatisticsTotals, previous: StatisticsTotals) {
  return Object.fromEntries(TOTAL_KEYS.map((key) => {
    const difference = current[key] - previous[key];
    return [key, {
      current: current[key],
      previous: previous[key],
      difference,
      percentChange: previous[key] === 0
        ? (current[key] === 0 ? 0 : null)
        : (difference / previous[key]) * 100,
    }];
  })) as Record<keyof StatisticsTotals, StatisticsMetricComparison>;
}

export async function getStatisticsOverview(
  db: SQLiteDatabase,
  options: {
    period: StatisticsPeriod;
    anchor?: Date;
    rankingLimit?: number;
    asOf?: Date;
  },
): Promise<StatisticsOverview> {
  const rankingLimit = Math.max(1, Math.min(options.rankingLimit ?? 8, 50));
  const anchor = options.anchor ?? options.asOf ?? new Date();
  const currentRange = statisticsWindow(options.period, anchor, 0, options.asOf);
  const previousRange = statisticsWindow(options.period, anchor, -1, options.asOf);
  const [current, previous] = await Promise.all([
    getSnapshot(db, options.period, currentRange, rankingLimit),
    getSnapshot(db, options.period, previousRange, rankingLimit),
  ]);
  return {
    current,
    previous,
    comparison: compareTotals(current.totals, previous.totals),
  };
}

export async function getStatisticsYearHeatmap(
  db: SQLiteDatabase,
  anchor: Date = new Date(),
  asOf?: Date,
): Promise<StatisticsHeatmapDay[]> {
  const { where, params } = statisticsFilter(statisticsWindow('year', anchor, 0, asOf));
  const rows = await db.getAllAsync<TrendRow>(
    `SELECT strftime('%Y-%m-%d', e.occurred_at, 'localtime') AS bucket, COUNT(*) AS count
     FROM entries e
     WHERE ${where}
     GROUP BY bucket ORDER BY bucket`,
    ...params,
  );
  return heatmapDays(rows, getStatisticsRange('year', anchor));
}

export async function getStatisticsYearOptions(db: SQLiteDatabase, asOf?: Date): Promise<StatisticsYearOption[]> {
  const cutoff = asOf ? statisticsWindow('year', asOf, 0, asOf).end : null;
  const rows = await db.getAllAsync<{ year: string; count: number }>(
    `SELECT strftime('%Y', e.occurred_at, 'localtime') AS year, COUNT(*) AS count
     FROM entries e WHERE e.deleted_at IS NULL
     ${cutoff ? 'AND julianday(e.occurred_at) < julianday(?)' : ''}
     GROUP BY year HAVING year IS NOT NULL ORDER BY year ASC`,
    cutoff ? [cutoff] : [],
  );
  const counts = new Map(rows.map((row) => [Number(row.year), Number(row.count)]));
  const currentYear = (asOf ?? new Date()).getFullYear();
  const recordedYears = [...counts.keys()].filter(Number.isFinite);
  const first = Math.min(currentYear, ...recordedYears);
  const last = Math.max(currentYear, ...recordedYears);
  return Array.from({ length: last - first + 1 }, (_, index) => {
    const year = first + index;
    return { year, count: counts.get(year) ?? 0 };
  });
}
