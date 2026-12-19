import { useState } from 'react';
import { router } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { ButtonLabel, SecondaryButton } from '@/components/ui/buttons';
import type { TimePixelCategory, TimePixelKind, TimePixelRange } from '@/database/time-pixel-repository';
import { useAppPreferences } from '@/preferences/app-preferences';
import { fonts, radii, spacing } from '@/theme/tokens';
import { weekdayLabel } from '@/utils/date';
import { dayRoute, reviewRoute, summaryRoute } from '@/utils/review-navigation';
import { timePixelColor } from '@/utils/time-pixel-colors';
import type { PixelGroup } from '@/utils/time-pixel-display';

type Props = {
  group: PixelGroup;
  today: string;
  ranges: TimePixelRange[];
  categories: Map<string, TimePixelCategory>;
  onCreate: (kind: TimePixelKind, date: string, source?: TimePixelRange) => void;
  onEdit: (range: TimePixelRange) => void;
  onRemove: (range: TimePixelRange) => void;
  onExpand: (unit: 'month' | 'day') => void;
  fromDay: boolean;
};

export function PixelDetail({ group, today, ranges, categories, onCreate, onEdit, onRemove, onExpand, fromDay }: Props) {
  const { readingTheme: theme } = useAppPreferences();
  const [limit, setLimit] = useState(8);
  const start = group.startDate;
  const end = group.endDate > today ? today : group.endDate;
  const day = group.key.length === 10;
  const year = group.key.length === 4;
  const title = day ? start.replace(/-/g, '/') + ' ' + weekdayLabel(start + 'T12:00:00')
    : year ? group.key + ' 年' : start.slice(0, 4) + ' 年 ' + Number(start.slice(5, 7)) + ' 月';
  const stats = [...group.counts].filter(([id]) => categories.has(id)).sort((a, b) => b[1] - a[1]);
  function link(label: string, onPress: () => void, danger = false) {
    return <Pressable accessibilityRole="button" onPress={onPress} style={styles.link}>
      <Text style={[styles.action, { color: danger ? theme.danger : theme.accent }]}>{label}</Text>
    </Pressable>;
  }

  return <>
    <Text style={[styles.title, { color: theme.text }]}>{title}</Text>
    {!day && <>
      <Text style={[styles.hint, { color: theme.secondary }]}>
        {start.replace(/-/g, '/')} – {end.replace(/-/g, '/')} · 未标记 {group.counts.get('__unknown') ?? 0} 天
      </Text>
      <View style={styles.row}>
        {stats.map(([id, days]) => <View key={id} style={[styles.tag, { backgroundColor: theme.surface }]}>
          <View style={[styles.dot, { backgroundColor: timePixelColor(categories.get(id)!.colorToken) }]} />
          <Text style={[styles.hint, { color: theme.text }]}>{categories.get(id)!.name} · {days} 天</Text>
        </View>)}
      </View>
      <View style={styles.row}>
        {year && <SecondaryButton style={styles.flex} onPress={() => onExpand('month')}><ButtonLabel tone="secondary">按月展开</ButtonLabel></SecondaryButton>}
        <SecondaryButton style={styles.flex} onPress={() => onExpand('day')}><ButtonLabel tone="secondary">按天展开</ButtonLabel></SecondaryButton>
      </View>
    </>}
    <View style={[styles.row, styles.nav]}>
      {day && !fromDay && link('日期详情 ›', () => router.push(dayRoute(start)))}
      {link(day ? '当天日记 ›' : '查看日记 ›', () => router.push(reviewRoute('search', { start, end })))}
      {!day && link(year ? '年度回顾 ›' : '月总结 ›', () => router.push(summaryRoute(year ? 'year' : 'month', start)))}
      {link('足迹地图 ›', () => router.push(reviewRoute('footprint-map', { start, end })))}
    </View>
    {(['location', 'stage'] as const).map(kind => {
      const items = ranges.filter(item => item.kind === kind);
      const label = kind === 'location' ? '地点' : '人生阶段';
      if (!items.length && !day) return null;
      return <View key={kind}>
        <Text style={[styles.label, { color: theme.secondary }]}>{label}</Text>
        {!items.length && <SecondaryButton onPress={() => onCreate(kind, start)}>
          <ButtonLabel tone="secondary">＋ 添加{label}</ButtonLabel>
        </SecondaryButton>}
        {items.slice(0, limit).map(item => {
          const category = categories.get(item.categoryId);
          const multi = item.startDate !== item.endDate;
          return <View key={item.id} style={[styles.card, { backgroundColor: theme.surface }]}>
            <View style={styles.row}>
              <View style={[styles.dot, { backgroundColor: timePixelColor(category?.colorToken ?? '') }]} />
              <Text style={[styles.name, { color: theme.text }]}>{category?.name ?? '未命名'}</Text>
            </View>
            {(multi || !day) && <Text style={[styles.hint, { color: theme.secondary }]}>
              {item.startDate.replace(/-/g, '/')}{multi ? ' – ' + item.endDate.replace(/-/g, '/') : ''}
            </Text>}
            {!!item.note && <Text style={[styles.note, { color: theme.text }]}>{item.note}</Text>}
            <View style={[styles.row, styles.nav]}>
              {day && multi && link('只改这一天', () => onCreate(kind, start, item))}
              {link(multi ? '编辑整段' : '编辑', () => onEdit(item))}
              {link(multi ? '删除整段' : '删除', () => onRemove(item), true)}
            </View>
          </View>;
        })}
        {items.length > limit && link('再看 ' + Math.min(items.length - limit, 16) + ' 段 ›', () => setLimit(n => n + 16))}
      </View>;
    })}
    {!day && !ranges.length && <Text style={[styles.hint, { color: theme.secondary }]}>这段时间还没有标记，按天展开后可以补记。</Text>}
  </>;
}

const styles = StyleSheet.create({
  title: { fontFamily: fonts.serif, fontSize: 16, fontWeight: '600', marginBottom: spacing.md, textAlign: 'center', paddingHorizontal: spacing.md },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm },
  nav: { justifyContent: 'space-between' },
  card: { borderRadius: radii.md, paddingHorizontal: spacing.md, paddingTop: spacing.md, marginBottom: spacing.xs },
  label: { fontSize: 12, marginVertical: spacing.sm, fontWeight: '600' },
  link: { minHeight: 44, justifyContent: 'center' },
  action: { fontSize: 12, fontWeight: '600' },
  name: { flex: 1, fontSize: 14, fontWeight: '600' },
  dot: { width: 10, height: 10, borderRadius: 3 },
  hint: { fontSize: 11, lineHeight: 19, marginVertical: spacing.xs, flexShrink: 1 },
  tag: { maxWidth: '100%', paddingHorizontal: spacing.sm, borderRadius: radii.sm, flexDirection: 'row', gap: spacing.xs, alignItems: 'center', marginBottom: spacing.sm },
  note: { fontSize: 13, lineHeight: 21 },
  flex: { flex: 1 },
});
