import { Pressable, StyleSheet, Text, View } from 'react-native';

import { buttonMetrics } from '@/components/ui/buttons';
import type { StatisticsTrendItem } from '@/database/statistics-repository';
import { useAppPreferences } from '@/preferences/app-preferences';
import { colors, radii, spacing } from '@/theme/tokens';
import { monthDay } from '@/utils/summary-period';

type ChartProps = {
  trend: StatisticsTrendItem[];
  last: string;
  selected: string;
  onSelect: (key: string) => void;
};

const weekdays = ['一', '二', '三', '四', '五', '六', '日'];

function dayLabel(day: StatisticsTrendItem, future: boolean) {
  const counts = [day.entries + ' 条日记', day.followUps && day.followUps + ' 条后续'].filter(Boolean);
  return monthDay(day.key) + '，' + (future ? '尚未到来' : counts.join('，'));
}

export function WeekBars({ trend, last, selected, onSelect }: ChartProps) {
  const { readingTheme: theme } = useAppPreferences();
  const replies = !trend.some(day => day.entries);
  const count = (day: StatisticsTrendItem) => replies ? day.followUps : day.entries;
  const max = Math.max(1, ...trend.map(count));
  return <View style={styles.week}>
    {trend.map((day, index) => {
      const future = day.key > last;
      const active = day.key === selected;
      const amount = count(day);
      const color = active ? theme.accent : future ? theme.secondary : theme.text;
      return <Pressable key={day.key} accessibilityRole="button" disabled={future} aria-selected={active}
        accessibilityLabel={dayLabel(day, future)} accessibilityState={{ selected: active, disabled: future }}
        onPress={() => onSelect(day.key)} style={({ pressed }) => [styles.column, styles.weekCell,
          future && styles.future, pressed && styles.pressed]}>
        <Text numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.4}
          style={[styles.amount, { color }, active && styles.strong]}>{future ? '' : amount}</Text>
        <View style={[styles.bar, {
          height: amount && !future ? Math.max(5, 58 * amount / max) : 2,
          opacity: future ? 0 : active ? 1 : 0.42,
          backgroundColor: amount || active ? theme.accent : theme.secondary,
        }]} />
        <Text maxFontSizeMultiplier={1.4} style={[styles.label, { color }, active && styles.strong]}>{weekdays[index]}</Text>
        <View style={[styles.weekDate, active && styles.picked]}>
          <Text style={[styles.date, { color: active ? '#FFF' : theme.secondary }]} maxFontSizeMultiplier={1.3}>
            {Number(day.key.slice(8))}
          </Text>
        </View>
      </Pressable>;
    })}
  </View>;
}

export function MonthCalendar({ trend, selected, last, onSelect }: ChartProps) {
  const { readingTheme: theme } = useAppPreferences();
  const leading = (new Date(trend[0].key + 'T12:00:00').getDay() + 6) % 7;
  const metric = trend.some(day => day.entries) ? 'entries' : 'followUps';
  const max = Math.max(1, ...trend.map(day => day[metric]));
  // Fixed seven-cell rows keep a six-week month aligned at fractional widths.
  const weeks = Math.ceil((leading + trend.length) / 7);
  return <View style={styles.calendar}>
    <View style={styles.row}>
      {weekdays.map(name => <Text key={name} style={[styles.column, styles.label, { color: theme.secondary }]}
        maxFontSizeMultiplier={1.4}>{name}</Text>)}
    </View>
    {Array.from({ length: weeks }, (_, week) => <View key={week} style={styles.row}>
      {weekdays.map((name, column) => {
        const day = trend[week * 7 + column - leading];
        if (!day) return <View key={name} style={styles.column} />;
        const active = day.key === selected;
        const future = day.key > last;
        const color = active ? '#FFF' : day.entries || day.followUps ? theme.text : theme.secondary;
        return <Pressable key={name} accessibilityRole="button" disabled={future} aria-selected={active}
          accessibilityLabel={dayLabel(day, future)} accessibilityState={{ selected: active, disabled: future }}
          onPress={() => onSelect(day.key)} style={({ pressed }) => [styles.column, styles.day,
            future && styles.future, pressed && styles.pressed]}>
          <View style={[styles.square, active && styles.picked]}>
            <Text style={[styles.date, { color }, active && styles.strong]} maxFontSizeMultiplier={1.4}>
              {Number(day.key.slice(8))}
            </Text>
            <View style={styles.meter}>
              {!future && !!(day.entries || day.followUps) && <View style={[styles.mark, {
                backgroundColor: active ? '#FFF' : theme.accent,
                width: day[metric] ? 6 + 16 * day[metric] / max : 3,
              }]} />}
            </View>
          </View>
        </Pressable>;
      })}
    </View>)}
  </View>;
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row' },
  week: { flexDirection: 'row', paddingTop: spacing.lg, paddingBottom: spacing.sm },
  column: { flex: 1, minWidth: 0 },
  weekCell: { alignItems: 'center', justifyContent: 'flex-end' },
  amount: { fontSize: 11, fontVariant: ['tabular-nums'], textAlign: 'center', maxWidth: '100%' },
  bar: { width: '47%', maxWidth: 24, borderRadius: 4, marginTop: spacing.xs, marginBottom: spacing.sm },
  label: { fontSize: 11, textAlign: 'center', lineHeight: 17 },
  weekDate: { marginTop: spacing.xs, minWidth: 26, minHeight: 26, justifyContent: 'center', borderRadius: radii.sm },
  calendar: { paddingTop: spacing.md, paddingBottom: spacing.xs, gap: 2 },
  day: { minHeight: buttonMetrics.minimumTouchTarget, alignItems: 'center', justifyContent: 'center' },
  square: { minHeight: 36, width: '90%', maxWidth: 36, alignItems: 'center', justifyContent: 'center', borderRadius: radii.sm },
  picked: { backgroundColor: colors.primary },
  date: { fontSize: 12, lineHeight: 18, textAlign: 'center', fontVariant: ['tabular-nums'] },
  strong: { fontWeight: '700' },
  meter: { height: 3, marginTop: 3 },
  mark: { height: 3, borderRadius: radii.pill },
  future: { opacity: 0.4 },
  pressed: { opacity: 0.62 },
});
