import { getStatisticsRange, type StatisticsPeriod } from '../database/statistics-range.ts';
import { localDateKey } from './entry-time-range.ts';
import { moveAnchor, rangeDays } from './summary-period.ts';

export type ShortPeriod = Exclude<StatisticsPeriod, 'year'>;

// Match the journal's custom date filter. Use local calendar components for
// all moves, including Mondays on the other side of a DST transition.
export const FIRST_SUMMARY_YEAR = 1900;

export function summaryDate(year: number, month: number, day: number, today: Date) {
  const lastDay = new Date(year, month, 0).getDate();
  const date = new Date(year, month - 1, Math.min(day, lastDay), 12);
  if (date.getFullYear() < FIRST_SUMMARY_YEAR) return new Date(FIRST_SUMMARY_YEAR, 0, 1, 12);
  return date > today ? today : date;
}

export function adjacentSummaryDate(period: ShortPeriod, anchor: Date, delta: -1 | 1, today: Date) {
  const moved = moveAnchor(period, anchor, delta);
  return summaryDate(moved.getFullYear(), moved.getMonth() + 1,
    period === 'month' ? anchor.getDate() : moved.getDate(), today);
}

export function summaryPeriodLabel(period: StatisticsPeriod, anchor: Date, today: Date) {
  if (period === 'year') return anchor.getFullYear() + ' 年';
  if (period === 'month') return anchor.getFullYear() + ' 年 ' + (anchor.getMonth() + 1) + ' 月';
  const { start, end } = rangeDays(getStatisticsRange('week', anchor));
  if (start.getFullYear() !== end.getFullYear()) {
    return [start, end].map(date => localDateKey(date).replace(/-/g, '/')).join(' – ');
  }
  const year = start.getFullYear() === today.getFullYear() ? '' : start.getFullYear() + '年';
  const toMonth = start.getMonth() === end.getMonth() ? '' : (end.getMonth() + 1) + '月';
  return year + (start.getMonth() + 1) + '月' + start.getDate() + '日 – ' + toMonth + end.getDate() + '日';
}
