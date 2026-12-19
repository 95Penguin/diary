import { PageRetry } from '@/components/ui/page-retry';
import { LoadError, PageLoading, PageState } from '@/components/empty-state';
import { PageHeader } from '@/components/ui/page-header';
import { useCallback, useState } from 'react';
import { Pressable, FlatList, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useSQLiteContext } from 'expo-sqlite';

import { deleteDraft, listDraftPage, getDraftCount, type DraftCursor } from '@/database/journal-repository';
import { usePagedList } from '@/hooks/use-paged-list';
import { showAppDialog } from '@/components/app-dialog-host';
import { colors, fonts, radii, spacing } from '@/theme/tokens';
import { formatListDateTime } from '@/utils/date';
import { deleteJournalImage } from '@/utils/image-storage';
import { useAppPreferences } from '@/preferences/app-preferences';
import { AppDialog } from '@/components/app-dialog';
import { MediaThumbnail } from '@/components/media-view';

export default function DraftsScreen() {
  const db = useSQLiteContext();
  const { readingTheme, readingBodyStyle, readingFontFamily, fontScale } = useAppPreferences();
  const [pendingDelete, setPendingDelete] = useState<{ id: string } | null>(null);
  const [count, setCount] = useState(0);
  const read = useCallback(async (cursor: DraftCursor | null) => {
    const page = await listDraftPage(db, cursor);
    if (!cursor) setCount(await getDraftCount(db));
    return page;
  }, [db]);
  const { items: drafts, retry, refreshFailed, error: loadError, reload: load, more } = usePagedList(read);

  async function remove() {
    if (!pendingDelete) return;
    setPendingDelete(null);
    try {
      const uris = await deleteDraft(db, pendingDelete.id);
      uris.forEach(deleteJournalImage);
      await load();
    } catch {
      await showAppDialog({ title: '草稿删除失败', message: '请稍后重试。' });
    }
  }

  return <SafeAreaView style={[styles.safe, { backgroundColor: readingTheme.background }]} edges={['top', 'bottom']}>
    <PageHeader title="草稿箱" action={{ label: '＋ 新建', accessibilityLabel: '新建草稿', onPress: () => router.push('/compose') }} />
    {loadError && !drafts?.length ? <LoadError title="草稿暂时没有加载出来" onRetry={() => void load()} /> : !drafts ? <PageLoading /> : drafts.length ? <FlatList data={drafts} keyExtractor={(draft) => draft.id} onEndReached={more} ListFooterComponent={loadError ? <PageRetry retry={retry} refresh={refreshFailed} /> : null} windowSize={7} contentContainerStyle={styles.list} showsVerticalScrollIndicator={false}
      ListHeaderComponent={<Text style={[styles.count, { color: readingTheme.secondary }]}>{count} 份草稿 · 按最近编辑排序</Text>}
      renderItem={({ item: draft }) => <Pressable accessibilityRole="button" accessibilityLabel={`继续编辑草稿：${draft.content || '图片草稿'}`} key={draft.id} onPress={() => router.push({ pathname: '/compose', params: { draft: draft.id } })} style={({ pressed }) => [styles.card, { backgroundColor: readingTheme.surface }, pressed && styles.pressed]}>
        {draft.images[0] ? <MediaThumbnail media={{ uri: draft.images[0].uri, mediaType: draft.images[0].mediaType ?? 'image', pairedVideoUri: draft.images[0].pairedVideoUri ?? null, duration: draft.images[0].duration ?? null, thumbnailUri: draft.images[0].thumbnailUri ?? null }} style={styles.thumbnail} /> : null}
        <View style={styles.cardBody}><Text numberOfLines={3} style={[styles.content, { color: readingBodyStyle.color, fontFamily: readingFontFamily, fontSize: 14 * fontScale, lineHeight: 21 * fontScale * readingBodyStyle.lineHeightMultiplier, letterSpacing: readingBodyStyle.letterSpacing }]}>{draft.content.trim() || (draft.mediaCount ? '媒体草稿' : '未命名草稿')}</Text><View style={styles.meta}><Text style={[styles.updated, { color: readingTheme.secondary }]}>编辑于 {formatListDateTime(draft.updatedAt)}</Text><View style={styles.details}>{draft.mood ? <Text style={[styles.detail, { color: readingTheme.secondary }]}>{draft.mood}</Text> : null}{draft.weather ? <Text style={[styles.detail, { color: readingTheme.secondary }]}>{draft.weather}</Text> : null}{draft.locationName ? <Text numberOfLines={1} style={[styles.detail, { color: readingTheme.secondary }]}>⌖ {draft.locationName}</Text> : null}{draft.mediaCount ? <Text style={[styles.detail, { color: readingTheme.secondary }]}>{draft.mediaCount} 个媒体</Text> : null}</View></View></View>
        <Pressable accessibilityLabel="删除草稿" hitSlop={10} onPress={(event) => { event.stopPropagation(); setPendingDelete(draft); }} style={styles.delete}><Text style={[styles.deleteText, { color: readingTheme.danger }]}>删除</Text></Pressable>
      </Pressable>}
    /> : <PageState symbol="✎" title="草稿箱是空的" description="未发布的记录会自动保存在这里。"
      action={{ label: '记录此刻', onPress: () => router.push('/compose') }} />}
    <AppDialog visible={Boolean(pendingDelete)} title="删除这份草稿？" message="草稿中的文字和图片会一起删除。" onClose={() => setPendingDelete(null)} actions={[{ label: '取消', onPress: () => setPendingDelete(null) }, { label: '删除', tone: 'danger', onPress: remove }]} />
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  list: { paddingHorizontal: spacing.xl, paddingBottom: spacing.xxxl }, count: { paddingVertical: spacing.md, color: colors.textSecondary, fontSize: 11 }, card: { position: 'relative', flexDirection: 'row', gap: spacing.md, minHeight: 104, marginBottom: spacing.md, padding: spacing.md, borderRadius: radii.md, backgroundColor: colors.surface }, pressed: { opacity: 0.68 }, thumbnail: { width: 76, height: 76, borderRadius: radii.sm, backgroundColor: colors.surfaceMuted }, cardBody: { flex: 1, paddingRight: 36 }, content: { color: colors.text, fontFamily: fonts.serif, fontSize: 14, lineHeight: 21 }, meta: { marginTop: 'auto' }, updated: { color: colors.textFaint, fontSize: 11 }, details: { flexDirection: 'row', gap: spacing.sm, marginTop: 3 }, detail: { color: colors.textSecondary, fontSize: 11 }, delete: { position: 'absolute', top: spacing.md, right: spacing.md, padding: spacing.xs }, deleteText: { color: colors.danger, fontSize: 11 },
});
