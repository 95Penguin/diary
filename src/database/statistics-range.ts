import { appendDateRange } from './entry-filters.ts';

export type StatisticsPeriod = 'week' | 'month' | 'year';

export type StatisticsRange = {
  start: string;
  end: string;
};

function startOfLocalDay(value: Date) {
  const result = new Date(value);
  result.setHours(0, 0, 0, 0);
  return result;
}

export function getStatisticsRange(
  period: StatisticsPeriod,
  anchor: Date = new Date(),
  offset = 0,
): StatisticsRange {
  if (!Number.isInteger(offset)) {
    throw new Error('统计周期偏移量必须是整数');
  }
  const start = startOfLocalDay(anchor);
  if (period === 'week') {
    const mondayOffset = (start.getDay() + 6) % 7;
    start.setDate(start.getDate() - mondayOffset + offset * 7);
  } else if (period === 'month') {
    start.setDate(1);
    start.setMonth(start.getMonth() + offset);
  } else {
    start.setMonth(0, 1);
    start.setFullYear(start.getFullYear() + offset);
  }

  const end = new Date(start);
  if (period === 'week') end.setDate(end.getDate() + 7);
  else if (period === 'month') end.setMonth(end.getMonth() + 1);
  else end.setFullYear(end.getFullYear() + 1);

  return { start: start.toISOString(), end: end.toISOString() };
}

// Only the current period is partial. Use local dates rather than elapsed
// milliseconds so DST and shorter months don't move the comparison by a day.
export function statisticsWindow(period: StatisticsPeriod, anchor: Date, offset: number, asOf?: Date) {
  const range = getStatisticsRange(period, anchor, offset);
  if (!asOf) return range;
  const selected = offset === 0 ? range : getStatisticsRange(period, anchor);
  if (asOf.getTime() < Date.parse(selected.start) || asOf.getTime() >= Date.parse(selected.end)) return range;
  const start = new Date(range.start);
  if (period === 'week') {
    const days = (asOf.getDay() + 6) % 7 + 1;
    range.end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + days).toISOString();
  } else {
    const year = start.getFullYear();
    const month = period === 'year' ? asOf.getMonth() : start.getMonth();
    const last = new Date(year, month + 1, 0).getDate();
    range.end = new Date(year, month, Math.min(asOf.getDate(), last) + 1).toISOString();
  }
  return range;
}

export function statisticsFilter(range: StatisticsRange, followUp = false) {
  const where = ['e.deleted_at IS NULL'];
  const params: (number | string)[] = [];
  if (followUp) where.push('f.deleted_at IS NULL');
  appendDateRange(where, params, range.start, range.end, followUp ? 'f.created_at' : 'e.occurred_at');
  return { where: where.join(' AND '), params };
}

// Mirror countJournalCharacters without passing every entry over the native
// bridge. SQLite LENGTH counts code points. Only scan for the less common
// ECMAScript whitespace characters when one actually occurs in the text.
const common = ' \t\n\r';
const uncommon = '\v\f\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';

function lengthWithout(whitespace: string) {
  const stripped = [...whitespace].reduce((sql, ch) => `replace(${sql}, char(${ch.codePointAt(0)}), '')`, 'e.content');
  return `length(${stripped})`;
}

export const journalCharacters = `CASE
  WHEN e.content GLOB '*[${uncommon}]*' THEN ${lengthWithout(common + uncommon)}
  WHEN e.content GLOB '*[${common}]*' THEN ${lengthWithout(common)}
  ELSE length(e.content) END`;
