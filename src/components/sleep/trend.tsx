import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { useAppPreferences } from '@/preferences/app-preferences';
import { radii, spacing } from '@/theme/tokens';
import { MIN_NIGHTS, nearestSleepPoint, sleepClock, sleepScale, type SleepReport } from '@/utils/sleep-statistics';

function comparison(report: SleepReport, annual: boolean) {
  const { difference, partial, previousCount } = report;
  const period = (annual ? '去年' : '上月') + (partial ? '同期' : '');
  if (!previousCount) return period + '暂无记录';
  if (difference === null) return `两期各满 ${MIN_NIGHTS} 晚可比较`;
  if (!difference) return '与' + period + '持平';
  return `较${period}${difference > 0 ? '推迟' : '提前'} ${Math.abs(difference)} 分钟`;
}

const HEIGHT = 104;

export function SleepTrend({ report, annual, selected, onSelect, onOpen }: {
  report: SleepReport;
  annual: boolean;
  selected: string | null;
  onSelect: (key: string) => void;
  onOpen: (key: string) => void;
}) {
  const { readingTheme: theme } = useAppPreferences();
  const [width, setWidth] = useState(0);
  const { current, points } = report;
  const { start, span } = sleepScale(points);
  const plot = points.map((item, i) => ({
    ...item,
    x: i / (points.length - 1) * width,
    y: item.value === null ? null : (item.value - start) / span * HEIGHT,
  }));
  const index = plot.findIndex(p => p.key === selected && p.value !== null);
  const active = index < 0 ? nearestSleepPoint(points, points.length - 1) : index;
  const focus = plot[active];
  const detail = focus && (annual
    ? `${active + 1} 月 · ${focus.count} 晚 · 平均 ${sleepClock(focus.value)}`
    : `${Number(focus.key.slice(5, 7))} 月 ${active + 1} 日夜 · ${sleepClock(focus.value)}`);
  function step(delta: number) {
    for (let i = active + delta; plot[i]; i += delta) {
      if (plot[i].value != null) { onSelect(plot[i].key); break; }
    }
  }

  function stepButton(delta: -1 | 1) {
    const disabled = !(delta < 0 ? plot.slice(0, active) : plot.slice(active + 1)).some(p => p.value !== null);
    return <Pressable disabled={disabled} accessibilityRole="button"
      accessibilityLabel={delta < 0 ? '上一条数据' : '下一条数据'} onPress={() => step(delta)}
      style={[styles.step, { opacity: disabled ? 0.25 : 1 }]}>
      <Text style={[styles.arrow, { color: theme.accent }]}>{delta < 0 ? '‹' : '›'}</Text>
    </Pressable>;
  }

  return <View style={[styles.card, { backgroundColor: theme.surface }]}>
    <View style={styles.header}>
      <Text style={[styles.title, { color: theme.text }]}>{current.count ? `${current.count} 晚 · 平均 ${sleepClock(current.average)}` : '入睡时间'}</Text>
      {current.count > 0 && <Text style={[styles.small, { color: theme.secondary }]}>{comparison(report, annual)}</Text>}
    </View>
    {!focus ? <Text style={[styles.empty, { color: theme.secondary }]}>这{annual ? '一年' : '个月'}还没有记录</Text> : <>
      <View style={styles.graph}>
        <View style={styles.axis}>
          {[0, 1, 2, 3, 4].map(i => <Text key={i} maxFontSizeMultiplier={1.5} style={[styles.tick, { color: theme.secondary }]}>
            {sleepClock(start + span * i / 4)}
          </Text>)}
        </View>
        <View style={styles.body}>
          <Pressable accessibilityRole="adjustable" accessibilityLabel={annual ? '月均入睡时间' : '每晚入睡时间'}
            accessibilityHint="上下轻扫查看相邻记录" accessibilityValue={{ text: detail }}
            accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
            onAccessibilityAction={event => step(event.nativeEvent.actionName === 'increment' ? 1 : -1)}
            onLayout={event => setWidth(event.nativeEvent.layout.width)}
            onPress={event => {
              // React Native Web supplies a MouseEvent instead of a native touch.
              const { locationX, offsetX } = event.nativeEvent as typeof event.nativeEvent & { offsetX?: number };
              const x = locationX ?? offsetX;
              if (!Number.isFinite(x) || !width) return;
              const target = nearestSleepPoint(points, x / width * (points.length - 1));
              if (target >= 0) onSelect(points[target].key);
            }} style={styles.touch}>
            <View pointerEvents="none" style={styles.plot}>
              {[0, 1, 2, 3, 4].map(i => <View key={i} style={[styles.grid, { top: i * HEIGHT / 4, backgroundColor: theme.border }]} />)}
              {width > 0 && <>
                <View style={[styles.cursor, { left: focus.x, backgroundColor: theme.accent }]} />
                {plot.map(({ x, y, key }, i) => {
                  if (y == null) return null;
                  const next = plot[i + 1];
                  const dx = next ? next.x - x : 0;
                  const dy = (next?.y ?? y) - y;
                  return <View key={key} pointerEvents="none" style={StyleSheet.absoluteFill}>
                    {next?.y != null && <View style={[styles.line, {
                      left: x, top: y - 1, width: Math.hypot(dx, dy), backgroundColor: theme.accent,
                      transform: [{ rotateZ: `${Math.atan2(dy, dx)}rad` }],
                    }]} />}
                    <View style={[styles.dot, { left: x, top: y, backgroundColor: theme.accent, borderColor: theme.surface }, i === active && styles.focus]} />
                  </View>;
                })}
              </>}
            </View>
          </Pressable>
          <View style={styles.labels}>
            {(annual ? ['1 月', '6 月', '12 月'] : ['1 日', '月中', points.length + ' 日']).map(label =>
              <Text key={label} style={[styles.small, { color: theme.secondary }]}>{label}</Text>)}
          </View>
        </View>
      </View>
      <View style={styles.detail}>
        {stepButton(-1)}
        <Pressable accessibilityRole="button" accessibilityHint={annual ? '查看该月统计' : '打开日期详情'}
          style={styles.open} onPress={() => onOpen(focus.key)}>
          <Text accessibilityLiveRegion="polite" style={[styles.selection, { color: theme.accent }]}>{detail} ›</Text>
        </Pressable>
        {stepButton(1)}
      </View>
    </>}
  </View>;
}

const styles = StyleSheet.create({
  card: { padding: spacing.md, borderRadius: radii.lg },
  header: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', gap: spacing.xs },
  title: { fontSize: 12, fontWeight: '700', fontVariant: ['tabular-nums'] },
  small: { fontSize: 10 }, empty: { paddingVertical: spacing.lg, fontSize: 12 },
  graph: { flexDirection: 'row', marginTop: spacing.md, gap: spacing.md, paddingRight: spacing.sm },
  body: { flex: 1 }, axis: { height: HEIGHT + 20, justifyContent: 'space-between' },
  tick: { fontSize: 10, lineHeight: 14, fontVariant: ['tabular-nums'] },
  touch: { height: HEIGHT + 20, justifyContent: 'center' }, plot: { height: HEIGHT },
  grid: { position: 'absolute', left: 0, right: 0, height: StyleSheet.hairlineWidth },
  cursor: { position: 'absolute', width: 1, height: HEIGHT, opacity: 0.35 },
  line: { position: 'absolute', height: 2, transformOrigin: 'left center' },
  dot: { position: 'absolute', marginLeft: -3, marginTop: -3, width: 6, height: 6, borderRadius: 3, borderWidth: 1 },
  focus: { marginLeft: -6, marginTop: -6, width: 12, height: 12, borderRadius: 6, borderWidth: 2 },
  labels: { flexDirection: 'row', justifyContent: 'space-between' },
  detail: { flexDirection: 'row', alignItems: 'center', marginBottom: -spacing.sm },
  open: { flex: 1, minHeight: 44, justifyContent: 'center' },
  selection: { fontSize: 12, textAlign: 'center', fontWeight: '600', fontVariant: ['tabular-nums'] },
  step: { width: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
  arrow: { fontSize: 21 },
});
