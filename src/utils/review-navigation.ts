import type { Href } from 'expo-router';
import { encodeEntryDateRange, localDateKey, parseEntryDateRange, parseLocalDateKey, type EntryDateRange } from './entry-time-range.ts';
import { EARLIEST_TIME_PIXEL_DATE } from './time-pixels.ts';

export function reviewDate(value: unknown, today: string) {
  return typeof value === 'string' && value >= EARLIEST_TIME_PIXEL_DATE && value <= today && parseLocalDateKey(value) ? value : null;
}

export function reviewRange(value: unknown, today: string) {
  const range = typeof value === 'string' ? parseEntryDateRange(value) : null;
  return range && range.start >= EARLIEST_TIME_PIXEL_DATE && range.end <= today ? range : null;
}

export function shiftDay(key: string, delta: number) {
  const date = parseLocalDateKey(key)!;
  date.setDate(date.getDate() + delta);
  return localDateKey(date);
}

export function dayRoute(date: string) {
  return ('/day?date=' + encodeURIComponent(date)) as Href;
}

export function reviewRoute(target: 'time-pixels' | 'footprint-map' | 'search', { start, end }: EntryDateRange) {
  return { pathname: '/' + target, params: { time: encodeEntryDateRange(start, end) } } as Href;
}

// A summary can also contain just one day. Only a direct date link opens the editor's day panel.
export function pixelDayRoute(key: string) {
  return { pathname: '/time-pixels', params: { day: key } } as Href;
}

export function summaryRoute(period: 'month' | 'week' | 'year', date: string) {
  return { pathname: '/summaries', params: { period, date, year: date.slice(0, 4) } } as Href;
}
