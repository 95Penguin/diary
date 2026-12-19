import type { StatisticsPeriod, StatisticsRange, StatisticsSnapshot, StatisticsTrendItem } from '../database/statistics-repository';
import { localDateKey, parseEntryDateRange } from './entry-time-range.ts';

export function initialReviewYear(value: unknown, year: number) {
  if (typeof value !== 'string' || !/^[1-9]\d{3}$/.test(value)) return year;
  return Math.min(Number(value), year);
}

export function moveAnchor(period: StatisticsPeriod, anchor: Date, offset: number) {
  const next = new Date(anchor);
  if (period === 'week') next.setDate(next.getDate() + offset * 7);
  // Starting on the 31st otherwise skips over a shorter adjacent month.
  else if (period === 'month') next.setMonth(next.getMonth() + offset, 1);
  else next.setFullYear(next.getFullYear() + offset, 0, 1);
  return next;
}

export function rangeDays(range: StatisticsRange) {
  return { start: new Date(range.start), end: new Date(Date.parse(range.end) - 1) };
}

export function monthDay(key: string) {
  return Number(key.slice(5, 7)) + '月' + Number(key.slice(8, 10)) + '日';
}

// The chart keeps the complete week/month. Selection stops at the query cutoff.
export function reviewDays(current: Pick<StatisticsSnapshot, 'range' | 'trend'>, selected: string | null) {
  const last = localDateKey(rangeDays(current.range).end);
  const days = current.trend.filter(day => day.key <= last);
  const active = days.find(day => day.key === selected) ??
    days.filter(day => day.entries > 0 || day.followUps > 0).at(-1) ?? days.at(-1);
  return { last, active };
}

export function comparisonLabels({ current, previous }: { current: StatisticsSnapshot; previous: StatisticsSnapshot }) {
  const { end } = rangeDays(current.range);
  if (current.period === 'year') {
    return {
      title: end.getMonth() < 11 || end.getDate() < 31 ? '与去年同期相比' : '与上一年相比',
      current: String(end.getFullYear()), previous: String(end.getFullYear() - 1),
    };
  }
  const week = current.period === 'week';
  const partial = [current, previous].some(snapshot =>
    (snapshot.trend.at(-1)?.key ?? '') > localDateKey(rangeDays(snapshot.range).end));
  const prior = week ? '上周' : '上月';
  return { title: '与' + prior + (partial ? '同期' : '') + '相比', current: week ? '本周' : '本月', previous: prior };
}

export function reviewMonths(current: Pick<StatisticsSnapshot, 'range' | 'trend'>) {
  const { start, end } = rangeDays(current.range);
  const year = start.getFullYear();
  return current.trend.slice(0, end.getMonth() + 1).map((item, index) => ({
    ...item,
    month: index + 1,
    start: new Date(year, index, 1),
    end: new Date(Math.min(end.getTime(), new Date(year, index + 1, 1).getTime() - 1)),
  }));
}

export function reviewMonthIndex(months: readonly StatisticsTrendItem[], key: string | null) {
  const selected = months.findIndex(month => month.key === key);
  if (selected >= 0) return selected;
  let lastReply = -1;
  for (let i = months.length - 1; i >= 0; i--) {
    if (months[i].entries > 0) return i;
    if (lastReply < 0 && months[i].followUps > 0) lastReply = i;
  }
  return Math.max(0, lastReply);
}

export function summarySearchFilters(time?: string, kind?: string, value?: string) {
  if (typeof time !== 'string' || !parseEntryDateRange(time)) return {};
  if (kind === 'slot' && typeof value === 'string' && /^[0-3]$/.test(value)) return { time, slot: value };
  if ((kind === 'tag' || kind === 'location' || kind === 'mood') && typeof value === 'string' && value.trim()) {
    return { time, [kind]: value };
  }
  return { time };
}
