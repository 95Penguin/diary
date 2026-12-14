import { PageLoading } from '@/components/empty-state';
import { PageHeader } from '@/components/ui/page-header';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, AppState, InteractionManager, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { router, useFocusEffect, type Href } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { SymbolView } from 'expo-symbols';
import { SafeAreaView } from 'react-native-safe-area-context';

import { getEntry, getRandomMemoryEntry, listMemoryEntryIndex, listMemoryAttributeIndex, listSuppressedMemoryEntryIds, restoreMemoryRecommendation, suppressMemoryEntry } from '@/database/journal-repository';
import type { Entry, MemoryEntryIndex } from '@/domain/journal';
import { colors, fonts, radii, spacing } from '@/theme/tokens';
import { useAppPreferences } from '@/preferences/app-preferences';
import { AppDialog } from '@/components/app-dialog';
import { showAppDialog } from '@/components/app-dialog-host';
import { MediaThumbnail } from '@/components/media-view';
import { CompactPillButton } from '@/components/ui/buttons';
import { BottomSheet } from '@/components/ui/bottom-sheet';
import { useJournalDataRevision } from '@/hooks/use-journal-data-revision';
import { formatTime } from '@/utils/date';
import { encodeEntryDateRange, localDateKey } from '@/utils/entry-time-range';
import { pickUnseenMemoryId } from '@/utils/memory-shuffle';

type Attribute = 'tag' | 'location' | 'mood';
type MemoryMode = 'random' | 'today' | 'month' | 'yearWeek' | Attribute;
const attributeTitles = { tag: '标签', location: '地点', mood: '心情' };
function isAttribute(mode: string): mode is Attribute {
  return mode === 'tag' || mode === 'location' || mode === 'mood';
}

function viewRecords(start: Date, end = start) {
  router.push({ pathname: '/search', params: { time: encodeEntryDateRange(localDateKey(start), localDateKey(end)) } });
}

const modes: { value: MemoryMode; label: string }[] = [
  { value: 'random', label: '随缘拾起' }, { value: 'today', label: '那年今日' },
  { value: 'month', label: '一个月前' }, { value: 'yearWeek', label: '一年前本周' }, { value: 'tag', label: '按标签' },
  { value: 'location', label: '按地点' }, { value: 'mood', label: '按心情' },
];

type MemoryIndexCache = { entries: MemoryEntryIndex[]; suppressedIds: string[] };
let memoryIndexCache: MemoryIndexCache | null = null;

function localDate(value: string) { return new Date(value); }
function sameDay(a: Date, b: Date) { return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate(); }
function startOfDay(date: Date) { return new Date(date.getFullYear(), date.getMonth(), date.getDate()); }
function shiftedMonthDate(date: Date, offset: number) {
  const target = new Date(date.getFullYear(), date.getMonth() + offset, 1);
  const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(Math.min(date.getDate(), lastDay));
  return target;
}
function formatDate(value: string) { return new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' }).format(localDate(value)); }

export default function MemoriesScreen() {
  const db = useSQLiteContext();
  const { readingTheme, readingBodyStyle, readingFontFamily, fontScale } = useAppPreferences();
  const revision = useJournalDataRevision(['entries', 'metadata']);
  const [initialCache] = useState<MemoryIndexCache | null>(() => memoryIndexCache);
  const [entries, setEntries] = useState<MemoryEntryIndex[]>(() => initialCache?.entries ?? []);
  const [pickedResult, setPickedResult] = useState<{ id: string; entry: Entry | null; failed: boolean; revision: number } | null>(null);
  const [pickedRetry, setPickedRetry] = useState(0);
  const [suppressed, setSuppressed] = useState<Set<string>>(() => new Set(initialCache?.suppressedIds ?? []));
  const [attribute, setAttribute] = useState<{ kind: Attribute; label: string; ids: Set<string> } | null>(null);
  const [picker, setPicker] = useState<'mode' | Attribute | 'hidden' | null>(null);
  const [pickerQuery, setPickerQuery] = useState('');
  const [attributeIndex, setAttributeIndex] = useState<{
    kind: Attribute; revision: number; items: { entryId: string; label: string }[];
  } | null>(null);
  const seen = useRef(new Set<string>());
  const updatingRecommendations = useRef(false);
  const [loading, setLoading] = useState(true);
  const [indexError, setIndexError] = useState(false);
  const [indexRetry, setIndexRetry] = useState(0);
  const [indexReady, setIndexReady] = useState(false);
  const [insightsReady, setInsightsReady] = useState(Boolean(initialCache));
  const [mode, setMode] = useState<MemoryMode>('random');
  const [yearPickerVisible, setYearPickerVisible] = useState(false);
  const loadedRef = useRef(false);
  const yearListRef = useRef<ScrollView>(null);
  const [hideTarget, setHideTarget] = useState<string | null>(null);
  const [pickedId, setPickedId] = useState<string | null>(null);
  const pickedIdRef = useRef<string | null>(null);
  const [now, setNow] = useState(() => new Date());
  const [selectedYear, setSelectedYear] = useState(() => new Date().getFullYear());
  const currentYearRef = useRef(now.getFullYear());

  useFocusEffect(useCallback(() => {
    let active = true;
    let indexTimer: ReturnType<typeof setTimeout> | null = null;
    const firstLoad = !loadedRef.current;
    if (firstLoad) { setLoading(true); if (!initialCache) setInsightsReady(false); }
    const task = InteractionManager.runAfterInteractions(() => {
      void (async () => {
        try {
          // A retry can load the full index directly even if the fast random query failed.
          if (firstLoad && indexRetry === 0 && !pickedIdRef.current) {
            const initialEntry = await getRandomMemoryEntry(db, new Date().toISOString());
            if (!active) return;
            if (initialEntry) {
              pickedIdRef.current = initialEntry.id;
              setPickedId(initialEntry.id);
              setPickedResult({ id: initialEntry.id, entry: initialEntry, failed: false, revision });
              setLoading(false);
              await new Promise<void>((resolve) => { indexTimer = setTimeout(resolve, 240); });
              if (!active) return;
            }
          }
          const [items, hiddenIds] = await Promise.all([listMemoryEntryIndex(db), listSuppressedMemoryEntryIds(db)]);
          if (!active) return;
          memoryIndexCache = { entries: items, suppressedIds: hiddenIds };
          loadedRef.current = true;
          setIndexError(false);
          setEntries(items); setSuppressed(new Set(hiddenIds)); setIndexReady(true); setLoading(false);
        } catch {
          if (!active) return;
          if (firstLoad) setLoading(false);
          setIndexError(true);
        }
      })();
    });
    return () => { active = false; task.cancel(); if (indexTimer) clearTimeout(indexTimer); };
  }, [db, initialCache, revision, indexRetry]));
  useEffect(() => {
    if (loading || !indexReady) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => setInsightsReady(true), 80);
    });
    return () => { cancelAnimationFrame(frame); if (timer) clearTimeout(timer); };
  }, [indexReady, loading]);
  useFocusEffect(useCallback(() => {
    let timer: ReturnType<typeof setTimeout>;
    function refreshDay() {
      clearTimeout(timer);
      const current = new Date();
      const previousYear = currentYearRef.current;
      currentYearRef.current = current.getFullYear();
      setNow(current);
      setSelectedYear((year) => year === previousYear ? current.getFullYear() : year);
      const midnight = new Date(current.getFullYear(), current.getMonth(), current.getDate() + 1);
      timer = setTimeout(refreshDay, midnight.getTime() - current.getTime() + 100);
    }
    refreshDay();
    const subscription = AppState.addEventListener('change', (state) => { if (state === 'active') refreshDay(); });
    return () => { subscription.remove(); clearTimeout(timer); };
  }, []));

  const requestedKind = picker && picker !== 'mode' && picker !== 'hidden' ? picker : isAttribute(mode) ? mode : null;
  useEffect(() => {
    if (!requestedKind || (attributeIndex?.kind === requestedKind && attributeIndex.revision === revision)) return;
    let active = true;
    void listMemoryAttributeIndex(db, requestedKind).then((items) => {
      if (!active) return;
      setAttributeIndex({ kind: requestedKind, revision, items });
      setAttribute((current) => current?.kind === requestedKind
        ? { ...current, ids: new Set(items.filter((item) => item.label === current.label).map((item) => item.entryId)) }
        : current);
    }).catch(() => {
      if (!active) return;
      setPicker(null);
      void showAppDialog({ title: '暂时无法读取' + attributeTitles[requestedKind], message: '请稍后再试。' });
    });
    return () => { active = false; };
  }, [db, requestedKind, revision, attributeIndex]);

  const available = useMemo(() => entries.filter((entry) =>
    !suppressed.has(entry.id) && localDate(entry.occurredAt) <= now), [entries, now, suppressed]);
  const hidden = useMemo(() => entries.filter((entry) => suppressed.has(entry.id)), [entries, suppressed]);
  const options = useMemo(() => {
    if (!attributeIndex || attributeIndex.kind !== picker) return [];
    const allowed = new Set(available.map((entry) => entry.id));
    const counts = new Map<string, number>();
    for (const item of attributeIndex.items) {
      if (allowed.has(item.entryId)) counts.set(item.label, (counts.get(item.label) ?? 0) + 1);
    }
    return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'));
  }, [attributeIndex, available, picker]);
  const choices = options.filter(([label]) => label.toLocaleLowerCase().includes(pickerQuery.trim().toLocaleLowerCase()));
  const candidates = useMemo(() => {
    if (mode === 'random') return available;
    if (mode === 'today') return available.filter((entry) => {
      const date = localDate(entry.occurredAt);
      return date.getFullYear() < now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
    });
    if (mode === 'month') {
      const target = shiftedMonthDate(now, -1);
      return available.filter((entry) => sameDay(localDate(entry.occurredAt), target));
    }
    if (mode === 'yearWeek') {
      const target = new Date(now); target.setFullYear(now.getFullYear() - 1);
      const monday = startOfDay(target); monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
      const end = new Date(monday); end.setDate(end.getDate() + 7);
      return available.filter((entry) => { const date = localDate(entry.occurredAt); return date >= monday && date < end; });
    }
    return attribute?.kind === mode ? available.filter((entry) => attribute.ids.has(entry.id)) : [];
  }, [available, mode, now, attribute]);
  const candidateIds = useMemo(() => candidates.map((entry) => entry.id), [candidates]);
  useEffect(() => {
    if (!indexReady || loading) return;
    if (pickedIdRef.current && candidateIds.includes(pickedIdRef.current)) return;
    const nextId = pickUnseenMemoryId(candidateIds, pickedIdRef.current, seen.current);
    pickedIdRef.current = nextId;
    setPickedId(nextId);
  }, [candidateIds, indexReady, loading]);

  useEffect(() => {
    let active = true;
    if (!pickedId || (pickedResult?.id === pickedId && pickedResult.revision === revision)) return;
    void getEntry(db, pickedId).then((entry) => { if (active) setPickedResult({ id: pickedId, entry, failed: !entry, revision }); }).catch(() => { if (active) setPickedResult({ id: pickedId, entry: null, failed: true, revision }); });
    return () => { active = false; };
  }, [db, pickedId, pickedResult?.id, pickedResult?.revision, pickedRetry, revision]);
  const picked = pickedResult?.id === pickedId && pickedResult.revision === revision
    && (!indexReady || candidateIds.includes(pickedResult.id)) ? pickedResult.entry : null;
  const pickedLoading = Boolean(pickedId && (pickedResult?.id !== pickedId || pickedResult.revision !== revision));
  const pickedFailed = Boolean(pickedId && pickedResult?.id === pickedId && pickedResult.failed);

  function pickNext() {
    const nextId = pickUnseenMemoryId(candidateIds, pickedIdRef.current, seen.current);
    pickedIdRef.current = nextId;
    setPickedId(nextId);
  }

  const review = useMemo(() => {
    const week = startOfDay(now);
    week.setDate(week.getDate() - 6);
    const month = new Date(now.getFullYear(), now.getMonth(), 1);
    const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const recent = insightsReady ? entries.filter((entry) => localDate(entry.occurredAt) < end) : [];
    return {
      week, month,
      weekEntries: recent.filter((entry) => localDate(entry.occurredAt) >= week),
      monthEntries: recent.filter((entry) => localDate(entry.occurredAt) >= month),
    };
  }, [entries, insightsReady, now]);
  const footprintYearData = useMemo(() => {
    const counts = new Map<number, number>();
    let firstYear = now.getFullYear();
    let lastYear = now.getFullYear();
    for (const entry of insightsReady ? entries : []) {
      const year = localDate(entry.occurredAt).getFullYear();
      counts.set(year, (counts.get(year) ?? 0) + 1);
      firstYear = Math.min(firstYear, year);
      lastYear = Math.max(lastYear, year);
    }
    return { counts, years: Array.from({ length: lastYear - firstYear + 1 }, (_, index) => firstYear + index) };
  }, [entries, insightsReady, now]);
  const footprintYears = footprintYearData.years;
  const footprintYear = footprintYears.includes(selectedYear) ? selectedYear : now.getFullYear();
  const selectedYearIndex = footprintYears.indexOf(footprintYear);
  const previousYear = selectedYearIndex > 0 ? footprintYears[selectedYearIndex - 1] : null;
  const nextYear = selectedYearIndex >= 0 && selectedYearIndex < footprintYears.length - 1 ? footprintYears[selectedYearIndex + 1] : null;

  async function hidePicked() {
    if (!hideTarget || updatingRecommendations.current) return;
    updatingRecommendations.current = true;
    try {
      await suppressMemoryEntry(db, hideTarget);
      updateHidden(new Set(suppressed).add(hideTarget));
    } catch { await showAppDialog({ title: '操作失败', message: '暂时无法隐藏这条记录。' }); }
    finally { updatingRecommendations.current = false; }
  }

  function confirmHidePicked() {
    if (!picked) return;
    setHideTarget(picked.id);
  }

  const modeLabel = modes.find((item) => item.value === mode)?.label ?? '随缘拾起';
  function updateHidden(next: Set<string>) {
    if (memoryIndexCache) memoryIndexCache = { ...memoryIndexCache, suppressedIds: [...next] };
    setSuppressed(next);
  }

  async function restoreHidden(id: string) {
    if (updatingRecommendations.current) return;
    updatingRecommendations.current = true;
    try {
      await restoreMemoryRecommendation(db, id);
      const next = new Set(suppressed);
      next.delete(id);
      updateHidden(next);
      if (hidden.length === 1) setPicker(null);
    } catch {
      setPicker(null);
      await showAppDialog({ title: '暂时无法恢复推荐', message: '请稍后再试。' });
    } finally { updatingRecommendations.current = false; }
  }

  function chooseMode(next: MemoryMode, label?: string) {
    if (isAttribute(next)) {
      if (!label) { setPickerQuery(''); setPicker(next); return; }
      const ids = new Set(attributeIndex?.items.filter((item) => item.label === label).map((item) => item.entryId));
      setAttribute({ kind: next, label, ids });
    } else setAttribute(null);
    if (mode !== next || attribute?.label !== label) seen.current.clear();
    setMode(next);
    setPicker(null);
  }

  if (loading) return <SafeAreaView style={[styles.safe, { backgroundColor: readingTheme.background }]}><PageHeader title="拾起一刻" /><PageLoading /></SafeAreaView>;
  return <SafeAreaView edges={['top']} style={[styles.safe, { backgroundColor: readingTheme.background }]}>
    <PageHeader title="拾起一刻" />
    <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
      {indexError && <Pressable accessibilityRole="button" onPress={() => setIndexRetry((value) => value + 1)} style={{ paddingVertical: spacing.md }}>
        <Text style={{ color: readingTheme.accent, fontSize: 12 }}>回忆加载失败，点按重试</Text>
      </Pressable>}
      <View style={styles.modeRow}>
        <CompactPillButton accessibilityLabel="选择拾取方式" disabled={!indexReady} onPress={() => setPicker('mode')}
          style={[styles.modeButton, { backgroundColor: readingTheme.surface }]}>
          <Text numberOfLines={1} style={[styles.modeButtonText, { color: readingTheme.accent }]}>
            {attribute ? (attribute.kind === 'tag' ? '#' : '') + attribute.label : modeLabel}
          </Text>
          <View style={[styles.modeChevron, { borderColor: readingTheme.accent }, picker && styles.modeChevronOpen]} />
        </CompactPillButton>
        <Text numberOfLines={1} style={[styles.candidateCount, { color: readingTheme.secondary }]}>
          {indexError ? '' : !indexReady ? '正在整理回忆…' : candidates.length ? candidates.length + ' 条可拾起' : '暂无记录'}
        </Text>
        <CompactPillButton accessibilityLabel="再拾一条" disabled={!indexReady || candidates.length < 2}
          onPress={pickNext} style={[styles.shuffleButton, candidates.length < 2 && styles.yearButtonDisabled]}>
          <SymbolView name={{ ios: 'arrow.clockwise', android: 'refresh', web: 'refresh' }} size={17} tintColor="#FFFFFF" />
        </CompactPillButton>
      </View>
      {indexError && !indexReady && !picked ? null : pickedLoading ? <View style={[styles.memoryCard, styles.memoryCardLoading, { backgroundColor: readingTheme.surface }]}><ActivityIndicator color={readingTheme.accent} /></View> : pickedFailed ? <View style={[styles.empty, { backgroundColor: readingTheme.surface }]}><Text style={[styles.emptyTitle, { color: readingTheme.text }]}>这条回忆暂时没有打开</Text><Text style={[styles.emptyText, { color: readingTheme.secondary }]}>记录仍保存在本机，可以重试或换一条看看。</Text><View style={styles.memoryErrorActions}><Pressable onPress={() => { setPickedResult(null); setPickedRetry((value) => value + 1); }} style={[styles.memoryErrorButton, { backgroundColor: readingTheme.background }]}><Text style={[styles.memoryErrorButtonText, { color: readingTheme.accent }]}>重试</Text></Pressable><Pressable onPress={pickNext} style={[styles.memoryErrorButton, styles.memoryErrorButtonPrimary]}><Text style={styles.memoryErrorButtonPrimaryText}>换一条</Text></Pressable></View></View> : picked ? <View style={[styles.memoryCard, { backgroundColor: readingTheme.surface }]}>
        <View style={styles.memoryHeader}><Text style={[styles.memoryDate, { color: readingTheme.accent }]}>{formatDate(picked.occurredAt)}</Text><Pressable accessibilityLabel="不再推荐这条记录" disabled={!indexReady} onPress={confirmHidePicked} hitSlop={10}><Text style={[styles.memoryMenu, { color: readingTheme.secondary }]}>•••</Text></Pressable></View>
        <Pressable onPress={() => router.push({ pathname: '/entry/[id]', params: { id: picked.id } })} style={[styles.memoryBody, !picked.images.length && styles.memoryBodyWithoutImage]}>
          <MemoryThumbnails images={picked.images} />
          <View style={styles.memoryText}>
            <Text numberOfLines={5} style={[styles.memoryContent, { color: readingBodyStyle.color, fontFamily: readingFontFamily, fontSize: 15 * fontScale, lineHeight: 23 * fontScale * readingBodyStyle.lineHeightMultiplier, letterSpacing: readingBodyStyle.letterSpacing }]}>{picked.content}</Text>
            {picked.mood || picked.weather ? <Text style={[styles.meta, { color: readingTheme.secondary }]}>{[picked.mood, picked.weather].filter(Boolean).join(' · ')}</Text> : null}
          </View>
        </Pressable>
      </View> : <View style={[styles.empty, { backgroundColor: readingTheme.surface }]}><Text style={[styles.emptyTitle, { color: readingTheme.text }]}>{entries.length ? '这个范围暂时没有回忆' : '还没有可以拾起的记录'}</Text><Text style={[styles.emptyText, { color: readingTheme.secondary }]}>{entries.length ? '点按左上角，换一种拾取方式。' : '写下第一条日记，以后就能在这里重逢。'}</Text></View>}
      {insightsReady ? <><Text style={[styles.sectionTitle, { color: readingTheme.text }]}>近况回顾</Text>
      <View style={[styles.reviewGroup, { backgroundColor: readingTheme.surface }]}>
        <View style={styles.reviewStrip}>
          <ReviewMetric title="最近 7 天" entries={review.weekEntries} onPress={() => viewRecords(review.week, now)} />
          <View style={[styles.reviewDivider, { backgroundColor: readingTheme.border }]} />
          <ReviewMetric title={now.getMonth() + 1 + ' 月'} entries={review.monthEntries} onPress={() => viewRecords(review.month, now)} />
        </View>
      </View>
      <Pressable
        accessibilityLabel="查看时光总结"
        onPress={() => router.push({ pathname: '/summaries', params: { period: 'month' } })}
        style={({ pressed }) => [styles.summaryLink, { backgroundColor: readingTheme.surface }, pressed && styles.summaryLinkPressed]}
      >
        <View style={[styles.summaryIcon, { backgroundColor: readingTheme.accentSoft }]}><SymbolView name={{ ios: 'chart.line.uptrend.xyaxis', android: 'insights', web: 'insights' }} size={18} tintColor={readingTheme.accent} /></View>
        <View style={styles.summaryCopy}>
          <Text style={[styles.summaryLinkTitle, { color: readingTheme.accent }]}>时光总结</Text>
          <Text style={[styles.summaryLinkDescription, { color: readingTheme.secondary }]}>查看周、月与年度记录趋势</Text>
        </View>
        <SymbolView name={{ ios: 'chevron.right', android: 'chevron_right', web: 'chevron_right' }} size={18} tintColor={readingTheme.accent} />
      </Pressable>
      <Pressable
        accessibilityLabel="查看时间胶囊"
        onPress={() => router.push('/time-capsules' as Href)}
        style={({ pressed }) => [styles.summaryLink, { backgroundColor: readingTheme.surface }, pressed && styles.summaryLinkPressed]}
      >
        <View style={[styles.summaryIcon, { backgroundColor: readingTheme.accentSoft }]}><SymbolView name={{ ios: 'lock', android: 'lock', web: 'lock' }} size={18} tintColor={readingTheme.accent} /></View>
        <View style={styles.summaryCopy}>
          <Text style={[styles.summaryLinkTitle, { color: readingTheme.accent }]}>时间胶囊</Text>
          <Text style={[styles.summaryLinkDescription, { color: readingTheme.secondary }]}>给未来的自己留下一些话</Text>
        </View>
        <SymbolView name={{ ios: 'chevron.right', android: 'chevron_right', web: 'chevron_right' }} size={18} tintColor={readingTheme.accent} />
      </Pressable>
      <Pressable
        accessibilityLabel="打开足迹地图"
        onPress={() => router.push('/footprint-map' as Href)}
        style={({ pressed }) => [styles.summaryLink, { backgroundColor: readingTheme.surface }, pressed && styles.summaryLinkPressed]}
      >
        <View style={[styles.summaryIcon, { backgroundColor: readingTheme.accentSoft }]}><SymbolView name={{ ios: 'map', android: 'map', web: 'map' }} size={18} tintColor={readingTheme.accent} /></View>
        <View style={styles.summaryCopy}>
          <Text style={[styles.summaryLinkTitle, { color: readingTheme.accent }]}>足迹地图</Text>
          <Text style={[styles.summaryLinkDescription, { color: readingTheme.secondary }]}>点亮保存过坐标的地点</Text>
        </View>
        <SymbolView name={{ ios: 'chevron.right', android: 'chevron_right', web: 'chevron_right' }} size={18} tintColor={readingTheme.accent} />
      </Pressable>
      <Pressable
        accessibilityLabel="打开时光像素"
        onPress={() => router.push('/time-pixels' as Href)}
        style={({ pressed }) => [styles.summaryLink, { backgroundColor: readingTheme.surface }, pressed && styles.summaryLinkPressed]}
      >
        <View style={[styles.summaryIcon, { backgroundColor: readingTheme.accentSoft }]}><SymbolView name={{ ios: 'square.grid.3x3', android: 'grid_view', web: 'grid_view' }} size={18} tintColor={readingTheme.accent} /></View>
        <View style={styles.summaryCopy}>
          <Text style={[styles.summaryLinkTitle, { color: readingTheme.accent }]}>时光像素</Text>
          <Text style={[styles.summaryLinkDescription, { color: readingTheme.secondary }]}>按地点或人生阶段看看日子去了哪里</Text>
        </View>
        <SymbolView name={{ ios: 'chevron.right', android: 'chevron_right', web: 'chevron_right' }} size={18} tintColor={readingTheme.accent} />
      </Pressable>
      <View style={styles.footprintYearHeader}>
        <Pressable accessibilityLabel={previousYear ? `查看 ${previousYear} 年足迹` : '已经是最早年份'} disabled={!previousYear} onPress={() => previousYear && setSelectedYear(previousYear)} style={[styles.yearButton, { backgroundColor: readingTheme.surface }, !previousYear && styles.yearButtonDisabled]}><SymbolView name={{ ios: 'chevron.left', android: 'chevron_left', web: 'chevron_left' }} size={19} tintColor={readingTheme.accent} /></Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={`选择足迹年份，当前 ${footprintYear} 年`} onPress={() => setYearPickerVisible(true)} style={styles.footprintYearTitle}><Text style={[styles.sectionTitle, styles.footprintSectionTitle, { color: readingTheme.text }]}>{footprintYear} 年足迹</Text></Pressable>
        <Pressable accessibilityLabel={nextYear ? `查看 ${nextYear} 年足迹` : '已经是最新年份'} disabled={!nextYear} onPress={() => nextYear && setSelectedYear(nextYear)} style={[styles.yearButton, { backgroundColor: readingTheme.surface }, !nextYear && styles.yearButtonDisabled]}><SymbolView name={{ ios: 'chevron.right', android: 'chevron_right', web: 'chevron_right' }} size={19} tintColor={readingTheme.accent} /></Pressable>
      </View>
      <Heatmap entries={entries} year={footprintYear} today={now} />
      </> : !indexError && <MemoryInsightsPlaceholder />}
    </ScrollView>
    <BottomSheet visible={Boolean(picker)} onClose={() => setPicker(null)} backgroundColor={readingTheme.background}
      contentHeight={440} sheetStyle={styles.yearPicker}>
      <View style={styles.pickerHeader}>
        {picker !== 'mode' ? <Pressable accessibilityRole="button" onPress={() => setPicker('mode')} hitSlop={8}>
          <Text style={{ color: readingTheme.accent }}>‹ 返回</Text>
        </Pressable> : null}
        <Text style={[styles.pickerTitle, { color: readingTheme.text }]}>
          {picker === 'hidden' ? '不再推荐的记录' : picker && picker !== 'mode' ? '选择' + attributeTitles[picker] : '拾取方式'}
        </Text>
        <Pressable accessibilityLabel="关闭" hitSlop={10} onPress={() => setPicker(null)}>
          <Text style={{ fontSize: 22, color: readingTheme.secondary }}>×</Text>
        </Pressable>
      </View>
      {picker && isAttribute(picker) && options.length > 6 && <TextInput value={pickerQuery} onChangeText={setPickerQuery}
        placeholder={'查找' + attributeTitles[picker]} accessibilityLabel={'查找' + attributeTitles[picker]}
        placeholderTextColor={readingTheme.secondary} style={[styles.find, { backgroundColor: readingTheme.surface, color: readingTheme.text }]} />}
      <ScrollView key={picker} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" style={styles.yearList}>
        {picker === 'mode' ? <>
          {modes.map((item) => <Pressable accessibilityRole="button" accessibilityState={{ selected: mode === item.value }} key={item.value}
            onPress={() => chooseMode(item.value)} style={({ pressed }) => [styles.pickerItem, (pressed || mode === item.value) && { backgroundColor: readingTheme.surface }]}>
            <Text style={[styles.pickerItemText, { color: mode === item.value ? readingTheme.accent : readingTheme.text }]}>{item.label}</Text>
            <Text style={{ color: readingTheme.accent }}>{isAttribute(item.value) ? '›' : mode === item.value ? '✓' : ''}</Text>
          </Pressable>)}
          {hidden.length > 0 && <Pressable accessibilityRole="button" onPress={() => setPicker('hidden')}
            style={[styles.pickerItem, { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: readingTheme.border }]}>
            <Text style={[styles.pickerItemText, { color: readingTheme.secondary }]}>不再推荐的记录</Text>
            <Text style={{ color: readingTheme.secondary }}>{hidden.length} ›</Text>
          </Pressable>}
        </> : picker === 'hidden' ? hidden.map((item) =>
          <View key={item.id} style={styles.pickerItem}>
            <Pressable style={{ flex: 1 }} onPress={() => { setPicker(null); router.push({ pathname: '/entry/[id]', params: { id: item.id } }); }}>
              <Text style={[styles.pickerItemText, { color: readingTheme.text }]}>{formatDate(item.occurredAt)} {formatTime(item.occurredAt)}</Text>
            </Pressable>
            <Pressable accessibilityRole="button" hitSlop={8} onPress={() => void restoreHidden(item.id)}>
              <Text style={{ fontSize: 12, color: readingTheme.accent }}>恢复推荐</Text>
            </Pressable>
          </View>
        ) : picker && isAttribute(picker) && (
          attributeIndex?.kind !== picker || attributeIndex.revision !== revision ? <ActivityIndicator color={readingTheme.accent} /> :
          choices.length ? choices.map(([label, count]) =>
            <Pressable accessibilityRole="button" key={label} onPress={() => chooseMode(picker, label)}
              style={[styles.pickerItem, attribute?.kind === picker && attribute.label === label && { backgroundColor: readingTheme.surface }]}>
              <Text numberOfLines={1} style={[styles.pickerItemText, { color: readingTheme.text }]}>{label}</Text>
              <Text style={{ fontSize: 11, color: readingTheme.secondary }}>{count} 条</Text>
            </Pressable>
          ) : <Text style={[styles.emptyText, { color: readingTheme.secondary }]}>
            {pickerQuery ? '没有匹配的选项' : '还没有带' + attributeTitles[picker] + '的可推荐记录'}
          </Text>
        )}
      </ScrollView>
    </BottomSheet>
    <BottomSheet visible={yearPickerVisible} onClose={() => setYearPickerVisible(false)} backgroundColor={readingTheme.background} contentHeight={420} onShow={() => { const index = [...footprintYears].reverse().indexOf(footprintYear); requestAnimationFrame(() => yearListRef.current?.scrollTo({ y: Math.max(0, index * 58), animated: false })); }} sheetStyle={styles.yearPicker}><Text style={[styles.yearPickerTitle, { color: readingTheme.text }]}>选择足迹年份</Text><ScrollView ref={yearListRef} style={styles.yearList} showsVerticalScrollIndicator>{[...footprintYears].reverse().map((year) => { const count = footprintYearData.counts.get(year) ?? 0; const active = year === footprintYear; return <Pressable accessibilityRole="menuitem" key={year} onPress={() => { setSelectedYear(year); setYearPickerVisible(false); }} style={[styles.yearPickerItem, { borderBottomColor: readingTheme.border }, active && { backgroundColor: readingTheme.surface }]}><View><Text style={[styles.yearPickerItemTitle, { color: active ? colors.primary : readingTheme.text }]}>{year} 年</Text><Text style={[styles.yearPickerItemCount, { color: readingTheme.secondary }]}>{count ? `${count} 条记录` : '这一年还没有记录'}</Text></View>{active ? <Text style={[styles.check, { color: readingTheme.accent }]}>✓</Text> : null}</Pressable>; })}</ScrollView><Pressable onPress={() => setYearPickerVisible(false)} style={styles.yearPickerCancel}><Text style={[styles.yearPickerCancelText, { color: readingTheme.secondary }]}>取消</Text></Pressable></BottomSheet>
    <AppDialog visible={Boolean(hideTarget)} title="不再推荐这条记录？" message="记录仍保留在时间轴和搜索中。可在拾取方式的“不再推荐的记录”中恢复。" onClose={() => setHideTarget(null)} actions={[{ label: '取消', onPress: () => setHideTarget(null) }, { label: '不再推荐', tone: 'danger', onPress: async () => { setHideTarget(null); await hidePicked(); } }]} />
  </SafeAreaView>;
}

function MemoryThumbnails({ images }: { images: Entry['images'] }) {
  if (!images.length) return null;
  if (images.length === 1) return <MediaThumbnail media={images[0]} allowRuntimeVideoPoster style={styles.singleThumbnail} />;
  const visible = images.slice(0, 4);
  return <View style={styles.thumbnailGrid}>
    {visible.map((image, index) => <View key={image.id} style={styles.thumbnailCell}>
      <MediaThumbnail media={image} allowRuntimeVideoPoster style={styles.thumbnailImage} />
      {index === 3 && images.length > 4 ? <View style={styles.thumbnailMore}><Text style={styles.thumbnailMoreText}>+{images.length - 3}</Text></View> : null}
    </View>)}
  </View>;
}

function MemoryInsightsPlaceholder() {
  const { readingTheme } = useAppPreferences();
  return <View accessibilityLabel="正在整理近况" style={styles.placeholderSection}>
    <Text style={[styles.sectionTitle, { color: readingTheme.text }]}>近况回顾</Text>
    <View style={[styles.placeholderReview, { backgroundColor: readingTheme.surface }]}><View style={[styles.placeholderMetric, { backgroundColor: readingTheme.border }]} /><View style={[styles.placeholderDivider, { backgroundColor: readingTheme.border }]} /><View style={[styles.placeholderMetric, { backgroundColor: readingTheme.border }]} /></View>
    {[0, 1, 2, 3].map((item) => <View key={item} style={[styles.placeholderLink, { backgroundColor: readingTheme.surface }]}><View style={[styles.placeholderIcon, { backgroundColor: readingTheme.border }]} /><View style={styles.placeholderCopy}><View style={[styles.placeholderLine, { backgroundColor: readingTheme.border }]} /><View style={[styles.placeholderLineShort, { backgroundColor: readingTheme.border }]} /></View></View>)}
    <View style={styles.placeholderYear}><View style={[styles.placeholderYearButton, { backgroundColor: readingTheme.surface }]} /><View style={[styles.placeholderYearTitle, { backgroundColor: readingTheme.border }]} /><View style={[styles.placeholderYearButton, { backgroundColor: readingTheme.surface }]} /></View>
    <View style={[styles.placeholderHeatmap, { backgroundColor: readingTheme.surface }]} />
  </View>;
}

function ReviewMetric({ title, entries, onPress }: { title: string; entries: MemoryEntryIndex[]; onPress: () => void }) {
  const { readingTheme } = useAppPreferences();
  const media = entries.reduce((total, entry) => total + entry.imageCount, 0);
  return <Pressable style={({ pressed }) => [styles.reviewMetric, pressed && styles.summaryLinkPressed]}
    accessibilityRole="button" accessibilityLabel={'查看' + title + '的' + entries.length + '条记录'} onPress={onPress}>
    <Text style={[styles.reviewTitle, { color: readingTheme.accent }]}>{title} ›</Text>
    <Text style={[styles.reviewValue, { color: readingTheme.text }]}>{entries.length} 条</Text>
    <Text style={[styles.reviewLabel, { color: readingTheme.secondary }]}>{media} 个媒体</Text>
  </Pressable>;
}

const Heatmap = memo(function Heatmap({ entries, year, today }: { entries: MemoryEntryIndex[]; year: number; today: Date }) {
  const { readingTheme } = useAppPreferences();
  const scrollRef = useRef<ScrollView>(null);
  const [viewportWidth, setViewportWidth] = useState(0);
  const [contentReady, setContentReady] = useState(false);
  const counts = useMemo(() => { const map = new Map<string, number>(); entries.forEach((entry) => { const date = localDate(entry.occurredAt); if (date.getFullYear() !== year) return; const key = `${date.getMonth() + 1}-${date.getDate()}`; map.set(key, (map.get(key) ?? 0) + 1); }); return map; }, [entries, year]);
  const first = new Date(year, 0, 1); const last = new Date(year, 11, 31);
  const cursor = new Date(first); cursor.setDate(cursor.getDate() - ((cursor.getDay() + 6) % 7));
  const weeks: Date[][] = [];
  while (cursor <= last) { const week: Date[] = []; for (let day = 0; day < 7; day += 1) { week.push(new Date(cursor)); cursor.setDate(cursor.getDate() + 1); } weeks.push(week); }
  const monthStarts = Array.from({ length: 12 }, (_, month) => {
    const index = weeks.findIndex((week) => week.some((day) => day.getFullYear() === year && day.getMonth() === month && day.getDate() === 1));
    return { month, index: Math.max(0, index) };
  });
  const [selected, setSelected] = useState<Date | null>(null);
  const currentWeek = today.getFullYear() === year ? weeks.findIndex((week) => week.some((date) => sameDay(date, today))) : -1;
  const selectedDay = selected?.getFullYear() === year ? selected : null;
  const selectedCount = selectedDay ? counts.get((selectedDay.getMonth() + 1) + '-' + selectedDay.getDate()) ?? 0 : 0;
  useEffect(() => {
    if (!contentReady || !viewportWidth) return;
    const x = currentWeek >= 0
      ? Math.max(0, currentWeek * 11 - viewportWidth * 0.55)
      : 0;
    scrollRef.current?.scrollTo({ x, animated: false });
  }, [contentReady, currentWeek, viewportWidth, year]);
  return <View style={[styles.heatCard, { backgroundColor: readingTheme.surface }]} onLayout={(event) => setViewportWidth(event.nativeEvent.layout.width)}>
    <ScrollView ref={scrollRef} horizontal showsHorizontalScrollIndicator={false} onContentSizeChange={() => setContentReady(true)}>
      <View style={styles.heatContent}>
        <View style={styles.monthLabels}>{monthStarts.map(({ month, index }) => <Text key={month} style={[styles.monthLabel, { left: index * 11, color: readingTheme.secondary }]}>{month + 1}月</Text>)}</View>
        <View style={styles.heatmap}>{weeks.map((week, index) => <View key={index} style={styles.heatWeek}>{week.map((date) => {
          const count = date.getFullYear() === year ? counts.get((date.getMonth() + 1) + '-' + date.getDate()) ?? 0 : -1;
          const active = count > 0 && Boolean(selectedDay && sameDay(date, selectedDay));
          const cell = <View style={[styles.heatCell, { backgroundColor: readingTheme.border }, count < 0 && styles.heatOutside,
            count === 1 && styles.heatOne, count === 2 && styles.heatTwo, count >= 3 && styles.heatMany,
            active && { borderWidth: 1.5, borderColor: readingTheme.text }]} />;
          return count > 0 ? <Pressable key={date.toISOString()} accessibilityRole="button" accessibilityState={{ selected: active }}
            accessibilityLabel={year + '年' + (date.getMonth() + 1) + '月' + date.getDate() + '日，' + count + '条记录'} onPress={() => setSelected(date)}
            style={styles.dayTarget}>{cell}</Pressable> : <View key={date.toISOString()} style={styles.dayTarget}>{cell}</View>;
        })}</View>)}</View>
      </View>
    </ScrollView>
    <View style={styles.heatLegend}>
      {selectedDay && selectedCount > 0 ? <Pressable style={{ flex: 1 }} hitSlop={5} accessibilityRole="button" onPress={() => viewRecords(selectedDay)}>
        <Text numberOfLines={1} style={{ color: readingTheme.accent, fontSize: 11, fontWeight: '600' }}>
          {selectedDay.getMonth() + 1}月{selectedDay.getDate()}日 · 查看 {selectedCount} 条 ›
        </Text>
      </Pressable> : <Text style={[styles.legendText, { flex: 1, color: readingTheme.secondary }]}>点按色块查看当天记录</Text>}
      <Text style={[styles.legendText, { color: readingTheme.secondary }]}>少</Text><View style={[styles.heatCell, { backgroundColor: readingTheme.border }]} /><View style={[styles.heatCell, styles.heatOne]} /><View style={[styles.heatCell, styles.heatTwo]} /><View style={[styles.heatCell, styles.heatMany]} /><Text style={[styles.legendText, { color: readingTheme.secondary }]}>多</Text></View>
  </View>;
});

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background }, scroll: { paddingHorizontal: spacing.xl, paddingTop: spacing.sm, paddingBottom: 40 },
  modeRow: { height: 32, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.sm }, modeButton: { maxWidth: '53%', gap: spacing.xs, paddingHorizontal: spacing.sm, backgroundColor: colors.primarySoft }, modeButtonText: { flexShrink: 1, color: colors.primary, fontSize: 10, lineHeight: 14, fontWeight: '700' }, modeChevron: { width: 6, height: 6, marginTop: -2, borderRightWidth: 1.5, borderBottomWidth: 1.5, borderColor: colors.primary, transform: [{ rotate: '45deg' }] }, candidateCount: { flex: 1, color: colors.textFaint, fontSize: 9, textAlign: 'right' }, shuffleButton: { width: 28, paddingHorizontal: 0, backgroundColor: colors.primary },
  modeChevronOpen: { marginTop: 3, transform: [{ rotate: '-135deg' }] },
  memoryCard: { padding: spacing.md, borderRadius: radii.lg, backgroundColor: colors.surfaceMuted }, memoryCardLoading: { minHeight: 128, alignItems: 'center', justifyContent: 'center' }, memoryHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }, memoryDate: { color: colors.primary, fontSize: 10, fontWeight: '700' }, memoryMenu: { color: colors.textSecondary, fontSize: 13, letterSpacing: 1 }, memoryBody: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.md, marginTop: spacing.sm }, memoryBodyWithoutImage: { marginTop: spacing.xs }, memoryText: { flex: 1, minHeight: 88 }, memoryContent: { color: colors.text, fontFamily: fonts.serif, fontSize: 15, lineHeight: 23 }, meta: { marginTop: spacing.xs, color: colors.textSecondary, fontSize: 10 }, singleThumbnail: { width: 88, height: 88, borderRadius: radii.md, backgroundColor: colors.border }, thumbnailGrid: { width: 88, height: 88, flexDirection: 'row', flexWrap: 'wrap', gap: 4 }, thumbnailCell: { position: 'relative', width: 42, height: 42 }, thumbnailImage: { width: 42, height: 42, borderRadius: radii.sm, backgroundColor: colors.border }, thumbnailMore: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', borderRadius: radii.sm, backgroundColor: '#00000073' }, thumbnailMoreText: { color: '#FFFFFF', fontSize: 11, fontWeight: '700' }, empty: { alignItems: 'center', paddingVertical: 32, borderRadius: radii.lg, backgroundColor: colors.surfaceMuted }, emptyTitle: { color: colors.text, fontFamily: fonts.serif, fontSize: 16 }, emptyText: { marginTop: spacing.sm, color: colors.textFaint, fontSize: 10 }, memoryErrorActions: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.lg }, memoryErrorButton: { minWidth: 76, minHeight: 34, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.md, borderRadius: radii.pill }, memoryErrorButtonPrimary: { backgroundColor: colors.primary }, memoryErrorButtonText: { color: colors.primary, fontSize: 11, fontWeight: '700' }, memoryErrorButtonPrimaryText: { color: '#FFFFFF', fontSize: 11, fontWeight: '700' },
  sectionTitle: { marginTop: spacing.xl, marginBottom: spacing.sm, color: colors.text, fontFamily: fonts.serif, fontSize: 14, fontWeight: '600' }, reviewGroup: { overflow: 'hidden', borderRadius: radii.lg }, reviewStrip: { minHeight: 78, flexDirection: 'row', alignItems: 'center', paddingVertical: spacing.md }, reviewMetric: { flex: 1, alignItems: 'center', justifyContent: 'center' }, reviewDivider: { width: StyleSheet.hairlineWidth, height: 42, backgroundColor: colors.border }, reviewTitle: { color: colors.primary, fontSize: 10, lineHeight: 13, fontWeight: '700' }, reviewValue: { marginTop: 3, color: colors.text, fontFamily: fonts.serif, fontSize: 14, lineHeight: 18 }, reviewLabel: { marginTop: 2, color: colors.textFaint, fontSize: 9, lineHeight: 12 },
  summaryLink: { minHeight: 64, flexDirection: 'row', alignItems: 'center', marginTop: spacing.md, paddingHorizontal: spacing.md, borderRadius: radii.lg }, summaryLinkPressed: { opacity: 0.62 }, summaryIcon: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center', borderRadius: 18, backgroundColor: colors.primarySoft }, summaryCopy: { flex: 1, marginLeft: spacing.md }, summaryLinkTitle: { color: colors.primary, fontSize: 13, lineHeight: 17, fontWeight: '700' }, summaryLinkDescription: { marginTop: 2, fontSize: 10, lineHeight: 13 },
  placeholderSection: { opacity: 0.58 }, placeholderReview: { minHeight: 78, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around', borderRadius: radii.lg }, placeholderMetric: { width: 68, height: 9, borderRadius: radii.pill }, placeholderDivider: { width: StyleSheet.hairlineWidth, height: 42 }, placeholderLink: { minHeight: 64, flexDirection: 'row', alignItems: 'center', marginTop: spacing.md, paddingHorizontal: spacing.md, borderRadius: radii.lg }, placeholderIcon: { width: 36, height: 36, borderRadius: 18 }, placeholderCopy: { flex: 1, gap: 7, marginLeft: spacing.md }, placeholderLine: { width: 86, height: 9, borderRadius: radii.pill }, placeholderLineShort: { width: 138, height: 7, borderRadius: radii.pill }, placeholderYear: { minHeight: 46, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: spacing.lg, marginBottom: spacing.sm }, placeholderYearButton: { width: 32, height: 32, borderRadius: radii.pill }, placeholderYearTitle: { width: 82, height: 10, borderRadius: radii.pill }, placeholderHeatmap: { height: 104, borderRadius: radii.lg },
  footprintYearHeader: { minHeight: 38, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: spacing.lg, marginBottom: spacing.sm }, footprintYearTitle: { minHeight: 38, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.xs }, footprintSectionTitle: { marginTop: 0, marginBottom: 0 }, yearButton: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center', borderRadius: radii.pill }, yearButtonDisabled: { opacity: 0.28 },
  yearPicker: { paddingHorizontal: spacing.lg, paddingTop: spacing.xxl }, yearPickerTitle: { marginBottom: spacing.md, fontFamily: fonts.serif, fontSize: 18, fontWeight: '600', textAlign: 'center' }, yearList: { flex: 1 }, yearPickerItem: { minHeight: 58, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.md, borderBottomWidth: StyleSheet.hairlineWidth }, yearPickerItemTitle: { fontSize: 13, fontWeight: '700' }, yearPickerItemCount: { marginTop: 3, fontSize: 9 }, yearPickerCancel: { minHeight: 42, alignItems: 'center', justifyContent: 'center', marginTop: spacing.sm }, yearPickerCancelText: { fontSize: 12, fontWeight: '600' },
  pickerHeader: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, marginBottom: spacing.sm, paddingHorizontal: spacing.sm },
  pickerTitle: { flex: 1, fontFamily: fonts.serif, fontSize: 17, fontWeight: '600' },
  find: { minHeight: 40, marginBottom: spacing.sm, paddingHorizontal: spacing.md, borderRadius: radii.md, fontSize: 13 },
  pickerItem: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md, paddingHorizontal: spacing.md, borderRadius: radii.sm },
  pickerItemText: { flexShrink: 1, fontSize: 13, fontWeight: '500' },
  check: { color: colors.primary, fontSize: 12, fontWeight: '700' },
  heatCard: { padding: spacing.sm, borderRadius: radii.lg, backgroundColor: colors.surfaceMuted }, heatContent: { paddingTop: 16 }, monthLabels: { position: 'absolute', top: 0, left: 0, right: 0, height: 14 }, monthLabel: { position: 'absolute', width: 28, fontSize: 8, lineHeight: 11 }, heatmap: { flexDirection: 'row' }, heatWeek: { width: 11 }, dayTarget: { width: 11, height: 11, alignItems: 'center', justifyContent: 'center' }, heatCell: { width: 8, height: 8, borderRadius: 2, backgroundColor: colors.border }, heatOutside: { opacity: 0 }, heatOne: { backgroundColor: '#B9D0C3' }, heatTwo: { backgroundColor: '#76A08D' }, heatMany: { backgroundColor: colors.primary }, heatLegend: { minHeight: 24, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 4, marginTop: spacing.sm }, legendText: { color: colors.textFaint, fontSize: 8 },
});
