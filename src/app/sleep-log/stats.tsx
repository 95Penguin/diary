import { useCallback, useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams, type Href } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { SafeAreaView } from 'react-native-safe-area-context';

import { LoadError, PageLoading } from '@/components/empty-state';
import { PeriodTabs } from '@/components/ui/period-tabs';
import { PageHeader } from '@/components/ui/page-header';
import { SettingRow, settingsLayout } from '@/components/ui/settings';
import { SleepTrend } from '@/components/sleep/trend';
import { SleepMonths, SleepOverview } from '@/components/sleep/overview';
import { SleepPeriodPicker } from '@/components/sleep/period-picker';
import { getSleepRecordBounds, getSleepRecordMonthCounts, listSleepRecords, type SleepRecord } from '@/database/sleep-repository';
import { dayRoute, reviewDate } from '@/utils/review-navigation';
import { useSleepNight } from '@/hooks/use-sleep-night';
import { useAppPreferences } from '@/preferences/app-preferences';
import { fonts, radii, spacing } from '@/theme/tokens';
import { monthKey, recentSleep, shiftNight, sleepClock, sleepReport } from '@/utils/sleep-statistics';

type Snapshot = {
  year: number;
  first: string | null;
  counts: Record<string, number>;
  records: SleepRecord[];
  recent: SleepRecord[];
};

export default function SleepStatsScreen() {
  const db = useSQLiteContext();
  const { readingTheme: theme } = useAppPreferences();
  const active = useSleepNight();
  const latest = active.slice(0, 7);
  const { year: requested, night } = useLocalSearchParams<{ year?: string; night?: string }>();
  const requestedNight = reviewDate(night, active);
  const requestedYear = typeof requested === 'string' && /^[1-9]\d{3}$/.test(requested) && requested <= latest.slice(0, 4) ? requested : null;
  const [selection, setSelection] = useState<string | null>(() => requestedNight ? requestedNight.slice(0, 7) : requestedYear && requestedYear + '-12');
  const selected = selection && selection < latest ? selection : latest;
  const year = Number(selected.slice(0, 4));
  const month = Number(selected.slice(5));
  const [annual, setAnnual] = useState(!requestedNight && !!requestedYear);
  const [point, setPoint] = useState<string | null>(requestedNight);
  const scroll = useRef<ScrollView>(null);
  const [data, setData] = useState<Snapshot | null>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);

  useFocusEffect(useCallback(() => {
    void retry;
    let current = true;
    setFailed(false);
    async function load() {
      try {
        const [records, recent, counts, bounds] = await Promise.all([
          listSleepRecords(db, `${year - 1}-01-01`, `${year + 1}-01-01`),
          listSleepRecords(db, shiftNight(active, -30), shiftNight(active, 1)),
          getSleepRecordMonthCounts(db),
          getSleepRecordBounds(db),
        ]);
        if (current) setData({ year, records, recent, counts, first: bounds?.first_date ?? null });
      } catch { if (current) setFailed(true); }
    }
    void load();
    return () => { current = false; };
  }, [db, active, year, retry]));

  const report = useMemo(() => data?.year === year
    ? sleepReport(data.records, year, annual ? null : month, active, data.first) : null,
  [data, year, month, annual, active]);
  function select(key: string, showYear = annual, focus: string | null = null) {
    setSelection(key >= latest ? null : key);
    setAnnual(showYear);
    setPoint(focus);
    scroll.current?.scrollTo({ y: 0, animated: false });
  }
  function openMonth(value: number) { select(monthKey(year, value), false); }

  return <SafeAreaView edges={['top', 'bottom']} style={[styles.safe, { backgroundColor: theme.background }]}>
    <PageHeader title="睡眠统计" />
    {failed ? <LoadError title="暂时无法读取睡眠记录" onRetry={() => setRetry(value => value + 1)} />
      : !data || !report ? <PageLoading /> : <ScrollView ref={scroll} contentContainerStyle={settingsLayout.content} showsVerticalScrollIndicator={false}>
        <View style={styles.header}>
          <View style={styles.metrics}>
            {[7, 30].map(days => {
              const stats = recentSleep(data.recent, active, days);
              return <View key={days} style={[styles.metric, { backgroundColor: theme.surface }]}>
                <Text style={[styles.small, { color: theme.secondary }]}>近 {days} 晚平均</Text>
                <Text style={[styles.value, { color: theme.text }]}>{sleepClock(stats.average)}</Text>
                <Text style={[styles.small, { color: theme.secondary }]}>{stats.count} / {days} 晚有记录</Text>
              </View>;
            })}
          </View>
          <PeriodTabs options={[{ value: 'month', label: '月度统计' }, { value: 'year', label: '年度统计' }]}
            selected={annual ? 'year' : 'month'} onSelect={value => select(selected, value === 'year')} />
          <SleepPeriodPicker selected={selected} annual={annual} latest={latest} first={data.first?.slice(0, 7) ?? null}
            counts={data.counts} onSelect={key => select(key)} />
          <SleepTrend report={report} annual={annual} selected={point} onSelect={setPoint}
            onOpen={key => annual ? select(key, false) : router.push(dayRoute(key))} />
        </View>
        <SleepOverview report={report} annual={annual} onMonth={openMonth} onNight={key => select(key.slice(0, 7), false, key)} />
        <View style={[settingsLayout.group, styles.links]}>
          {!!data.first && data.first <= report.end && data.first < active && report.start < active && <SettingRow title="未记录日期"
            description={report.gaps.length ? `缺少 ${report.gaps.length} 晚，点按查看并补记` : '已结束的夜晚均有记录'}
            route={`/sleep-log/missing?start=${report.start}&end=${report.end}` as Href} />}
          {!annual && <SettingRow title="查看本月记录" route={`/sleep-log/history?year=${year}&month=${month}` as Href} />}
        </View>
        {annual && <SleepMonths report={report} active={active} onMonth={openMonth} />}
        {report.current.count > 0 && <Text style={[styles.note, { color: theme.secondary }]}>
          入睡时间按中午 12 点划分，凌晨归入前一晚。作息波动为入睡时间的标准差，越小表示越规律。
        </Text>}
      </ScrollView>}
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  safe: { flex: 1 }, header: { gap: spacing.md },
  metrics: { flexDirection: 'row', gap: spacing.sm },
  metric: { flex: 1, minWidth: 0, paddingHorizontal: spacing.md, paddingVertical: spacing.sm, borderRadius: radii.lg },
  small: { fontSize: 11 },
  value: { marginVertical: 2, fontFamily: fonts.serif, fontSize: 21, fontWeight: '600', fontVariant: ['tabular-nums'] },
  links: { marginTop: spacing.lg }, note: { marginTop: spacing.md, fontSize: 11, lineHeight: 16 },
});
