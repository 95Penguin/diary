import { useCallback, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { useSQLiteContext, type SQLiteDatabase } from 'expo-sqlite';

import {
  getAnnualHighlights, getStatisticsOverview, getStatisticsYearHeatmap, getStatisticsYearOptions,
  type StatisticsPeriod,
} from '@/database/statistics-repository';
import { listSleepRecords, sleepNightDate } from '@/database/sleep-repository';
import { useJournalDataRevision } from '@/hooks/use-journal-data-revision';
import { useLocalDay } from '@/hooks/use-local-day';
import { sleepClock, summarizeSleep } from '@/utils/sleep-statistics';

async function loadAnnual(db: SQLiteDatabase, anchor: Date, today: Date) {
  const year = anchor.getFullYear();
  const [years, highlights, sleep] = await Promise.all([
    getStatisticsYearOptions(db, today),
    getAnnualHighlights(db, anchor, today),
    listSleepRecords(db, year + '-01-01', (year + 1) + '-01-01'),
  ]);
  const lastNight = sleepNightDate(today);
  const nights = summarizeSleep(sleep.filter(record => record.nightDate <= lastNight));
  return { years, ...highlights, sleep: nights.count ? { count: nights.count, average: sleepClock(nights.average) } : null };
}

async function readSummary(db: SQLiteDatabase, period: StatisticsPeriod, anchor: Date) {
  const today = new Date();
  const [overview, extras] = await Promise.all([
    getStatisticsOverview(db, { period, anchor, rankingLimit: 6, asOf: today }),
    period === 'year' ? loadAnnual(db, anchor, today) : null,
  ]);
  const annual = extras && {
    ...extras,
    heatmap: overview.current.daily ?? await getStatisticsYearHeatmap(db, anchor, today),
  };
  return { overview, annual };
}

export type AnnualSummary = NonNullable<Awaited<ReturnType<typeof readSummary>>['annual']>;

export function usePeriodSummary(period: StatisticsPeriod, anchor: Date) {
  const db = useSQLiteContext();
  const day = useLocalDay();
  const revision = useJournalDataRevision(['entries', 'media', 'metadata', 'sleep']);
  const key = period + ':' + anchor.getTime() + ':' + day;
  const [data, setData] = useState<(Awaited<ReturnType<typeof readSummary>> & { key: string; revision: number }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const current = data?.key === key && data.revision === revision;

  useFocusEffect(useCallback(() => {
    void retry;
    setError(null);
    if (current) return;
    let active = true;
    const timer = setTimeout(() => {
      void readSummary(db, period, anchor).then(result => {
        if (!active) return;
        setData({ ...result, key, revision });
      }).catch(() => { if (active) setError(key); });
    }, 0);
    return () => { active = false; clearTimeout(timer); };
  }, [anchor, current, db, key, period, retry, revision]));

  return {
    summary: data?.key === key ? data : null,
    refreshing: !current,
    failed: error === key,
    retry: () => setRetry(n => n + 1),
  };
}
