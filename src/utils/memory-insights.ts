import type { MemoryEntryIndex } from '@/domain/journal';

export type MemoryMetric = { count: number; media: number };

// Count all journal days for the heatmap, but only up to the end of today
// for the recent review. Suppression affects random picks, not these totals.
export function buildMemoryInsights(entries: readonly MemoryEntryIndex[], now: Date) {
  const week = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6);
  const month = new Date(now.getFullYear(), now.getMonth(), 1);
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const weekMetric: MemoryMetric = { count: 0, media: 0 };
  const monthMetric: MemoryMetric = { count: 0, media: 0 };
  const counts = new Map<number, number>();
  const days = new Map<number, Map<string, number>>();
  let first = now.getFullYear();
  let last = first;
  for (const entry of entries) {
    const date = new Date(entry.occurredAt);
    const year = date.getFullYear();
    if (!Number.isFinite(year)) continue;
    first = Math.min(first, year);
    last = Math.max(last, year);
    counts.set(year, (counts.get(year) ?? 0) + 1);
    const key = (date.getMonth() + 1) + '-' + date.getDate();
    let daily = days.get(year);
    if (!daily) {
      daily = new Map();
      days.set(year, daily);
    }
    daily.set(key, (daily.get(key) ?? 0) + 1);
    if (date >= end) continue;
    if (date >= week) { weekMetric.count++; weekMetric.media += entry.imageCount; }
    if (date >= month) { monthMetric.count++; monthMetric.media += entry.imageCount; }
  }
  const years = Array.from({ length: last - first + 1 }, (_, index) => first + index);
  return { week, month, weekMetric, monthMetric, counts, days, years };
}

export function buildHeatmapGrid(year: number) {
  const cursor = new Date(year, 0, 1);
  const last = new Date(year, 11, 31);
  cursor.setDate(cursor.getDate() - ((cursor.getDay() + 6) % 7));
  const weeks: Date[][] = [];
  const monthStarts: { month: number; index: number }[] = [];
  while (cursor <= last) {
    const week: Date[] = [];
    for (let day = 0; day < 7; day++) {
      if (cursor.getFullYear() === year && cursor.getDate() === 1) {
        monthStarts.push({ month: cursor.getMonth(), index: weeks.length });
      }
      week.push(new Date(cursor));
      cursor.setDate(cursor.getDate() + 1);
    }
    weeks.push(week);
  }
  return { weeks, monthStarts };
}
