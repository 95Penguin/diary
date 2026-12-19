import { ReviewLinks } from '@/components/review-links';
import { dayRoute } from '@/utils/review-navigation';
import { router, type Href } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { Moment } from '@/components/annual/months';
import { viewRecords } from '@/components/annual/record-search';
import { EmptyState } from '@/components/empty-state';
import { Activity, Comparison, Frequent } from '@/components/summary-cards';
import { MonthCalendar, WeekBars } from '@/components/summary-days';
import { BottomSheet } from '@/components/ui/bottom-sheet';
import { SectionTitle, SettingRow } from '@/components/ui/settings';
import type { PeriodDays } from '@/database/period-days';
import type { StatisticsOverview, StatisticsTrendItem } from '@/database/statistics-repository';
import { useAppPreferences } from '@/preferences/app-preferences';
import { radii, spacing } from '@/theme/tokens';
import { formatNightTime } from '@/utils/date';
import { localDateKey } from '@/utils/entry-time-range';
import { monthDay, rangeDays, reviewDays } from '@/utils/summary-period';

type Props = {
  overview: StatisticsOverview;
  days: PeriodDays | null;
  selectedDay: string | null;
  onSelectDay: (key: string) => void;
};

function DayDetail({ day, days }: { day: StatisticsTrendItem; days: PeriodDays }) {
  const { readingTheme: theme } = useAppPreferences();
  const moment = days.moments.find(item => item.key === day.key);
  const bedtime = days.bedtimes.get(day.key);
  const items = [
    day.followUps > 0 && day.followUps + ' 条后续',
    day.media > 0 && day.media + ' 个媒体',
    bedtime && '当晚入睡 ' + formatNightTime(day.key, bedtime),
  ].filter(Boolean);
  return <View style={[styles.detail, { borderTopColor: theme.border }]}>
    <View style={[styles.row, styles.dayHeader]} accessibilityLiveRegion="polite">
      <View style={styles.dateGroup}>
        <Pressable accessibilityRole="button" accessibilityLabel={monthDay(day.key) + '日期详情'} hitSlop={6}
          onPress={() => router.push(dayRoute(day.key))}>
          <Text style={[styles.day, { color: theme.accent }]}>{monthDay(day.key)} 详情 ›</Text>
        </Pressable>
        {items.length > 0 && <Text style={[styles.note, { color: theme.secondary }]}>{items.join(' · ')}</Text>}
      </View>
      {day.entries > 0 && <Pressable accessibilityRole="button"
        accessibilityLabel={monthDay(day.key) + '，查看当天 ' + day.entries + ' 条日记'}
        onPress={() => viewRecords(new Date(day.key + 'T12:00:00'))}
        style={({ pressed }) => [styles.action, pressed && styles.pressed]}>
        <Text style={[styles.link, { color: theme.accent }]}>查看 {day.entries} 条日记 ›</Text>
      </Pressable>}
    </View>
    {moment ? <Moment item={moment} /> : <Text style={[styles.placeholder, { color: theme.secondary }]}>
      {day.entries || day.followUps ? '这一天没有可展示的片段' : '这一天没有写日记'}
    </Text>}
  </View>;
}

function sleepHistory(key: string) {
  return ('/sleep-log/history?year=' + key.slice(0, 4) + '&month=' + Number(key.slice(5, 7))) as Href;
}

function PeriodSleep({ days, week, last }: { days: PeriodDays; week: boolean; last: string }) {
  const { readingTheme: theme } = useAppPreferences();
  const [open, setOpen] = useState(false);
  if (!days.sleep) return null;
  const description = days.sleep.count + ' 晚有记录 · 平均入睡 ' + days.sleep.average;
  return <View style={styles.sleep}>
    {week ? <SettingRow title="这一周的睡眠" description={description} onPress={() => setOpen(true)} />
      : <SettingRow title="这个月的睡眠" description={description} route={sleepHistory(last)} />}
    {open && <BottomSheet visible onClose={() => setOpen(false)} scrollable
      backgroundColor={theme.background} contentHeight={68 + days.sleep.count * 44} contentContainerStyle={styles.sheet}>
      <SectionTitle first>这一周的睡眠</SectionTitle>
      {Array.from(days.bedtimes, ([date, time]) => <Pressable key={date} accessibilityRole="button"
        onPress={() => { setOpen(false); router.push(dayRoute(date)); }}
        style={[styles.row, styles.night, { borderTopColor: theme.border }]}>
        <Text style={[styles.day, { color: theme.text }]}>{monthDay(date)}夜</Text>
        <Text style={[styles.day, { color: theme.accent }]}>{formatNightTime(date, time)} ›</Text>
      </Pressable>)}
    </BottomSheet>}
  </View>;
}

export function PeriodStatistics({ overview, days, selectedDay, onSelectDay }: Props) {
  const { readingTheme: theme } = useAppPreferences();
  const { current } = overview;
  const { entries, followUps } = current.totals;
  const week = current.period === 'week';
  const period = week ? '这一周' : '这个月';
  const { active, last } = reviewDays(current, selectedDay);
  const chart = { trend: current.trend, last, selected: active?.key ?? '', onSelect: onSelectDay };
  const hasActivity = entries > 0 || followUps > 0;
  const previous = rangeDays(overview.previous.range);
  const previousCount = overview.previous.totals.entries;
  const from = monthDay(localDateKey(previous.start));
  const to = monthDay(localDateKey(previous.end));

  return <>
    {entries > 0 ? <Activity current={current} /> : followUps > 0
      ? <View style={[styles.card, styles.replies, { backgroundColor: theme.surface }]}>
          <Text style={[styles.day, { color: theme.text }]}>{period}给过去的日记写了 {followUps} 条后续</Text>
        </View>
      : <EmptyState compact title={period + '还没有日记'}
          description={previousCount ? undefined : '点按上方日期，回看其他日子。'}
          action={previousCount ? {
            label: '查看' + from + (from === to ? '' : '至' + to) + '的日记',
            onPress: () => viewRecords(previous.start, previous.end),
          } : undefined} />}
    {(hasActivity || !!selectedDay || !!days?.sleep) && active && days && <>
      <View style={styles.chartHeading}>
        <SectionTitle first>{week && hasActivity ? (entries ? '每天的日记' : '每天的后续') : '按日回看'}</SectionTitle>
        <Text style={[styles.hint, { color: theme.secondary }]}>
          {!hasActivity ? '点按日期查看详情' : week ? '点按日期查看片段' : entries ? '横线越长，日记越多' : '横线越长，后续越多'}
        </Text>
      </View>
      <View style={[styles.card, { backgroundColor: theme.surface }]}>
        {week ? <WeekBars {...chart} /> : <MonthCalendar {...chart} />}
        <DayDetail day={active} days={days} />
      </View>
    </>}
    {days?.sleep && <PeriodSleep days={days} week={week} last={last} />}
    <Frequent current={current} />
    <ReviewLinks current={current} />
    {hasActivity && <Comparison overview={overview} />}
  </>;
}

const styles = StyleSheet.create({
  card: { paddingHorizontal: spacing.md, borderRadius: radii.lg },
  replies: { padding: spacing.lg },
  chartHeading: { marginTop: spacing.xl, flexDirection: 'row', flexWrap: 'wrap', columnGap: spacing.sm, justifyContent: 'space-between' },
  hint: { fontSize: 11, lineHeight: 18, marginBottom: spacing.sm },
  detail: { borderTopWidth: StyleSheet.hairlineWidth, marginHorizontal: spacing.xs },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', columnGap: spacing.sm, minHeight: 44 },
  dayHeader: { flexWrap: 'nowrap' },
  dateGroup: { flex: 1, flexDirection: 'row', alignItems: 'center', columnGap: spacing.sm, flexWrap: 'wrap', paddingVertical: spacing.sm },
  day: { fontSize: 13, fontWeight: '600', lineHeight: 20 },
  action: { minHeight: 44, justifyContent: 'center', marginLeft: 'auto' },
  link: { fontSize: 12, fontWeight: '600' },
  note: { flexShrink: 1, fontSize: 11, lineHeight: 17 },
  placeholder: { fontSize: 12, lineHeight: 18, paddingVertical: spacing.md, textAlign: 'center' },
  sleep: { marginTop: spacing.lg },
  night: { borderTopWidth: StyleSheet.hairlineWidth },
  sheet: { paddingHorizontal: spacing.xl, paddingTop: spacing.xxl },
  pressed: { opacity: 0.62 },
});
