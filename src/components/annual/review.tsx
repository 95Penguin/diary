import type { Href } from 'expo-router';
import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { ReviewMonths, YearMoments } from '@/components/annual/months';
import { viewRecords } from '@/components/annual/record-search';
import { YearHeatmap } from '@/components/annual/year-heatmap';
import { AppDialog } from '@/components/app-dialog';
import { EmptyState } from '@/components/empty-state';
import { SectionTitle, SettingRow } from '@/components/ui/settings';
import type { StatisticsMetricComparison, StatisticsOverview, StatisticsSnapshot } from '@/database/statistics-repository';
import type { AnnualSummary } from '@/hooks/use-period-summary';
import { useAppPreferences } from '@/preferences/app-preferences';
import { fonts, radii, spacing } from '@/theme/tokens';
import { annualActivity } from '@/utils/annual-review';
import { shareAnnualReview } from '@/utils/annual-review-export';
import { dateKey } from '@/utils/date';
import { localDateKey } from '@/utils/entry-time-range';
import { monthDay, rangeDays } from '@/utils/summary-period';

type ReviewProps = { overview: StatisticsOverview; annual: AnnualSummary };

function Activity({ current, annual }: { current: StatisticsSnapshot; annual: AnnualSummary }) {
  const { readingTheme: theme } = useAppPreferences();
  const { start, end } = rangeDays(current.range);
  const { activeDays, longestStreak, streakStart, streakEnd } = useMemo(() => annualActivity(annual.heatmap), [annual.heatmap]);
  const { busiestDay, totalCharacters } = current.highlights;
  const partial = end.getMonth() < 11 || end.getDate() < 31;
  const sub = [current.totals.entries + ' 条记录', totalCharacters.toLocaleString('zh-CN') + ' 字',
    current.totals.media + ' 个媒体', current.totals.followUps + ' 条后续'];
  return <View style={[styles.card, { backgroundColor: theme.surface }]}>
    <Pressable accessibilityRole="button" accessibilityHint="查看这段时间的所有日记"
      onPress={() => viewRecords(start, end)} style={({ pressed }) => [styles.intro, pressed && styles.pressed]}>
      <View style={styles.row}>
        <Text style={[styles.heading, { color: theme.text }]}>{partial ? '截至' + monthDay(localDateKey(end)) : '这一年'}，记录了{' '}
          <Text style={[styles.number, { color: theme.accent }]}>{activeDays}</Text> 天</Text>
        <Text style={[styles.arrow, { color: theme.accent }]}>›</Text>
      </View>
      <View style={styles.stats}>
        {sub.map(label => <Text key={label} style={[styles.note, { color: theme.secondary }]}>{label}</Text>)}
      </View>
    </Pressable>
    {streakStart && streakEnd && longestStreak > 1 && <ActivityRow title="最长连续记录"
      text={monthDay(streakStart) + ' – ' + monthDay(streakEnd) + ' · ' + longestStreak + ' 天'}
      onPress={() => viewRecords(new Date(streakStart + 'T12:00:00'), new Date(streakEnd + 'T12:00:00'))} />}
    {busiestDay && <ActivityRow title="记录最多的一天"
      text={monthDay(busiestDay.key) + ' · ' + busiestDay.count + ' 条'}
      onPress={() => viewRecords(new Date(busiestDay.key + 'T12:00:00'))} />}
  </View>;
}

function ActivityRow({ title, text, onPress }: { title: string; text: string; onPress: () => void }) {
  const { readingTheme: theme } = useAppPreferences();
  return <Pressable accessibilityRole="button" onPress={onPress}
    style={({ pressed }) => [styles.row, styles.activity, { borderTopColor: theme.border }, pressed && styles.pressed]}>
    <Text style={[styles.title, { color: theme.text }]}>{title}</Text>
    <Text style={[styles.value, { color: theme.accent }]}>{text}  ›</Text>
  </Pressable>;
}

const groups = [
  { key: 'tags', kind: 'tag', title: '标签' },
  { key: 'locations', kind: 'location', title: '地点' },
  { key: 'moods', kind: 'mood', title: '心情' },
] as const;

function Frequent({ current }: { current: StatisticsSnapshot }) {
  const { readingTheme: theme } = useAppPreferences();
  const [selected, setSelected] = useState<string | null>(null);
  const { start, end } = rangeDays(current.range);
  const available = groups.filter(({ key }) => current.rankings[key].length);
  const group = available.find(item => item.key === selected) ?? available[0];
  if (!group) return null;
  const items = current.rankings[group.key];
  return <>
    <SectionTitle>常出现的内容</SectionTitle>
    <View style={[styles.card, styles.first, { backgroundColor: theme.surface }]}>
      <View style={styles.groups} accessibilityRole="tablist">
        {available.map(({ key, title }) => <Pressable accessibilityRole="tab" key={key}
          accessibilityState={{ selected: group.key === key }} onPress={() => setSelected(key)}
          style={[styles.tab, { borderBottomColor: group.key === key ? theme.accent : 'transparent' }]}>
          <Text style={[styles.tabLabel, { color: group.key === key ? theme.accent : theme.secondary }]}>{title} {current.unique[key]}</Text>
        </Pressable>)}
      </View>
      {items.map(({ label, count }) => <Pressable key={label} accessibilityRole="button"
        accessibilityLabel={label + '，查看 ' + count + ' 条记录'}
        onPress={() => viewRecords(start, end, { kind: group.kind, value: label })}
        style={({ pressed }) => [styles.row, styles.rank, pressed && styles.pressed]}>
        <Text style={[styles.title, styles.name, { color: theme.text }]} numberOfLines={1}>{label}</Text>
        <View style={[styles.track, { backgroundColor: theme.border }]}>
          <View style={[styles.fill, { backgroundColor: theme.accent, width: `${count / items[0].count * 100}%` }]} />
        </View>
        <Text style={[styles.value, styles.rankCount, { color: theme.accent }]}>{count}  ›</Text>
      </Pressable>)}
    </View>
  </>;
}

const metrics = [
  ['entries', '日记'], ['media', '媒体'], ['followUps', '后续'],
  ['tags', '标签次数'], ['locations', '有地点的日记'], ['moods', '有心情的日记'],
] as const;

function change({ difference, percentChange }: StatisticsMetricComparison) {
  if (difference === 0) return '持平';
  const amount = (difference > 0 ? '+' : '−') + Math.abs(difference);
  if (percentChange === null) return amount;
  const rate = Math.abs(percentChange);
  return amount + ' (' + (rate < 0.1 ? '<0.1' : Number(rate.toFixed(rate < 1 ? 1 : 0))) + '%)';
}

function Comparison({ overview }: { overview: StatisticsOverview }) {
  const { readingTheme: theme } = useAppPreferences();
  const { current, comparison } = overview;
  const { end } = rangeDays(current.range);
  const partial = end.getMonth() < 11 || end.getDate() < 31;
  const { latestWritingTime, longestEntry } = current.highlights;
  return <>
    <SectionTitle>{partial ? '与去年同期相比' : '与上一年相比'}</SectionTitle>
    <View style={[styles.card, styles.table, { backgroundColor: theme.surface }]}>
      <View style={styles.row}>
        <Text style={[styles.cell, { color: theme.secondary }]}>项目</Text>
        <Text style={[styles.column, { color: theme.secondary }]}>{end.getFullYear()}</Text>
        <Text style={[styles.column, { color: theme.secondary }]}>{end.getFullYear() - 1}</Text>
        <Text style={[styles.delta, { color: theme.secondary }]}>增减</Text>
      </View>
      {metrics.map(([key, title]) => <View key={key} style={styles.row}>
        <Text style={[styles.cell, { color: theme.text }]}>{title}</Text>
        <Text style={[styles.column, styles.strong, { color: theme.accent }]}>{comparison[key].current}</Text>
        <Text style={[styles.column, { color: theme.secondary }]}>{comparison[key].previous}</Text>
        <Text style={[styles.delta, { color: theme.secondary }]}>{change(comparison[key])}</Text>
      </View>)}
      {current.totals.entries > 0 && <View style={[styles.details, { borderTopColor: theme.border }]}>
        <Text style={[styles.note, { color: theme.secondary }]}>{[
          latestWritingTime && '最晚落笔 ' + latestWritingTime,
          longestEntry && '最长一篇 ' + monthDay(dateKey(longestEntry.occurredAt)) + ' · ' + longestEntry.characters + ' 字',
        ].filter(Boolean).join('　')}</Text>
      </View>}
    </View>
    <Text style={[styles.note, styles.first, { color: theme.secondary }]}>字数只统计正文。后续及其媒体按添加日期统计。</Text>
  </>;
}

export function AnnualReview({ overview, annual, chooseYear }: ReviewProps & { chooseYear: () => void }) {
  const { current } = overview;
  const { entries, followUps } = current.totals;
  const { readingTheme: theme } = useAppPreferences();
  const year = new Date(current.range.start).getFullYear();
  const hasActivity = entries > 0 || followUps > 0;
  return <>
    {entries ? <>
      <Activity current={current} annual={annual} />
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
  intro: { paddingVertical: spacing.md, gap: spacing.xs },
  stats: { flexDirection: 'row', flexWrap: 'wrap', columnGap: spacing.md, rowGap: 2 },
  heading: { flexShrink: 1, fontSize: 15, fontFamily: fonts.serif, fontWeight: '600' },
  number: { fontSize: 24, fontWeight: '600', fontVariant: ['tabular-nums'] },
  row: { flexDirection: 'row', gap: spacing.sm, alignItems: 'center', justifyContent: 'space-between' },
  title: { fontSize: 12, lineHeight: 18, flexShrink: 1 },
  value: { fontSize: 11, fontWeight: '600', textAlign: 'right', flexShrink: 1 },
  arrow: { fontSize: 18 },
  note: { fontSize: 11, lineHeight: 18 },
  activity: { minHeight: 44, paddingVertical: spacing.xs, flexWrap: 'wrap', borderTopWidth: StyleSheet.hairlineWidth },
  groups: { flexDirection: 'row', gap: spacing.lg },
  tab: { minHeight: 42, alignItems: 'center', justifyContent: 'center', borderBottomWidth: 2, flexShrink: 1 },
  tabLabel: { fontSize: 12, fontWeight: '600' },
  rank: { minHeight: 44 },
  rankCount: { minWidth: 42, fontVariant: ['tabular-nums'] },
  name: { width: '38%' },
  track: { flex: 1, height: 6, borderRadius: radii.pill },
  fill: { height: 6, minWidth: 2, borderRadius: radii.pill },
  table: { marginTop: spacing.xs, paddingVertical: spacing.md, gap: spacing.sm },
  cell: { flex: 1, fontSize: 11, lineHeight: 17 },
  column: { width: '16%', fontSize: 11, textAlign: 'right', fontVariant: ['tabular-nums'] },
  delta: { width: '31%', fontSize: 10, lineHeight: 15, textAlign: 'right', fontVariant: ['tabular-nums'] },
  strong: { fontWeight: '600' },
  details: { paddingTop: spacing.sm, borderTopWidth: StyleSheet.hairlineWidth },
  sleep: { marginTop: spacing.lg },
  pressed: { opacity: 0.65 },
});
