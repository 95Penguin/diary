import { router } from 'expo-router';
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { summaryRoute } from '@/utils/review-navigation';
import { viewRecords } from '@/components/annual/record-search';
import { MediaThumbnail } from '@/components/media-view';
import { SectionTitle } from '@/components/ui/settings';
import type { PeriodMoment } from '@/database/period-moments';
import type { AnnualMonthMoment, AnnualReviewMoment, StatisticsSnapshot } from '@/database/statistics-repository';
import { useAppPreferences } from '@/preferences/app-preferences';
import { radii, spacing } from '@/theme/tokens';
import { dateKey, formatTime } from '@/utils/date';
import { monthDay, reviewMonthIndex, reviewMonths } from '@/utils/summary-period';

export function Moment({ item }: { item: AnnualMonthMoment | AnnualReviewMoment | PeriodMoment }) {
  const { readingTheme: theme, readingBodyStyle, readingFontFamily, fontScale } = useAppPreferences();
  const thumbnail = 'thumbnail' in item && item.thumbnail;
  const daily = 'kind' in item;
  const title = 'label' in item ? item.label : item.favorite ? '我的收藏'
    : daily ? item.kind === 'followUp' ? '后续' : '日记' : '本月一刻';
  const details = [daily ? formatTime(item.occurredAt) : monthDay(dateKey(item.occurredAt)), 'characters' in item && item.characters + ' 字',
    item.media > 0 && item.media + ' 个媒体'].filter(Boolean).join(' · ');
  return <Pressable accessibilityRole="button" accessibilityHint="打开日记原文"
    onPress={() => router.push({ pathname: '/entry/[id]', params: { id: item.id, ...(daily && item.followUpId ? { followUpId: item.followUpId } : {}) } })}
    style={({ pressed }) => [styles.moment, pressed && styles.pressed]}>
    <View style={styles.copy}>
      <View style={styles.row}>
        <Text style={[styles.tag, { color: theme.accent }]}>{title}</Text>
        <Text style={[styles.caption, { color: theme.secondary }]}>{details}</Text>
      </View>
      <Text numberOfLines={3} style={[styles.excerpt, {
        color: readingBodyStyle.color, fontSize: 14 * fontScale, fontFamily: readingFontFamily,
        lineHeight: 22 * fontScale * readingBodyStyle.lineHeightMultiplier, letterSpacing: readingBodyStyle.letterSpacing,
      }]}>{item.content.trim() || (daily && item.kind === 'followUp' ? '查看这条后续' : '查看这一天的影像')}</Text>
    </View>
    {thumbnail && <MediaThumbnail key={thumbnail.uri} media={thumbnail} style={styles.thumbnail} />}
    <Text style={[styles.arrow, { color: theme.secondary }]}>›</Text>
  </Pressable>;
}

export function YearMoments({ items }: { items: AnnualReviewMoment[] }) {
  const { readingTheme: theme } = useAppPreferences();
  if (!items.length) return null;
  return <>
    <SectionTitle>这一年的代表时刻</SectionTitle>
    <View style={[styles.card, { backgroundColor: theme.surface }]}>
      {items.map((item, index) => <View key={item.id}>
        {index > 0 && <View style={[styles.line, { backgroundColor: theme.border }]} />}
        <Moment item={item} />
      </View>)}
    </View>
  </>;
}

export function ReviewMonths({ current, moments }: { current: StatisticsSnapshot; moments: AnnualMonthMoment[] }) {
  const { readingTheme: theme } = useAppPreferences();
  const [selected, setSelected] = useState<string | null>(null);
  const months = reviewMonths(current);
  const month = months[reviewMonthIndex(months, selected)];
  if (!month) return null;
  const choice = moments.find(moment => moment.key === month.key);
  const max = Math.max(...months.map(item => item.entries), 1);
  return <>
    <SectionTitle>每月回看</SectionTitle>
    <View style={[styles.card, { backgroundColor: theme.surface }]}>
      <View style={styles.chart}>
        {current.trend.map((item, index) => {
          const active = month.key === item.key;
          const future = index >= months.length;
          const count = index + 1;
          const color = active ? theme.accent : theme.secondary;
          return <Pressable key={item.key} accessibilityRole="button" disabled={future}
            accessibilityState={{ selected: active, disabled: future }}
            accessibilityLabel={count + '月，' + (future ? '尚未到来' : item.entries + '条记录')}
            onPress={() => setSelected(item.key)} style={styles.column}>
            <View style={[styles.bar, {
              height: item.entries && !future ? Math.max(5, 62 * item.entries / max) : 2,
              backgroundColor: future ? theme.border : theme.accent, opacity: active || future ? 1 : 0.34,
            }]} />
            <Text maxFontSizeMultiplier={1.4} style={[styles.tick, { color, opacity: future ? 0.5 : 1 }, active && styles.active]}>{count}</Text>
          </Pressable>;
        })}
      </View>
      <View style={styles.navigation}>
        <Pressable accessibilityRole="button" accessibilityLabel="上一个月" disabled={month.month === 1}
          style={styles.step} onPress={() => setSelected(months[month.month - 2].key)}>
          <Text style={[styles.arrow, { color: theme.accent, opacity: month.month === 1 ? 0.25 : 1 }]}>‹</Text>
        </Pressable>
        <Text accessibilityLiveRegion="polite" style={[styles.selected, { color: theme.text }]}>
          {month.month} 月 · {month.entries} 条记录
        </Text>
        <Pressable accessibilityRole="button" accessibilityLabel="下一个月" disabled={month.month === months.length}
          style={styles.step} onPress={() => setSelected(months[month.month].key)}>
          <Text style={[styles.arrow, { color: theme.accent, opacity: month.month === months.length ? 0.25 : 1 }]}>›</Text>
        </Pressable>
      </View>
      <View style={[styles.line, { backgroundColor: theme.border }]} />
      {choice ? <Moment item={choice} /> : <Text style={[styles.empty, { color: theme.secondary }]}>
        {month.entries ? '这个月没有可推荐的日记' : '这个月没有写日记'}
      </Text>}
      <View style={[styles.row, styles.monthFooter, { borderTopColor: theme.border }]}>
        <Text style={[styles.caption, { color: theme.secondary }]}>{month.followUps} 条后续 · {month.media} 个媒体</Text>
        <Pressable accessibilityRole="button" onPress={() => router.push(summaryRoute('month', month.key + '-01'))} style={styles.all}>
          <Text style={[styles.link, { color: theme.accent }]}>月总结 ›</Text>
        </Pressable>
        {month.entries > 0 && <Pressable accessibilityRole="button" onPress={() => viewRecords(month.start, month.end)}
          style={({ pressed }) => [styles.all, pressed && styles.pressed]}>
          <Text style={[styles.link, { color: theme.accent }]}>查看 {month.month} 月记录 ›</Text>
        </Pressable>}
      </View>
    </View>
  </>;
}

const styles = StyleSheet.create({
  card: { marginTop: spacing.xs, borderRadius: radii.lg, paddingHorizontal: spacing.lg },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: spacing.sm, rowGap: spacing.xs },
  chart: { flexDirection: 'row', paddingTop: spacing.lg },
  column: { flex: 1, alignItems: 'center', justifyContent: 'flex-end', minHeight: 84 },
  bar: { width: '54%', maxWidth: 23, borderRadius: 3 },
  tick: { fontSize: 10, marginTop: 6, fontVariant: ['tabular-nums'] },
  active: { fontWeight: '700' },
  navigation: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  step: { width: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  arrow: { fontSize: 20 },
  selected: { fontSize: 12, fontWeight: '600', minWidth: '45%', textAlign: 'center', flexShrink: 1 },
  moment: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.md },
  copy: { flex: 1, minWidth: 0 },
  tag: { fontSize: 11, fontWeight: '600' },
  caption: { fontSize: 10, lineHeight: 16, flexShrink: 1 },
  excerpt: { marginTop: spacing.xs },
  thumbnail: { width: 62, height: 62, borderRadius: radii.sm },
  empty: { fontSize: 12, paddingVertical: spacing.lg, textAlign: 'center' },
  line: { height: StyleSheet.hairlineWidth },
  monthFooter: { borderTopWidth: StyleSheet.hairlineWidth, justifyContent: 'space-between', minHeight: 44 },
  all: { minHeight: 44, justifyContent: 'center', marginLeft: 'auto' },
  link: { fontSize: 11, fontWeight: '600' },
  pressed: { opacity: 0.6 },
});
