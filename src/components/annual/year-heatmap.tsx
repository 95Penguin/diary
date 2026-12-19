import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { useAppPreferences } from '@/preferences/app-preferences';
import { radii, spacing } from '@/theme/tokens';
import { localDateKey } from '@/utils/entry-time-range';
import { buildHeatmapGrid } from '@/utils/memory-insights';
import { viewRecords, viewDay } from '@/components/annual/record-search';

const WEEK_WIDTH = 11;
type Props = {
  year: number;
  today?: Date;
  // Memory insights use M-D within a year. Statistics use local YYYY-MM-DD.
  data?: Map<string, number> | readonly { key: string; count: number }[];
};

export const YearHeatmap = memo(function YearHeatmap({ data, year, today = new Date() }: Props) {
  const { readingTheme } = useAppPreferences();
  const scrollRef = useRef<ScrollView>(null);
  const [viewportWidth, setViewportWidth] = useState(0);
  const [contentReady, setContentReady] = useState(false);
  const [selected, setSelected] = useState<Date | null>(null);
  const { weeks, monthStarts } = useMemo(() => buildHeatmapGrid(year), [year]);
  const counts = useMemo(() => {
    if (data instanceof Map) return data;
    const result = new Map<string, number>();
    for (const item of data ?? []) {
      const [y, month, day] = item.key.split('-').map(Number);
      if (y === year) result.set(`${month}-${day}`, item.count);
    }
    return result;
  }, [data, year]);
  const countFor = (date: Date) => counts.get(`${date.getMonth() + 1}-${date.getDate()}`) ?? 0;
  const levels = [readingTheme.border, readingTheme.accent + '55', readingTheme.accent + 'AD', readingTheme.accent];
  const selectedDay = selected?.getFullYear() === year ? selected : null;
  const selectedCount = selectedDay ? countFor(selectedDay) : 0;
  const todayKey = localDateKey(today);
  const currentWeek = useMemo(
    () => weeks.findIndex((week) => week.some((date) => date.getFullYear() === year && localDateKey(date) === todayKey)),
    [todayKey, weeks, year],
  );

  useEffect(() => {
    if (!contentReady || !viewportWidth) return;
    // Align the leading edge with a whole month, keeping today in view.
    const visibleWeeks = viewportWidth / WEEK_WIDTH;
    const target = Math.min(currentWeek - visibleWeeks * 0.7, weeks.length - visibleWeeks);
    const start = monthStarts.reduce((best, item) =>
      Math.abs(item.index - target) < Math.abs(best - target) ? item.index : best, 0);
    scrollRef.current?.scrollTo({ x: start * WEEK_WIDTH, animated: false });
  }, [contentReady, currentWeek, monthStarts, viewportWidth, weeks.length]);

  return (
    <View style={[styles.card, { backgroundColor: readingTheme.surface }]}>
      <ScrollView ref={scrollRef} horizontal showsHorizontalScrollIndicator={false}
        onLayout={(event) => setViewportWidth(event.nativeEvent.layout.width)}
        onContentSizeChange={() => setContentReady(true)}>
        <View>
          <View style={styles.months}>
            {monthStarts.map(({ month, index }) => {
              const end = monthStarts[month + 1]?.index ?? weeks.length;
              return <Text key={month} maxFontSizeMultiplier={2}
                style={[styles.label, { width: (end - index) * WEEK_WIDTH, color: readingTheme.secondary }]}>
                {month + 1}月
              </Text>;
            })}
          </View>
          <View style={styles.grid}>
            {weeks.map((week, index) => <View key={index}>
              {week.map((date) => {
                const key = localDateKey(date);
                if (date.getFullYear() !== year) return <View key={key} style={styles.target} />;
                const count = countFor(date);
                const active = count > 0 && selectedDay?.getTime() === date.getTime();
                const cell = <View style={[styles.cell, { backgroundColor: levels[Math.min(3, count)] },
                  active && { borderWidth: 1.5, borderColor: readingTheme.text }]} />;
                if (!count) return <View key={key} style={styles.target}>{cell}</View>;
                return (
                  <Pressable key={key} accessibilityRole="button" accessibilityState={{ selected: active }}
                    accessibilityLabel={`${year}年${date.getMonth() + 1}月${date.getDate()}日，${count}条记录`}
                    onPress={() => active ? viewDay(key) : setSelected(date)} accessibilityHint={active ? '打开日期详情' : '点选后可再点一次查看日期详情'} style={styles.target}>{cell}</Pressable>
                );
              })}
            </View>)}
          </View>
        </View>
      </ScrollView>
      <View style={styles.legend}>
        {selectedDay && selectedCount > 0
          ? <View style={[styles.hint, styles.actions]}>
            <Pressable hitSlop={5} accessibilityRole="button" onPress={() => viewRecords(selectedDay)}>
              <Text style={[styles.link, { color: readingTheme.accent }]}>
                {selectedDay.getMonth() + 1}月{selectedDay.getDate()}日 · 查看 {selectedCount} 条 ›
              </Text>
            </Pressable>
            <Pressable hitSlop={5} accessibilityRole="button" onPress={() => viewDay(localDateKey(selectedDay))}>
              <Text style={[styles.link, { color: readingTheme.accent }]}>日期详情 ›</Text>
            </Pressable>
          </View>
          : <Text style={[styles.hint, styles.label, { color: readingTheme.secondary }]}>点按选中，再点看详情</Text>}
        <View style={styles.scale}>
          <Text style={[styles.label, { color: readingTheme.secondary }]}>少</Text>
          {levels.map((backgroundColor, index) => <View key={index} style={[styles.cell, { backgroundColor }]} />)}
          <Text style={[styles.label, { color: readingTheme.secondary }]}>多</Text>
        </View>
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  card: { padding: spacing.sm, borderRadius: radii.lg },
  months: { flexDirection: 'row', marginBottom: 5 },
  label: { fontSize: 8, lineHeight: 11 },
  grid: { flexDirection: 'row' },
  target: { width: WEEK_WIDTH, height: WEEK_WIDTH, alignItems: 'center', justifyContent: 'center' },
  cell: { width: 8, height: 8, borderRadius: 2 },
  legend: { minHeight: 24, flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: spacing.xs, marginTop: spacing.sm },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md },
  hint: { flexGrow: 1, flexShrink: 1 },
  link: { fontSize: 11, fontWeight: '600' },
  scale: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, marginLeft: 'auto' },
});
