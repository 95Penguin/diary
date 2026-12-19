import type { StatisticsPeriod, StatisticsRange, StatisticsSnapshot, StatisticsTrendItem } from '../database/statistics-repository';
import { parseEntryDateRange } from './entry-time-range.ts';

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
  if ((kind === 'tag' || kind === 'location' || kind === 'mood') && typeof value === 'string' && value.trim()) {
    return { time, [kind]: value };
  }
  return { time };
}
