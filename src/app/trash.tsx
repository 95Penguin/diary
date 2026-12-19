import { PageRetry } from '@/components/ui/page-retry';
import { LoadError, PageLoading } from '@/components/empty-state';
import { PageHeader } from '@/components/ui/page-header';
import { useCallback, useState } from 'react';
import { Pressable, FlatList, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { usePagedList } from '@/hooks/use-paged-list';
import { useSQLiteContext } from 'expo-sqlite';

import { cleanupExpiredTrash, listTrashPage, type TrashCursor, permanentlyDeleteEntry, restoreEntry, type DeletedEntrySummary } from '@/database/journal-repository';
import { colors, fonts, radii, spacing } from '@/theme/tokens';
import { EntryTimestamp } from '@/components/entry-timestamp';
import { deleteJournalImage } from '@/utils/image-storage';
import { useAppPreferences } from '@/preferences/app-preferences';
import { cleanupExpiredTimeCapsules, permanentlyDeleteTimeCapsule, restoreTimeCapsule } from '@/database/time-capsule-repository';
import { AppDialog } from '@/components/app-dialog';
import { showAppDialog } from '@/components/app-dialog-host';
import { checkTimeCapsuleReminder } from '@/utils/time-capsule-notifications';

const DAY = 24 * 60 * 60 * 1000;

export default function TrashScreen() {
  const db = useSQLiteContext();
  const { fontScale, readingBodyStyle, readingFontFamily, readingTheme } = useAppPreferences();
  const [workingId, setWorkingId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<DeletedEntrySummary | null>(null);
  const [pendingCapsuleDelete, setPendingCapsuleDelete] = useState<DeletedEntrySummary | null>(null);
  const [toast, setToast] = useState('');
  const [openedAt, setOpenedAt] = useState(() => Date.now());

  const read = useCallback(async (cursor: TrashCursor | null) => {
    if (!cursor) {
      setOpenedAt(Date.now());
      (await cleanupExpiredTrash(db)).forEach(deleteJournalImage);
      (await cleanupExpiredTimeCapsules(db)).forEach(deleteJournalImage);
    }
    return listTrashPage(db, cursor);
  }, [db]);
  const { items, retry, refreshFailed, error: loadError, reload: load, more } = usePagedList(read);

  function notify(message: string) {
    setToast(message);
    setTimeout(() => setToast(''), 1600);
  }

  async function restore(item: DeletedEntrySummary) {
    if (workingId) return; setWorkingId(item.id);
    try { const restored = await restoreEntry(db, item.id); await load(); notify(restored ? '已恢复到时间轴' : '该项已不在回收站，请刷新查看'); }
    catch { notify('恢复失败，请稍后重试'); }
    finally { setWorkingId(null); }
  }

  async function removeForever() {
    if (!pendingDelete || workingId) return; const id = pendingDelete.id; setWorkingId(id);
    try { const imageUris = await permanentlyDeleteEntry(db, id); imageUris.forEach(deleteJournalImage); setPendingDelete(null); await load(); notify('已永久删除'); }
    catch { notify('删除失败，请稍后重试'); }
    finally { setWorkingId(null); }
  }

  async function restoreCapsule(item: DeletedEntrySummary) {
    if (workingId) return;
    setWorkingId(item.id);
    try {
      const restored = await restoreTimeCapsule(db, item.id);
      const reminder = restored ? await checkTimeCapsuleReminder(db, item.id, true).catch(() => 'failed') : 'off';
      await load();
      if (reminder === 'failed' || reminder === 'permission') {
        await showAppDialog({
          title: '时间胶囊已恢复',
          message: reminder === 'permission'
            ? '到期提醒未开启。请在系统设置中允许拾时发送通知，再到胶囊详情中开启提醒。'
            : '暂时无法恢复到期提醒，请稍后在胶囊详情中重试。',
        });
      } else {
        notify(restored ? '时间胶囊已恢复' : '该项已不在回收站，请刷新查看');
      }
    } catch {
      notify('恢复失败，请稍后重试');
    } finally {
      setWorkingId(null);
    }
  }
  async function removeCapsuleForever() { if (!pendingCapsuleDelete || workingId) return; const id = pendingCapsuleDelete.id; setWorkingId(id); try { const uris = await permanentlyDeleteTimeCapsule(db, id); uris.forEach(deleteJournalImage); setPendingCapsuleDelete(null); await load(); notify('时间胶囊已永久删除'); } catch { notify('删除失败，请稍后重试'); } finally { setWorkingId(null); } }

  return <SafeAreaView style={[styles.safe, { backgroundColor: readingTheme.background }]}>
    <PageHeader title="回收站" />
    {toast ? <View style={styles.toast}><Text style={styles.toastText}>{toast}</Text></View> : null}
    {loadError && !items?.length ? <LoadError title="回收站暂时没有加载出来" onRetry={() => void load()} /> : !items ? <PageLoading /> :
      <FlatList data={items} keyExtractor={(item) => item.kind + ':' + item.id} onEndReached={more} ListFooterComponent={loadError ? <PageRetry retry={retry} refresh={refreshFailed} /> : null}
        windowSize={7} contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}
        ListHeaderComponent={<Text style={[styles.note, { color: readingTheme.secondary }]}>记录将在移入回收站 30 天后自动清理</Text>}
        ListEmptyComponent={<View style={styles.empty}>
          <Text style={[styles.emptyTitle, { color: readingTheme.text }]}>回收站是空的</Text>
          <Text style={[styles.emptyText, { color: readingTheme.secondary }]}>删除的记录和时间胶囊会在这里保留 30 天。</Text>
        </View>}
        renderItem={({ item, index }) => {
          const capsule = item.kind === 0;
          const days = Math.max(1, Math.ceil((new Date(item.deletedAt).getTime() + 30 * DAY - openedAt) / DAY));
          return <>
            {items[index - 1]?.kind !== item.kind && <Text style={[styles.groupTitle, { color: readingTheme.text }]}>
              {capsule ? '时间胶囊' : '普通记录'}
            </Text>}
            <View style={[styles.card, { backgroundColor: readingTheme.surface }]}>
              {capsule ? <Text style={[styles.date, { color: readingTheme.accent }]}>时间胶囊</Text>
                : <EntryTimestamp iso={item.occurredAt} style={[styles.date, { color: readingTheme.accent }]} />}
              <Text numberOfLines={capsule ? 2 : 3} style={[styles.content, {
                color: capsule ? readingTheme.text : readingBodyStyle.color, fontFamily: capsule ? fonts.serif : readingFontFamily,
                fontSize: 14 * fontScale, lineHeight: 22 * fontScale * readingBodyStyle.lineHeightMultiplier, letterSpacing: readingBodyStyle.letterSpacing,
              }]}>{item.content}</Text>
              <View style={styles.cardFooter}>
                <Text style={[styles.remaining, { color: days <= 3 ? readingTheme.warning : readingTheme.secondary }]}>{days === 1 ? '不足 24 小时' : '还剩 ' + days + ' 天'}</Text>
                <View style={styles.actions}>
                  <Pressable disabled={!!workingId} hitSlop={8} onPress={() => capsule ? setPendingCapsuleDelete(item) : setPendingDelete(item)}>
                    <Text style={[styles.delete, { color: readingTheme.danger }]}>永久删除</Text>
                  </Pressable>
                  <Pressable disabled={!!workingId} onPress={() => void (capsule ? restoreCapsule(item) : restore(item))} style={styles.restoreButton}>
                    <Text style={styles.restoreText}>恢复</Text>
                  </Pressable>
                </View>
              </View>
            </View>
          </>;
        }}
      />}
    <AppDialog visible={Boolean(pendingDelete)} title="永久删除这条记录？" message="删除后无法恢复。" onClose={() => setPendingDelete(null)} actions={[{ label: '取消', onPress: () => setPendingDelete(null) }, { label: '永久删除', tone: 'danger', onPress: removeForever }]} />
    <AppDialog visible={Boolean(pendingCapsuleDelete)} title="永久删除这枚时间胶囊？" message="原文、媒体和所有回应都将无法恢复。" onClose={() => setPendingCapsuleDelete(null)} actions={[{ label: '取消', onPress: () => setPendingCapsuleDelete(null) }, { label: '永久删除', tone: 'danger', onPress: removeCapsuleForever }]} />
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  safe: { flex: 1 },

  scroll: { paddingHorizontal: spacing.xl, paddingTop: spacing.md, paddingBottom: spacing.xxxl }, note: { marginBottom: spacing.sm, fontSize: 11, textAlign: 'center' },
  groupTitle: { marginTop: spacing.xs, marginBottom: spacing.sm, fontFamily: fonts.serif, fontSize: 14, fontWeight: '600' },
  empty: { alignItems: 'center', paddingTop: 100 }, emptyTitle: { fontFamily: fonts.serif, fontSize: 18 }, emptyText: { marginTop: spacing.sm, fontSize: 11 },
  card: { marginBottom: spacing.md, padding: spacing.lg, borderRadius: radii.lg },
  date: { color: colors.primary, fontSize: 12, fontWeight: '700' }, content: { marginTop: spacing.sm, fontSize: 14, lineHeight: 22 },
  cardFooter: { flexWrap: 'wrap', rowGap: 6, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: spacing.lg }, remaining: { fontSize: 11 }, actions: { flexDirection: 'row', alignItems: 'center', gap: spacing.lg },
  delete: { color: colors.danger, fontSize: 11 }, restoreButton: { paddingHorizontal: spacing.lg, paddingVertical: spacing.sm, borderRadius: radii.pill, backgroundColor: colors.primary }, restoreText: { color: '#FFFFFF', fontSize: 11, fontWeight: '700' },
  toast: { position: 'absolute', zIndex: 10, top: 62, alignSelf: 'center', paddingHorizontal: spacing.lg, paddingVertical: spacing.sm, borderRadius: radii.pill, backgroundColor: colors.text }, toastText: { color: '#FFFFFF', fontSize: 11 },
});
