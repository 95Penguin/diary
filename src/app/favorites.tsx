import { useCallback, useEffect, useRef, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useSQLiteContext } from 'expo-sqlite';

import { showAppDialog } from '@/components/app-dialog-host';
import { LoadError, PageLoading, PageState } from '@/components/empty-state';
import { EntryCard } from '@/components/entry-card';
import { PageHeader } from '@/components/ui/page-header';
import { PageRetry } from '@/components/ui/page-retry';
import { listFavoriteEntryPage, listEntryPage, setEntryFavorite, type EntryPageCursor } from '@/database/journal-repository';
import type { Entry } from '@/domain/journal';
import { useJournalDataRevision } from '@/hooks/use-journal-data-revision';
import { usePagedList } from '@/hooks/use-paged-list';
import { useAppPreferences } from '@/preferences/app-preferences';
import { spacing } from '@/theme/tokens';

type Cursor = { favoritedAt: string; id: string } | EntryPageCursor;

function openEntry(entry: Entry) {
  router.push({ pathname: '/entry/[id]', params: { id: entry.id } });
}

export default function FavoritesScreen() {
  const db = useSQLiteContext();
  const { readingTheme: theme } = useAppPreferences();
  const [byDate, setByDate] = useState(false);
  const [removed, setRemoved] = useState<{ id: string; favoritedAt: string } | null>(null);
  const focused = useRef(false);
  const saving = useRef(false);
  const nextRemovePress = useRef(0);
  const revision = useJournalDataRevision(['entries', 'media']);
  const read = useCallback(async (cursor: Cursor | null): Promise<{ items: Entry[]; next: Cursor | null }> => {
    const page = byDate
      ? await listEntryPage(db, { filters: { favorite: 'yes' }, cursor: cursor && 'occurredAt' in cursor ? cursor : null })
      : await listFavoriteEntryPage(db, { mode: 'card', cursor: cursor && 'favoritedAt' in cursor ? cursor : null });
    return { items: page.entries, next: page.nextCursor };
  }, [db, byDate]);
  const page = usePagedList(read, 0, revision);

  useFocusEffect(useCallback(() => {
    focused.current = true;
    return () => {
      focused.current = false;
      setRemoved(null);
    };
  }, []));

  useEffect(() => {
    if (!removed) return;
    const timer = setTimeout(() => setRemoved(null), 4000);
    return () => clearTimeout(timer);
  }, [removed]);

  const changeFavorite = useCallback(async ({ id, favoritedAt }: Pick<Entry, 'id' | 'favoritedAt'>, restore = false) => {
    if (!focused.current || !favoritedAt || saving.current) return;
    // A second tap can land on the next row as it moves up.
    if (!restore && Date.now() < nextRemovePress.current) return;
    saving.current = true;
    try {
      await setEntryFavorite(db, id, restore, favoritedAt);
      if (!focused.current) return;
      nextRemovePress.current = Date.now() + 350;
      setRemoved(restore ? null : { id, favoritedAt });
    } catch {
      if (focused.current) await showAppDialog({
        title: restore ? '未能恢复收藏' : '未能取消收藏',
        message: '收藏状态没有保存，请稍后重试。',
      });
    } finally {
      saving.current = false;
    }
  }, [db]);

  return <SafeAreaView style={{ flex: 1, backgroundColor: theme.background }} edges={['top', 'bottom']}>
    <PageHeader title="我的收藏" action={{ label: '搜索', accessibilityLabel: '搜索收藏',
      onPress: () => router.push({ pathname: '/search', params: { favorite: 'yes' } }) }} />
    {page.error && !page.items?.length ? <LoadError title="收藏暂时没有加载出来" onRetry={page.reload} />
      : !page.items ? <PageLoading /> : page.items.length ? <>
        <View style={styles.header}>
          <Text style={{ color: theme.secondary, fontSize: 12 }}>{page.hasMore ? '已加载 ' : '共 '}{page.items.length} 条收藏</Text>
          <Pressable accessibilityRole="button" accessibilityHint="切换排序" onPress={() => setByDate(!byDate)} style={styles.sort}>
            <Text style={{ color: theme.accent, fontSize: 12 }}>{byDate ? '按记录时间' : '按收藏时间'} ↓</Text>
          </Pressable>
        </View>
        {page.refreshFailed && <PageRetry retry={page.retry} refresh />}
        <FlatList data={page.items} keyExtractor={entry => entry.id}
          renderItem={({ item }) => <EntryCard entry={item} showDate onPress={openEntry} onRemoveFavorite={changeFavorite} />}
          ListFooterComponent={page.error && !page.refreshFailed ? <PageRetry retry={page.retry} /> : null}
          onEndReached={page.more} onEndReachedThreshold={0.35} contentContainerStyle={styles.list}
          showsVerticalScrollIndicator={false} initialNumToRender={10} maxToRenderPerBatch={8} windowSize={7} />
      </> : <PageState title="还没有收藏" description="在记录详情中点亮书签，重要的时刻会留在这里。" />}
    {removed && <View style={[styles.undoBar, { backgroundColor: theme.surface, borderTopColor: theme.border }]}>
      <Text accessibilityLiveRegion="polite" style={{ color: theme.text }}>已取消收藏</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="撤销" onPress={() => void changeFavorite(removed, true)}
        style={({ pressed }) => [styles.undoButton, pressed && { opacity: 0.55 }]}>
        <Text style={{ color: theme.accent, fontWeight: '600' }}>撤销</Text>
      </Pressable>
    </View>}
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.xl },
  sort: { minHeight: 44, justifyContent: 'center' },
  list: { paddingHorizontal: spacing.xl, paddingBottom: spacing.xxxl },
  undoBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.xl, borderTopWidth: StyleSheet.hairlineWidth },
  undoButton: { minWidth: 48, minHeight: 48, alignItems: 'flex-end', justifyContent: 'center' },
});
