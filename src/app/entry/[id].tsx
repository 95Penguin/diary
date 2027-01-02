import { LoadError, PageLoading, PageState } from '@/components/empty-state';
import { SettingRow } from '@/components/ui/settings';
import { PageHeader } from '@/components/ui/page-header';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Keyboard, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Modal } from '@/components/ui/modal';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router, useFocusEffect, useLocalSearchParams, type Href } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import PagerView from 'react-native-pager-view';

import { useReplyDraft } from '@/hooks/use-reply-draft';
import { useMediaTask } from '@/hooks/use-media-task';
import { countEntryLinks, createFollowUpWithImages, deleteEntry, deleteFollowUp, getEntry, getFollowUpOrder, saveFollowUpOrder, setEntryFavorite, updateFollowUpWithImages } from '@/database/journal-repository';
import { EntryActionModal } from '@/components/entry-action-modal';
import { BookmarkIcon } from '@/components/bookmark-icon';
import { createId } from '@/database/row-helpers';
import type { Entry, FollowUp, PendingMedia } from '@/domain/journal';
import { colors, fonts, radii, spacing } from '@/theme/tokens';
import { dayRoute, reviewDate, reviewRoute } from '@/utils/review-navigation';
import { encodeEntryDateRange } from '@/utils/entry-time-range';
import { dateKey, formatFullDate, formatShortDateTime } from '@/utils/date';
import { deleteJournalImage } from '@/utils/image-storage';
import { useAppPreferences } from '@/preferences/app-preferences';
import { countJournalCharacters } from '@/utils/text';
import { AppDialog } from '@/components/app-dialog';
import { showAppDialog } from '@/components/app-dialog-host';
import { DraggableMediaItem } from '@/components/draggable-media-item';
import { MediaThumbnail, MediaViewer, type JournalMedia } from '@/components/media-view';
import { DraftMediaDialog } from '@/components/draft-media-dialog';
import { pickDraftMedia, type DraftMediaSource } from '@/utils/draft-media';
import { inspectMediaFile } from '@/utils/media-metadata';
import { recordAppError } from '@/utils/app-error-log';

// Only files copied by this editor session belong to it. Persisted attachments
// are released by the repository after a successful transaction.
function discardEditCopies(copies: Set<PendingMedia>, kept: FollowUp['images'] = []) {
  for (const copy of copies) {
    if (kept.some(image => image.uri === copy.uri)) continue;
    deleteJournalImage(copy.uri);
    if (copy.thumbnailUri) deleteJournalImage(copy.thumbnailUri);
    if (copy.pairedVideoUri) deleteJournalImage(copy.pairedVideoUri);
  }
  copies.clear();
}

function moveMedia<T>(items: T[], from: number, to: number) {
  if (from === to || from < 0 || from >= items.length || to < 0 || to >= items.length) return items;
  const next = [...items];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved);
  return next;
}

export default function EntryDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <EntryDetail key={id} />;
}

function EntryDetail() {
  const db = useSQLiteContext();
  const { preferences, fontScale, readingBodyStyle, readingFontFamily, readingTheme } = useAppPreferences();
  const { id, lit, saved, match, followUpId } = useLocalSearchParams<{ id: string; lit?: string; saved?: string; match?: string; followUpId?: string }>();
  const [entry, setEntry] = useState<Entry | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const mounted = useRef(false);
  const focused = useRef(false);
  const loadRequest = useRef(0);
  const updatingFavorite = useRef(false);
  const favoriteVersion = useRef(0);
  const nextFavoritePress = useRef(0);
  const media = useMediaTask();
  const [sending, setSending] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);
  const savingEditRef = useRef(false);
  const reply = useReplyDraft(id, sending || media.busy || savingEdit, !loading && !loadError && !entry);
  const { text: followUp, images: followUpImages } = reply.draft;
  const sendingRef = useRef(false);
  const locked = sending || media.busy || reply.state === 'loading' || reply.state === 'readError';
  const [editingFollowUp, setEditingFollowUp] = useState<FollowUp | null>(null);
  const [editFollowUpImages, setEditFollowUpImages] = useState<(FollowUp['images'][number] & { metadata?: PendingMedia['metadata'] })[]>([]);
  const editCopies = useRef(new Set<PendingMedia>());
  const [editPicker, setEditPicker] = useState(false);
  const editLocked = savingEdit || media.busy;
  const [followUpAction, setFollowUpAction] = useState<FollowUp | null>(null);
  const [confirmingFollowUpDelete, setConfirmingFollowUpDelete] = useState(false);
  const [editValue, setEditValue] = useState('');
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
  const [previewImages, setPreviewImages] = useState<JournalMedia[]>([]);
  const [previewChromeVisible, setPreviewChromeVisible] = useState(true);
  const [mediaMenuVisible, setMediaMenuVisible] = useState(false);
  const [linkCount, setLinkCount] = useState(0);
  const [entryMenuVisible, setEntryMenuVisible] = useState(false);
  const [followUpOrder, setFollowUpOrder] = useState<'asc' | 'desc'>('asc');
  const [notice, setNotice] = useState(saved === '1' && !lit ? '✓ 已保存' : '');
  const [activeMatch, setActiveMatch] = useState(match ?? '');
  const detailScrollRef = useRef<ScrollView>(null);
  const followUpSectionYRef = useRef(0);
  const detailViewportHeightRef = useRef(0);
  const [followUpJumpVisible, setFollowUpJumpVisible] = useState(false);
  const compressionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const didScrollToMatch = useRef(false);

  useEffect(() => {
    if (saved === '1' && !lit) router.setParams({ saved: '' });
  }, [saved, lit]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 1500);
    return () => clearTimeout(timer);
  }, [notice]);
  const [compressionStatus, setCompressionStatus] = useState<string | null>(null);
  const [litLocation, setLitLocation] = useState(lit ?? '');

  useEffect(() => {
    mounted.current = true;
    const copies = editCopies.current;
    return () => {
      mounted.current = false;
      if (!savingEditRef.current) discardEditCopies(copies);
      if (compressionTimerRef.current) clearTimeout(compressionTimerRef.current);
    };
  }, []);

  function showCompressionResult(message: string) {
    if (compressionTimerRef.current) clearTimeout(compressionTimerRef.current);
    setCompressionStatus(message);
    compressionTimerRef.current = setTimeout(() => setCompressionStatus(null), 1500);
  }

  useEffect(() => {
    if (!entry || !match) return;
    const timer = setTimeout(() => setActiveMatch(''), 3000);
    if (!followUpId && !didScrollToMatch.current) {
      didScrollToMatch.current = true;
      requestAnimationFrame(() => detailScrollRef.current?.scrollTo({ y: 0, animated: true }));
    }
    return () => clearTimeout(timer);
  }, [entry, followUpId, match]);

  const load = useCallback(async () => {
    if (!focused.current) return;
    const request = ++loadRequest.current;
    const version = favoriteVersion.current;
    if (!id) { setLoading(false); return; }
    try {
      const [nextEntry, order, links] = await Promise.all([
        getEntry(db, id), getFollowUpOrder(db), countEntryLinks(db, id).catch(() => 0),
      ]);
      if (request !== loadRequest.current) return;
      setLoadError(false);
      setLinkCount(links);
      // A reply refresh may have read the entry before a bookmark change committed.
      if (version === favoriteVersion.current) setEntry(nextEntry);
      else setEntry(current => current && nextEntry ? { ...nextEntry, favoritedAt: current.favoritedAt } : nextEntry);
      setFollowUpOrder(order);
    } catch (error) {
      if (request === loadRequest.current) throw error;
    } finally {
      if (request === loadRequest.current) setLoading(false);
    }
  }, [db, id]);
  const reload = useCallback(() => {
    setLoadError(false);
    void load().catch(() => setLoadError(true));
  }, [load]);
  useFocusEffect(useCallback(() => {
    focused.current = true;
    reload();
    return () => {
      focused.current = false;
      loadRequest.current++;
      setNotice('');
    };
  }, [reload]));

  function jumpToFollowUps() {
    Keyboard.dismiss();
    detailScrollRef.current?.scrollTo({ y: Math.max(0, followUpSectionYRef.current - spacing.sm), animated: true });
  }

  function updateFollowUpJumpVisibility() {
    setFollowUpJumpVisible(Boolean(entry?.followUps.length) && followUpSectionYRef.current > detailViewportHeightRef.current);
  }

  async function toggleFavorite() {
    if (!focused.current || !entry || updatingFavorite.current || Date.now() < nextFavoritePress.current) return;
    updatingFavorite.current = true;
    try {
      const favoritedAt = await setEntryFavorite(db, entry.id, !entry.favoritedAt);
      if (!focused.current) return;
      favoriteVersion.current++;
      nextFavoritePress.current = Date.now() + 350;
      setEntry(current => current?.id === entry.id ? { ...current, favoritedAt } : current);
      setNotice(favoritedAt ? '已收藏' : '已取消收藏');
    } catch {
      if (focused.current) await showAppDialog({ title: '操作失败', message: '收藏状态没有保存，请稍后重试。' });
    } finally {
      updatingFavorite.current = false;
    }
  }

  function showReplyDialog(title: string, message: string) {
    if (focused.current) return showAppDialog({ title, message });
  }

  async function addFollowUp() {
    if (!focused.current || !entry || locked || media.running.current || sendingRef.current || reply.state === 'conflict') return;
    const draft = reply.latest.current;
    if (!draft.text.trim() && !draft.images.length) return;
    sendingRef.current = true;
    setSending(true);
    let committed = false;
    try {
      if (!await reply.flush() || draft !== reply.latest.current) return;
      for (const image of draft.images) {
        const file = await inspectMediaFile(image.uri);
        if (!file.exists || (Platform.OS !== 'web' && !file.bytes)) {
          await showReplyDialog('后续附件已丢失', '请移除或重新选择缺失的附件后再发送。');
          return;
        }
      }
      await createFollowUpWithImages(db, entry.id, draft.text, draft.images, draft);
      committed = true;
      if (!mounted.current) return;
      const cleared = reply.sent(draft);
      // A pushed screen owns the keyboard. Refocusing reloads this entry.
      if (!focused.current) return;
      if (cleared) Keyboard.dismiss();
      await load();
    } catch (error) {
      if (committed) {
        void recordAppError('follow-up.refresh', error);
        await showReplyDialog('已保存', '后续已保存，重新进入这一刻即可查看。');
      } else if (error instanceof Error && error.message === 'reply-draft-changed') {
        await showReplyDialog('后续已更新', '其他页面的修改已保留。请复制需要保留的文字，重新进入这条记录。');
      } else {
        void recordAppError('follow-up.send', error);
        await showReplyDialog('未能发送后续', '已保留当前内容，请检查后再试。');
      }
    } finally {
      sendingRef.current = false;
      if (mounted.current) setSending(false);
    }
  }

  function reorderFollowUpImage(from: number, to: number) {
    if (locked || to < 0 || to >= followUpImages.length) return;
    reply.change({ images: moveMedia(followUpImages, from, to) });
  }

  async function addEditMedia(source: DraftMediaSource) {
    if (!editingFollowUp || savingEditRef.current || editFollowUpImages.length >= 5) return;
    await media.run(async () => {
      try {
        const result = await pickDraftMedia(5 - editFollowUpImages.length, preferences.imageSaveQuality, source);
        if (!result) return;
        if (!mounted.current) {
          discardEditCopies(new Set(result.images));
          return;
        }
        const added = result.images.map((image, index) => {
          editCopies.current.add(image);
          return { ...image, id: createId(), followUpId: editingFollowUp.id, sortOrder: editFollowUpImages.length + index };
        });
        setEditFollowUpImages(current => [...current, ...added]);
      } catch (error) {
        await showReplyDialog('无法添加媒体', error instanceof Error && error.message === 'camera-denied'
          ? '请在系统设置中允许拾时使用相机。' : '图片或视频处理失败，请重新选择。');
      }
    });
  }

  async function addMedia(source: DraftMediaSource) {
    if (locked || sendingRef.current) return;
    await media.run(async () => {
      try {
        const result = await pickDraftMedia(5 - followUpImages.length, preferences.imageSaveQuality, source, setCompressionStatus);
        if (!result) { setCompressionStatus(null); return; }
        reply.change({ images: [...followUpImages, ...result.images] });
        await reply.flush();
        showCompressionResult(result.message);
      } catch (error) {
        setCompressionStatus(null);
        await showAppDialog({ title: '无法添加媒体', message: error instanceof Error && error.message === 'camera-denied'
          ? '请在系统设置中允许拾时使用相机。' : '图片或视频处理失败，请重新选择。' });
      }
    });
  }

  async function retryReply() {
    if (reply.state === 'readError') return reply.reload();
    if (reply.state === 'writeError' && await reply.flush()) return;
    const decision = await showAppDialog({
      title: '后续未能暂存', message: '可留在本页复制文字。重新读取会丢弃当前未保存的修改。',
      actions: [{ label: '继续编辑', value: 'cancel' }, { label: '放弃修改并重新读取', tone: 'danger', value: 'discard' }],
    });
    if (decision === 'discard') reply.reload();
  }

  function openImagePreview(images: JournalMedia[], index: number) {
    setPreviewImages(images);
    setPreviewChromeVisible(true);
    setPreviewIndex(index);
  }

  async function toggleFollowUpOrder() {
    const next = followUpOrder === 'asc' ? 'desc' : 'asc';
    setFollowUpOrder(next);
    await saveFollowUpOrder(db, next);
  }

  function openEntryMenu() {
    if (!entry) return;
    setEntryMenuVisible(true);
  }

  function openRelated(manual = false) {
    Keyboard.dismiss();
    setEntryMenuVisible(false);
    router.push(`/related/${encodeURIComponent(id)}${manual ? '?kind=manual' : ''}` as Href);
  }

  function openDay() {
    if (!entry) return;
    Keyboard.dismiss();
    const day = dateKey(entry.occurredAt);
    if (reviewDate(day, dateKey(new Date().toISOString()))) router.push(dayRoute(day));
    else router.push({ pathname: '/search', params: { time: encodeEntryDateRange(day, day) } });
  }

  function editEntry() {
    if (!entry) return;
    setEntryMenuVisible(false);
    router.push({ pathname: '/compose', params: { id: entry.id } });
  }

  async function deleteCurrentEntry() {
    if (!entry || locked) return;
    if (!await reply.flush()) { setEntryMenuVisible(false); return; }
    try {
      const imageUris = await deleteEntry(db, entry.id);
      imageUris.forEach(deleteJournalImage);
      setEntryMenuVisible(false);
      if (router.canGoBack()) router.back();
      else router.replace('/');
    }
    catch {
      setEntryMenuVisible(false);
      await showAppDialog({ title: '移入失败', message: '记录暂时无法移入回收站，请稍后重试。' });
    }
  }

  function openFollowUpMenu(item: FollowUp) {
    setFollowUpAction(item);
    setConfirmingFollowUpDelete(false);
  }

  function closeFollowUpEdit() {
    if (savingEditRef.current || media.running.current) return;
    discardEditCopies(editCopies.current);
    setEditPicker(false);
    setEditingFollowUp(null);
    setEditValue('');
    setEditFollowUpImages([]);
  }

  async function saveFollowUpEdit() {
    if (!editingFollowUp || media.running.current || savingEditRef.current || (!editValue.trim() && !editFollowUpImages.length)) return;
    savingEditRef.current = true;
    setSavingEdit(true);
    let removedUris: string[];
    try {
      for (const copy of editCopies.current) {
        if (!editFollowUpImages.some(image => image.uri === copy.uri)) continue;
        const file = await inspectMediaFile(copy.uri);
        if (!file.exists || (Platform.OS !== 'web' && !file.bytes)) {
          await showReplyDialog('后续附件已丢失', '请移除或重新选择缺失的附件后再保存。');
          return;
        }
      }
      removedUris = await updateFollowUpWithImages(db, editingFollowUp.id, editValue, editFollowUpImages);
      discardEditCopies(editCopies.current, editFollowUpImages);
    } catch (error) {
      if (error instanceof Error && error.message === 'follow-up-no-longer-available') {
        await showReplyDialog('后续已被删除', '如需保留这次修改，请先复制文字。');
      } else {
        await showReplyDialog('保存失败', '这条后续没有保存，请稍后重试。');
      }
      return;
    } finally {
      savingEditRef.current = false;
      if (mounted.current) setSavingEdit(false);
      else discardEditCopies(editCopies.current);
    }
    removedUris.forEach(deleteJournalImage);
    if (!mounted.current) return;
    closeFollowUpEdit();
    setEntry(current => current && {
      ...current, followUps: current.followUps.map(item => item.id === editingFollowUp.id
        ? { ...item, content: editValue.trim(), images: editFollowUpImages.map((image, sortOrder) => ({ ...image, sortOrder })) } : item),
    });
    await load().catch(error => recordAppError('follow-up.refresh', error));
  }

  async function removeFollowUp() {
    if (!followUpAction) return;
    let removedUris: string[];
    try {
      removedUris = await deleteFollowUp(db, followUpAction.id);
    } catch {
      await showReplyDialog('删除失败', '这条后续暂时无法删除，请稍后重试。');
      return;
    }
    removedUris.forEach(deleteJournalImage);
    if (!mounted.current) return;
    setFollowUpAction(null);
    setConfirmingFollowUpDelete(false);
    setEntry(current => current && {
      ...current, followUps: current.followUps.filter(item => item.id !== followUpAction.id),
    });
    await load().catch(error => recordAppError('follow-up.refresh', error));
  }

  if (loading || loadError || !entry) return <SafeAreaView style={[styles.safe, { backgroundColor: readingTheme.background }]}>
    <PageHeader title="这一刻" />
    {loading ? <PageLoading /> : loadError ? <LoadError title="记录暂时没有加载出来" onRetry={() => { setLoading(true); reload(); }} />
      : followUp && (reply.state === 'writeError' || reply.state === 'conflict')
        ? <ScrollView contentContainerStyle={styles.scroll}>
          <Text style={{ color: readingTheme.text }}>记录不存在，后续未能暂存。离开前可长按复制文字。</Text>
          <Text selectable style={[styles.content, { color: readingTheme.text }]}>{followUp}</Text>
        </ScrollView>
        : <PageState title="记录不存在" />}
  </SafeAreaView>;

  const preview = <Modal visible={previewIndex !== null} transparent animationType="fade" onRequestClose={() => setPreviewIndex(null)}>
    <GestureHandlerRootView style={styles.previewOverlay}>
      {previewIndex !== null ? <PagerView
        initialPage={previewIndex}
        offscreenPageLimit={1}
        overdrag={false}
        style={styles.previewScroller}
        onPageSelected={(event) => setPreviewIndex(event.nativeEvent.position)}
      >
        {previewImages.map((media, index) => <View accessibilityLabel={`媒体 ${index + 1}，共 ${previewImages.length} 个`} collapsable={false} key={`${index}-${media.uri}`} style={styles.previewPage}>
          <MediaViewer media={media} onPress={() => setPreviewChromeVisible((visible) => !visible)} />
        </View>)}
      </PagerView> : null}
      {previewChromeVisible && previewIndex !== null && previewImages.length > 1 ? <Text style={styles.previewCount}>{previewIndex + 1} / {previewImages.length}</Text> : null}
      {previewChromeVisible ? <Pressable accessibilityLabel="关闭图片" onPress={() => setPreviewIndex(null)} hitSlop={12} style={styles.previewCloseButton}><Text style={styles.previewClose}>×</Text></Pressable> : null}
    </GestureHandlerRootView>
  </Modal>;

  return <SafeAreaView edges={['top', 'bottom']} style={[styles.safe, { backgroundColor: readingTheme.background }]}>
    <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      <PageHeader title="这一刻" expandedRight right={
        <View style={styles.headerActions}>
          {followUpJumpVisible && entry.followUps.length > 0 ? <Pressable accessibilityRole="button" accessibilityLabel={`跳到后续，共 ${entry.followUps.length} 条`} onPress={jumpToFollowUps} hitSlop={{ top: 8, bottom: 8, right: 2, left: 6 }} style={[styles.followUpJump, { backgroundColor: readingTheme.surface }]}><Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} style={[styles.followUpJumpText, { color: readingTheme.accent }]}>↓ 后续 {entry.followUps.length}</Text></Pressable> : null}
          <Pressable accessibilityRole="button" accessibilityLabel={entry.favoritedAt ? '取消收藏' : '收藏'}
            accessibilityState={{ selected: !!entry.favoritedAt }} onPress={() => void toggleFavorite()}
            style={({ pressed }) => [styles.favoriteButton, pressed && { opacity: 0.55 }]}>
            <BookmarkIcon variant="detail" active={!!entry.favoritedAt} />
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="记录操作" onPress={openEntryMenu} hitSlop={{ top: 10, bottom: 10, left: 2, right: 10 }}><Text style={[styles.menu, { color: readingTheme.secondary }]}>•••</Text></Pressable>
        </View>
      } />
      {notice ? <View accessibilityLiveRegion="polite" pointerEvents="none" style={styles.savedToast}><Text style={styles.savedToastText}>{notice}</Text></View> : null}
      <ScrollView ref={detailScrollRef} onLayout={(event) => { detailViewportHeightRef.current = event.nativeEvent.layout.height; updateFollowUpJumpVisibility(); }} contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
        <Pressable accessibilityRole="button" accessibilityHint="查看当天的记录" onPress={openDay}
          hitSlop={{ top: 10, bottom: 4 }} style={({ pressed }) => ({ alignSelf: 'flex-start', opacity: pressed ? 0.6 : 1 })}>
          <Text style={[styles.date, { color: readingTheme.accent }]}>{formatFullDate(entry.occurredAt, 'long')}</Text>
        </Pressable>
        {entry.content ? <Text style={[styles.content, { color: readingBodyStyle.color, fontFamily: readingFontFamily, fontSize: 16 * fontScale, lineHeight: 26 * fontScale * readingBodyStyle.lineHeightMultiplier, letterSpacing: readingBodyStyle.letterSpacing }]}><MatchText text={entry.content} query={!followUpId ? activeMatch : ''} /></Text> : null}
        {entry.images.length ? <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.imageStrip}>
          {entry.images.map((image, index) => <Pressable accessibilityLabel={`查看媒体 ${index + 1}`} key={image.id} onPress={() => openImagePreview(entry.images, index)}><MediaThumbnail media={image} allowRuntimeVideoPoster style={styles.detailImage} /></Pressable>)}
        </ScrollView> : null}
        {entry.mood || entry.weather || entry.locationName || entry.tags.length ? <View accessibilityLabel="记录信息" style={styles.metaSummary}>
          {entry.mood ? <Text style={[styles.metaItem, { backgroundColor: readingTheme.surface, color: readingTheme.secondary }]}>{entry.mood}</Text> : null}
          {entry.weather ? <Text style={[styles.metaItem, { backgroundColor: readingTheme.surface, color: readingTheme.secondary }]}>{entry.weather}</Text> : null}
          {entry.locationName ? <Text numberOfLines={1} style={[styles.metaItem, styles.locationItem, { backgroundColor: readingTheme.surface, color: readingTheme.secondary }]}>⌖ <MatchText text={entry.locationName} query={!followUpId ? activeMatch : ''} /></Text> : null}
          {entry.tags.map((tag) => <Text key={tag} style={[styles.metaItem, { backgroundColor: readingTheme.surface, color: readingTheme.secondary }]}>#<MatchText text={tag} query={!followUpId ? activeMatch : ''} /></Text>)}
        </View> : null}
        <View style={styles.createdRow}>{entry.createdAt !== entry.occurredAt ? <Text style={[styles.created, { color: readingTheme.secondary }]}>记录于 {formatShortDateTime(entry.createdAt)}</Text> : <View />}<Text accessibilityLabel={`正文 ${countJournalCharacters(entry.content)} 字`} style={[styles.created, { color: readingTheme.secondary }]}>{countJournalCharacters(entry.content)} 字</Text></View>
        {linkCount > 0 && <View style={{ marginTop: spacing.md }}>
          <SettingRow title="关联记录" onPress={() => openRelated(true)}
            trailing={<Text style={[styles.count, { color: readingTheme.secondary }]}>{linkCount} 条</Text>} />
        </View>}
        {entry.followUps.length ? <><View style={[styles.divider, { backgroundColor: readingTheme.border }]} />
        <View onLayout={(event) => { followUpSectionYRef.current = event.nativeEvent.layout.y; updateFollowUpJumpVisibility(); }} style={styles.followUpHeading}><Text style={[styles.followUpTitle, { color: readingTheme.text }]}>后续</Text><View style={styles.followUpHeadingRight}><Text style={[styles.count, { color: readingTheme.secondary }]}>{entry.followUps.length} 条</Text>{entry.followUps.length > 1 ? <Pressable hitSlop={8} onPress={() => void toggleFollowUpOrder()} style={[styles.orderButton, { backgroundColor: readingTheme.surface }]}><Text style={[styles.orderText, { color: readingTheme.accent }]}>{followUpOrder === 'asc' ? '正序' : '倒序'}</Text><View style={styles.orderChevron} /></Pressable> : null}</View></View>
        {[...entry.followUps].sort((a, b) => followUpOrder === 'asc' ? a.createdAt.localeCompare(b.createdAt) : b.createdAt.localeCompare(a.createdAt)).map((item) => <View key={item.id} onLayout={(event) => { if (item.id === followUpId && !didScrollToMatch.current) { didScrollToMatch.current = true; const y = event.nativeEvent.layout.y; requestAnimationFrame(() => detailScrollRef.current?.scrollTo({ y: Math.max(0, y - 16), animated: true })); } }} style={styles.followUpItem}>
          <View style={styles.rail}><View style={[styles.dot, { backgroundColor: readingTheme.background }]} /><View style={[styles.line, { backgroundColor: readingTheme.border }]} /></View>
          <View style={styles.followUpBody}>
            <View style={styles.followUpMeta}><Text style={[styles.followUpTime, { color: readingTheme.secondary }]}>{formatShortDateTime(item.createdAt)}</Text><Pressable accessibilityLabel="后续操作" hitSlop={10} onPress={() => openFollowUpMenu(item)}><Text style={[styles.followUpMenu, { color: readingTheme.secondary }]}>•••</Text></Pressable></View>
            <Text style={[styles.followUpText, { color: readingBodyStyle.color, fontFamily: readingFontFamily, fontSize: 14 * fontScale, lineHeight: 22 * fontScale * readingBodyStyle.lineHeightMultiplier, letterSpacing: readingBodyStyle.letterSpacing }]}><MatchText text={item.content} query={item.id === followUpId ? activeMatch : ''} /></Text>
            {item.images.length ? <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.followUpImageRow}>{item.images.map((image, index) => <Pressable key={image.id} onPress={() => openImagePreview(item.images, index)}><MediaThumbnail media={image} allowRuntimeVideoPoster style={styles.followUpImage} /></Pressable>)}</ScrollView> : null}
          </View>
        </View>)}</> : null}
      </ScrollView>
      <View style={[styles.inputArea, { backgroundColor: readingTheme.background, borderTopColor: readingTheme.border }]}>
        {reply.recovered && <Text accessibilityLiveRegion="polite" style={{ color: readingTheme.secondary, fontSize: 12 }}>
          暂存内容异常，已保留原始数据。请核对后再发送。
        </Text>}
        {['readError', 'writeError', 'conflict'].includes(reply.state) && <Pressable accessibilityRole="button" onPress={() => void retryReply()} style={{ minHeight: 40, justifyContent: 'center' }}>
          <Text accessibilityLiveRegion="polite" style={{ color: readingTheme.danger, fontSize: 12 }}>
            {reply.state === 'readError' ? '暂存内容读取失败，点此重试' : reply.state === 'conflict' ? '后续已在别处更新，点此处理' : '后续暂存失败，点此重试'}
          </Text>
        </Pressable>}
        {followUpImages.length ? <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.pendingImages}>{followUpImages.map((image, index) => <View key={image.uri}>
          <DraggableMediaItem accessibilityLabel={`第 ${index + 1} 个后续媒体`} columns={followUpImages.length} count={followUpImages.length} index={index} itemStride={58} onMove={reorderFollowUpImage} onPress={() => !locked && openImagePreview(followUpImages, index)}><MediaThumbnail media={image} allowRuntimeVideoPoster style={styles.pendingImage} /></DraggableMediaItem>
          <Pressable accessibilityLabel="移除后续媒体" disabled={locked} onPress={() => reply.change({ images: followUpImages.filter((_, i) => i !== index) })} style={styles.pendingRemove}><Text style={styles.pendingRemoveText}>×</Text></Pressable>
        </View>)}</ScrollView> : null}
        {followUpImages.length > 1 && <Text style={[styles.compressionStatus, { color: readingTheme.secondary }]}>长按拖动调整顺序</Text>}
        {compressionStatus ? <Text style={[styles.compressionStatus, { color: readingTheme.secondary }]}>{compressionStatus}</Text> : null}
        <View style={styles.inputBar}><TextInput multiline maxLength={2000} editable={!locked} value={followUp} onChangeText={text => reply.change({ text })} placeholder="写一条后续……" placeholderTextColor={readingTheme.secondary} textAlignVertical="top" style={[styles.input, { backgroundColor: readingTheme.surface, color: readingTheme.text, fontFamily: readingFontFamily }]} /><Pressable accessibilityLabel="添加后续图片或视频" disabled={followUpImages.length >= 5 || locked} hitSlop={6} onPress={() => setMediaMenuVisible(true)} style={[styles.imagePickerButton, { backgroundColor: readingTheme.surface, borderColor: readingTheme.border }]}><Text style={[styles.imagePickerText, { color: readingTheme.accent }]}>＋</Text></Pressable><Pressable accessibilityLabel="发送后续" disabled={(!followUp.trim() && !followUpImages.length) || locked || reply.state === 'conflict'} onPress={() => void addFollowUp()} style={styles.sendButton}><Text style={[styles.send, ((!followUp.trim() && !followUpImages.length) || locked || reply.state === 'conflict') && styles.disabled]}>{sending ? '发送中' : '发送'}</Text></Pressable></View>
      </View>
      <Modal visible={Boolean(editingFollowUp)} transparent animationType="fade" onRequestClose={closeFollowUpEdit}>
        <KeyboardAvoidingView style={styles.modalKeyboard} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <View style={styles.modalOverlay}><View style={[styles.modalCard, { backgroundColor: readingTheme.background }]}>
          <Text style={[styles.modalTitle, { color: readingTheme.text }]}>编辑后续</Text>
          <ScrollView keyboardShouldPersistTaps="handled" style={{ flexShrink: 1 }} contentContainerStyle={{ paddingBottom: spacing.xs }}>
            <TextInput autoFocus multiline editable={!editLocked} maxLength={2000} value={editValue} onChangeText={setEditValue}
              placeholder="写一条后续……" placeholderTextColor={readingTheme.secondary} textAlignVertical="top"
              style={[styles.modalInput, { backgroundColor: readingTheme.surface, color: readingTheme.text, fontFamily: readingFontFamily }]} />
            <View style={styles.editMediaRow}>
              {editFollowUpImages.map((image, index) => <View key={image.id}>
                <DraggableMediaItem accessibilityLabel={`预览第 ${index + 1} 个后续媒体`} columns={3} count={editFollowUpImages.length}
                  index={index} itemStride={64} onPress={() => { if (!editLocked) { Keyboard.dismiss(); openImagePreview(editFollowUpImages, index); } }}
                  onMove={(from, to) => { if (!editLocked) setEditFollowUpImages(current => moveMedia(current, from, to)); }}>
                  <MediaThumbnail media={image} allowRuntimeVideoPoster style={styles.editMedia} />
                </DraggableMediaItem>
                <Pressable disabled={editLocked} accessibilityLabel={`删除第 ${index + 1} 个后续媒体`} hitSlop={6}
                  onPress={() => setEditFollowUpImages(current => current.filter(item => item.id !== image.id))}
                  style={styles.editMediaRemove}><Text style={styles.pendingRemoveText}>×</Text></Pressable>
              </View>)}
              {editFollowUpImages.length < 5 && <Pressable accessibilityRole="button" accessibilityLabel="编辑时添加图片或视频"
                disabled={editLocked} onPress={() => { Keyboard.dismiss(); setEditPicker(true); }}
                style={[styles.editAdd, editFollowUpImages.length > 0 && styles.editMedia, { backgroundColor: readingTheme.surface }]}>
                <Text style={{ color: readingTheme.accent, fontSize: editFollowUpImages.length ? 20 : 13 }}>
                  {editFollowUpImages.length ? '＋' : '＋ 添加图片或视频'}
                </Text>
              </Pressable>}
            </View>
            <Text style={[styles.editHint, { color: readingTheme.secondary }]}>
              {media.busy ? '正在添加媒体…' : editFollowUpImages.length > 1 ? '长按拖动调整顺序  ' : ''}{editFollowUpImages.length}/5
            </Text>
            {!editValue.trim() && !editFollowUpImages.length ? <Text style={[styles.editEmptyHint, { color: readingTheme.danger }]}>请保留文字或至少一个媒体；如需全部移除，可删除整条后续。</Text> : null}
          </ScrollView>
          <View style={styles.modalActions}>
            <Pressable disabled={editLocked} onPress={closeFollowUpEdit}>
              <Text style={[styles.modalCancel, { color: readingTheme.secondary }, editLocked && styles.disabled]}>取消</Text>
            </Pressable>
            <Pressable disabled={editLocked || (!editValue.trim() && !editFollowUpImages.length)} onPress={() => void saveFollowUpEdit()}>
              <Text style={[styles.modalSave, (editLocked || (!editValue.trim() && !editFollowUpImages.length)) && styles.disabled]}>{savingEdit ? '保存中' : '保存'}</Text>
            </Pressable>
          </View>
        </View></View>
        </KeyboardAvoidingView>
        <DraftMediaDialog visible={editPicker} limit={5 - editFollowUpImages.length} onClose={() => setEditPicker(false)} onSelect={addEditMedia} />
        {editingFollowUp && preview}
      </Modal>
      {!editingFollowUp && preview}
      <EntryActionModal visible={entryMenuVisible} onRelated={() => openRelated()} onClose={() => setEntryMenuVisible(false)} onEdit={editEntry} onDelete={deleteCurrentEntry} onHistory={() => { setEntryMenuVisible(false); router.push({ pathname: '/history/[id]', params: { id: entry.id } }); }} onShare={() => { setEntryMenuVisible(false); router.push(`/share-card?id=${encodeURIComponent(entry.id)}` as Href); }} />
      <AppDialog visible={Boolean(litLocation)} title="🍃 新地点已点亮" message={`你在“${litLocation}”留下了第一条足迹。`} onClose={() => setLitLocation('')} actions={[{ label: '继续记录', onPress: () => setLitLocation('') }, { label: '查看地图', tone: 'primary', onPress: () => { setLitLocation(''); const day = dateKey(entry.occurredAt); router.push(reviewRoute('footprint-map', { start: day, end: day })); } }]} />
      <DraftMediaDialog visible={mediaMenuVisible} limit={5} onClose={() => setMediaMenuVisible(false)} onSelect={addMedia} />
      <AppDialog visible={Boolean(followUpAction)} title={confirmingFollowUpDelete ? '删除这条后续？' : '后续操作'} message={confirmingFollowUpDelete ? '删除后将无法恢复。' : undefined} onClose={() => { setFollowUpAction(null); setConfirmingFollowUpDelete(false); }} actions={confirmingFollowUpDelete ? [{ label: '取消', onPress: () => setConfirmingFollowUpDelete(false) }, { label: '删除', tone: 'danger', onPress: removeFollowUp }] : [{ label: '编辑', tone: 'primary', onPress: () => { if (!followUpAction) return; setEditingFollowUp(followUpAction); setEditValue(followUpAction.content); setEditFollowUpImages(followUpAction.images); setFollowUpAction(null); } }, { label: '删除', tone: 'danger', onPress: () => setConfirmingFollowUpDelete(true) }]} />
    </KeyboardAvoidingView>
  </SafeAreaView>;
}

function MatchText({ text, query }: { text: string; query: string }) {
  if (!query.trim()) return <>{text}</>;
  const escaped = query.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const matcher = new RegExp(`(${escaped})`, 'gi');
  return <>{text.split(matcher).map((part, index) => part.toLocaleLowerCase() === query.trim().toLocaleLowerCase() ? <Text key={`${part}-${index}`} style={styles.matchHighlight}>{part}</Text> : part)}</>;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background }, flex: { flex: 1 },
  savedToast: { position: 'absolute', top: 62, zIndex: 20, alignSelf: 'center', paddingHorizontal: spacing.lg, paddingVertical: spacing.sm, borderRadius: radii.pill, backgroundColor: colors.text }, savedToastText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' }, headerActions: { maxWidth: '100%', flexDirection: 'row', alignItems: 'center', gap: spacing.xs }, followUpJump: { flexShrink: 1, minHeight: 28, justifyContent: 'center', paddingHorizontal: spacing.xs, borderRadius: radii.pill }, followUpJumpText: { color: colors.primary, fontSize: 11, fontWeight: '600' }, favoriteButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }, menu: { color: colors.textSecondary, letterSpacing: 2 },
  scroll: { paddingHorizontal: spacing.xl, paddingTop: spacing.lg, paddingBottom: spacing.xl },
  date: { color: colors.primary, fontSize: 11, fontWeight: '700' },
  content: { marginTop: spacing.sm, color: colors.text, fontFamily: fonts.serif, fontSize: 17, lineHeight: 27, includeFontPadding: false }, matchHighlight: { color: colors.text, backgroundColor: colors.highlight, fontWeight: '700' }, metaSummary: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.xs, marginTop: spacing.md }, metaItem: { overflow: 'hidden', paddingHorizontal: spacing.sm, paddingVertical: 5, borderRadius: radii.pill, color: colors.textSecondary, fontSize: 11 }, locationItem: { maxWidth: '100%' },
  createdRow: { marginTop: spacing.sm, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  imageStrip: { gap: spacing.sm, paddingTop: spacing.md }, detailImage: { width: 112, height: 112, borderRadius: radii.md, backgroundColor: 'transparent' },
  created: { color: colors.textFaint, fontSize: 11 }, divider: { height: StyleSheet.hairlineWidth, marginTop: spacing.md, marginBottom: spacing.sm, backgroundColor: colors.border },
  followUpHeading: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: spacing.xs }, followUpTitle: { fontFamily: fonts.serif, fontSize: 17, lineHeight: 26, fontWeight: '600', includeFontPadding: false }, followUpHeadingRight: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm }, count: { color: colors.textFaint, fontSize: 11 },
  orderButton: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: spacing.sm, paddingVertical: 4, borderRadius: radii.pill, backgroundColor: colors.surfaceMuted }, orderText: { color: colors.primary, fontSize: 11, lineHeight: 14 }, orderChevron: { width: 5, height: 5, marginTop: -2, borderRightWidth: 1.25, borderBottomWidth: 1.25, borderColor: colors.primary, transform: [{ rotate: '45deg' }] },
  followUpItem: { flexDirection: 'row', minHeight: 44 }, rail: { width: 20, alignItems: 'center' }, dot: { width: 8, height: 8, marginTop: 4, borderRadius: 4, borderWidth: 2, borderColor: colors.primary, backgroundColor: colors.background }, line: { width: 1, flex: 1, marginVertical: 3, backgroundColor: colors.border },
  followUpBody: { flex: 1, paddingBottom: spacing.sm }, followUpMeta: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }, followUpTime: { color: colors.textFaint, fontSize: 12 }, followUpMenu: { minWidth: 28, color: colors.textSecondary, textAlign: 'right', letterSpacing: 1 }, followUpText: { marginTop: 1, color: colors.text, fontSize: 13, lineHeight: 20 }, followUpImageRow: { flexDirection: 'row', gap: spacing.xs, marginTop: spacing.sm }, followUpImage: { width: 72, height: 72, borderRadius: radii.sm },
  inputArea: { paddingHorizontal: spacing.lg, paddingVertical: spacing.sm, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border }, compressionStatus: { marginBottom: spacing.xs, fontSize: 10, textAlign: 'right' }, inputBar: { flexDirection: 'row', alignItems: 'flex-end', gap: spacing.sm }, imagePickerButton: { width: 32, height: 32, marginBottom: 5, alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth, borderRadius: 16 }, imagePickerText: { color: colors.primary, fontSize: 18, lineHeight: 20, fontWeight: '400' }, pendingImages: { flexDirection: 'row', gap: spacing.sm, paddingTop: 5, paddingBottom: spacing.sm }, pendingImage: { width: 50, height: 50, borderRadius: radii.sm }, pendingRemove: { position: 'absolute', top: -5, right: -5, width: 18, height: 18, alignItems: 'center', justifyContent: 'center', borderRadius: 9, backgroundColor: colors.overlay }, pendingRemoveText: { color: '#FFFFFF', fontSize: 14, lineHeight: 16 },
  input: { flex: 1, minHeight: 42, maxHeight: 104, paddingHorizontal: spacing.md, paddingVertical: 10, borderRadius: radii.md, backgroundColor: colors.surfaceMuted, color: colors.text, fontSize: 13, lineHeight: 20, includeFontPadding: false }, sendButton: { minHeight: 42, justifyContent: 'center', paddingBottom: 1 }, send: { color: colors.primary, fontSize: 12, fontWeight: '700' }, disabled: { opacity: 0.3 },
  modalKeyboard: { flex: 1 }, modalOverlay: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xxl, backgroundColor: colors.overlay }, modalCard: { width: '100%', maxHeight: '100%', padding: spacing.xl, borderRadius: radii.lg, backgroundColor: colors.surface }, modalTitle: { fontFamily: fonts.serif, fontSize: 18, fontWeight: '600' },
  editMediaRow: { flexDirection: 'row', flexWrap: 'wrap', width: 196, maxWidth: '100%', gap: 8, paddingTop: spacing.lg, paddingHorizontal: 6 },
  editAdd: { minHeight: 44, paddingHorizontal: 8, borderRadius: radii.sm, alignItems: 'center', justifyContent: 'center' },
  editHint: { fontSize: 12, marginTop: spacing.sm },
  editMedia: { width: 56, height: 56, borderRadius: radii.sm }, editMediaRemove: { position: 'absolute', top: -6, right: -6, width: 20, height: 20, alignItems: 'center', justifyContent: 'center', borderRadius: 10, backgroundColor: colors.overlay }, editEmptyHint: { marginTop: spacing.sm, color: colors.danger, fontSize: 11, lineHeight: 15 },
  modalInput: { minHeight: 84, maxHeight: 156, marginTop: spacing.lg, padding: spacing.md, borderRadius: radii.md, backgroundColor: colors.surfaceMuted, color: colors.text, fontSize: 15, lineHeight: 23 }, modalActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: spacing.xxl, marginTop: spacing.xl }, modalCancel: { color: colors.textSecondary }, modalSave: { color: colors.primary, fontWeight: '700' },
  previewOverlay: { flex: 1, backgroundColor: '#111111F2' }, previewScroller: { flex: 1 }, previewPage: { height: '100%', alignItems: 'center', justifyContent: 'center' }, previewCloseButton: { position: 'absolute', top: 48, right: 20, width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }, previewClose: { color: '#FFFFFF', fontSize: 34, lineHeight: 38 }, previewCount: { position: 'absolute', bottom: 42, alignSelf: 'center', overflow: 'hidden', paddingHorizontal: spacing.md, paddingVertical: 5, borderRadius: radii.pill, backgroundColor: '#00000080', color: '#FFFFFF', fontSize: 12 },
});
