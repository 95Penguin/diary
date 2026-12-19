import { localDateKey, type EntryDateRange } from './entry-time-range.ts';
import { footprintRangeLabel } from './footprint.ts';

export type FootprintTime =
  | { kind: 'all' }
  | { kind: 'year'; year: number }
  | { kind: 'month'; month: string }
  | { kind: 'range'; start: string; end: string };

export function footprintTimeLabel(value: FootprintTime, today: Date): string {
  switch (value.kind) {
    case 'all': return '全部时间';
    case 'year': return value.year === today.getFullYear() ? '今年' : value.year + ' 年';
    case 'month': {
      if (value.month === localDateKey(today).slice(0, 7)) return '本月';
      const [year, month] = value.month.split('-').map(Number);
      return year + ' 年 ' + month + ' 月';
    }
    case 'range': return value.start === value.end ? value.start.replace(/-/g, '.') : footprintRangeLabel(value, today);
  }
}

// Both bounds are local calendar days, inclusive. Never parse YYYY-MM as UTC.
export function footprintTimeRange(value: FootprintTime): EntryDateRange | null {
  switch (value.kind) {
    case 'all': return null;
    case 'year': return { start: value.year + '-01-01', end: value.year + '-12-31' };
    case 'month': {
      const [year, month] = value.month.split('-').map(Number);
      return { start: value.month + '-01', end: localDateKey(new Date(year, month, 0)) };
    }
    case 'range': return { start: value.start, end: value.end };
  }
}
