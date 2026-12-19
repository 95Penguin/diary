import { router } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { SectionTitle } from '@/components/ui/settings';
import type { StatisticsSnapshot } from '@/database/statistics-repository';
import { useAppPreferences } from '@/preferences/app-preferences';
import { radii, spacing } from '@/theme/tokens';
import { slotOptions } from '@/utils/entry-filter-labels';
import { encodeEntryDateRange, localDateKey } from '@/utils/entry-time-range';
import { reviewRoute } from '@/utils/review-navigation';
import { rangeDays } from '@/utils/summary-period';

const times = slotOptions.map(item => item.label);
const hours = ['0–6 时', '6–12 时', '12–18 时', '18–24 时'];

export function ReviewLinks({ current }: { current: StatisticsSnapshot }) {
  const { readingTheme: theme } = useAppPreferences();
  const { start, end } = rangeDays(current.range);
  const range = { start: localDateKey(start), end: localDateKey(end) };
  const peak = Math.max(...current.timeSlots, 0);
  return <>
    <SectionTitle>{peak ? '时间分布' : '这段时间'}</SectionTitle>
    <View style={[styles.card, { backgroundColor: theme.surface }]}>
      {!!peak && <>
        <Text style={[styles.note, { color: theme.secondary }]}>按发生时间统计，点时段查看日记</Text>
        <View style={[styles.row, styles.slots, { borderBottomColor: theme.border }]}>
          {current.timeSlots.map((count, i) => <Pressable key={times[i]} style={styles.slot}
            accessibilityRole="button" disabled={!count} accessibilityState={{ disabled: !count }}
            onPress={() => router.push({ pathname: '/search', params: {
              kind: 'slot', value: String(i), time: encodeEntryDateRange(range.start, range.end),
            } })}
            accessible accessibilityLabel={times[i] + '，' + hours[i] + '，' + count + ' 条日记'}>
            <Text style={[styles.label, { color: count === peak ? theme.accent : theme.text }]}>{count} 条</Text>
            <View style={[styles.track, { backgroundColor: theme.border }]}>
              <View style={[styles.fill, { backgroundColor: theme.accent, width: `${100 * count / peak}%` }]} />
            </View>
            <Text style={[styles.name, { color: theme.text }]}>{times[i]}</Text>
            <Text style={[styles.hour, { color: theme.secondary }]}>{hours[i]}</Text>
          </Pressable>)}
        </View>
      </>}
      <View style={styles.row}>
        {(['time-pixels', 'footprint-map'] as const).map(target => <Pressable key={target} accessibilityRole="button"
          onPress={() => router.push(reviewRoute(target, range))} style={styles.link}>
          <Text style={[styles.label, { color: theme.accent }]}>{target === 'time-pixels' ? '时光像素' : '足迹地图'} ›</Text>
        </Pressable>)}
      </View>
    </View>
  </>;
}

const styles = StyleSheet.create({
  card: { borderRadius: radii.lg, paddingHorizontal: spacing.md },
  note: { fontSize: 11, paddingTop: spacing.md, paddingLeft: spacing.xs },
  row: { flexDirection: 'row', gap: spacing.sm },
  slots: { paddingVertical: spacing.md, borderBottomWidth: StyleSheet.hairlineWidth },
  slot: { flex: 1, alignItems: 'center', justifyContent: 'flex-start' },
  track: { marginVertical: spacing.sm, width: '90%', height: 5, borderRadius: 3, overflow: 'hidden' },
  fill: { height: 5, borderRadius: 3 },
  label: { fontWeight: '600', fontSize: 12, textAlign: 'center' },
  name: { fontSize: 12 },
  hour: { fontSize: 11, textAlign: 'center', marginTop: 2 },
  link: { flex: 1, minHeight: 44, justifyContent: 'center' },
});
