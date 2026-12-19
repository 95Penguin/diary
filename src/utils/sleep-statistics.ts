import { SLEEP_DAY_START_HOUR, type SleepRecord } from '../database/sleep-repository.ts';
import { localDateKey, parseLocalDateKey } from './entry-time-range.ts';

const pad = (value: number) => String(value).padStart(2, '0');
export const monthKey = (year: number, month: number) => `${year}-${pad(month)}`;
export const monthDays = (year: number, month: number) => new Date(year, month, 0).getDate();
export const MIN_NIGHTS = 7;

export function shiftNight(key: string, days: number) {
  const date = new Date(`${key}T12:00:00`);
  date.setDate(date.getDate() + days);
  return localDateKey(date);
}

// Keep the selected night fixed even when a time after midnight is picked.
export function timeOnNight(key: string, hour: number, minute: number) {
  const date = parseLocalDateKey(key);
  if (!date || !Number.isInteger(hour) || hour < 0 || hour > 23 ||
      !Number.isInteger(minute) || minute < 0 || minute > 59) return null;
  if (hour < SLEEP_DAY_START_HOUR) date.setDate(date.getDate() + 1);
  date.setHours(hour, minute, 0, 0);
  return date.getHours() === hour && date.getMinutes() === minute ? date : null;
}

// Use local wall-clock minutes from noon, so 23:50 and 00:10 average to midnight.
function offset(record: SleepRecord) {
  const date = new Date(record.occurredAt);
  return ((date.getHours() - SLEEP_DAY_START_HOUR + 24) % 24) * 60 + date.getMinutes();
}

export function sleepClock(value: number | null) {
  if (value == null) return '—';
  const time = (Math.round(value) + SLEEP_DAY_START_HOUR * 60) % 1440;
  return `${pad(Math.floor(time / 60))}:${pad(time % 60)}`;
}

function mean(values: number[]) {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
}

const midnight = (24 - SLEEP_DAY_START_HOUR) * 60;
export const sleepBands = ['23:00 前', '23:00–23:59', '00:00–00:59', '01:00–01:59', '02:00 及以后'];

export function summarizeSleep(records: SleepRecord[]) {
  const sorted = records.map(record => ({ key: record.nightDate, value: offset(record) }))
    .sort((a, b) => a.value - b.value || a.key.localeCompare(b.key));
  const count = sorted.length;
  const average = mean(sorted.map(item => item.value));
  const middle = Math.floor(count / 2);
  const median = count ? (sorted[middle].value + sorted[Math.floor((count - 1) / 2)].value) / 2 : null;
  const deviation = count > 1 && average !== null
    ? Math.sqrt(sorted.reduce((sum, item) => sum + (item.value - average) ** 2, 0) / count) : null;
  const bands = sleepBands.map(() => 0);
  const weekdays: number[] = [];
  const weekends: number[] = [];
  for (const { key, value } of sorted) {
    const index = Math.floor((value - midnight) / 60) + 2;
    bands[Math.max(0, Math.min(bands.length - 1, index))]++;
    const day = new Date(`${key}T12:00:00`).getDay();
    (day === 0 || day === 6 ? weekends : weekdays).push(value);
  }
  return {
    count, average, median, deviation, bands, earliest: sorted[0], latest: sorted.at(-1),
    weekdayAverage: mean(weekdays), weekendAverage: mean(weekends),
  };
}

export type SleepSummary = ReturnType<typeof summarizeSleep>;
export type SleepPoint = { key: string; value: number | null; count: number };

export function missingNights(records: SleepRecord[], start: string, end: string, first: string | null, active: string) {
  if (!first) return [];
  const present = new Set(records.map(row => row.nightDate));
  const gaps: string[] = [];
  for (let key = start < first ? first : start; key <= end && key < active; key = shiftNight(key, 1)) {
    if (!present.has(key)) gaps.push(key);
  }
  return gaps;
}

export function recentSleep(records: SleepRecord[], active: string, days: number) {
  const last = records.some(row => row.nightDate === active) ? active : shiftNight(active, -1);
  const first = shiftNight(last, 1 - days);
  const values = records.filter(row => row.nightDate >= first && row.nightDate <= last).map(offset);
  return { count: values.length, average: mean(values) };
}

function period(year: number, month: number | null) {
  const last = month ?? 12;
  return {
    start: monthKey(year, month ?? 1) + '-01',
    end: monthKey(year, last) + '-' + pad(monthDays(year, last)),
  };
}

export function sleepReport(rows: SleepRecord[], year: number, month: number | null, active: string, first: string | null) {
  const annual = month === null;
  const { start, end } = period(year, month);
  const previous = annual ? period(year - 1, null) : month === 1 ? period(year - 1, 12) : period(year, month - 1);
  const records = rows.filter(row => row.nightDate >= start && row.nightDate <= end && row.nightDate <= active);
  const current = summarizeSleep(records);
  const byNight = new Map(records.map(row => [row.nightDate, offset(row)]));
  const partial = active >= start && active <= end;
  // For an unfinished period compare equal calendar ranges, clamping Feb 29 and shorter months.
  let previousEnd = previous.end;
  if (partial) {
    const through = byNight.has(active) ? active : shiftNight(active, -1);
    const [py, pm] = previous.start.split('-').map(Number);
    const targetMonth = annual ? Number(through.slice(5, 7)) : pm;
    const day = Math.min(Number(through.slice(8)), monthDays(py, targetMonth));
    previousEnd = through < start ? '' : monthKey(py, targetMonth) + '-' + pad(day);
  }
  const before = rows.filter(row => row.nightDate >= previous.start && row.nightDate <= previousEnd).map(offset);
  const priorMean = mean(before);
  const difference = current.count >= MIN_NIGHTS && before.length >= MIN_NIGHTS &&
    current.average !== null && priorMean !== null ? Math.round(current.average - priorMean) : null;

  const months = annual ? Array.from({ length: 12 }, (_, i) => {
    const key = monthKey(year, i + 1);
    const summary = summarizeSleep(records.filter(row => row.nightDate.startsWith(key)));
    return { key, month: i + 1, count: summary.count, value: summary.average, deviation: summary.deviation };
  }) : [];
  const eligible = months.filter(item => item.count >= MIN_NIGHTS);
  const ranked = eligible.length >= 2 ? eligible.sort((a, b) => a.value! - b.value!) : [];
  const points: SleepPoint[] = annual ? months : Array.from({ length: monthDays(year, month) }, (_, i) => {
    const key = monthKey(year, month) + '-' + pad(i + 1);
    return { key, value: byNight.get(key) ?? null, count: byNight.has(key) ? 1 : 0 };
  });
  return {
    start, end, current, points, months, partial, difference, previousCount: before.length,
    earliestMonth: ranked[0], latestMonth: ranked.at(-1),
    steadiestMonth: [...ranked].sort((a, b) => a.deviation! - b.deviation!)[0],
    gaps: missingNights(records, start, end, first, active),
  };
}

export type SleepReport = ReturnType<typeof sleepReport>;

// Four equal intervals, aligned to half hours even for a single point.
export function sleepScale(points: SleepPoint[]) {
  const values = points.flatMap(p => p.value == null ? [] : [p.value]);
  const low = values.length ? Math.min(...values) : midnight;
  const high = values.length ? Math.max(...values) : midnight;
  const span = Math.min(1440, Math.max(120, Math.ceil((high - low + 60) / 120) * 120));
  const start = Math.max(0, Math.min(1440 - span, Math.round((low + high - span) / 60) * 30));
  return { start, span };
}

export function nearestSleepPoint(points: SleepPoint[], index: number) {
  let nearest = -1;
  points.forEach((point, i) => {
    if (point.value !== null && (nearest === -1 || Math.abs(i - index) < Math.abs(nearest - index))) nearest = i;
  });
  return nearest;
}
