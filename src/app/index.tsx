import { useCallback, useEffect, useRef, useState } from 'react';
import { InteractionManager, Pressable, StyleSheet, Text, View } from 'react-native';
import { SymbolView } from 'expo-symbols';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useFocusEffect, type Href } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { BottomNavigation, type HomeView } from '@/components/bottom-navigation';
import { IconButton } from '@/components/ui/buttons';
import { showAppDialog } from '@/components/app-dialog-host';
import { EntryActionModal } from '@/components/entry-action-modal';
import { FunctionDrawer } from '@/components/function-drawer';
import { cleanupExpiredTrash, deleteEntry, getDraftCount, listReferencedMediaUris } from '@/database/journal-repository';
import type { Entry } from '@/domain/journal';
import { colors, fonts, radii, spacing } from '@/theme/tokens';
import { useLocalDay } from '@/hooks/use-local-day';
import { cleanupUnusedJournalMedia, deleteJournalImage } from '@/utils/image-storage';
import { useAppPreferences } from '@/preferences/app-preferences';
import { useJournalDataRevision } from '@/hooks/use-journal-data-revision';
import { cleanupExpiredTimeCapsules } from '@/database/time-capsule-repository';
import { recordAppError } from '@/utils/app-error-log';
import { Timeline } from '@/components/home/timeline';
import { CalendarView } from '@/components/home/calendar-view';

export default function HomeScreen() {
  const db = useSQLiteContext();
  const { preferences, readingTheme } = useAppPreferences();
  const todayKey = useLocalDay();
  const [refreshKey, setRefreshKey] = useState(0);
  const [view, setView] = useState<HomeView>('timeline');
  // Postpone calendar queries and lunar computation until the first visit.
  // Keep the mounted view afterwards so switching tabs preserves its position.
  const [calendarVisited, setCalendarVisited] = useState(false);
  const [timelineScrollRequest, setTimelineScrollRequest] = useState(0);
  const [pinnedDate, setPinnedDate] = useState<string | null>(null);
  const selectedDate = pinnedDate ?? todayKey;
  const setSelectedDate = useCallback((date: string) => setPinnedDate(date === todayKey ? null : date), [todayKey]);
  const [actionEntry, setActionEntry] = useState<Entry | null>(null);
  const [draftCount, setDraftCount] = useState(0);
  const [drawerVisible, setDrawerVisible] = useState(false);
  const [quickHintVisible, setQuickHintVisible] = useState(false);
  const cleanupStarted = useRef(false);
  const openedDetail = useRef(false);
  const [detailRevision, setDetailRevision] = useState(0);
  const draftRevision = useJournalDataRevision(['drafts']);

  const entriesRevision = useJournalDataRevision(['entries']);
  const appliedRevision = useRef(-1);
  useFocusEffect(useCallback(() => {
    const fromDetail = openedDetail.current;
    openedDetail.current = false;
    if (appliedRevision.current === entriesRevision) return;
    appliedRevision.current = entriesRevision;
    if (fromDetail) {
      setDetailRevision((value) => value + 1);
    } else {
      setRefreshKey((value) => value + 1);
    }
  }, [entriesRevision]));

  // Keep maintenance queries off the first timeline read.
  const onTimelineReady = useCallback(() => {
    if (!cleanupStarted.current) {
      cleanupStarted.current = true;
      requestAnimationFrame(() => InteractionManager.runAfterInteractions(() => {
        void cleanupExpiredTrash(db)
          .then((expiredImages) => expiredImages.forEach(deleteJournalImage))
          .catch(() => { /* Cleanup is best-effort and must not block the timeline. */ });
        void cleanupExpiredTimeCapsules(db)
          .then((expiredMedia) => expiredMedia.forEach(deleteJournalImage))
          .catch(() => { /* Cleanup is best-effort and must not block the timeline. */ });
        void listReferencedMediaUris(db)
          .then((uris) => cleanupUnusedJournalMedia(uris))
          .catch(() => { /* Cleanup is best-effort and must not block the timeline. */ });
      }));
    }
  }, [db]);

  useEffect(() => {
    let active = true;
    void getDraftCount(db).then((count) => { if (active) setDraftCount(count); })
      .catch((error) => void recordAppError('home.draft-count', error));
    return () => { active = false; };
  }, [db, draftRevision]);
  useEffect(() => {
    let active = true;
    void db.getFirstAsync<{ value: string }>("SELECT value FROM kv_store WHERE key = 'quick-compose-hint-seen'").then((row) => {
      if (active && !row) setQuickHintVisible(true);
    });
    return () => { active = false; };
  }, [db]);

  function dismissQuickHint() {
    setQuickHintVisible(false);
    void db.runAsync("INSERT OR REPLACE INTO kv_store (key, value) VALUES ('quick-compose-hint-seen', '1')");
  }

  const openEntryActions = useCallback((entry: Entry) => {
    setActionEntry(entry);
  }, []);

  const openEntry = useCallback((entry: Entry) => {
    openedDetail.current = true;
    router.push({ pathname: '/entry/[id]', params: { id: entry.id } });
  }, []);

  async function deleteSelectedEntry() {
    if (!actionEntry) return;
    try {
      await deleteEntry(db, actionEntry.id);
      setActionEntry(null);
    } catch { await showAppDialog({ title: '移入失败', message: '记录暂时无法移入回收站，请稍后重试。' }); }
  }

  return (
    <SafeAreaView edges={['top']} style={[styles.safe, { backgroundColor: readingTheme.background }]}>
      <View style={styles.header}>
        <View style={styles.headerLeft}>
          <IconButton accessibilityLabel="打开功能菜单" onPress={() => setDrawerVisible(true)} style={{ backgroundColor: readingTheme.surface }}><SymbolView name={{ ios: 'line.3.horizontal', android: 'menu', web: 'menu' }} size={19} tintColor={readingTheme.accent} /></IconButton>
          <Text numberOfLines={1} onLongPress={preferences.signature.trim() ? () => void showAppDialog({ title: '个性签名', message: preferences.signature.trim() }) : undefined} style={[styles.headerSignature, { color: readingTheme.text }]}>{preferences.signature.trim() || '我的日迹'}</Text>
        </View>
        <View style={styles.headerActions}>
          <IconButton accessibilityLabel="睡眠记录" onPress={() => router.push('/sleep-log' as Href)} style={{ backgroundColor: readingTheme.surface }}><SymbolView name={{ ios: 'moon.zzz', android: 'bedtime', web: 'bedtime' }} size={19} tintColor={readingTheme.accent} /></IconButton>
          <IconButton accessibilityLabel="草稿箱" accessibilityValue={{ text: draftCount > 0 ? `${draftCount} 条草稿` : '暂无草稿' }}
            onPress={() => router.push('/drafts')} style={{ backgroundColor: readingTheme.surface }}>
            <SymbolView name={{ ios: 'doc.text', android: 'draft', web: 'draft' }} size={19} tintColor={readingTheme.accent} />
            {draftCount > 0 && <View pointerEvents="none" style={styles.draftDot} />}
          </IconButton>
          <IconButton accessibilityLabel="搜索" onPress={() => router.push('/search')} style={{ backgroundColor: readingTheme.surface }}><SymbolView name={{ ios: 'magnifyingglass', android: 'search', web: 'search' }} size={19} tintColor={readingTheme.accent} /></IconButton>
        </View>
      </View>

      <View style={styles.content}>
        <View accessibilityElementsHidden={view !== 'timeline'} importantForAccessibility={view === 'timeline' ? 'auto' : 'no-hide-descendants'} pointerEvents={view === 'timeline' ? 'auto' : 'none'} style={[styles.viewPane, view !== 'timeline' && styles.hiddenPane]}><Timeline onReady={onTimelineReady} todayKey={todayKey} refreshKey={refreshKey} detailRevision={detailRevision} scrollRequest={timelineScrollRequest} onOpen={openEntry} onLongPress={openEntryActions} /></View>
        {calendarVisited && <View accessibilityElementsHidden={view !== 'calendar'} importantForAccessibility={view === 'calendar' ? 'auto' : 'no-hide-descendants'} pointerEvents={view === 'calendar' ? 'auto' : 'none'} style={[styles.viewPane, view !== 'calendar' && styles.hiddenPane]}><CalendarView todayKey={todayKey} refreshKey={refreshKey + detailRevision} selected={selectedDate} onSelect={setSelectedDate} onOpen={openEntry} onLongPress={openEntryActions} /></View>}
      </View>

      {quickHintVisible ? <Pressable accessibilityRole="button" accessibilityLabel="知道了" onPress={dismissQuickHint} style={[styles.quickHint, { backgroundColor: readingTheme.surface }]}><Text style={[styles.quickHintText, { color: readingTheme.secondary }]}>长按“＋”可以直接进入快速记录</Text><Text style={styles.quickHintClose}>知道了</Text></Pressable> : null}
      <BottomNavigation view={view} onChange={(nextView) => {
        if (nextView === 'calendar') setCalendarVisited(true);
        if (nextView === 'timeline' && view === 'timeline') setTimelineScrollRequest((value) => value + 1);
        else setView(nextView);
      }} onCompose={() => {
        if (view === 'calendar') router.push({ pathname: '/compose', params: { date: selectedDate } });
        else router.push('/compose');
      }} onQuickCompose={() => router.push({ pathname: '/compose', params: { quick: '1', ...(view === 'calendar' ? { date: selectedDate } : {}) } })} />
      <EntryActionModal visible={Boolean(actionEntry)} onClose={() => setActionEntry(null)} onEdit={() => { if (!actionEntry) return; const entryId = actionEntry.id; setActionEntry(null); router.push({ pathname: '/compose', params: { id: entryId } }); }} onDelete={deleteSelectedEntry} />
      <FunctionDrawer visible={drawerVisible} draftCount={draftCount} onClose={() => setDrawerVisible(false)} onNavigate={(route) => router.push(route)} />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.xl, paddingTop: spacing.xs, paddingBottom: spacing.xs },
  headerLeft: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginRight: spacing.sm },
  draftDot: { position: 'absolute', top: 2, right: 2, width: 6, height: 6, borderRadius: 3, backgroundColor: '#D96C65' },
  headerSignature: { flex: 1, minWidth: 0, fontFamily: fonts.sans, fontSize: 12, lineHeight: 18, opacity: 0.72, includeFontPadding: false },
  headerActions: { flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  content: { flex: 1 }, viewPane: { ...StyleSheet.absoluteFill }, hiddenPane: { opacity: 0 },
  quickHint: { position: 'absolute', left: spacing.xl, right: spacing.xl, bottom: 86, zIndex: 30, minHeight: 42, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.md, borderRadius: radii.md, elevation: 4, shadowColor: '#000', shadowOpacity: 0.08, shadowRadius: 8, shadowOffset: { width: 0, height: 3 } }, quickHintText: { fontSize: 11 }, quickHintClose: { marginLeft: spacing.md, color: colors.primary, fontSize: 11, fontWeight: '700' },
});
