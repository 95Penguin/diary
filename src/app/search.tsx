import { usePagedList } from '@/hooks/use-paged-list';
import { PageRetry } from '@/components/ui/page-retry';
import { EntryLinkDialog } from '@/components/entry-link-dialog';
import { FilterStrip } from '@/components/ui/filter-strip';
import { PageHeader } from '@/components/ui/page-header';
import { memo, useCallback, useEffect, useState } from 'react';
import { FlatList, Keyboard, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';

import { SymbolView } from 'expo-symbols';
import { TimelineFilterSheet } from '@/components/timeline-filter-sheet';
import { activeEntryFilters, timeOptions } from '@/utils/entry-filter-labels';
import { summarySearchFilters } from '@/utils/summary-period';
import { parseEntryDateRange } from '@/utils/entry-time-range';
import { LoadError, PageLoading, PageState } from '@/components/empty-state';
import { searchEntrySummaries, type EntryListFilters, type EntryPageCursor } from '@/database/journal-repository';
import type { SearchResultSummary } from '@/domain/journal';
import { colors, fonts, radii, spacing } from '@/theme/tokens';
import { EntryTimestamp } from '@/components/entry-timestamp';
import { useAppPreferences } from '@/preferences/app-preferences';
import { useLinkSource } from '@/hooks/use-link-source';
import { useLocalDay } from '@/hooks/use-local-day';
import { useJournalDataRevision } from '@/hooks/use-journal-data-revision';
import { searchSnippet } from '@/utils/search-snippet';

type PickEntry = (entry: SearchResultSummary['entry']) => void;

export default function SearchScreen() {
  const { readingTheme } = useAppPreferences();
  const { time, kind, value, favorite, linkTo: param } = useLocalSearchParams<{ time?: string; kind?: string; value?: string; favorite?: string; linkTo?: string }>();
  const linkTo = typeof param === 'string' && param ? param : undefined;
  const { source, error, reload } = useLinkSource(linkTo);
  const [target, setTarget] = useState<SearchResultSummary['entry'] | null>(null);
  const pickEntry = useCallback<PickEntry>(entry => {
    Keyboard.dismiss();
    setTarget(entry);
  }, []);
  const [filters, setFilters] = useState<EntryListFilters>(() => favorite === 'yes' ? { favorite: 'yes' } : summarySearchFilters(time, kind, value));
  const [query, setQuery] = useState('');
  const [filterOpen, setFilterOpen] = useState(false);
  const active = activeEntryFilters(filters);
  const today = useLocalDay();
  const relativeDay = filters.time && !parseEntryDateRange(filters.time) ? today : null;
  const keyword = query.trim();
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(keyword), keyword ? 220 : 0);
    return () => clearTimeout(timer);
  }, [keyword]);
  const entriesRevision = useJournalDataRevision(['entries']);

  function finishLink() {
    if (router.canGoBack()) router.back();
    else if (linkTo) router.replace({ pathname: '/entry/[id]', params: { id: linkTo } });
  }

  function removeFilter(kind: keyof EntryListFilters) {
    const next = { ...filters };
    delete next[kind];
    setFilters(next);
  }

  return <SafeAreaView edges={['top']} style={[styles.safe, { backgroundColor: readingTheme.background }]}>
    <PageHeader title={linkTo ? '添加关联' : '搜索'} action={active.length ? { label: '清空筛选', onPress: () => setFilters({}) } : undefined} />
    <View style={[styles.searchBox, { backgroundColor: readingTheme.surface }]}>
      <SymbolView name={{ ios: 'magnifyingglass', android: 'search', web: 'search' }} size={17} tintColor={readingTheme.secondary} />
      <TextInput accessibilityLabel="搜索记录" autoFocus={!time && !linkTo} value={query} onChangeText={setQuery}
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
    <FilterStrip key={JSON.stringify(active)} options={[
      ...active.map(({ kind, label }) => ({
        key: kind, label: label + '  ×', selected: true,
        accessibilityLabel: '移除筛选条件' + label, onPress: () => removeFilter(kind),
      })),
      ...(!filters.time ? timeOptions.map(({ value, label }) => ({
        key: value, label, onPress: () => { Keyboard.dismiss(); setFilters({ ...filters, time: value }); },
      })) : []),
      ...(!filters.favorite ? [{ key: 'favorite', label: '已收藏', onPress: () => {
        Keyboard.dismiss();
        setFilters({ ...filters, favorite: 'yes' });
      } }] : []),
    ]} />
    {keyword !== debounced && !debounced && !active.length && !linkTo && <Text style={[styles.resultCount, { color: readingTheme.secondary }]} accessibilityLiveRegion="polite">正在搜索…</Text>}
    {linkTo && error ? <LoadError title="暂时无法读取原记录" onRetry={reload} />
      : linkTo && source === null ? <PageState title="原记录已不存在" />
      : linkTo && !source ? <PageLoading />
      : linkTo || debounced || active.length ? <SearchResults key={JSON.stringify([filters, relativeDay, linkTo])} revision={entriesRevision} pending={keyword !== debounced}
        keyword={debounced} filters={filters} linkTo={linkTo} onPick={linkTo ? pickEntry : undefined} />
      : keyword ? null : <PageState title="找回一段记忆" description="输入关键词，或直接按时间、地点等条件筛选。" />}
    {linkTo && source && target && <EntryLinkDialog source={source} target={target} onClose={() => setTarget(null)}
      onSuccess={finishLink} />}
    {filterOpen && <TimelineFilterSheet query={keyword} linkTo={linkTo} filters={filters} onClose={() => setFilterOpen(false)}
      onApply={(next) => { setFilters(next); setFilterOpen(false); }} />}
  </SafeAreaView>;
}

// Retain the previous keyword’s results only within the same filter and link context.
function SearchResults({ keyword, filters, linkTo, onPick, revision, pending }: {
  revision: number; pending: boolean;
  keyword: string; filters: EntryListFilters; linkTo?: string; onPick?: PickEntry;
}) {
  const db = useSQLiteContext();
  const { readingTheme } = useAppPreferences();
  const read = useCallback(async (cursor: EntryPageCursor | null) => {
    const result = await searchEntrySummaries(db, keyword, { filters, limit: 20, cursor, linkTo });
    return { items: result.results.map(result => ({ result, keyword })), next: result.nextCursor };
  }, [db, filters, keyword, linkTo]);
  const page = usePagedList(read, 0, revision);
  const results = page.items ?? page.previousItems;
  const searching = pending || !!page.previousItems;
  if (searching && !results?.length) return <PageLoading />;
  if (page.error && !results?.length) return <PageState symbol="" title="搜索暂时失败" action={{ label: '重新搜索', onPress: page.reload }} />;
  if (!results) return <PageLoading />;
  if (!results.length) {
    const filtered = Object.values(filters).some(Boolean);
    if (linkTo && !keyword && !filtered) return <PageState title="暂无可选记录" description="已关联的记录不会重复显示。可以搜索其他记录。" />;
    return <PageState title="没有找到相关记录" description={filtered ? '点按上方已选条件即可移除，或试试其他日期。' : '换一个关键词试试。'} />;
  }
  return <FlatList key={results[0].keyword} pointerEvents={searching ? 'none' : 'auto'}
    importantForAccessibility={searching ? 'no-hide-descendants' : 'auto'}
    data={results} keyExtractor={({ result }) => result.entry.id}
    renderItem={({ item }) => <SearchResultCard result={item.result} query={item.keyword} onPick={onPick} />}
    ListHeaderComponent={<Text style={[styles.resultCount, { color: readingTheme.secondary }]}>{searching ? '正在搜索…' : linkTo ? '选择一条记录进行关联' : (page.hasMore ? '已显示' : '共') + ' ' + results.length + ' 条记录'}</Text>}
    ListFooterComponent={page.error ? <PageRetry retry={page.retry} refresh={page.refreshFailed} /> : null}
    onEndReachedThreshold={0.4} onEndReached={searching ? undefined : page.more}
    contentContainerStyle={styles.results} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag"
    showsVerticalScrollIndicator={false} initialNumToRender={10} maxToRenderPerBatch={8} windowSize={7} />;
}

const SearchResultCard = memo(function SearchResultCard({ result, query, onPick }: { result: SearchResultSummary; query: string; onPick?: PickEntry }) {
  const { readingTheme, readingBodyStyle, readingFontFamily, fontScale } = useAppPreferences();
  const { entry, sources } = result;
  const labels = sources.map((source) => ({ content: '正文', followUp: '后续', tag: '标签', location: '地点' })[source]);
  const summary = [result.favorite && '已收藏', result.mediaCount > 0 && result.mediaCount + ' 个媒体',
    labels.length > 0 && '命中' + labels.join('、')].filter(Boolean).join(' · ');
  return <Pressable accessibilityRole="button" accessibilityHint={onPick ? '选择这条记录' : '查看详情'}
    onPress={() => onPick ? onPick(entry) : router.push({ pathname: '/entry/[id]', params: { id: entry.id, ...(query ? { match: query } : {}), ...(result.matchingFollowUpId ? { followUpId: result.matchingFollowUpId } : {}) } })} style={({ pressed }) => [styles.card, { backgroundColor: readingTheme.surface }, pressed && styles.pressed]}>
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
  results: { paddingHorizontal: spacing.xl, paddingBottom: spacing.xxxl }, resultCount: { marginTop: spacing.sm, marginBottom: spacing.sm, color: colors.textSecondary, fontSize: 11 },
  moreLoader: { paddingVertical: spacing.lg }, retry: { minHeight: 42, justifyContent: 'center', marginTop: spacing.xl, paddingHorizontal: spacing.xl, borderRadius: radii.pill, backgroundColor: colors.primary }, retryText: { color: '#FFFFFF', fontSize: 12, fontWeight: '700' },
  card: { marginBottom: spacing.sm, padding: spacing.md, borderRadius: radii.md, backgroundColor: colors.surfaceMuted }, pressed: { opacity: 0.66 },
  cardHeader: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, alignItems: 'center', justifyContent: 'space-between' }, date: { color: colors.primary, fontSize: 12, fontWeight: '700' }, matchSource: { flexShrink: 1, marginLeft: 'auto', textAlign: 'right', color: colors.textFaint, fontSize: 11 },
  content: { marginTop: 6, color: colors.text, fontFamily: fonts.serif, fontSize: 14, lineHeight: 21 }, highlight: { color: colors.text, backgroundColor: colors.highlight, fontWeight: '700' },
  matchRow: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm, marginTop: spacing.sm, paddingTop: spacing.sm, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border }, matchLabel: { paddingHorizontal: 6, paddingVertical: 2, borderRadius: radii.pill, backgroundColor: colors.primarySoft, color: colors.primary, fontSize: 11 }, matchText: { flex: 1, color: colors.textSecondary, fontSize: 11, lineHeight: 17 },
  tag: { alignSelf: 'flex-start', marginTop: spacing.sm, paddingHorizontal: spacing.sm, paddingVertical: 4, borderRadius: radii.pill, backgroundColor: colors.primarySoft }, tagText: { color: colors.primary, fontSize: 11 },
});
