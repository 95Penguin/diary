import { PageHeader } from '@/components/ui/page-header';
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';

import { SymbolView } from 'expo-symbols';
import { TimelineFilterSheet } from '@/components/timeline-filter-sheet';
import { activeEntryFilters, timeOptions } from '@/utils/entry-filter-labels';
import { parseEntryDateRange } from '@/utils/entry-time-range';
import { PageLoading, PageState } from '@/components/empty-state';
import { searchEntrySummaries, type EntryListFilters, type EntryPageCursor } from '@/database/journal-repository';
import type { SearchResultSummary } from '@/domain/journal';
import { colors, fonts, radii, spacing } from '@/theme/tokens';
import { EntryTimestamp } from '@/components/entry-timestamp';
import { useAppPreferences } from '@/preferences/app-preferences';
import { useLocalDay } from '@/hooks/use-local-day';
import { useJournalDataRevision } from '@/hooks/use-journal-data-revision';
import { searchSnippet } from '@/utils/search-snippet';

export default function SearchScreen() {
  const { readingTheme } = useAppPreferences();
  const { time } = useLocalSearchParams<{ time?: string }>();
  const [filters, setFilters] = useState<EntryListFilters>(() => typeof time === 'string' && parseEntryDateRange(time) ? { time } : {});
  const [query, setQuery] = useState('');
  const [filterOpen, setFilterOpen] = useState(false);
  const active = activeEntryFilters(filters);
  const today = useLocalDay();
  const relativeDay = filters.time && !parseEntryDateRange(filters.time) ? today : null;
  const keyword = query.trim();
  const entriesRevision = useJournalDataRevision(['entries']);

  function removeFilter(kind: keyof EntryListFilters) {
    const next = { ...filters };
    delete next[kind];
    setFilters(next);
  }

  return <SafeAreaView edges={['top']} style={[styles.safe, { backgroundColor: readingTheme.background }]}>
    <PageHeader title="搜索" action={active.length ? { label: '清空筛选', onPress: () => setFilters({}) } : undefined} />
    <View style={[styles.searchBox, { backgroundColor: readingTheme.surface }]}>
      <SymbolView name={{ ios: 'magnifyingglass', android: 'search', web: 'search' }} size={17} tintColor={readingTheme.secondary} />
      <TextInput accessibilityLabel="搜索记录" autoFocus={!time} value={query} onChangeText={setQuery}
        placeholder="正文、后续、标签或地点" placeholderTextColor={readingTheme.secondary} returnKeyType="search"
        style={[styles.input, { color: readingTheme.text }]} />
      {query ? <Pressable accessibilityLabel="清除关键词" hitSlop={8} onPress={() => setQuery('')}>
        <Text style={[styles.clear, { color: readingTheme.secondary }]}>×</Text>
      </Pressable> : null}
      <Pressable accessibilityRole="button" accessibilityLabel="筛选记录" onPress={() => { Keyboard.dismiss(); setFilterOpen(true); }}
        style={[styles.filterAction, { borderLeftColor: readingTheme.border }]}>
        <Text style={{ color: readingTheme.accent, fontWeight: '600', fontSize: 12 }}>筛选{active.length ? ' ' + active.length : ''}</Text>
      </Pressable>
    </View>
    <ScrollView horizontal key={JSON.stringify(active)} style={styles.filterScroll} contentContainerStyle={styles.filters} showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled">
      {active.map(({ kind, label }) => <Pressable key={kind} accessibilityRole="button" accessibilityLabel={'移除筛选条件' + label}
        onPress={() => removeFilter(kind)} style={[styles.filter, styles.filterActive]}>
        <Text numberOfLines={1} style={[styles.filterText, styles.filterTextActive]}>{label}  ×</Text>
      </Pressable>)}
      {!filters.time && timeOptions.map(({ value, label }) => <Pressable key={value} accessibilityRole="button"
        onPress={() => { Keyboard.dismiss(); setFilters({ ...filters, time: value }); }} style={[styles.filter, { backgroundColor: readingTheme.surface }]}>
        <Text style={[styles.filterText, { color: readingTheme.accent }]}>{label}</Text>
      </Pressable>)}
      {!filters.favorite && <Pressable accessibilityRole="button" onPress={() => { Keyboard.dismiss(); setFilters({ ...filters, favorite: 'yes' }); }}
        style={[styles.filter, { backgroundColor: readingTheme.surface }]}>
        <Text style={[styles.filterText, { color: readingTheme.accent }]}>已收藏</Text>
      </Pressable>}
    </ScrollView>
    {keyword || active.length ? <SearchResults key={JSON.stringify([keyword, filters, entriesRevision, relativeDay])} keyword={keyword} filters={filters} />
      : <PageState title="找回一段记忆" description="输入关键词，或直接按时间、地点等条件筛选。" />}
    {filterOpen && <TimelineFilterSheet query={keyword} filters={filters} onClose={() => setFilterOpen(false)}
      onApply={(next) => { setFilters(next); setFilterOpen(false); }} />}
  </SafeAreaView>;
}

// Separate result lists prevent late pages from crossing between searches.
function SearchResults({ keyword, filters }: { keyword: string; filters: EntryListFilters }) {
  const db = useSQLiteContext();
  const { readingTheme } = useAppPreferences();
  const [results, setResults] = useState<SearchResultSummary[]>([]);
  const [nextCursor, setNextCursor] = useState<EntryPageCursor | null>(null);
  const [status, setStatus] = useState<'initial' | 'more' | 'ready' | 'failed'>('initial');
  const inFlight = useRef(false);
  const search = useCallback(async (cursor: EntryPageCursor | null = null) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setStatus(cursor ? 'more' : 'initial');
    try {
      const page = await searchEntrySummaries(db, keyword, { filters, limit: 20, cursor });
      setResults((current) => cursor ? [...current, ...page.results] : page.results);
      setNextCursor(page.nextCursor);
      setStatus('ready');
    } catch {
      setStatus('failed');
    } finally { inFlight.current = false; }
  }, [db, filters, keyword]);

  useEffect(() => {
    const timer = setTimeout(() => void search(), keyword ? 220 : 0);
    return () => clearTimeout(timer);
  }, [keyword, search]);

  if (status === 'initial') return <PageLoading />;
  const retry = <Pressable accessibilityRole="button" onPress={() => void search(nextCursor)} style={styles.retry}>
    <Text style={styles.retryText}>加载失败，点按重试</Text>
  </Pressable>;
  if (!results.length) return status === 'failed'
    ? <PageState symbol="" title="搜索暂时失败" action={{ label: '重新搜索', onPress: () => void search() }} />
    : <PageState title="没有找到相关记录" description={Object.values(filters).some(Boolean) ? '点按上方已选条件即可移除，或试试其他日期。' : '换一个关键词试试。'} />;
  return <FlatList data={results} keyExtractor={(result) => result.entry.id}
    renderItem={({ item }) => <SearchResultCard result={item} query={keyword} />}
    ListHeaderComponent={<Text style={[styles.resultCount, { color: readingTheme.secondary }]}>{nextCursor ? '已显示' : '共'} {results.length} 条记录</Text>}
    ListFooterComponent={status === 'failed' ? <View style={{ alignItems: 'center' }}>{retry}</View> : status === 'more' ? <ActivityIndicator color={readingTheme.accent} style={styles.moreLoader} /> : null}
    onEndReachedThreshold={0.4} onEndReached={() => { if (nextCursor && status === 'ready') void search(nextCursor); }}
    contentContainerStyle={styles.results} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
    showsVerticalScrollIndicator={false} initialNumToRender={10} maxToRenderPerBatch={8} windowSize={7} />;
}

const SearchResultCard = memo(function SearchResultCard({ result, query }: { result: SearchResultSummary; query: string }) {
  const { readingTheme, readingBodyStyle, readingFontFamily, fontScale } = useAppPreferences();
  const { entry, sources } = result;
  const labels = sources.map((source) => ({ content: '正文', followUp: '后续', tag: '标签', location: '地点' })[source]);
  const summary = [result.favorite && '已收藏', result.mediaCount > 0 && result.mediaCount + ' 个媒体',
    labels.length > 0 && '命中' + labels.join('、')].filter(Boolean).join(' · ');
  return <Pressable onPress={() => router.push({ pathname: '/entry/[id]', params: { id: entry.id, ...(query ? { match: query } : {}), ...(result.matchingFollowUpId ? { followUpId: result.matchingFollowUpId } : {}) } })} style={({ pressed }) => [styles.card, { backgroundColor: readingTheme.surface }, pressed && styles.pressed]}>
    <View style={styles.cardHeader}>
      <EntryTimestamp iso={entry.occurredAt} style={[styles.date, { color: readingTheme.accent }]} />
      {summary ? <Text style={[styles.matchSource, { color: readingTheme.secondary }]}>{summary}</Text> : null}
    </View>
    {entry.content ? <Text numberOfLines={3} style={[styles.content, { color: readingBodyStyle.color, fontFamily: readingFontFamily, fontSize: 14 * fontScale, lineHeight: 21 * fontScale * readingBodyStyle.lineHeightMultiplier, letterSpacing: readingBodyStyle.letterSpacing }]}><HighlightedText text={sources.includes('content') ? searchSnippet(entry.content, query) : entry.content} query={sources.includes('content') ? query : ''} /></Text> : null}
    {result.matchingFollowUp ? <View style={[styles.matchRow, { borderTopColor: readingTheme.border }]}><Text style={[styles.matchLabel, { color: readingTheme.accent, backgroundColor: readingTheme.accentSoft }]}>后续</Text><Text numberOfLines={2} style={[styles.matchText, { color: readingTheme.secondary }]}><HighlightedText text={searchSnippet(result.matchingFollowUp, query, 24, 48)} query={query} /></Text></View> : null}
    {result.matchingLocation && <Text numberOfLines={1} style={[styles.matchText, { marginTop: spacing.xs, flex: 0, color: readingTheme.secondary }]}>
      地点 · <HighlightedText text={result.matchingLocation} query={query} />
    </Text>}
    {result.matchingTag ? <View style={[styles.tag, { backgroundColor: readingTheme.accentSoft }]}><Text style={[styles.tagText, { color: readingTheme.accent }]}>#<HighlightedText text={result.matchingTag} query={query} /></Text></View> : null}
  </Pressable>;
});

function HighlightedText({ text, query }: { text: string; query: string }) {
  if (!query) return <>{text}</>;
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const matcher = new RegExp(`(${escaped})`, 'gi');
  return <>{text.split(matcher).map((part, index) => part.toLocaleLowerCase() === query.toLocaleLowerCase() ? <Text key={`${part}-${index}`} style={styles.highlight}>{part}</Text> : part)}</>;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  searchBox: { marginTop: spacing.md, minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginHorizontal: spacing.xl, paddingHorizontal: spacing.md, borderRadius: radii.md, backgroundColor: colors.surfaceMuted }, input: { flex: 1, minWidth: 0, color: colors.text, fontSize: 13 }, clear: { color: colors.textSecondary, fontSize: 20 },
  filterAction: { minHeight: 30, justifyContent: 'center', paddingLeft: spacing.md, borderLeftWidth: StyleSheet.hairlineWidth },
  filterScroll: { flexGrow: 0, flexShrink: 0, height: 44 }, filters: { alignItems: 'center', gap: spacing.xs, paddingHorizontal: spacing.xl }, filter: { maxWidth: 240, paddingHorizontal: spacing.md, paddingVertical: 7, borderRadius: radii.pill, backgroundColor: colors.surfaceMuted }, filterActive: { backgroundColor: colors.primary }, filterText: { color: colors.textSecondary, fontSize: 10 }, filterTextActive: { color: '#FFFFFF' }, results: { paddingHorizontal: spacing.xl, paddingBottom: spacing.xxxl }, resultCount: { marginTop: spacing.sm, marginBottom: spacing.sm, color: colors.textSecondary, fontSize: 10 },
  moreLoader: { paddingVertical: spacing.lg }, retry: { minHeight: 42, justifyContent: 'center', marginTop: spacing.xl, paddingHorizontal: spacing.xl, borderRadius: radii.pill, backgroundColor: colors.primary }, retryText: { color: '#FFFFFF', fontSize: 12, fontWeight: '700' },
  card: { marginBottom: spacing.sm, padding: spacing.md, borderRadius: radii.md, backgroundColor: colors.surfaceMuted }, pressed: { opacity: 0.66 },
  cardHeader: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, alignItems: 'center', justifyContent: 'space-between' }, date: { color: colors.primary, fontSize: 10, fontWeight: '700' }, matchSource: { flexShrink: 1, marginLeft: 'auto', textAlign: 'right', color: colors.textFaint, fontSize: 9 },
  content: { marginTop: 6, color: colors.text, fontFamily: fonts.serif, fontSize: 14, lineHeight: 21 }, highlight: { color: colors.text, backgroundColor: colors.highlight, fontWeight: '700' },
  matchRow: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm, marginTop: spacing.sm, paddingTop: spacing.sm, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border }, matchLabel: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: radii.pill, backgroundColor: colors.primarySoft, color: colors.primary, fontSize: 9 }, matchText: { flex: 1, color: colors.textSecondary, fontSize: 11, lineHeight: 17 },
  tag: { alignSelf: 'flex-start', marginTop: spacing.sm, paddingHorizontal: spacing.sm, paddingVertical: 4, borderRadius: radii.pill, backgroundColor: colors.primarySoft }, tagText: { color: colors.primary, fontSize: 10 },
});
