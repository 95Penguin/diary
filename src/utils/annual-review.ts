import type { AnnualReviewMoment, StatisticsHeatmapDay, StatisticsSnapshot } from '../database/statistics-repository';
import { localDateKey, parseLocalDateKey } from './entry-time-range.ts';

type ReviewMoment = Pick<AnnualReviewMoment, 'occurredAt' | 'characters' | 'media'> &
  Partial<Pick<AnnualReviewMoment, 'label'>>;

function activeDates(heatmap: readonly StatisticsHeatmapDay[]) {
  const days = new Set<string>();
  for (const { key, count } of heatmap) {
    if (count > 0 && parseLocalDateKey(key)) days.add(key);
  }
  return [...days].sort();
}

function summarize(days: string[]) {
  let longestStreak = 0;
  let streakStart: string | null = null;
  let streakEnd: string | null = null;
  let start = 0;
  let previous = 0;
  for (const [index, key] of days.entries()) {
    // Compare calendar days in UTC so a daylight-saving change cannot break a streak.
    const day = Date.parse(`${key}T00:00:00Z`) / 86_400_000;
    if (day !== previous + 1) start = index;
    previous = day;
    const length = index - start + 1;
    if (length > longestStreak) {
      longestStreak = length;
      streakStart = days[start];
      streakEnd = key;
    }
  }
  return {
    activeDays: days.length, longestStreak, streakStart, streakEnd,
    firstDay: days.at(0) ?? null, lastDay: days.at(-1) ?? null,
  };
}

export function annualActivity(heatmap: readonly StatisticsHeatmapDay[]) {
  return summarize(activeDates(heatmap));
}

function count(value: number) {
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

function monthDay(key: string) {
  return `${Number(key.slice(5, 7))} 月 ${Number(key.slice(8))} 日`;
}

// Only include dates, counts and known category names. Never serialize the source objects.
export function formatAnnualReview(
  current: StatisticsSnapshot,
  heatmap: readonly StatisticsHeatmapDay[],
  moments: readonly ReviewMoment[] = [],
) {
  const { range, totals, highlights, unique } = current;
  const start = new Date(range.start);
  const last = new Date(Date.parse(range.end) - 1); // The database range has an exclusive end.
  const year = start.getFullYear();
  if (current.period !== 'year' || !(start <= last) || last.getFullYear() !== year) {
    throw new Error('年度回顾的日期范围无效');
  }
  const from = localDateKey(start);
  const to = localDateKey(last);
  const days = activeDates(heatmap).filter((key) => key >= from && key <= to);
  const { activeDays, longestStreak, streakStart, streakEnd } = summarize(days);
  const lines = [
    `# 拾时 · ${year} 年度回顾`,
    '',
    `截至 ${monthDay(to)}，${activeDays ? `这一年共记录了 **${activeDays} 天**` : '这一年还没有日记'}。`,
    '',
    `- ${count(totals.entries)} 条记录，正文共 ${count(highlights.totalCharacters)} 字`,
    `- ${count(totals.followUps)} 条后续，${count(totals.media)} 个媒体文件`,
    `- ${count(unique.tags)} 个标签，${count(unique.locations)} 个地点，${count(unique.moods)} 种心情`,
  ];
  if (streakStart && streakEnd) {
    const span = streakStart === streakEnd ? monthDay(streakStart) : `${monthDay(streakStart)} 至 ${monthDay(streakEnd)}`;
    lines.push(`- 最长连续记录 ${longestStreak} 天（${span}）`);
  }
  const busiest = highlights.busiestDay;
  if (busiest && days.includes(busiest.key)) {
    lines.push(`- ${monthDay(busiest.key)}的记录最多，共 ${count(busiest.count)} 条`);
  }

  lines.push('', '## 每月统计', '', '| 月份 | 记录天数 | 记录 | 后续 | 媒体 |', '| --- | ---: | ---: | ---: | ---: |');
  for (let month = 1; month <= last.getMonth() + 1; month++) {
    const key = `${year}-${String(month).padStart(2, '0')}`;
    const row = current.trend.find((item) => item.key === key);
    const active = days.filter((day) => day.startsWith(key)).length;
    lines.push(`| ${month} 月 | ${active} | ${count(row?.entries ?? 0)} | ${count(row?.followUps ?? 0)} | ${count(row?.media ?? 0)} |`);
  }

  const momentsText: string[] = [];
  for (const { occurredAt, label, characters, media } of moments) {
    const date = new Date(occurredAt);
    if (!(date >= start && date <= last)) continue;
    const title = label === '年初一刻' || label === '影像最多' || label === '最长记录' ? `${label} · ` : '';
    momentsText.push(`- ${title}${monthDay(localDateKey(date))}，${count(characters)} 字，${count(media)} 个媒体文件`);
  }
  if (momentsText.length) lines.push('', '## 代表时刻', '', ...momentsText);
  return lines.join('\n') + '\n';
}
