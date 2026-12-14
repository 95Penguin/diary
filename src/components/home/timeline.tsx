import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, SectionList, StyleSheet, Text, View } from 'react-native';
import * as SplashScreen from 'expo-splash-screen';
import { router, type Href } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { BottomSheet } from '@/components/ui/bottom-sheet';
import { CompactPillButton } from '@/components/ui/buttons';
import { NUMBER_WHEEL_ITEM_HEIGHT, NumberWheelColumn } from '@/components/number-wheel-column';
import { TimelineFilterSheet } from '@/components/timeline-filter-sheet';
import { showAppDialog } from '@/components/app-dialog-host';
import { EmptyState } from '@/components/empty-state';
import { EntryCard } from '@/components/entry-card';
import { getEntryCard, countEntriesForLocalDate, listEntryMonthIndex, findTimelineJumpTarget, listNewerEntryPage, listEntryPage, type EntryListFilters, type EntryPageCursor, type EntryMonthIndexItem } from '@/database/journal-repository';
import type { Entry } from '@/domain/journal';
import { colors, fonts, radii, spacing } from '@/theme/tokens';
import { groupLabel, weekdayLabel } from '@/utils/date';
import { activeEntryFilters } from '@/utils/entry-filter-labels';
import { useAppPreferences } from '@/preferences/app-preferences';
import { finishStartupMetric, startupTimer } from '@/utils/startup-performance';
import { recordAppError } from '@/utils/app-error-log';
import { appendOlderWindow, prependNewerWindow } from '@/utils/timeline-window';

const PAGE_SIZE = 30;
const TIMELINE_MEMORY_WINDOW = PAGE_SIZE * 6;

function TimelineComponent({ onReady, todayKey, refreshKey, entryRefresh, scrollRequest, onOpen, onLongPress }: { onReady: () => void; todayKey: string; refreshKey: number; entryRefresh: { id: string; revision: number } | null; scrollRequest: number; onOpen: (entry: Entry) => void; onLongPress: (entry: Entry) => void }) {
  const db = useSQLiteContext();
  const { readingTheme } = useAppPreferences();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [cursor, setCursor] = useState<EntryPageCursor | null>(null);
  const [loading, setLoading] = useState(true);
  const [showInitialLoader, setShowInitialLoader] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [pageError, setPageError] = useState<'older' | 'newer' | null>(null);
  const [loadingNewer, setLoadingNewer] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const requestId = useRef(0);
  const paging = useRef(false);
  const listRef = useRef<SectionList<Entry>>(null);
  const initialLoadStartedAt = useRef(startupTimer());
  const [filters, setFilters] = useState<EntryListFilters>({});
  const [filterPickerVisible, setFilterPickerVisible] = useState(false);
  const [timeIndexVisible, setTimeIndexVisible] = useState(false);
  const [monthIndex, setMonthIndex] = useState<EntryMonthIndexItem[]>([]);
  const cachedIndex = useRef<{ filters: EntryListFilters; revision: number; day: string | null; items: EntryMonthIndexItem[] } | null>(null);
  const [pickerYear, setTimelinePickerYear] = useState(new Date().getFullYear());
  const [pickerMonth, setTimelinePickerMonth] = useState(new Date().getMonth() + 1);
  const [pickerDay, setTimelinePickerDay] = useState(new Date().getDate());
  const [pickerDayCount, setPickerDayCount] = useState<number | null>(null);
  const pickerYearRef = useRef(pickerYear);
  const pickerMonthRef = useRef(pickerMonth);
  const pickerDayRef = useRef(pickerDay);
  const [jumpStartCursor, setJumpStartCursor] = useState<EntryPageCursor | null>(null);
  const [newerCursor, setNewerCursor] = useState<EntryPageCursor | null>(null);
  const [hasNewer, setHasNewer] = useState(false);
  const [historyMode, setHistoryMode] = useState(false);
  const [highlightedEntryId, setHighlightedEntryId] = useState<string | null>(null);
  const [jumpNotice, setJumpNotice] = useState<string | null>(null);
  const pendingJumpRef = useRef(false);
  const visibleEntryDateRef = useRef<string | null>(null);
  const relativeDay = filters.time && !filters.time.startsWith('range:') ? todayKey : null;
  const filterLabels = useMemo(() => activeEntryFilters(filters).map((item) => item.label), [filters]);
  const activeFilterCount = filterLabels.length;
  const filterSummary = filterLabels.join(' · ');

  const loadFirstPage = useCallback(async () => {
    const currentRequest = ++requestId.current;
    paging.current = false;
    try {
      const page = await listEntryPage(db, { limit: PAGE_SIZE, filters, cursor: jumpStartCursor });
      if (currentRequest !== requestId.current) return;
      setLoadError(false);
      setPageError(null);
      setEntries(page.entries);
      setCursor(page.nextCursor);
      setHasMore(Boolean(page.nextCursor));
      if (jumpStartCursor) {
        const first = page.entries[0];
        setNewerCursor(first ? entryCursor(first) : jumpStartCursor);
        setHasNewer(Boolean(first));
      } else {
        setNewerCursor(null);
        setHasNewer(false);
      }
      if (pendingJumpRef.current && page.entries[0]) {
        pendingJumpRef.current = false;
        setHighlightedEntryId(page.entries[0].id);
        setTimeout(() => setHighlightedEntryId(null), 600);
        requestAnimationFrame(() => listRef.current?.scrollToLocation({ sectionIndex: 0, itemIndex: 0, animated: false, viewOffset: 0 }));
      }
      finishStartupMetric('home', initialLoadStartedAt.current);
      onReady();
    } catch (error) {
      void recordAppError('timeline.load', error);
      if (currentRequest === requestId.current) setLoadError(true);
    } finally {
      if (currentRequest === requestId.current) {
        setLoading(false);
        setLoadingMore(false);
        setLoadingNewer(false);
        void SplashScreen.hideAsync();
      }
    }
  }, [db, filters, jumpStartCursor, onReady]);

  useEffect(() => {
    if (refreshKey <= 0) return;
    const timer = setTimeout(() => void loadFirstPage(), 0);
    return () => clearTimeout(timer);
  }, [loadFirstPage, refreshKey, relativeDay]);

  useEffect(() => {
    if (!loading || entries.length) return;
    const timer = setTimeout(() => setShowInitialLoader(true), 300);
    return () => clearTimeout(timer);
  }, [entries.length, loading]);

  useEffect(() => {
    if (!entryRefresh) return;
    let active = true;
    void getEntryCard(db, entryRefresh.id, filters).then((updated) => {
      if (!active) return;
      setEntries((current) => {
        const existingIndex = current.findIndex((item) => item.id === entryRefresh.id);
        if (existingIndex < 0) return current;
        if (!updated) return current.filter((item) => item.id !== entryRefresh.id);
        const next = [...current];
        next[existingIndex] = updated;
        next.sort((a, b) => b.occurredAt.localeCompare(a.occurredAt) || b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
        return next;
      });
    }).catch(() => { /* Keep the existing card when a detail refresh fails. */ });
    return () => { active = false; };
  }, [db, entryRefresh, filters]);

  const loadMore = useCallback(async () => {
    if (!hasMore || !cursor || loading || loadingMore) return;
    if (paging.current) return;
    paging.current = true;
    const currentRequest = requestId.current;
    setPageError(null);
    setLoadingMore(true);
    try {
      const page = await listEntryPage(db, {
        limit: PAGE_SIZE,
        cursor,
        filters,
      });
      if (currentRequest !== requestId.current) return;
      setEntries((current) => {
        const window = appendOlderWindow(current, page.entries, TIMELINE_MEMORY_WINDOW);
        if (window.trimmedNewest) {
          const first = window.entries[0];
          setNewerCursor(first ? entryCursor(first) : null);
          setHasNewer(Boolean(first));
          setHistoryMode(true);
        }
        return window.entries;
      });
      setCursor(page.nextCursor);
      setHasMore(Boolean(page.nextCursor));
    } catch {
      if (currentRequest === requestId.current) setPageError('older');
    } finally {
      if (currentRequest === requestId.current) { paging.current = false; setLoadingMore(false); }
    }
  }, [cursor, db, filters, hasMore, loading, loadingMore]);

  const loadNewer = useCallback(async () => {
    if (!hasNewer || !newerCursor || loading || loadingNewer) return;
    if (paging.current) return;
    paging.current = true;
    const currentRequest = requestId.current;
    setPageError(null);
    setLoadingNewer(true);
    try {
      const page = await listNewerEntryPage(db, { limit: PAGE_SIZE, cursor: newerCursor, filters });
      if (currentRequest !== requestId.current) return;
      setEntries((current) => {
        const window = prependNewerWindow(current, page.entries, TIMELINE_MEMORY_WINDOW);
        if (window.trimmedOldest) {
          const last = window.entries.at(-1);
          setCursor(last ? entryCursor(last) : null);
          setHasMore(Boolean(last));
        }
        return window.entries;
      });
      const first = page.entries[0];
      setNewerCursor(page.nextCursor ?? (first ? entryCursor(first) : newerCursor));
      setHasNewer(Boolean(page.nextCursor));
    } catch {
      if (currentRequest === requestId.current) setPageError('newer');
    } finally {
      if (currentRequest === requestId.current) { paging.current = false; setLoadingNewer(false); }
    }
  }, [db, filters, hasNewer, loading, loadingNewer, newerCursor]);

  const groups = useMemo(() => {
    const today = new Date(todayKey + 'T12:00:00');
    const result: { label: string; weekday: string; data: Entry[] }[] = [];
    for (const entry of entries) {
      const label = groupLabel(entry.occurredAt, today);
      const previous = result.at(-1);
      if (previous?.label === label) previous.data.push(entry);
      else result.push({ label, weekday: weekdayLabel(entry.occurredAt), data: [entry] });
    }
    return result;
  }, [entries, todayKey]);

  const years = useMemo(() => [...new Set(monthIndex.map((item) => Number(item.key.slice(0, 4))))].sort((left, right) => left - right), [monthIndex]);
  const pickerMonths = useMemo(() => Array.from({ length: 12 }, (_, index) => index + 1), []);
  const pickerDays = useMemo(() => Array.from({ length: daysInMonth(pickerYear, pickerMonth) }, (_, index) => index + 1), [pickerMonth, pickerYear]);
  const viewabilityConfig = useMemo(() => ({ itemVisiblePercentThreshold: 20 }), []);
  const onViewableItemsChanged = useCallback(({ viewableItems }: { viewableItems: { item: Entry }[] }) => {
    const first = viewableItems.find((item) => item.item?.occurredAt)?.item;
    if (first) visibleEntryDateRef.current = first.occurredAt;
  }, []);

  useEffect(() => {
    if (!timeIndexVisible) return;
    let active = true;
    void countEntriesForLocalDate(db, pickerYear, pickerMonth, pickerDay, filters)
      .then((count) => { if (active) setPickerDayCount(count); })
      .catch(() => { if (active) setPickerDayCount(0); });
    return () => { active = false; };
  }, [db, filters, pickerDay, pickerMonth, pickerYear, timeIndexVisible]);

  async function openTimeIndex(initialDate?: string) {
    try {
      const revision = refreshKey + (entryRefresh?.revision ?? 0);
      const cache = cachedIndex.current;
      const items = cache && cache.filters === filters && cache.revision === revision && cache.day === relativeDay
        ? cache.items : await listEntryMonthIndex(db, filters);
      cachedIndex.current = { filters, revision, day: relativeDay, items };
      setMonthIndex(items);
      const visibleDate = new Date(initialDate ?? visibleEntryDateRef.current ?? todayKey + 'T12:00:00');
      const availableYears = [...new Set(items.map((item) => Number(item.key.slice(0, 4))))];
      const year = availableYears.includes(visibleDate.getFullYear()) ? visibleDate.getFullYear() : availableYears[0] ?? new Date().getFullYear();
      setTimelinePickerYear(year);
      setTimelinePickerMonth(visibleDate.getMonth() + 1);
      setTimelinePickerDay(Math.min(visibleDate.getDate(), daysInMonth(year, visibleDate.getMonth() + 1)));
      pickerYearRef.current = year;
      pickerMonthRef.current = visibleDate.getMonth() + 1;
      pickerDayRef.current = Math.min(visibleDate.getDate(), daysInMonth(year, visibleDate.getMonth() + 1));
      setPickerDayCount(null);
      setTimeIndexVisible(true);
    } catch {
      await showAppDialog({ title: '时间索引暂时不可用', message: '时间轴内容没有受到影响，请稍后重试。' });
    }
  }

  async function jumpToTimelineDate(year?: number, month?: number, day?: number) {
    const selectedYear = year ?? pickerYearRef.current;
    const selectedMonth = month ?? pickerMonthRef.current;
    const selectedDay = Math.min(day ?? pickerDayRef.current, daysInMonth(selectedYear, selectedMonth));
    const requestedBoundary = new Date(selectedYear, selectedMonth - 1, selectedDay + 1).toISOString();
    const target = await findTimelineJumpTarget(db, requestedBoundary, filters);
    if (!target) { setTimeIndexVisible(false); return; }
    const targetDate = new Date(target.occurredAt);
    const boundary = new Date(targetDate.getFullYear(), targetDate.getMonth(), targetDate.getDate() + 1).toISOString();
    visibleEntryDateRef.current = target.occurredAt;
    setJumpStartCursor({ occurredAt: boundary, createdAt: '', id: '' });
    setHistoryMode(true);
    pendingJumpRef.current = true;
    setTimeIndexVisible(false);
    setLoading(true);
    if (!target.exact) {
      setJumpNotice('当天没有记录，已定位到附近记录');
      setTimeout(() => setJumpNotice(null), 1800);
    }
  }

  function selectTimelinePickerYear(year: number) {
    if (pickerYearRef.current !== year) setPickerDayCount(null);
    pickerYearRef.current = year;
    setTimelinePickerYear(year);
    const day = Math.min(pickerDayRef.current, daysInMonth(year, pickerMonthRef.current));
    pickerDayRef.current = day;
    setTimelinePickerDay(day);
  }

  function selectTimelinePickerMonth(month: number) {
    if (pickerMonthRef.current !== month) setPickerDayCount(null);
    pickerMonthRef.current = month;
    setTimelinePickerMonth(month);
    const day = Math.min(pickerDayRef.current, daysInMonth(pickerYearRef.current, month));
    pickerDayRef.current = day;
    setTimelinePickerDay(day);
  }

  function selectTimelinePickerDay(day: number) { if (pickerDayRef.current !== day) setPickerDayCount(null); pickerDayRef.current = day; setTimelinePickerDay(day); }

  function jumpToToday() {
    visibleEntryDateRef.current = null;
    setJumpStartCursor(null);
    setHistoryMode(false);
    setTimeIndexVisible(false);
    if (jumpStartCursor) {
      pendingJumpRef.current = true;
      setLoading(true);
    } else if (hasNewer) {
      setLoading(true);
      pendingJumpRef.current = true;
      void loadFirstPage();
    } else requestAnimationFrame(() => listRef.current?.scrollToLocation({ sectionIndex: 0, itemIndex: 0, animated: true, viewOffset: 0 }));
  }

  const handledScrollRequest = useRef(0);
  useEffect(() => {
    if (handledScrollRequest.current === scrollRequest || !groups.length) return;
    handledScrollRequest.current = scrollRequest;
    listRef.current?.scrollToLocation({ sectionIndex: 0, itemIndex: 0, animated: true, viewOffset: 0 });
  }, [groups.length, scrollRequest]);

  if (loading && !entries.length) return showInitialLoader ? <ActivityIndicator style={styles.loader} color={readingTheme.accent} /> : <View />;
  if (loadError && !entries.length) return <View style={styles.loadFailure}><Text style={[styles.loadFailureTitle, { color: readingTheme.text }]}>时间轴暂时没有加载出来</Text><Text style={[styles.loadFailureText, { color: readingTheme.secondary }]}>记录仍保存在本机，可以重新读取。</Text><Pressable onPress={() => void loadFirstPage()} style={styles.retryButton}><Text style={styles.retryButtonText}>重新读取</Text></Pressable></View>;
  function openFilterPicker() {
    setFilterPickerVisible(true);
  }

  function applyFilterSelection(nextFilters: EntryListFilters) {
    const filtersChanged = !sameEntryFilters(filters, nextFilters);
    const shouldReload = jumpStartCursor !== null || filtersChanged || hasNewer;
    setJumpStartCursor(null);
    setNewerCursor(null);
    setHasNewer(false);
    setHistoryMode(false);
    pendingJumpRef.current = false;
    if (shouldReload) setLoading(true);
    if (filtersChanged) setFilters(nextFilters);
    else if (hasNewer && !jumpStartCursor) void loadFirstPage();
    setFilterPickerVisible(false);
  }

  return <View style={styles.timelineContainer}>
    {loadError && entries.length ? <Pressable onPress={() => void loadFirstPage()} style={styles.refreshFailure}><Text style={styles.refreshFailureText}>暂时无法刷新，正在显示上次内容　重试</Text></Pressable> : null}
    {jumpNotice ? <View pointerEvents="none" style={styles.timelineNotice}><Text style={styles.timelineNoticeText}>{jumpNotice}</Text></View> : null}
    <View style={styles.timelineTools}><CompactPillButton accessibilityLabel={activeFilterCount ? '筛选，' + filterSummary : '筛选'} onPress={openFilterPicker} style={[styles.filterMenuButton, { backgroundColor: activeFilterCount ? colors.primary : readingTheme.surface }]}><Text numberOfLines={1} style={[styles.filterMenuText, { color: readingTheme.accent }, Boolean(activeFilterCount) && styles.filterMenuTextActive]}>{filterSummary || '筛选'}</Text><View style={[styles.filterChevron, { borderColor: readingTheme.accent }, Boolean(activeFilterCount) && styles.filterChevronActive, filterPickerVisible && styles.filterChevronOpen]} /></CompactPillButton><View style={styles.timelineToolSpacer} /><CompactPillButton accessibilityLabel="打开回忆" onPress={() => router.push('/memories' as Href)} style={[styles.memoryShortcut, { backgroundColor: readingTheme.surface }]}><Text style={[styles.memoryShortcutText, { color: readingTheme.accent }]}>✦ 回忆</Text></CompactPillButton></View>
    <SectionList
      ref={listRef}
      sections={groups}
      keyExtractor={(entry) => entry.id}
      renderSectionHeader={({ section }) => <Pressable accessibilityLabel={`${section.label}，${section.weekday}，点击选择其他日期`} accessibilityRole="button" onPress={() => void openTimeIndex(section.data[0]?.occurredAt)} style={({ pressed }) => [styles.dayHeader, { backgroundColor: readingTheme.background }, pressed && styles.dayHeaderPressed]}><Text style={[styles.dayTitle, { color: readingTheme.text }]}>{section.label}</Text><Text style={[styles.weekday, { color: readingTheme.secondary }]}>{section.weekday}</Text></Pressable>}
      renderItem={({ item }) => <EntryCard entry={item} highlighted={item.id === highlightedEntryId} onPress={onOpen} onLongPress={onLongPress} />}
      ListEmptyComponent={<EmptyState title={!activeFilterCount ? '从此刻开始' : '没有相关记录'} description={!activeFilterCount ? '写下第一条记录，把日子慢慢收好。' : '减少一个筛选条件试试。'} />}
      contentContainerStyle={styles.timeline}
      showsVerticalScrollIndicator={false}
      stickySectionHeadersEnabled={false}
      initialNumToRender={8}
      maxToRenderPerBatch={6}
      updateCellsBatchingPeriod={50}
      windowSize={7}
      removeClippedSubviews={Platform.OS === 'android'}
      onEndReached={() => { if (!pageError) void loadMore(); }}
      onEndReachedThreshold={0.6}
      refreshing={loadingNewer}
      onRefresh={() => { if (hasNewer) void loadNewer(); }}
      onViewableItemsChanged={onViewableItemsChanged}
      viewabilityConfig={viewabilityConfig}
      maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
      ListHeaderComponent={pageError === 'newer' ? <Pressable onPress={() => void loadNewer()} style={styles.refreshFailure}><Text style={{ color: readingTheme.accent }}>新记录加载失败，点按重试</Text></Pressable> : null}
      ListFooterComponent={pageError === 'older' ? <Pressable onPress={() => void loadMore()} style={styles.refreshFailure}><Text style={{ color: readingTheme.accent }}>更早记录加载失败，点按重试</Text></Pressable> : loadingMore ? <ActivityIndicator style={styles.pageLoader} color={readingTheme.accent} /> : null}
    />
    {historyMode ? <Pressable accessibilityLabel="回到最新记录" onPress={jumpToToday} style={[styles.backToLatest, { backgroundColor: readingTheme.surface }]}><Text style={styles.backToLatestText}>↑ 回到最新</Text></Pressable> : null}
    {filterPickerVisible ? <TimelineFilterSheet filters={filters} onClose={() => setFilterPickerVisible(false)} onApply={applyFilterSelection} /> : null}
    {timeIndexVisible && <BottomSheet visible onClose={() => setTimeIndexVisible(false)} backgroundColor={readingTheme.background} contentHeight={324} scrollable>
      <View style={[styles.timeIndexHeader, { borderBottomColor: readingTheme.border }]}><Pressable hitSlop={12} onPress={() => setTimeIndexVisible(false)}><Text style={[styles.timeIndexHeaderAction, { color: readingTheme.secondary }]}>取消</Text></Pressable><Text style={[styles.timeIndexTitle, { color: readingTheme.text }]}>选择日期</Text><Pressable hitSlop={12} onPress={() => void jumpToTimelineDate()}><Text style={styles.timeIndexHeaderAction}>确定</Text></Pressable></View>
      <View style={styles.timeWheel}><View pointerEvents="none" style={[styles.timeWheelSelection, { borderColor: readingTheme.border }]} /><NumberWheelColumn values={years} selected={pickerYear} suffix="年" onPreview={(value) => { pickerYearRef.current = value; }} onSelect={selectTimelinePickerYear} /><NumberWheelColumn values={pickerMonths} selected={pickerMonth} suffix="月" onPreview={(value) => { pickerMonthRef.current = value; }} onSelect={selectTimelinePickerMonth} /><NumberWheelColumn values={pickerDays} selected={pickerDay} suffix="日" onPreview={(value) => { pickerDayRef.current = value; }} onSelect={selectTimelinePickerDay} /></View>
      <Text style={[styles.timeIndexSummary, { color: readingTheme.secondary }]}>{pickerDayCount === null ? '正在统计当天记录…' : pickerDayCount > 0 ? `当天有 ${pickerDayCount} 条记录` : '当天没有记录'}</Text>
      <View style={styles.timeIndexActions}><Pressable disabled={!monthIndex.length} onPress={() => { const earliest = monthIndex.at(-1); if (!earliest) return; const [year, month] = earliest.key.split('-').map(Number); void jumpToTimelineDate(year, month, 1); }}><Text style={[styles.timeIndexAction, !monthIndex.length && styles.timeIndexActionDisabled]}>最早记录</Text></Pressable><Pressable onPress={jumpToToday}><Text style={styles.timeIndexAction}>今天</Text></Pressable></View>
    </BottomSheet>}
  </View>;
}

function entryCursor(entry: Entry): EntryPageCursor {
  return { occurredAt: entry.occurredAt, createdAt: entry.createdAt, id: entry.id };
}

function daysInMonth(year: number, month: number) {
  return new Date(year, month, 0).getDate();
}

function sameEntryFilters(left: EntryListFilters, right: EntryListFilters) {
  return left.time === right.time
    && left.location === right.location
    && left.tag === right.tag
    && left.mood === right.mood
    && left.weather === right.weather
    && left.favorite === right.favorite
    && left.media === right.media
    && left.followUp === right.followUp;
}


export const Timeline = memo(TimelineComponent);

const styles = StyleSheet.create({
  loader: { marginTop: 80 }, pageLoader: { marginVertical: spacing.lg },
  loadFailure: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xxxl }, loadFailureTitle: { fontFamily: fonts.serif, fontSize: 18 }, loadFailureText: { marginTop: spacing.sm, fontSize: 12, textAlign: 'center' }, retryButton: { marginTop: spacing.xl, paddingHorizontal: spacing.xl, paddingVertical: spacing.sm, borderRadius: radii.pill, backgroundColor: colors.primary }, retryButtonText: { color: '#FFFFFF', fontSize: 11, fontWeight: '700' }, refreshFailure: { alignItems: 'center', paddingVertical: spacing.xs, backgroundColor: colors.primarySoft }, refreshFailureText: { color: colors.primary, fontSize: 10 },
  timelineContainer: { flex: 1 }, timeline: { paddingHorizontal: spacing.xl, paddingBottom: spacing.xxxl },
  backToLatest: { position: 'absolute', zIndex: 15, right: spacing.xl, bottom: spacing.lg, minHeight: 36, justifyContent: 'center', paddingHorizontal: spacing.md, borderRadius: radii.pill, elevation: 4, shadowColor: '#000000', shadowOpacity: 0.1, shadowRadius: 8, shadowOffset: { width: 0, height: 3 } }, backToLatestText: { color: colors.primary, fontSize: 10, fontWeight: '700' },
  timelineNotice: { position: 'absolute', zIndex: 20, top: 46, alignSelf: 'center', paddingHorizontal: spacing.md, paddingVertical: 7, borderRadius: radii.pill, backgroundColor: '#25302CEB' }, timelineNoticeText: { color: '#FFFFFF', fontSize: 10, fontWeight: '600' },
  timelineTools: { height: 44, flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.xl, gap: spacing.sm }, timelineToolSpacer: { flex: 1 }, memoryShortcut: { flexShrink: 0, backgroundColor: colors.primarySoft }, memoryShortcutText: { color: colors.primary, fontSize: 10, lineHeight: 14, fontWeight: '700' }, filterMenuButton: { maxWidth: '65%', gap: 6, backgroundColor: colors.surfaceMuted }, filterMenuText: { flexShrink: 1, color: colors.primary, fontSize: 10, lineHeight: 14, fontWeight: '700' }, filterMenuTextActive: { color: '#FFFFFF' }, filterChevron: { width: 6, height: 6, marginTop: -2, borderRightWidth: 1.5, borderBottomWidth: 1.5, borderColor: colors.primary, transform: [{ rotate: '45deg' }] }, filterChevronActive: { borderColor: '#FFFFFF' }, filterChevronOpen: { marginTop: 3, transform: [{ rotate: '-135deg' }] },
  timeIndexHeader: { height: 54, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.xl, borderBottomWidth: StyleSheet.hairlineWidth }, timeIndexTitle: { fontFamily: fonts.serif, fontSize: 16, fontWeight: '700' }, timeIndexHeaderAction: { minWidth: 44, color: colors.primary, fontSize: 14, fontWeight: '600' }, timeWheel: { height: 176, overflow: 'hidden', flexDirection: 'row', marginTop: spacing.md, paddingHorizontal: spacing.lg }, timeWheelSelection: { position: 'absolute', left: spacing.lg, right: spacing.lg, top: 66, height: NUMBER_WHEEL_ITEM_HEIGHT, borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth }, timeIndexSummary: { marginTop: spacing.md, fontSize: 10, lineHeight: 14, textAlign: 'center' }, timeIndexActions: { minHeight: 32, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: spacing.xs, paddingHorizontal: spacing.xxl }, timeIndexAction: { color: colors.primary, fontSize: 12, fontWeight: '700' }, timeIndexActionDisabled: { opacity: 0.35 },
  dayHeader: { minHeight: 36, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginHorizontal: -spacing.xs, paddingHorizontal: spacing.xs, paddingTop: 3, paddingBottom: 3, borderRadius: radii.sm }, dayHeaderPressed: { opacity: 0.58 },
  dayTitle: { color: colors.text, fontFamily: fonts.serif, fontSize: 16, lineHeight: 23, fontWeight: '600', includeFontPadding: false },
  weekday: { color: colors.textFaint, fontFamily: fonts.sans, fontSize: 9, lineHeight: 14, includeFontPadding: false },
});
