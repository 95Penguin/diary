import { ReviewLinks } from '@/components/review-links';
import type { Href } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';

import { ReviewMonths, YearMoments } from '@/components/annual/months';
import { YearHeatmap } from '@/components/annual/year-heatmap';
import { AppDialog } from '@/components/app-dialog';
import { EmptyState } from '@/components/empty-state';
import { Activity, Comparison, Frequent } from '@/components/summary-cards';
import { SectionTitle, SettingRow } from '@/components/ui/settings';
import type { StatisticsOverview } from '@/database/statistics-repository';
import type { AnnualSummary } from '@/hooks/use-period-summary';
import { useAppPreferences } from '@/preferences/app-preferences';
import { radii, spacing } from '@/theme/tokens';
import { shareAnnualReview } from '@/utils/annual-review-export';

type ReviewProps = { overview: StatisticsOverview; annual: AnnualSummary };

export function AnnualReview({ overview, annual, chooseYear }: ReviewProps & { chooseYear: () => void }) {
  const { current } = overview;
  const { entries, followUps } = current.totals;
  const { readingTheme: theme } = useAppPreferences();
  const year = new Date(current.range.start).getFullYear();
  const hasActivity = entries > 0 || followUps > 0;
  return <>
    {entries ? <>
      <Activity current={current} heatmap={annual.heatmap} />
      <ReviewMonths current={current} moments={annual.months} />
      <SectionTitle>全年足迹</SectionTitle>
      <View style={styles.first}><YearHeatmap year={year} data={annual.heatmap} /></View>
      <YearMoments items={annual.moments} />
      <Frequent current={current} />
    </> : followUps ? <View style={[styles.card, styles.table, { backgroundColor: theme.surface }]}>
      <Text style={[styles.title, { color: theme.text }]}>这一年没有新日记，给过去的记录写了 {followUps} 条后续。</Text>
    </View> : <EmptyState compact title={year + ' 年还没有日记'} description="写下日记后，这里会按月整理你的记录。"
      action={annual.years.some(option => option.count) ? { label: '查看其他年份', onPress: chooseYear } : undefined} />}
    {annual.sleep && <View style={styles.sleep}>
      <SettingRow title="这一年的睡眠" description={annual.sleep.count + ' 晚有记录 · 平均入睡 ' + annual.sleep.average}
        route={('/sleep-log/stats?year=' + year) as Href} />
    </View>}
    <ReviewLinks current={current} />
    {hasActivity && <Comparison overview={overview} />}
  </>;
}

export function ExportReview({ overview, annual, close }: ReviewProps & { close: () => void }) {
  const year = new Date(overview.current.range.start).getFullYear();
  return <AppDialog visible title={'导出 ' + year + ' 年度回顾？'}
    message="生成一份 Markdown 文件，包含统计数字和代表日期。不会包含日记原文、照片、具体地点、标签、心情或睡眠信息。"
    onClose={close} actions={[
      { label: '取消', onPress: close },
      { label: '生成并分享', tone: 'primary', onPress: async () => {
        await shareAnnualReview(overview.current, annual.heatmap, annual.moments);
        close();
      } },
    ]} />;
}

const styles = StyleSheet.create({
  first: { marginTop: spacing.xs },
  card: { paddingHorizontal: spacing.lg, borderRadius: radii.lg },
  table: { marginTop: spacing.xs, paddingVertical: spacing.md },
  title: { fontSize: 12, lineHeight: 18 },
  sleep: { marginTop: spacing.lg },
});
