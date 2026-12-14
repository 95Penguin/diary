import { LoadError, PageLoading, PageState } from '@/components/empty-state';
import { PageHeader } from '@/components/ui/page-header';
import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, StyleSheet, Text } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useSQLiteContext } from 'expo-sqlite';

import { EntryCard } from '@/components/entry-card';
import { showAppDialog } from '@/components/app-dialog-host';
import { listFavoriteEntryPage } from '@/database/journal-repository';
import type { Entry } from '@/domain/journal';
import { colors, spacing } from '@/theme/tokens';
import { useAppPreferences } from '@/preferences/app-preferences';
import { useJournalDataRevision } from '@/hooks/use-journal-data-revision';

function openEntry(entry: Entry) {
  router.push({ pathname: '/entry/[id]', params: { id: entry.id } });
}

export default function FavoritesScreen() {
  const db = useSQLiteContext();
  const { readingTheme } = useAppPreferences();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const loadingMoreRef = useRef(false);
  const requestIdRef = useRef(0);
  const [nextCursor, setNextCursor] = useState<{ favoritedAt: string; id: string } | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const loadedRevision = useRef<number | null>(null);
  const entriesRevision = useJournalDataRevision(['entries']);
  useFocusEffect(useCallback(() => {
    if (loadedRevision.current === entriesRevision) return;
    void reloadKey;
    const currentRequest = ++requestIdRef.current;
    loadingMoreRef.current = false;
    setLoadingMore(false);
    let active = true;
    const firstLoad = loadedRevision.current === null;
    if (firstLoad) { setLoading(true); setLoadError(false); }
    void listFavoriteEntryPage(db, { mode: 'card' }).then((page) => {
      if (!active || currentRequest !== requestIdRef.current) return;
      loadedRevision.current = entriesRevision;
      setEntries(page.entries);
      setNextCursor(page.nextCursor);
      setLoadError(false);
      setLoading(false);
    }).catch(() => {
      if (active && currentRequest === requestIdRef.current && firstLoad) {
        setLoadError(true);
        setLoading(false);
      }
    });
    return () => { active = false; };
  }, [db, entriesRevision, reloadKey]));

  async function loadMore() {
    if (!nextCursor || loadingMoreRef.current) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    const currentRequest = requestIdRef.current;
    try {
      const page = await listFavoriteEntryPage(db, { mode: 'card', cursor: nextCursor });
      if (currentRequest !== requestIdRef.current) return;
      setEntries((current) => [...current, ...page.entries]);
      setNextCursor(page.nextCursor);
    } catch { if (currentRequest === requestIdRef.current) await showAppDialog({ title: '暂时无法继续加载', message: '已加载的收藏仍可正常查看，请稍后重试。' }); }
    finally { if (currentRequest === requestIdRef.current) { loadingMoreRef.current = false; setLoadingMore(false); } }
  }

  if (loadError) return <SafeAreaView style={[styles.safe, { backgroundColor: readingTheme.background }]} edges={['top', 'bottom']}><PageHeader title="我的收藏" /><LoadError title="收藏暂时没有加载出来" onRetry={() => setReloadKey((value) => value + 1)} /></SafeAreaView>;

  return <SafeAreaView style={[styles.safe, { backgroundColor: readingTheme.background }]} edges={['top', 'bottom']}>
    <PageHeader title="我的收藏" />
    {loading ? <PageLoading /> : entries.length ? <FlatList data={entries} keyExtractor={(entry) => entry.id} renderItem={({ item }) => <EntryCard entry={item} showDate onPress={openEntry} />} ListHeaderComponent={<Text style={[styles.count, { color: readingTheme.secondary }]}>{nextCursor ? `已加载 ${entries.length} 条收藏` : `${entries.length} 条珍藏的时刻`}</Text>} ListFooterComponent={loadingMore ? <ActivityIndicator color={readingTheme.accent} style={styles.moreLoader} /> : null} onEndReached={() => void loadMore()} onEndReachedThreshold={0.35} contentContainerStyle={styles.list} showsVerticalScrollIndicator={false} initialNumToRender={10} maxToRenderPerBatch={8} windowSize={7} /> : <PageState title="还没有收藏" description="在记录详情中点亮书签，重要的时刻会留在这里。" />}
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background }, moreLoader: { marginVertical: spacing.lg }, list: { paddingHorizontal: spacing.xl, paddingBottom: spacing.xxxl }, count: { paddingVertical: spacing.md, color: colors.textSecondary, fontSize: 10 },
});
