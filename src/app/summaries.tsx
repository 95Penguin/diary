import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AnnualReview, ExportReview } from '@/components/annual/review';
import { YearPickerSheet } from '@/components/annual/year-picker-sheet';
import { LoadError, PageLoading } from '@/components/empty-state';
import { PeriodStatistics } from '@/components/period-statistics';
import { IconButton } from '@/components/ui/buttons';
import { PageHeader } from '@/components/ui/page-header';
import { PeriodTabs } from '@/components/ui/period-tabs';
import { getStatisticsRange, type StatisticsPeriod } from '@/database/statistics-repository';
import { usePeriodSummary } from '@/hooks/use-period-summary';
import { useAppPreferences } from '@/preferences/app-preferences';
import { fonts, spacing } from '@/theme/tokens';
import { initialReviewYear, moveAnchor } from '@/utils/summary-period';

const PERIODS: { value: StatisticsPeriod; label: string }[] = [
  { value: 'week', label: '周总结' },
  { value: 'month', label: '月总结' },
  { value: 'year', label: '年度回顾' },
];

function validPeriod(value: string | string[] | undefined): StatisticsPeriod {
  return value === 'week' || value === 'year' ? value : 'month';
}

function formatRange(period: StatisticsPeriod, start: string, end: string) {
  const from = new Date(start);
  const to = new Date(end);
  to.setMilliseconds(to.getMilliseconds() - 1);
  if (period === 'year') return `${from.getFullYear()} 年`;
  if (period === 'month') return `${from.getFullYear()} 年 ${from.getMonth() + 1} 月`;
  return `${from.getMonth() + 1}月${from.getDate()}日 – ${to.getMonth() + 1}月${to.getDate()}日`;
}

export default function SummariesScreen() {
  const params = useLocalSearchParams<{ period?: string; year?: string }>();
  const { readingTheme: theme } = useAppPreferences();
  const [period, setPeriod] = useState(() => validPeriod(params.period));
  const [year, setYear] = useState(() => initialReviewYear(params.year, new Date().getFullYear()));
  const [anchor, setAnchor] = useState(() => period === 'year' ? new Date(year, 0, 1, 12) : new Date());
  const [picker, setPicker] = useState(false);
  const [exporting, setExporting] = useState(false);
  const { summary, failed, refreshing, retry } = usePeriodSummary(period, anchor);
  const { start, end } = getStatisticsRange(period, anchor);
  const years = summary?.annual?.years ?? [];
  const hasData = !!summary && (summary.overview.current.totals.entries > 0 || summary.overview.current.totals.followUps > 0);
  const canExport = !!summary?.annual && hasData && !failed && !refreshing;

  function selectYear(value: number) {
    setPicker(false);
    if (value !== year) {
      setYear(value);
      setAnchor(new Date(value, 0, 1, 12));
    }
  }

  function arrow(delta: -1 | 1) {
    const nextYear = delta > 0 ? years.find(option => option.year > year)
      : years[years.findIndex(option => option.year === year) - 1];
    const disabled = period === 'year' && !nextYear;
    return <IconButton accessibilityLabel={(delta > 0 ? '下' : '上') + (period === 'year' ? '一年' : period === 'month' ? '个月' : '一周')}
      disabled={disabled} accessibilityState={{ disabled }} onPress={() => {
        if (period !== 'year') setAnchor(value => moveAnchor(period, value, delta));
        else if (nextYear) selectYear(nextYear.year);
      }} style={[styles.arrow, { backgroundColor: theme.surface }]}>
      <Text style={[styles.arrowText, { color: theme.accent }]} maxFontSizeMultiplier={1.4}>{delta > 0 ? '›' : '‹'}</Text>
    </IconButton>;
  }

  return <SafeAreaView edges={['top', 'bottom']} style={[styles.safe, { backgroundColor: theme.background }]}>
    <PageHeader title="时光总结" action={canExport ? {
      label: '导出', accessibilityLabel: '导出年度回顾', onPress: () => setExporting(true),
    } : undefined} />
    <View style={styles.header}>
      <PeriodTabs options={PERIODS} selected={period} onSelect={next => {
        setAnchor(next === 'year' ? new Date(year, 0, 1, 12) : new Date());
        setPeriod(next);
      }} />
      <View style={styles.navigation}>
        {arrow(-1)}
        <Pressable accessibilityLabel={period === 'year' ? '选择回顾年份，当前' + year + '年' : undefined}
          accessibilityRole={period === 'year' ? 'button' : 'header'} disabled={period !== 'year' || !years.length}
          onPress={() => setPicker(true)} style={styles.period}>
          <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.title, { color: theme.text }]}>
            {formatRange(period, start, end)}
          </Text>
        </Pressable>
        {arrow(1)}
      </View>
    </View>
    {failed ? <LoadError title="时光总结暂时没有加载出来" onRetry={retry} />
      : !summary ? <PageLoading /> :
      <ScrollView key={summary.key} showsVerticalScrollIndicator={false} contentContainerStyle={styles.scroll}>
        {summary.annual
          ? <AnnualReview overview={summary.overview} annual={summary.annual} chooseYear={() => setPicker(true)} />
          : <PeriodStatistics overview={summary.overview} />}
      </ScrollView>}
    {picker && <YearPickerSheet visible title="选择回顾年份" options={years} year={year}
      onSelect={selectYear} onClose={() => setPicker(false)} />}
    {exporting && canExport && summary?.annual &&
      <ExportReview overview={summary.overview} annual={summary.annual} close={() => setExporting(false)} />}
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  header: { marginHorizontal: spacing.xl, marginTop: spacing.sm, gap: spacing.sm, marginBottom: spacing.sm },
  navigation: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  arrow: { width: 40, height: 40 },
  arrowText: { fontSize: 23, lineHeight: 26 },
  period: { flex: 1, minHeight: 44, marginHorizontal: spacing.md, alignItems: 'center', justifyContent: 'center' },
  title: { fontFamily: fonts.serif, fontSize: 16, fontWeight: '600' },
  scroll: { paddingHorizontal: spacing.xl, paddingBottom: spacing.xxxl },
});
