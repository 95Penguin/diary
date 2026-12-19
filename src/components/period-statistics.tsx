import { useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import type { StatisticsOverview, StatisticsPeriod, StatisticsRankingItem, StatisticsTrendItem } from '@/database/statistics-repository';
import { useAppPreferences } from '@/preferences/app-preferences';
import { colors, fonts, radii, spacing } from '@/theme/tokens';

const TOTALS: {
  key: keyof StatisticsOverview['current']['totals'];
  label: string;
}[] = [
  { key: 'entries', label: '记录' },
  { key: 'media', label: '媒体' },
  { key: 'followUps', label: '后续' },
  { key: 'tags', label: '标签' },
  { key: 'locations', label: '地点' },
  { key: 'moods', label: '心情' },
];

function trendLabel(period: StatisticsPeriod, key: string) {
  if (period === 'year') return `${Number(key.slice(5))}月`;
  const date = new Date(`${key}T12:00:00`);
  return period === 'week'
    ? ['日', '一', '二', '三', '四', '五', '六'][date.getDay()]
    : String(date.getDate());
}

function changeLabel(difference: number, percentChange: number | null) {
  if (difference === 0) return '与上一周期持平';
  const direction = difference > 0 ? '增加' : '减少';
  const amount = Math.abs(difference);
  return percentChange === null
    ? `较上一周期${direction} ${amount}`
    : `较上一周期${direction} ${amount} · ${Math.abs(percentChange).toFixed(0)}%`;
}

function compactDate(value: string | null | undefined) {
  if (!value) return '—';
  const date = new Date(value.includes('T') ? value : `${value}T12:00:00`);
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

export function PeriodStatistics({ overview }: { overview: StatisticsOverview }) {
  const { readingTheme, readingFontFamily, fontScale } = useAppPreferences();
  const period = overview.current.period;
  const narrative = useMemo(() => {
    const { entries, media, followUps } = overview.current.totals;
    if (!entries && !followUps) return '这一段时间还没有记录，留白也是生活的一部分。';
    const topMood = overview.current.rankings.moods[0]?.label;
    const pieces = [`写下 ${entries} 条记录`];
    if (media) pieces.push(`留下 ${media} 个媒体`);
    if (followUps) pieces.push(`补充 ${followUps} 条后续`);
    return `${pieces.join('，')}。${topMood ? `最常出现的心情是“${topMood}”。` : ''}`;
  }, [overview]);

  return <>
    <View style={[styles.hero, { backgroundColor: readingTheme.surface }]}>
      <Text style={[styles.heroEyebrow, { color: readingTheme.secondary }]}>这一段日子的轮廓</Text>
      <Text style={[
        styles.heroText,
        {
          color: readingTheme.text,
          fontFamily: readingFontFamily,
          fontSize: 13 * fontScale,
          lineHeight: 20 * fontScale,
        },
      ]}>{narrative}</Text>
    </View>

    <Text style={[styles.sectionTitle, { color: readingTheme.text }]}>总览</Text>
    <View style={[styles.totalGrid, { backgroundColor: readingTheme.surface }]}>
      {TOTALS.map(({ key, label }) => (
        <View key={key} style={styles.totalCell}>
          <Text style={[styles.totalValue, { color: readingTheme.text }]}>{overview.current.totals[key]}</Text>
          <Text style={[styles.totalLabel, { color: readingTheme.secondary }]}>{label}</Text>
          <Text
            numberOfLines={1}
            style={[
              styles.totalChange,
              { color: overview.comparison[key].difference >= 0 ? readingTheme.accent : readingTheme.secondary },
            ]}
          >
            {changeLabel(
              overview.comparison[key].difference,
              overview.comparison[key].percentChange,
            )}
          </Text>
        </View>
      ))}
    </View>

    <Text style={[styles.sectionTitle, { color: readingTheme.text }]}>本期高光</Text>
    <View style={[styles.highlightGrid, { backgroundColor: readingTheme.surface }]}>
      <Highlight
        label="最晚落笔"
        value={overview.current.highlights.latestWritingTime ?? '—'}
        detail="一天中最晚的记录时间"
      />
      <Highlight
        label="记录最多"
        value={compactDate(overview.current.highlights.busiestDay?.key)}
        detail={overview.current.highlights.busiestDay
          ? `${overview.current.highlights.busiestDay.count} 条记录`
          : '还没有记录'}
      />
      <Highlight
        label="最长一篇"
        value={`${overview.current.highlights.longestEntry?.characters ?? 0} 字`}
        detail={compactDate(overview.current.highlights.longestEntry?.occurredAt)}
      />
      <Highlight
        label="周期总字数"
        value={`${overview.current.highlights.totalCharacters} 字`}
        detail="仅统计记录正文"
      />
    </View>

    <Text style={[styles.sectionTitle, { color: readingTheme.text }]}>记录趋势</Text>
    <TrendChart period={period} data={overview.current.trend} />

    <Text style={[styles.sectionTitle, { color: readingTheme.text }]}>常出现的内容</Text>
    <View style={styles.rankingStack}>
      <RankingCard title="标签" items={overview.current.rankings.tags} emptyText="还没有使用标签" />
      <RankingCard title="地点" items={overview.current.rankings.locations} emptyText="还没有记录地点" />
      <RankingCard title="心情" items={overview.current.rankings.moods} emptyText="还没有记录心情" />
    </View>
  </>;
}

function Highlight({
  label,
  value,
  detail,
}: {
  label: string;
  value: string;
  detail: string;
}) {
  const { readingTheme } = useAppPreferences();
  return (
    <View style={styles.highlightCell}>
      <Text style={[styles.highlightLabel, { color: readingTheme.accent }]}>{label}</Text>
      <Text numberOfLines={1} style={[styles.highlightValue, { color: readingTheme.text }]}>
        {value}
      </Text>
      <Text numberOfLines={1} style={[styles.highlightDetail, { color: readingTheme.secondary }]}>
        {detail}
      </Text>
    </View>
  );
}

function TrendChart({ period, data }: { period: StatisticsPeriod; data: StatisticsTrendItem[] }) {
  const { readingTheme } = useAppPreferences();
  const [width, setWidth] = useState(0);
  const values = data.map((item) => item.entries);
  const max = Math.max(1, ...values);
  const chartWidth = Math.max(0, width - 24);
  const height = 96;
  const points = values.map((value, index) => ({
    x: data.length <= 1 ? chartWidth / 2 : (index / (data.length - 1)) * chartWidth,
    y: 10 + (1 - value / max) * (height - 28),
    value,
  }));
  const labelStep = period === 'month' ? 5 : 1;

  return (
    <View
      style={[styles.chartCard, { backgroundColor: readingTheme.surface }]}
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
    >
      <View style={[styles.chartPlot, { height }]}>
        {[0, 1, 2].map((line) => (
          <View
            key={line}
            style={[
              styles.chartGridLine,
              { top: 10 + line * 31, backgroundColor: readingTheme.border },
            ]}
          />
        ))}
        {points.slice(0, -1).map((point, index) => {
          const next = points[index + 1];
          const dx = next.x - point.x;
          const dy = next.y - point.y;
          const length = Math.sqrt(dx * dx + dy * dy);
          return (
            <View
              key={`${data[index].key}-line`}
              style={[
                styles.chartLine,
                {
                  backgroundColor: readingTheme.accent,
                  left: 12 + point.x,
                  top: point.y,
                  width: length,
                  transform: [{ rotateZ: `${Math.atan2(dy, dx)}rad` }],
                },
              ]}
            />
          );
        })}
        {points.map((point, index) => (
          <View
            key={data[index].key}
            accessibilityLabel={`${trendLabel(period, data[index].key)}，${point.value}条记录`}
            style={[styles.chartPoint, { backgroundColor: readingTheme.accent, borderColor: readingTheme.surface, left: 9 + point.x, top: point.y - 3 }]}
          />
        ))}
      </View>
      <View style={styles.chartLabels}>
        {data.map((item, index) => (
          <Text
            key={item.key}
            style={[
              styles.chartLabel,
              { color: readingTheme.secondary },
              index % labelStep !== 0 && index !== data.length - 1 && styles.hiddenLabel,
            ]}
          >{trendLabel(period, item.key)}</Text>
        ))}
      </View>
      <View style={styles.chartLegend}>
        <View style={[styles.legendDot, { backgroundColor: readingTheme.accent }]} />
        <Text style={[styles.legendLabel, { color: readingTheme.secondary }]}>每日记录数量</Text>
      </View>
    </View>
  );
}

function RankingCard({
  title,
  items,
  emptyText,
}: {
  title: string;
  items: StatisticsRankingItem[];
  emptyText: string;
}) {
  const { readingTheme } = useAppPreferences();
  const max = Math.max(1, ...items.map((item) => item.count));
  return (
    <View style={[styles.rankingCard, { backgroundColor: readingTheme.surface }]}>
      <Text style={[styles.rankingTitle, { color: readingTheme.text }]}>{title}</Text>
      {items.length ? items.slice(0, 5).map((item, index) => (
        <View key={item.label} style={styles.rankingRow}>
          <Text numberOfLines={1} style={[styles.rankingLabel, { color: readingTheme.secondary }]}>
            {index + 1}. {item.label}
          </Text>
          <View style={[styles.rankingTrack, { backgroundColor: readingTheme.border }]}>
            <View style={[styles.rankingFill, { backgroundColor: readingTheme.accent, width: `${Math.max(8, item.count / max * 100)}%` }]} />
          </View>
          <Text style={[styles.rankingCount, { color: readingTheme.text }]}>{item.count}</Text>
        </View>
      )) : <Text style={[styles.rankingEmpty, { color: readingTheme.secondary }]}>{emptyText}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  hero: { padding: spacing.md, borderRadius: radii.lg },
  heroEyebrow: { fontSize: 9 },
  heroText: { marginTop: spacing.xs, fontFamily: fonts.serif, fontSize: 13, lineHeight: 20 },
  sectionTitle: { marginTop: spacing.md, marginBottom: spacing.xs, fontFamily: fonts.serif, fontSize: 14, fontWeight: '600' },
  totalGrid: { flexDirection: 'row', flexWrap: 'wrap', paddingVertical: spacing.md, borderRadius: radii.lg },
  totalCell: { width: '33.333%', minHeight: 68, alignItems: 'center', justifyContent: 'center', paddingVertical: spacing.sm, paddingHorizontal: spacing.xs },
  totalValue: { fontFamily: fonts.serif, fontSize: 16, lineHeight: 20 },
  totalLabel: { marginTop: 2, fontSize: 9, lineHeight: 12 },
  totalChange: { maxWidth: '100%', marginTop: 4, fontSize: 9, lineHeight: 12, textAlign: 'center' },
  highlightGrid: { flexDirection: 'row', flexWrap: 'wrap', paddingVertical: spacing.md, borderRadius: radii.lg },
  highlightCell: { width: '50%', minHeight: 76, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
  highlightLabel: { color: colors.primary, fontSize: 10, lineHeight: 13, fontWeight: '700', textAlign: 'center' },
  highlightValue: { marginTop: 2, fontFamily: fonts.serif, fontSize: 14, lineHeight: 18, textAlign: 'center' },
  highlightDetail: { marginTop: 3, fontSize: 9, lineHeight: 12, textAlign: 'center' },
  chartCard: { padding: spacing.sm, borderRadius: radii.lg, overflow: 'hidden' },
  chartPlot: { position: 'relative', paddingHorizontal: 12 },
  chartGridLine: { position: 'absolute', left: 12, right: 12, height: StyleSheet.hairlineWidth },
  chartLine: { position: 'absolute', height: 2, borderRadius: 1, backgroundColor: colors.primary, transformOrigin: 'left center' },
  chartPoint: { position: 'absolute', width: 8, height: 8, borderRadius: 4, borderWidth: 2, borderColor: '#FFFFFF', backgroundColor: colors.primary },
  chartLabels: { flexDirection: 'row', justifyContent: 'space-between', minHeight: 14 },
  chartLabel: { flex: 1, fontSize: 8, textAlign: 'center' },
  hiddenLabel: { opacity: 0 },
  chartLegend: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, marginTop: spacing.xs },
  legendDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: colors.primary },
  legendLabel: { fontSize: 9 },
  rankingStack: { gap: spacing.xs },
  rankingCard: { padding: spacing.sm, borderRadius: radii.lg },
  rankingTitle: { marginBottom: spacing.xs, fontSize: 10, fontWeight: '700' },
  rankingRow: { minHeight: 21, flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  rankingLabel: { width: 82, fontSize: 9 },
  rankingTrack: { flex: 1, height: 7, borderRadius: radii.pill, overflow: 'hidden' },
  rankingFill: { height: '100%', borderRadius: radii.pill, backgroundColor: colors.primary },
  rankingCount: { width: 24, fontSize: 9, textAlign: 'right' },
  rankingEmpty: { paddingVertical: spacing.sm, fontSize: 9 },
});
