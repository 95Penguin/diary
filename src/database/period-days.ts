import type { SQLiteDatabase } from 'expo-sqlite';

import { localDateKey } from '../utils/entry-time-range.ts';
import { sleepClock, summarizeSleep } from '../utils/sleep-statistics.ts';
import { getPeriodMoments } from './period-moments.ts';
import { listSleepRecords, sleepNightDate } from './sleep-repository.ts';
import { statisticsWindow, type StatisticsPeriod } from './statistics-range.ts';

// Read once per period. Changing the day shown in the chart is entirely local.
export async function getPeriodDays(
  db: SQLiteDatabase, period: Exclude<StatisticsPeriod, 'year'>, anchor: Date, today: Date,
) {
  const range = statisticsWindow(period, anchor, 0, today);
  const [moments, records] = await Promise.all([
    getPeriodMoments(db, range),
    listSleepRecords(db, localDateKey(new Date(range.start)), localDateKey(new Date(range.end))),
  ]);
  const lastNight = sleepNightDate(today);
  const nights = records.filter(record => record.nightDate <= lastNight);
  const { average, count } = summarizeSleep(nights);
  return {
    moments,
    sleep: count ? { count, average: sleepClock(average) } : null,
    bedtimes: new Map(nights.map(record => [record.nightDate, record.occurredAt])),
  };
}

export type PeriodDays = Awaited<ReturnType<typeof getPeriodDays>>;
