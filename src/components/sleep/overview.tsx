import { Pressable, StyleSheet, Text, View } from 'react-native';

import { SectionTitle } from '@/components/ui/settings';
import { useAppPreferences } from '@/preferences/app-preferences';
import { radii, spacing } from '@/theme/tokens';
import { MIN_NIGHTS, sleepBands, sleepClock, type SleepReport, type SleepSummary } from '@/utils/sleep-statistics';

function Detail({ label, value, onPress }: { label: string; value: string; onPress?: () => void }) {
  const { readingTheme: theme } = useAppPreferences();
  const content = <>
    <Text style={[styles.label, { color: theme.text }]}>{label}</Text>
    <Text style={[styles.value, { color: onPress ? theme.accent : theme.text }]}>{value}</Text>
  </>;
  return onPress
    ? <Pressable accessibilityRole="button" onPress={onPress} style={[styles.row, styles.action]}>{content}</Pressable>
    : <View style={styles.row}>{content}</View>;
}

function Distribution({ summary }: { summary: SleepSummary }) {
  const { readingTheme: theme } = useAppPreferences();
  return <>
    <SectionTitle>入睡时间分布</SectionTitle>
    <View style={[styles.card, styles.bands, { backgroundColor: theme.surface }]}>
      {sleepBands.map((label, i) => <View key={label} accessible style={styles.row}>
        <Text style={[styles.band, { color: theme.text }]}>{label}</Text>
        <View style={[styles.track, { backgroundColor: theme.border }]}>
          <View style={[styles.bar, { backgroundColor: theme.accent, width: `${summary.bands[i] / summary.count * 100}%` }]} />
        </View>
        <Text style={[styles.amount, { color: theme.text }]}>{summary.bands[i]} 晚</Text>
      </View>)}
    </View>
  </>;
}

function nightName(key: string) {
  const [, month, day] = key.split('-').map(Number);
  return `${month}月${day}日夜`;
}

export function SleepOverview({ report, annual, onNight, onMonth }: {
  report: SleepReport; annual: boolean; onNight: (key: string) => void; onMonth: (month: number) => void;
}) {
  const { readingTheme: theme } = useAppPreferences();
  const { current, earliestMonth, latestMonth, steadiestMonth } = report;
  if (!current.count) return null;
  return <>
    <SectionTitle>{annual ? '年度概览' : '本月概览'}</SectionTitle>
    <View style={[styles.card, { backgroundColor: theme.surface }]}>
      {[current.earliest, current.latest].map((point, i) => point &&
        <Detail key={i} label={i ? '最晚入睡' : '最早入睡'}
          value={`${nightName(point.key)}  ${point.value >= 720 ? '次日 ' : ''}${sleepClock(point.value)}`} onPress={() => onNight(point.key)} />)}
      <Detail label="入睡中位数" value={sleepClock(current.median)} />
      <Detail label="作息波动" value={current.deviation == null ? '—' : `${Math.round(current.deviation)} 分钟`} />
      <Detail label="周一至周五平均" value={sleepClock(current.weekdayAverage)} />
      <Detail label="周末平均" value={sleepClock(current.weekendAverage)} />
      {annual && <>
        <Detail label="午夜前入睡" value={`${current.bands[0] + current.bands[1]} 晚`} />
        <Detail label="凌晨 1 点及以后" value={`${current.bands[3] + current.bands[4]} 晚`} />
        {earliestMonth && latestMonth && steadiestMonth && <>
          <View style={[styles.rule, { backgroundColor: theme.border }]} />
          <Detail label="平均入睡最早" value={`${earliestMonth.month} 月  ${sleepClock(earliestMonth.value)}`} onPress={() => onMonth(earliestMonth.month)} />
          <Detail label="平均入睡最晚" value={`${latestMonth.month} 月  ${sleepClock(latestMonth.value)}`} onPress={() => onMonth(latestMonth.month)} />
          <Detail label="作息最规律" value={`${steadiestMonth.month} 月  波动 ${Math.round(steadiestMonth.deviation!)} 分钟`} onPress={() => onMonth(steadiestMonth.month)} />
        </>}
      </>}
    </View>
    {annual && <Text style={[styles.note, { color: theme.secondary }]}>至少有两个月各记录满 {MIN_NIGHTS} 晚时，才比较月份。</Text>}
    <Distribution summary={current} />
  </>;
}

export function SleepMonths({ report, active, onMonth }: { report: SleepReport; active: string; onMonth: (month: number) => void }) {
  const { readingTheme: theme } = useAppPreferences();
  return <>
    <SectionTitle>每月记录</SectionTitle>
    <View style={[styles.card, { backgroundColor: theme.surface }]}>
      {report.months.filter(item => item.key <= active.slice(0, 7)).map(item =>
        <Detail key={item.key} label={`${item.month} 月　${item.count} 晚`}
          value={sleepClock(item.value) + '   ›'} onPress={() => onMonth(item.month)} />)}
    </View>
  </>;
}

const styles = StyleSheet.create({
  card: { marginTop: spacing.sm, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm, borderRadius: radii.lg },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 34, gap: spacing.sm },
  action: { minHeight: 44 },
  label: { fontSize: 12, flexShrink: 1 },
  value: { fontSize: 12, textAlign: 'right', fontWeight: '600', fontVariant: ['tabular-nums'], flexShrink: 1 },
  bands: { gap: 1 },
  band: { fontSize: 11, fontVariant: ['tabular-nums'], width: '36%' },
  track: { flex: 1, height: 7, borderRadius: radii.pill },
  bar: { height: 7, borderRadius: radii.pill },
  amount: { fontSize: 11, textAlign: 'right', minWidth: 38, fontVariant: ['tabular-nums'] },
  rule: { height: StyleSheet.hairlineWidth, marginVertical: spacing.xs },
  note: { fontSize: 11, marginTop: spacing.sm },
});
