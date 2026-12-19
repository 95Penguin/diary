import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { TimePixelCategory, TimePixelUnit } from '@/database/time-pixel-repository';
import { useAppPreferences } from '@/preferences/app-preferences';
import { radii, spacing } from '@/theme/tokens';
import { noteMarkerColor, timePixelColor, timePixelTextColor } from '@/utils/time-pixel-colors';
import { labelForPixelGroup, type PixelGroup } from '@/utils/time-pixel-display';

type Props = {
  row: PixelGroup[];
  unit: TimePixelUnit;
  calendar: boolean;
  short: boolean;
  last: boolean;
  columns: number;
  today: string;
  rangeStart: string;
  categories: Map<string, TimePixelCategory>;
  order: Map<string, number>;
  focus?: string;
  onMonth: (key: string) => void;
  onSelect: (group: PixelGroup) => void;
};

export function PixelRow({ row, unit, calendar, short, last, columns, today, rangeStart, categories, order, focus, onMonth, onSelect }: Props) {
  const { readingTheme: theme } = useAppPreferences();
  const first = row[0].startDate;
  const daily = unit === 'day';
  const leading = calendar && !short ? (new Date(first + 'T12:00:00').getDay() + 6) % 7 : 0;
  const number = Number(first.slice(8));
  const month = first.slice(0, 7);
  const start = number === 1 || first === rangeStart;
  const gap = daily && !calendar ? 3 : 6;
  return <View style={[styles.row, { backgroundColor: theme.surface, gap }, last && styles.last, start && daily && !calendar && styles.start]}>
    {daily && !calendar && start && <Pressable disabled={month > today.slice(0, 7)} accessibilityRole="button"
      accessibilityLabel={'展开' + month + '月'} hitSlop={{ top: 5, bottom: 12 }} onPress={() => onMonth(month)} style={styles.month}>
      <Text adjustsFontSizeToFit numberOfLines={1} style={[styles.monthText, { color: theme.accent }]}>
        {Number(first.slice(5, 7))}月
      </Text>
    </Pressable>}
    {daily && !calendar && !start && <View style={styles.month} />}
    {Array.from({ length: columns }, (_, index) => {
      const group = row[index - leading];
      if (!group) return <View key={index} style={styles.spacer} />;
      const future = !group.elapsedDays;
      const current = group.startDate <= today && today <= group.endDate;
      const muted = !!focus && !group.counts.has(focus);
      const items = Array.from(group.counts).sort(([a], [b]) => (order.get(a) ?? Infinity) - (order.get(b) ?? Infinity));
      const category = categories.get(items[0][0]);
      const label = daily ? (calendar ? String(Number(group.key.slice(8))) : '') : labelForPixelGroup(group, unit);
      const description = daily ? category?.name ?? '未标记' : '已标记 ' + (group.elapsedDays - (group.counts.get('__unknown') ?? 0)) + ' 天';
      return <Pressable key={group.key} accessibilityRole="button" disabled={future}
        accessibilityLabel={group.key + (future ? '，未来' : '，' + description + (group.hasNote ? '，有备注' : ''))}
        onPress={() => onSelect(group)} style={[styles.cell, daily ? styles.day : styles.period, calendar && styles.calendar,
          { backgroundColor: theme.background, opacity: muted ? 0.26 : 1 }]}>
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.segments]}>
          {items.map(([id, days]) => {
            const item = categories.get(id);
            return <View key={id} style={{ flex: days, opacity: focus && id !== focus && !muted ? 0.25 : 1,
              backgroundColor: item ? timePixelColor(item.colorToken) : id === '__future' ? theme.background : theme.border }} />;
          })}
        </View>
        {!!label && <Text adjustsFontSizeToFit numberOfLines={1} maxFontSizeMultiplier={1.4}
          style={[styles.label, { color: daily && category ? timePixelTextColor(category.colorToken) : future ? theme.secondary : theme.text },
            !daily && [styles.badge, { backgroundColor: theme.background }]]}>{label}</Text>}
        {(group.showNote ?? group.hasNote) && <View style={[styles.note, { backgroundColor: category ? noteMarkerColor(category.colorToken) : theme.secondary }]} />}
        {(current || future) && <View style={[StyleSheet.absoluteFill, { borderRadius: daily ? 3 : radii.sm,
          borderColor: current ? theme.accent : theme.border, borderWidth: current ? 1.5 : StyleSheet.hairlineWidth }]} />}
      </Pressable>;
    })}
  </View>;
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', paddingHorizontal: spacing.md, paddingBottom: 3, alignItems: 'center' },
  start: { paddingTop: 4 },
  month: { width: 29, justifyContent: 'center' },
  last: { paddingBottom: spacing.md, borderBottomLeftRadius: radii.lg, borderBottomRightRadius: radii.lg },
  monthText: { fontSize: 12, fontWeight: '600' },
  spacer: { flex: 1 },
  cell: { flex: 1, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
  day: { aspectRatio: 1, borderRadius: 3 },
  calendar: { maxHeight: 52, minHeight: 32 },
  period: { minHeight: 44, marginBottom: 3, borderRadius: radii.sm },
  segments: { flexDirection: 'row' },
  label: { fontSize: 12, fontWeight: '600' },
  badge: { fontSize: 11, paddingHorizontal: 3, borderRadius: 4, overflow: 'hidden' },
  note: { position: 'absolute', right: 2, bottom: 2, width: 2.5, height: 2.5, borderRadius: 2 },
});
