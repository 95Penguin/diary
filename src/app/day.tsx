import { router, useFocusEffect, useLocalSearchParams, type Href } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Moment } from '@/components/annual/months';
import { EmptyState, LoadError, PageLoading, PageState } from '@/components/empty-state';
import { SummaryDateSheet } from '@/components/summary-date-sheet';
import { PageRetry } from '@/components/ui/page-retry';
import { IconButton } from '@/components/ui/buttons';
import { PageHeader } from '@/components/ui/page-header';
import { SectionTitle } from '@/components/ui/settings';
import { getDayReview, listDayMoments, type DayCursor } from '@/database/day-review';
import { useJournalDataRevision } from '@/hooks/use-journal-data-revision';
import { useLocalDay } from '@/hooks/use-local-day';
import { usePagedList } from '@/hooks/use-paged-list';
import { useAppPreferences } from '@/preferences/app-preferences';
import { fonts, radii, spacing } from '@/theme/tokens';
import { formatNightTime, weekdayLabel } from '@/utils/date';
import { localDateKey, parseLocalDateKey } from '@/utils/entry-time-range';
import { pixelDayRoute, reviewDate, reviewRoute, shiftDay, summaryRoute } from '@/utils/review-navigation';
import { timePixelColor } from '@/utils/time-pixel-colors';
import { EARLIEST_TIME_PIXEL_DATE } from '@/utils/time-pixels';

export default function DayScreen() {
  const { readingTheme: theme } = useAppPreferences();
  const today = useLocalDay();
  const { date } = useLocalSearchParams<{ date?: string }>();
  const [selection, setSelection] = useState<string | null>(null);
  const [picker, setPicker] = useState(false);
  const key = reviewDate(selection ?? date ?? today, today);
  function arrow(delta: number) {
    const disabled = !key || (delta < 0 ? key <= EARLIEST_TIME_PIXEL_DATE : key >= today);
    return <IconButton accessibilityLabel={delta < 0 ? '前一天' : '后一天'} disabled={disabled}
      onPress={() => key && setSelection(shiftDay(key, delta))} style={[styles.arrow, { backgroundColor: theme.surface }]}>
      <Text style={{ fontSize: 22, color: theme.accent }}>{delta < 0 ? '‹' : '›'}</Text>
    </IconButton>;
  }
  return <SafeAreaView edges={['top', 'bottom']} style={[styles.page, { backgroundColor: theme.background }]}>
    <PageHeader title="日期详情" action={key ? { label: key === today ? '写日记' : '补记',
      onPress: () => router.push({ pathname: '/compose', params: { date: key } }) } : undefined} />
    {key ? <>
      <View style={[styles.row, styles.navigation]}>
        {arrow(-1)}
        <Pressable accessibilityRole="button" accessibilityHint="选择日期" style={styles.date} onPress={() => setPicker(true)}>
          <Text adjustsFontSizeToFit numberOfLines={1} style={[styles.title, { color: theme.text }]}>
            {key.replace(/-/g, '/')}　{weekdayLabel(key + 'T12:00:00')}
          </Text>
        </Pressable>
        {arrow(1)}
      </View>
      <DayContent key={key} day={key} />
      {picker && <SummaryDateSheet period="week" forDay today={new Date()} value={parseLocalDateKey(key)!}
        onSelect={next => { setSelection(localDateKey(next)); setPicker(false); }} onClose={() => setPicker(false)} />}
    </> : <PageState title="这个日期暂时无法查看" action={{ label: '回到今天', onPress: () => setSelection(today) }} />}
  </SafeAreaView>;
}

type Details = Awaited<ReturnType<typeof getDayReview>>;

function DayContent({ day }: { day: string }) {
  const { readingTheme: theme } = useAppPreferences();
  const db = useSQLiteContext();
  const [data, setData] = useState<Details>();
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const revision = useJournalDataRevision(['entries', 'media', 'sleep', 'metadata']);
  const read = useCallback((cursor: DayCursor | null) => listDayMoments(db, day, cursor), [db, day]);
  const page = usePagedList(read, 0, revision);

  useFocusEffect(useCallback(() => {
    void retry;
    void revision;
    let active = true;
    setError(false);
    void getDayReview(db, day).then(result => {
      if (active) setData(result);
    }).catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [day, db, retry, revision]));

  if (error || (page.error && !page.items)) return <LoadError title="这一天暂时没有加载出来"
    onRetry={() => { void page.reload(); setRetry(n => n + 1); }} />;
  if (!data || !page.items) return <PageLoading />;
  const span = { start: day, end: day };
  const sleep = data.sleep?.occurredAt;
  function link(label: string, route: Href) {
    return <Pressable accessibilityRole="button" style={styles.link} onPress={() => router.push(route)}>
      <Text style={[styles.action, { color: theme.accent }]}>{label} ›</Text>
    </Pressable>;
  }
  return <FlatList data={page.items} keyExtractor={item => item.kind + (item.followUpId ?? item.id)}
    onEndReached={page.more} contentContainerStyle={styles.list} showsVerticalScrollIndicator={false}
    ListHeaderComponent={<>
      <View style={[styles.card, { backgroundColor: theme.surface }]}>
      <Pressable accessibilityRole="button" accessibilityHint="查看或修改当天的地点与人生阶段"
        onPress={() => router.push(pixelDayRoute(day))} style={styles.openPixels}>
        <View style={styles.row}>
          <Text style={[styles.sub, { color: theme.text }]}>时光像素</Text>
          <Text style={[styles.action, { color: theme.accent }]}>{data.pixels.length ? '查看' : '记录这一天'} ›</Text>
        </View>
        {data.pixels.map(pixel => <View key={pixel.kind} style={[styles.pixel, { borderLeftColor: timePixelColor(pixel.color) }]}>
          <Text style={{ color: theme.text, fontWeight: '600' }}>
            <Text style={[styles.label, { color: theme.secondary }]}>{pixel.kind === 'stage' ? '人生阶段' : '地点'}　</Text>{pixel.name}
          </Text>
          {!!pixel.note && <Text style={[styles.note, { color: theme.secondary }]}>{pixel.note}</Text>}
        </View>)}
      </Pressable>
      {!!sleep && <Pressable accessibilityRole="button" onPress={() => router.push(('/sleep-log/stats?night=' + day) as Href)}
        style={[styles.row, styles.sleep, { borderTopColor: theme.border }]}>
        <Text style={[styles.label, { color: theme.secondary }]}>当晚入睡</Text>
        <Text style={[styles.action, { color: theme.accent }]}>{formatNightTime(day, sleep)} ›</Text>
      </Pressable>}
      </View>
      <View style={[styles.row, styles.links]}>
        {link('周总结', summaryRoute('week', day))}
        {link('月总结', summaryRoute('month', day))}
        {data.mapped > 0 && link('当天足迹', reviewRoute('footprint-map', span))}
      </View>
      <View style={styles.row}>
        <SectionTitle first>{data.entries + ' 条日记 · ' + data.replies + ' 条后续'}</SectionTitle>
        {data.entries > 0 && link('搜索当天日记', reviewRoute('search', span))}
      </View>
    </>}
    renderItem={({ item }) => <View style={[styles.moment, { backgroundColor: theme.surface }]}><Moment item={item} /></View>}
    ListEmptyComponent={<EmptyState compact symbol="" title={data.entries || data.replies ? '当天没有可展示的片段' : '这一天还没有日记'}
      description={data.entries || data.replies ? '设为不再回忆的日记及后续不会在这里预览。' : '点右上角，记下这一天。'} />}
    ListFooterComponent={page.error ? <PageRetry retry={page.retry} refresh={page.refreshFailed} /> : null} />;
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  navigation: { marginHorizontal: spacing.xl, marginVertical: spacing.sm },
  arrow: { width: 40, height: 40 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.xs, flexWrap: 'wrap' },
  date: { flex: 1, minHeight: 44, justifyContent: 'center', alignItems: 'center' },
  title: { fontSize: 16, fontFamily: fonts.serif, fontWeight: '600' },
  list: { paddingHorizontal: spacing.xl, paddingBottom: spacing.xxl },
  openPixels: { minHeight: 44, justifyContent: 'center', paddingVertical: spacing.md },
  sleep: { minHeight: 44, paddingVertical: spacing.sm, alignContent: 'center', borderTopWidth: StyleSheet.hairlineWidth },
  card: { paddingHorizontal: spacing.lg, borderRadius: radii.lg },
  pixel: { borderLeftWidth: 3, paddingLeft: spacing.md, marginTop: spacing.md },
  sub: { fontWeight: '600', fontSize: 14 },
  label: { fontSize: 12, fontWeight: '400' },
  note: { marginTop: spacing.xs, fontSize: 12, lineHeight: 19 },
  links: { columnGap: spacing.md, marginBottom: spacing.sm },
  link: { minHeight: 44, justifyContent: 'center' },
  action: { fontWeight: '600', fontSize: 12 },
  moment: { marginBottom: spacing.sm, paddingHorizontal: spacing.md, borderRadius: radii.lg },
});
