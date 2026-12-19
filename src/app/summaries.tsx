import { useLocalSearchParams } from 'expo-router';
import { useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AnnualReview, ExportReview } from '@/components/annual/review';
import { YearPickerSheet } from '@/components/annual/year-picker-sheet';
import { LoadError, PageLoading } from '@/components/empty-state';
import { PeriodStatistics } from '@/components/period-statistics';
import { SummaryDateSheet } from '@/components/summary-date-sheet';
import { IconButton } from '@/components/ui/buttons';
import { PageHeader } from '@/components/ui/page-header';
import { PeriodTabs } from '@/components/ui/period-tabs';
import { getStatisticsRange, type StatisticsPeriod } from '@/database/statistics-repository';
import { usePeriodSummary } from '@/hooks/use-period-summary';
import { useAppPreferences } from '@/preferences/app-preferences';
import { fonts, spacing } from '@/theme/tokens';
import { localDateKey, parseLocalDateKey } from '@/utils/entry-time-range';
import { adjacentSummaryDate, FIRST_SUMMARY_YEAR, summaryPeriodLabel } from '@/utils/summary-navigation';
import { reviewDate } from '@/utils/review-navigation';
import { initialReviewYear } from '@/utils/summary-period';

const PERIODS: { value: StatisticsPeriod; label: string }[] = [
  { value: 'week', label: '周总结' },
  { value: 'month', label: '月总结' },
  { value: 'year', label: '年度回顾' },
];

function validPeriod(value: string | string[] | undefined): StatisticsPeriod {
  return value === 'week' || value === 'year' ? value : 'month';
}

// Keep the read key stable when picking another day in the same period.
function useSummaryForRange(period: StatisticsPeriod, start: string) {
  const anchor = useMemo(() => new Date(start), [start]);
  return usePeriodSummary(period, anchor);
}

export default function SummariesScreen() {
  const params = useLocalSearchParams<{ period?: string; year?: string; date?: string }>();
  const { readingTheme: theme } = useAppPreferences();
  const [period, setPeriod] = useState(() => validPeriod(params.period));
  const [year, setYear] = useState(() => initialReviewYear(params.year, new Date().getFullYear()));
  // Week and month share a date. A day the user explicitly picked takes
  // precedence over a page reached via the arrows. The annual tab stays independent.
  const requested = reviewDate(params.date, localDateKey(new Date()));
  const [pageDate, setPageDate] = useState<string | null>(requested);
  const [selectedDay, setSelectedDay] = useState<string | null>(requested);
  const [picker, setPicker] = useState(false);
  const [exporting, setExporting] = useState(false);
  const today = new Date();
  const key = selectedDay ?? pageDate;
  const focus = key && key <= localDateKey(today) ? parseLocalDateKey(key) ?? today : today;
  const anchor = period === 'year' ? new Date(year, 0, 1) : focus;
  const { start, end } = getStatisticsRange(period, anchor);
  const { summary, failed, refreshing, retry } = useSummaryForRange(period, start);
  const current = Date.parse(end) > today.getTime();
  const label = summaryPeriodLabel(period, anchor, today);
  const pickerLabel = period === 'year' ? '选择回顾年份' : period === 'month' ? '选择月份' : '选择日期，查看所在周';
  const resetLabel = period === 'week' ? '本周' : '本月';
  const years = summary?.annual?.years ?? [];
  const hasData = !!summary && (summary.overview.current.totals.entries > 0 || summary.overview.current.totals.followUps > 0);
  const canExport = !!summary?.annual && hasData && !failed && !refreshing;

  function selectYear(value: number) {
    setPicker(false);
    if (value <= today.getFullYear()) setYear(value);
  }

  function goTo(date: Date | null) {
    setPageDate(date ? localDateKey(date) : null);
    setSelectedDay(null);
  }

  function selectDate(value: Date) {
    setPicker(false);
    const target = localDateKey(value);
    if (target > localDateKey(today)) return;
    if (period === 'week') setSelectedDay(target);
    else if (target !== localDateKey(focus)) goTo(value);
  }

  function arrow(delta: -1 | 1) {
    const nextYear = delta > 0 ? years.find(option => option.year > year)
      : years.filter(option => option.year < year).at(-1);
    const disabled = period === 'year' ? !nextYear : delta === 1 ? current : Date.parse(start) <= new Date(FIRST_SUMMARY_YEAR, 0, 1).getTime();
    return <IconButton accessibilityLabel={(delta > 0 ? '下' : '上') + (period === 'year' ? '一年' : period === 'month' ? '个月' : '一周')}
      disabled={disabled} accessibilityState={{ disabled }} onPress={() => {
        if (disabled) return;
        if (period !== 'year') goTo(adjacentSummaryDate(period, focus, delta, today));
        else if (nextYear) selectYear(nextYear.year);
      }} style={[styles.arrow, { backgroundColor: theme.surface }]}>
      <Text style={[styles.arrowText, { color: theme.accent }]} maxFontSizeMultiplier={1.4}>{delta > 0 ? '›' : '‹'}</Text>
    </IconButton>;
  }

  return <SafeAreaView edges={['top', 'bottom']} style={[styles.safe, { backgroundColor: theme.background }]}>
    <PageHeader title="时光总结" action={canExport ? {
      label: '导出', accessibilityLabel: '导出年度回顾', onPress: () => setExporting(true),
    } : period !== 'year' && !current ? {
      label: '回到' + resetLabel, onPress: () => goTo(null),
    } : undefined} />
    <View style={styles.header}>
      <PeriodTabs options={PERIODS} selected={period} onSelect={setPeriod} />
      <View style={styles.navigation}>
        {arrow(-1)}
        <Pressable accessibilityRole="button" accessibilityLabel={pickerLabel + '，当前' + label}
          disabled={period === 'year' && !years.length} onPress={() => setPicker(true)} style={styles.period}>
          {label.split(' – ').map((part, index) => (
            <Text key={part} adjustsFontSizeToFit numberOfLines={1} style={[styles.title, { color: theme.text }]}>
              {index ? ' – ' : ''}{part}
            </Text>
          ))}
        </Pressable>
        {arrow(1)}
      </View>
    </View>
    {failed ? <LoadError title="时光总结暂时没有加载出来" onRetry={retry} />
      : !summary ? <PageLoading /> :
      <ScrollView key={summary.key} showsVerticalScrollIndicator={false} contentContainerStyle={styles.scroll}>
        {summary.annual
          ? <AnnualReview overview={summary.overview} annual={summary.annual} chooseYear={() => setPicker(true)} />
          : <PeriodStatistics overview={summary.overview} days={summary.days}
              selectedDay={selectedDay} onSelectDay={setSelectedDay} />}
      </ScrollView>}
    {picker && (period === 'year'
      ? <YearPickerSheet visible title="选择回顾年份" options={years} year={year}
          onSelect={selectYear} onClose={() => setPicker(false)} />
      : <SummaryDateSheet period={period} value={focus} today={today}
          onSelect={selectDate} onClose={() => setPicker(false)} />)}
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
  period: { flex: 1, minWidth: 0, minHeight: 44, marginHorizontal: spacing.sm,
    flexDirection: 'row', flexWrap: 'wrap', alignContent: 'center', alignItems: 'center', justifyContent: 'center', columnGap: 3 },
  title: { maxWidth: '100%', fontFamily: fonts.serif, fontSize: 16, fontWeight: '600', textAlign: 'center' },
  scroll: { paddingHorizontal: spacing.xl, paddingBottom: spacing.xxxl },
});
