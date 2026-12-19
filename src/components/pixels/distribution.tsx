import { useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';

import { BottomSheet } from '@/components/ui/bottom-sheet';
import type { TimePixelCategory } from '@/database/time-pixel-repository';
import { useAppPreferences } from '@/preferences/app-preferences';
import { fonts, radii, spacing } from '@/theme/tokens';
import { timePixelColor } from '@/utils/time-pixel-colors';
import type { pixelDistribution } from '@/utils/time-pixel-display';

type Item = ReturnType<typeof pixelDistribution>[number];
type Props = {
  items: Item[];
  elapsed: number;
  recorded: number;
  selected: TimePixelCategory | null;
  onSelect: (id: string | null) => void;
  onCreate: () => void;
  label: string;
};

export function PixelDistribution({ items, elapsed, recorded, selected, onSelect, onCreate, label }: Props) {
  const { readingTheme: theme } = useAppPreferences();
  const [open, setOpen] = useState(false);
  const highlighted = items.find(item => item.id === selected?.id);
  const count = highlighted?.days ?? recorded;
  const ratio = elapsed ? Math.round(count * 1000 / elapsed) / 10 : 0;
  const rest = elapsed - recorded;
  const choose = (item: Item) => {
    onSelect(selected?.id === item.id ? null : item.id);
    setOpen(false);
  };
  function row(item: Item) {
    const active = selected?.id === item.id;
    const color = timePixelColor(item.colorToken);
    return <Pressable key={item.id} accessibilityRole="button" accessibilityState={{ selected: active }}
      accessibilityLabel={item.name + '，' + item.days + ' 天，占已过天数 ' + item.percent + '%'}
      onPress={() => choose(item)} style={[styles.row, styles.item, { backgroundColor: active ? theme.accentSoft : undefined }]}>
      <View style={[styles.mark, { backgroundColor: color }]} />
      <Text numberOfLines={1} style={[styles.name, { color: active ? theme.accent : theme.text }]}>{item.name}</Text>
      <View style={[styles.track, { backgroundColor: theme.border }]}>
        <View style={[styles.fill, { width: `${item.percent}%`, backgroundColor: color }]} />
      </View>
      <Text style={[styles.amount, { color: theme.text }]}>{item.days} 天</Text>
      <Text style={[styles.amount, { color: theme.secondary }]}>{item.percent}%</Text>
    </Pressable>;
  }

  return <View style={[styles.box, { backgroundColor: theme.surface }]}>
    <View style={[styles.row, styles.header]}>
      <Text numberOfLines={1} style={[styles.title, { color: theme.text }]}>{highlighted?.name ?? '时间分布'}</Text>
      {highlighted ? <Pressable accessibilityRole="button" hitSlop={8} onPress={() => onSelect(null)}>
        <Text style={[styles.action, { color: theme.accent }]}>取消高亮</Text>
      </Pressable> : items.length === 1 ? null : <Pressable accessibilityRole="button" hitSlop={8} onPress={items.length ? () => setOpen(true) : onCreate}>
        <Text style={[styles.action, { color: theme.accent }]}>{items.length ? '查看全部 ›' : '＋ 记录' + label}</Text>
      </Pressable>}
    </View>
    <View style={[styles.row, styles.stats]}>
      <Text style={[styles.total, { color: theme.accent }]}>{count}<Text style={styles.action}> 天{highlighted ? '' : '已标记'}</Text></Text>
      <View style={styles.copy}>
        <Text style={[styles.small, { color: theme.secondary }]}>已过 {elapsed} 天{rest ? ' · 未标记 ' + rest + ' 天' : ''}</Text>
        <Text style={[styles.small, { color: theme.secondary }]}>{highlighted ? '所选' + label : '已标记'}占比 {ratio}%</Text>
      </View>
    </View>
    {items.length ? (highlighted ? [highlighted] : items.slice(0, 3)).map(row) :
      <Text style={[styles.empty, { color: theme.secondary }]}>点选日期，给这一天标上{label}。也可以一次记录一段时间。</Text>}
    {open && <BottomSheet visible onClose={() => setOpen(false)} backgroundColor={theme.background}
      contentHeight={Math.min(560, 146 + items.length * 48)}>
      <View style={styles.sheet}>
        <Text style={[styles.title, { color: theme.text }]}>时间分布 · {label}</Text>
        <Text style={[styles.empty, { color: theme.secondary }]}>按已过的 {elapsed} 天计算，未标记 {rest} 天。点选后高亮对应日期。</Text>
        <FlatList data={items} renderItem={({ item }) => row(item)} keyExtractor={item => item.id} />
      </View>
    </BottomSheet>}
  </View>;
}

const styles = StyleSheet.create({
  box: { paddingHorizontal: spacing.md, paddingTop: spacing.xs, paddingBottom: spacing.sm, marginBottom: spacing.md, borderRadius: radii.lg },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, justifyContent: 'space-between' },
  header: { minHeight: 40, paddingHorizontal: spacing.xs },
  title: { fontFamily: fonts.serif, fontSize: 16, fontWeight: '600', flexShrink: 1 },
  action: { fontSize: 12, fontWeight: '600' },
  stats: { marginBottom: spacing.xs },
  total: { fontFamily: fonts.serif, fontSize: 24, fontWeight: '600', paddingLeft: spacing.xs },
  copy: { flex: 1, alignItems: 'flex-end', paddingRight: spacing.xs },
  small: { fontSize: 11, lineHeight: 17, textAlign: 'right' },
  item: { minHeight: 36, flexWrap: 'nowrap', paddingHorizontal: spacing.xs, borderRadius: radii.sm },
  mark: { height: 10, width: 10, borderRadius: 3 },
  name: { fontSize: 13, flex: 1.5 },
  track: { height: 6, flex: 1.3, borderRadius: 3, overflow: 'hidden' },
  fill: { height: 6, borderRadius: 3, minWidth: 2 },
  amount: { minWidth: 42, fontVariant: ['tabular-nums'], fontSize: 11, textAlign: 'right' },
  empty: { fontSize: 12, marginTop: spacing.sm, lineHeight: 19, paddingHorizontal: spacing.xs },
  sheet: { flex: 1, paddingHorizontal: spacing.xl, paddingTop: spacing.xxl },
});
