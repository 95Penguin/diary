import { PageHeader } from '@/components/ui/page-header';
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { BackHandler, KeyboardAvoidingView, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Modal } from '@/components/ui/modal';
import * as ImagePicker from 'expo-image-picker';
import { SymbolView } from 'expo-symbols';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import PagerView from 'react-native-pager-view';
import { router, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';

import { useComposeLocation } from '@/hooks/use-compose-location';
import { useComposeRecovery } from '@/hooks/use-compose-recovery';
import { readEditState, writeEditState, type EditState, type EditorImage as SelectedImage } from '@/database/edit-recovery';
import { getPendingText, createEntryWithDetails, getDraft, getEntry, getSavedAddress, isNewFootprintLocation, saveLocationDetail, saveMediaMetadata, updateEntryWithDetails } from '@/database/journal-repository';
import { useComposeSuggestions } from '@/hooks/use-compose-suggestions';
import { listJournalTemplates } from '@/database/template-repository';
import { colors, fonts, radii, spacing } from '@/theme/tokens';
import { formatShortDateTime, occurrenceTimeForDate, parseLocalDateTime, toLocalDateTimeInput } from '@/utils/date';
import { deleteJournalImage, persistJournalImage } from '@/utils/image-storage';
import { normalizeTag } from '@/utils/tags';
import { useAppPreferences } from '@/preferences/app-preferences';
import { AppDialog } from '@/components/app-dialog';
import { showAppDialog } from '@/components/app-dialog-host';
import { DraggableMediaItem } from '@/components/draggable-media-item';
import { MediaThumbnail, MediaViewer } from '@/components/media-view';
import { JOURNAL_MOODS, JOURNAL_WEATHERS } from '@/domain/journal-metadata';
import { getPickerMediaType, preparePickedMedia } from '@/utils/picker-media';
import { createPersistentVideoThumbnail } from '@/utils/video-thumbnail-cache';
import { createPersistentImageThumbnail } from '@/utils/image-thumbnail-cache';
import { journalPickerOptions, pickedMediaMetadata, pickedMediaSizeLabel } from '@/utils/image-quality';
import { prepareImagesForStorage } from '@/utils/image-processing';
import { LocationPickerModal } from '@/components/location-picker-modal';
import { applyJournalTemplate, JOURNAL_TEMPLATES, type JournalTemplate } from '@/utils/journal-templates';
import { recordAppError } from '@/utils/app-error-log';
import { applyLocationPrivacy, privateLocationLabel, type CoordinatePrivacyChoice } from '@/utils/location-privacy';

const MOOD_ICONS: Record<string, string> = { 开心: '😊', 平静: '😌', 期待: '✨', 激动: '🤩', 感动: '🥹', 紧张: '😰', 焦虑: '😟', 难过: '😔', 疲惫: '😴', 生气: '😤' };
const WEATHER_ICONS: Record<string, string> = { 晴: '☀️', 多云: '⛅', 阴: '☁️', 雨: '🌧️', 雷雨: '⛈️', 雪: '🌨️', 雾: '🌫️', 风: '🌬️', 霾: '😷' };


export default function ComposeScreen() {
  const db = useSQLiteContext();
  const insets = useSafeAreaInsets();
  const { preferences, fontScale, readingBodyStyle, readingFontFamily, readingTheme } = useAppPreferences();
  const { id, date, draft: requestedDraftId, quick } = useLocalSearchParams<{ id?: string; date?: string; draft?: string; quick?: string }>();
  const isEditing = Boolean(id);
  const [initialOccurredAt] = useState(() => occurrenceTimeForDate(date ?? '', new Date()));
  const [content, setContent] = useState('');
  const [occurredAt, setOccurredAt] = useState(initialOccurredAt);
  const [timeValue, setTimeValue] = useState(() => toLocalDateTimeInput(initialOccurredAt));
  const [editingTime, setEditingTime] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [original, setOriginal] = useState<EditState | null>(null);
  const leaving = useRef(false);
  const [images, setImages] = useState<SelectedImage[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [mood, setMood] = useState<string | null>(null);
  const [weather, setWeather] = useState<string | null>(null);
  const [activeMeta, setActiveMeta] = useState<'mood' | 'weather' | 'location' | 'tags' | null>(null);
  const {
    locationName, setLocationName, locationAddress, setLocationAddress,
    latitude, setLatitude, longitude, setLongitude, locationAccuracy, setLocationAccuracy,
    locationCoordinateChanged, setLocationCoordinateChanged, locationDialog, setLocationDialog,
    locationStatus, locating, fillCurrentLocation, stopLocating,
  } = useComposeLocation();
  const [locationPickerVisible, setLocationPickerVisible] = useState(false);
  const [templatePickerVisible, setTemplatePickerVisible] = useState(false);
  const [journalTemplates, setJournalTemplates] = useState<JournalTemplate[]>(JOURNAL_TEMPLATES);
  const [tagValue, setTagValue] = useState('');
  const [toast, setToast] = useState('');
  const [imageMenuVisible, setImageMenuVisible] = useState(false);
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
  const [exitConfirmationVisible, setExitConfirmationVisible] = useState(false);
  const [quickMode, setQuickMode] = useState(quick === '1' && !id && !requestedDraftId);
  const { locations, suggestedTags } = useComposeSuggestions(activeMeta, locationName, tagValue, tags);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const inputRef = useRef<TextInput>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const undoStackRef = useRef<string[]>([]);
  const redoStackRef = useRef<string[]>([]);
  const undoBatchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const editState = useMemo(() => ({
    content, occurredAt, tags, mood, weather, images, locationName, latitude, longitude,
    locationAddress, locationCoordinateChanged,
  }), [content, occurredAt, tags, mood, weather, images, locationName, latitude, longitude, locationAddress, locationCoordinateChanged]);
  const hasChanges = original !== null && (
    content !== original.content || occurredAt !== original.occurredAt || mood !== original.mood ||
    weather !== original.weather || locationName !== original.locationName || latitude !== original.latitude ||
    longitude !== original.longitude || locationAddress !== original.locationAddress ||
    images.length !== original.images.length || images.some((image, i) => image.uri !== original.images[i].uri) ||
    tags.length !== original.tags.length || tags.some((tag, i) => tag !== original.tags[i])
  );
  const recovery = useComposeRecovery(id, requestedDraftId, loaded, editState, hasChanges, preferences.locationPrivacyMode);
  const draftStatus = recovery.status;

  function leaveComposer() {
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }

  function showToast(message: string) {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast(message);
    toastTimerRef.current = setTimeout(() => setToast(''), 1800);
  }

  function changeContent(next: string) {
    if (content === next) return;
    if (!undoBatchTimerRef.current) {
      undoStackRef.current = [...undoStackRef.current.slice(-49), content];
    }
    if (undoBatchTimerRef.current) clearTimeout(undoBatchTimerRef.current);
    undoBatchTimerRef.current = setTimeout(() => { undoBatchTimerRef.current = null; }, 700);
    redoStackRef.current = [];
    setCanUndo(Boolean(undoStackRef.current.length));
    setCanRedo(false);
    setContent(next);
  }

  function undoContent() {
    const previous = undoStackRef.current.at(-1);
    if (previous === undefined) return;
    undoStackRef.current = undoStackRef.current.slice(0, -1);
    redoStackRef.current = [...redoStackRef.current.slice(-49), content];
    if (undoBatchTimerRef.current) clearTimeout(undoBatchTimerRef.current);
    undoBatchTimerRef.current = null;
    setCanUndo(Boolean(undoStackRef.current.length));
    setCanRedo(true);
    setContent(previous);
  }

  function redoContent() {
    const next = redoStackRef.current.at(-1);
    if (next === undefined) return;
    redoStackRef.current = redoStackRef.current.slice(0, -1);
    undoStackRef.current = [...undoStackRef.current.slice(-49), content];
    if (undoBatchTimerRef.current) clearTimeout(undoBatchTimerRef.current);
    undoBatchTimerRef.current = null;
    setCanUndo(true);
    setCanRedo(Boolean(redoStackRef.current.length));
    setContent(next);
  }

  function applyTemplate(template: JournalTemplate) {
    const next = applyJournalTemplate(content, template);
    if (next.length > 10000) {
      showToast(`正文最多 10000 字，当前还可加入 ${Math.max(0, 10000 - content.length)} 字`);
      return;
    }
    changeContent(next);
    setTemplatePickerVisible(false);
    showToast(content.trim() ? `已在正文后追加“${template.title}”` : `已使用“${template.title}”`);
    requestAnimationFrame(() => inputRef.current?.focus());
  }

  useEffect(() => () => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    if (undoBatchTimerRef.current) clearTimeout(undoBatchTimerRef.current);
  }, []);

  useEffect(() => {
    void listJournalTemplates(db).then(setJournalTemplates).catch(() => { /* System templates remain available. */ });
  }, [db]);

  useEffect(() => {
    let active = true;
    void (async () => {
      if (id) {
        const entry = await getEntry(db, id);
        if (entry && active) {
          const pending = await readEditState(db, id);
          const text = pending ? null : await getPendingText(db, 'edit', id);
          const base: EditState = {
            content: entry.content, occurredAt: entry.occurredAt, mood: entry.mood, weather: entry.weather,
            tags: entry.tags, images: entry.images, locationName: entry.locationName ?? '',
            latitude: entry.latitude, longitude: entry.longitude, locationCoordinateChanged: false,
            locationAddress: await getSavedAddress(db, entry.locationName ?? ''),
          };
          if (!active) return;
          let next = base;
          if (pending || (text !== null && text !== entry.content)) {
            const answer = await showAppDialog({
              title: '继续上次的编辑？', message: pending ? '还有未保存的修改，恢复后可继续编辑。' : text?.slice(0, 120) || '上次编辑清空了正文。',
              actions: [{ label: '放弃修改', value: 'discard', tone: 'danger' }, { label: '恢复修改', value: 'restore', tone: 'primary' }],
            });
            if (!active) return;
            if (!answer) { leaveComposer(); return; }
            if (answer === 'restore') next = pending ?? { ...base, content: text ?? entry.content };
            else await writeEditState(db, id, null);
          }
          if (!active) return;
          setOriginal(base);
          setContent(next.content); setOccurredAt(next.occurredAt); setTimeValue(toLocalDateTimeInput(next.occurredAt));
          setImages(next.images); setTags(next.tags); setMood(next.mood); setWeather(next.weather);
          setLocationName(next.locationName); setLatitude(next.latitude); setLongitude(next.longitude);
          setLocationCoordinateChanged(next.locationCoordinateChanged); setLocationAddress(next.locationAddress);
        } else if (active) {
          await showAppDialog({ title: '记录不存在', message: '这条记录可能已经被删除。' });
          leaveComposer(); return;
        }
      } else if (requestedDraftId) {
        const draft = await getDraft(db, requestedDraftId);
        if (draft && active) {
          setContent(draft.content); setOccurredAt(draft.occurredAt); setTimeValue(toLocalDateTimeInput(draft.occurredAt)); setTags(draft.tags); setMood(draft.mood); setWeather(draft.weather);
          setLocationName(draft.locationName ?? ''); setLatitude(draft.latitude); setLongitude(draft.longitude);
          setImages(draft.images.map((image) => ({ ...image, id: 'draft-image', draftOwned: true })));
        } else if (active) {
          await showAppDialog({ title: '草稿不存在', message: '这份草稿可能已经被删除。' });
          leaveComposer(); return;
        }
      } else {
        if (date && active) {
          const selectedOccurredAt = occurrenceTimeForDate(date);
          setOccurredAt(selectedOccurredAt); setTimeValue(toLocalDateTimeInput(selectedOccurredAt));
        }
      }
      if (active) { setLoaded(true); setTimeout(() => inputRef.current?.focus(), 200); }
    })().catch(async (error) => {
      if (!active) return;
      void recordAppError('compose.load', error);
      await showAppDialog({ title: '暂时无法读取编辑内容', message: '已保留本机数据，请重新打开后再试。' });
      if (active) leaveComposer();
    });
    return () => { active = false; };
  }, [date, db, id, requestedDraftId, setLatitude, setLongitude, setLocationAddress, setLocationCoordinateChanged, setLocationName]);

  async function applyTime() {
    const parsed = parseLocalDateTime(timeValue);
    if (!parsed) { await showAppDialog({ title: '时间格式不正确', message: '请使用 YYYY-MM-DD HH:mm，例如 2026-07-19 14:36。' }); return; }
    setOccurredAt(parsed); setEditingTime(false);
  }

  async function addImages(assets: ImagePicker.ImagePickerAsset[]) {
    try {
      const persisted = await Promise.all(assets.slice(0, 9 - images.length).map(async (asset) => {
        const mediaType = getPickerMediaType(asset);
        const uri = await persistJournalImage(asset.uri, asset.fileName);
        await saveMediaMetadata(db, uri, pickedMediaMetadata(asset));
        const thumbnailUri = mediaType === 'video' ? await createPersistentVideoThumbnail(uri) : await createPersistentImageThumbnail(uri);
        return { id: 'draft-image', uri, width: asset.width, height: asset.height, draftOwned: true,
          mediaType, pairedVideoUri: null, duration: asset.duration ?? null, thumbnailUri };
      }));
      setImages((current) => [...current, ...persisted.slice(0, 9 - current.length)]);
    } catch { await showAppDialog({ title: '图片添加失败', message: '图片没有保存，请稍后重试。' }); }
  }

  function reorderImage(from: number, to: number) {
    if (to < 0 || to >= images.length) return;
    setImages((current) => {
      const next = [...current];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
  }

  async function chooseFromLibrary() {
    try {
      const remaining = 9 - images.length;
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images', 'videos'], allowsMultipleSelection: true, selectionLimit: remaining, ...journalPickerOptions(preferences.imageSaveQuality),
      });
      if (result.canceled) return;
      const qualityPrepared = await prepareImagesForStorage(result.assets, preferences.imageSaveQuality, (message) => setToast(message ?? ''));
      const prepared = await preparePickedMedia(qualityPrepared, (message) => setToast(message ?? ''));
      if (!prepared) return;
      showToast(pickedMediaSizeLabel(prepared, preferences.imageSaveQuality));
      await addImages(prepared);
    } catch {
      setToast('');
      await showAppDialog({ title: '无法添加媒体', message: '图片或视频处理失败，可能是文件格式暂不支持或文件已损坏。请换一个文件后重试。' });
    }
  }

  async function openCamera() {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) { await showAppDialog({ title: '无法使用相机', message: '请在系统设置中允许拾时使用相机。' }); return; }
    try {
      const result = await ImagePicker.launchCameraAsync({ mediaTypes: ['images', 'videos'], videoMaxDuration: 60, ...journalPickerOptions(preferences.imageSaveQuality) });
      if (result.canceled) return;
      const qualityPrepared = await prepareImagesForStorage(result.assets, preferences.imageSaveQuality, (message) => setToast(message ?? ''));
      const prepared = await preparePickedMedia(qualityPrepared, (message) => setToast(message ?? ''));
      if (!prepared) return;
      showToast(pickedMediaSizeLabel(prepared, preferences.imageSaveQuality));
      await addImages(prepared);
    } catch {
      setToast('');
      await showAppDialog({ title: '无法添加媒体', message: '拍摄的媒体处理失败，请重新拍摄后再试。' });
    }
  }

  async function openImageMenu() {
    if (images.length >= 9) { await showAppDialog({ title: '最多添加 9 张图片' }); return; }
    setImageMenuVisible(true);
  }

  function addTag(value = tagValue) {
    const cleaned = value.trim().replace(/^#+/, '').replace(/[#,，\s]+/g, '');
    if (cleaned.length > 12) {
      setTagValue(cleaned);
      showToast('标签最多 12 个字符');
      return;
    }
    const tag = normalizeTag(value);
    if (!tag) { setTagValue(''); return; }
    if (tags.some((item) => item.toLocaleLowerCase() === tag.toLocaleLowerCase())) {
      setTagValue('');
      showToast(`标签已存在：#${tag}`);
      return;
    }
    if (tags.length >= 5) { showToast('每条记录最多添加 5 个标签'); return; }
    setTags((current) => [...current, tag]); setTagValue('');
  }

  function changeTagValue(value: string) {
    if (/[,，\s]$/.test(value)) addTag(value);
    else setTagValue(value);
  }

  async function discardChanges() {
    if (leaving.current) return;
    leaving.current = true;
    setExitConfirmationVisible(false);
    try {
      await recovery.pause();
      if (id) await writeEditState(db, id, null);
    } catch (error) {
      recovery.resume();
      leaving.current = false;
      void recordAppError('draft.discard-text', error);
      await showAppDialog({ title: '暂时无法清除临时文字', message: '仍保留当前编辑，请稍后再试。' });
      return;
    }
    images.filter((image) => image.draftOwned).forEach((image) => {
      deleteJournalImage(image.uri);
      if (image.pairedVideoUri) deleteJournalImage(image.pairedVideoUri);
    });
    leaveComposer();
  }

  async function save() {
    if ((!content.trim() && !images.length) || saving || leaving.current) return;
    leaving.current = true;
    setSaving(true);
    stopLocating();
    const newlyPersisted: string[] = [];
    let entryCommitted = false;
    try {
      let privateLatitude = latitude;
      let privateLongitude = longitude;
      let savedName = locationName;
      let savedAddress = locationAddress;
      if ((!id || locationCoordinateChanged) && latitude != null && longitude != null) {
        let choice: CoordinatePrivacyChoice = 'precise';
        if (preferences.locationPrivacyMode === 'ask') {
          const answer = await showAppDialog({
            title: '怎样保存这个地点？',
            message: '地点名称会保留，你可以选择坐标精度。',
            actions: [
              { label: '只存名称', value: 'nameOnly' },
              { label: '约 1 公里', value: 'approximate' },
              { label: '精确坐标', value: 'precise', tone: 'primary' },
              { label: '取消', value: 'cancel' },
            ],
          });
          if (answer !== 'nameOnly' && answer !== 'approximate' && answer !== 'precise') {
            leaving.current = false;
            setSaving(false);
            return;
          }
          choice = answer;
        }
        ({ latitude: privateLatitude, longitude: privateLongitude } = applyLocationPrivacy(
          latitude, longitude, preferences.locationPrivacyMode, choice,
        ));
        const precision = preferences.locationPrivacyMode === 'ask' ? choice : preferences.locationPrivacyMode;
        savedName = privateLocationLabel(locationName, latitude, longitude, precision);
        if (precision !== 'precise') savedAddress = savedName;
      }
      // Keep recovery active while the privacy dialog is open or dismissed.
      const draftId = await recovery.pause();
      const savedImages = await Promise.all(images.map(async (image) => {
        if (image.id) return image;
        const uri = await persistJournalImage(image.uri, image.fileName);
        newlyPersisted.push(uri);
        return { ...image, uri };
      }));
      let entryId = id;
      let removedUris: string[] = [];
      const willLightNewPlace = !id && privateLatitude != null && privateLongitude != null
        ? await isNewFootprintLocation(db, savedName, privateLatitude, privateLongitude)
        : false;
      if (id) {
        removedUris = await updateEntryWithDetails(
          db, id, { content, occurredAt, mood, weather, locationName: savedName, latitude: privateLatitude, longitude: privateLongitude }, savedImages, tags,
        );
      } else {
        entryId = await createEntryWithDetails(db, { content, occurredAt, mood, weather, locationName: savedName, latitude: privateLatitude, longitude: privateLongitude }, savedImages, tags, draftId);
      }
      if (!entryId) throw new Error('Missing entry id');
      entryCommitted = true;
      if (savedName.trim() && privateLatitude != null && privateLongitude != null) {
        if (savedAddress.trim() && (!id || locationCoordinateChanged || original?.locationName !== savedName)) {
          try {
            await saveLocationDetail(db, savedName, {
              address: savedAddress, latitude: privateLatitude, longitude: privateLongitude,
            });
          } catch (error) { void recordAppError('compose.save-location-detail', error); }
        }
      }
      removedUris.forEach(deleteJournalImage);
      if (id) leaveComposer();
      else router.replace({ pathname: '/entry/[id]', params: { id: entryId, saved: '1', ...(willLightNewPlace ? { lit: savedName.trim() } : {}) } });
    } catch (error) {
      void recordAppError('compose.save-entry', error);
      if (!entryCommitted) {
        leaving.current = false;
        recovery.resume();
        newlyPersisted.forEach(deleteJournalImage);
        await showAppDialog({ title: '保存失败', message: '这次内容还没有完整保存，请稍后重试。' });
      } else {
        await showAppDialog({ title: '记录已保存', message: '记录已经写入数据库，但保存后的页面没有正常打开。请返回时间轴查看。' });
        leaveComposer();
      }
      setSaving(false);
    }
  }

  async function retryDraft() {
    try { await recovery.flush(); }
    catch { showToast('保存失败，点击重试'); }
  }

  async function cancel() {
    if (saving || leaving.current) return;
    if (isEditing && hasChanges) { setExitConfirmationVisible(true); return; }
    leaving.current = true;
    try {
      await recovery.flush();
      leaveComposer();
    } catch {
      leaving.current = false;
      await showAppDialog({ title: '草稿保存失败', message: '已保留当前编辑，请重试。' });
    }
  }

  const handleHardwareBack = useEffectEvent(() => {
    if (exitConfirmationVisible) setExitConfirmationVisible(false);
    else void cancel();
  });

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      handleHardwareBack();
      return true;
    });
    return () => subscription.remove();
  }, []);

  const canSave = loaded && Boolean(content.trim() || images.length);

  return <SafeAreaView style={[styles.safe, { backgroundColor: readingTheme.background }]} edges={['top', 'bottom']}>
    <KeyboardAvoidingView style={styles.keyboard} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      <PageHeader title={isEditing ? '编辑' : quickMode ? (date ? '快速记录 · ' + date : '快速记录') : '记录此刻'}
        cancelLabel="取消编辑" onBack={() => void cancel()}
        action={{ label: saving ? '保存中' : '保存', primary: true, disabled: !canSave || saving, onPress: () => void save() }} />
      {toast ? <View pointerEvents="none" style={styles.toast}><Text style={styles.toastText}>{toast}</Text></View> : null}

      <View style={[styles.fixedTools, quickMode && styles.quickHidden, { borderBottomColor: readingTheme.border }]}>
        <View style={styles.editorTools}>{editingTime ? <View style={styles.timeEditor}>
          <TextInput autoFocus value={timeValue} onChangeText={setTimeValue} placeholder="YYYY-MM-DD HH:mm" placeholderTextColor={readingTheme.secondary} style={[styles.timeInput, { backgroundColor: readingTheme.surface, color: readingTheme.text }]} />
          <Pressable onPress={applyTime}><Text style={[styles.apply, { color: readingTheme.accent }]}>确定</Text></Pressable>
        </View> : <View style={styles.composeQuickTools}><Pressable onPress={() => setEditingTime(true)} style={[styles.timeChip, { backgroundColor: readingTheme.surface }]}><Text style={[styles.timeChipText, { color: readingTheme.accent }]}>发生于　{formatShortDateTime(occurredAt)}　›</Text></Pressable>{!isEditing ? <Pressable accessibilityLabel="选择日记模板" onPress={() => setTemplatePickerVisible(true)} style={[styles.templateButton, { backgroundColor: readingTheme.surface }]}><Text style={[styles.templateButtonText, { color: readingTheme.accent }]}>模板</Text></Pressable> : null}</View>}
          <View style={styles.historyActions}>
            <Pressable accessibilityLabel="撤销正文修改" disabled={!canUndo} hitSlop={8} onPress={undoContent} style={[styles.historyButton, { backgroundColor: readingTheme.surface }, !canUndo && styles.historyButtonDisabled]}><SymbolView name={{ ios: 'arrow.uturn.backward', android: 'undo', web: 'undo' }} size={16} tintColor={colors.primary} /></Pressable>
            <Pressable accessibilityLabel="恢复正文修改" disabled={!canRedo} hitSlop={8} onPress={redoContent} style={[styles.historyButton, { backgroundColor: readingTheme.surface }, !canRedo && styles.historyButtonDisabled]}><SymbolView name={{ ios: 'arrow.uturn.forward', android: 'redo', web: 'redo' }} size={16} tintColor={colors.primary} /></Pressable>
          </View>
        </View>
      </View>
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
        <TextInput ref={inputRef} editable={loaded && !saving} multiline maxLength={10000} value={content} onChangeText={changeContent} placeholder="写下现在发生的事……" placeholderTextColor={readingTheme.secondary} textAlignVertical="top" style={[styles.editor, { color: readingBodyStyle.color, fontFamily: readingFontFamily, fontSize: 16 * fontScale, lineHeight: 26 * fontScale * readingBodyStyle.lineHeightMultiplier, letterSpacing: readingBodyStyle.letterSpacing }]} />
        {quickMode ? <Pressable onPress={() => setQuickMode(false)} style={[styles.expandQuick, { backgroundColor: readingTheme.surface }]}><Text style={[styles.expandQuickText, { color: readingTheme.accent }]}>添加图片、地点或其他信息</Text></Pressable> : null}
        <View style={[styles.imageRow, quickMode && styles.quickHidden]}>
          {images.map((image, index) => <View key={image.uri} style={styles.imageItem}>
            <DraggableMediaItem accessibilityLabel={`第 ${index + 1} 个媒体，轻点预览，长按拖动排序`} columns={4} count={images.length} index={index} itemStride={72} onMove={reorderImage} onPress={() => setPreviewIndex(index)} verticalStride={72}>
              <MediaThumbnail media={{ uri: image.uri, mediaType: image.mediaType ?? 'image', pairedVideoUri: image.pairedVideoUri ?? null, duration: image.duration ?? null, thumbnailUri: image.thumbnailUri ?? null }} allowRuntimeVideoPoster style={styles.imagePreview} />
            </DraggableMediaItem>
            <Pressable accessibilityLabel="移除媒体" onPress={() => { setImages((current) => current.filter((_, itemIndex) => itemIndex !== index)); }} style={styles.removeImage}><Text style={styles.removeImageText}>×</Text></Pressable>
          </View>)}
          {images.length < 9 ? <Pressable accessibilityLabel="添加图片或视频" onPress={openImageMenu} style={[styles.addImage, { borderColor: readingTheme.border }]}><Text style={[styles.addImageIcon, { color: readingTheme.accent }]}>＋</Text></Pressable> : null}
        </View>
        <View style={[styles.metaPanel, quickMode && styles.quickHidden]}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.metaToolbarScroll} contentContainerStyle={styles.metaToolbar}>
            <Pressable accessibilityState={{ expanded: activeMeta === 'mood' }} onPress={() => setActiveMeta((value) => value === 'mood' ? null : 'mood')} style={[styles.metaButton, { backgroundColor: readingTheme.surface }, activeMeta === 'mood' && styles.metaButtonActive]}><Text style={[styles.metaButtonText, activeMeta === 'mood' && styles.metaButtonTextActive]}>{mood ? `${MOOD_ICONS[mood]} ${mood}` : '＋ 心情'}</Text></Pressable>
            <Pressable accessibilityState={{ expanded: activeMeta === 'weather' }} onPress={() => setActiveMeta((value) => value === 'weather' ? null : 'weather')} style={[styles.metaButton, { backgroundColor: readingTheme.surface }, activeMeta === 'weather' && styles.metaButtonActive]}><Text style={[styles.metaButtonText, activeMeta === 'weather' && styles.metaButtonTextActive]}>{weather ? `${WEATHER_ICONS[weather]} ${weather}` : '＋ 天气'}</Text></Pressable>
            <Pressable accessibilityState={{ expanded: activeMeta === 'location' }} onPress={() => setActiveMeta((value) => value === 'location' ? null : 'location')} style={[styles.metaButton, { backgroundColor: readingTheme.surface }, activeMeta === 'location' && styles.metaButtonActive]}><Text numberOfLines={1} style={[styles.metaButtonText, styles.locationMetaText, activeMeta === 'location' && styles.metaButtonTextActive]}>{locationName ? `⌖ ${locationName}` : '＋ 地点'}</Text></Pressable>
            <Pressable accessibilityState={{ expanded: activeMeta === 'tags' }} onPress={() => setActiveMeta((value) => value === 'tags' ? null : 'tags')} style={[styles.metaButton, { backgroundColor: readingTheme.surface }, activeMeta === 'tags' && styles.metaButtonActive]}><Text style={[styles.metaButtonText, activeMeta === 'tags' && styles.metaButtonTextActive]}>{tags.length ? `# ${tags.length} 个标签` : '＋ 标签'}</Text></Pressable>
          </ScrollView>
        {activeMeta === 'mood' ? <View style={[styles.metaEditor, { backgroundColor: readingTheme.background }]}><ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.metaChoiceScroll} contentContainerStyle={styles.moods}>
          {JOURNAL_MOODS.map((item) => <Pressable accessibilityLabel={`心情：${item}`} key={item} onPress={() => setMood((current) => current === item ? null : item)} style={[styles.moodChip, { backgroundColor: readingTheme.surface }, mood === item && styles.moodChipActive]}><Text style={[styles.moodText, { color: readingTheme.secondary }, mood === item && styles.moodTextActive]}>{MOOD_ICONS[item]} {item}</Text></Pressable>)}
        </ScrollView></View> : null}
        {activeMeta === 'weather' ? <View style={[styles.metaEditor, { backgroundColor: readingTheme.background }]}><ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.metaChoiceScroll} contentContainerStyle={styles.moods}>
          {JOURNAL_WEATHERS.map((item) => <Pressable accessibilityLabel={`天气：${item}`} key={item} onPress={() => setWeather((current) => current === item ? null : item)} style={[styles.moodChip, { backgroundColor: readingTheme.surface }, weather === item && styles.moodChipActive]}><Text style={[styles.moodText, { color: readingTheme.secondary }, weather === item && styles.moodTextActive]}>{WEATHER_ICONS[item]} {item}</Text></Pressable>)}
        </ScrollView></View> : null}
        {activeMeta === 'location' ? <View style={[styles.metaEditor, { backgroundColor: readingTheme.background }]}><Text style={[styles.metaEditorLabel, { color: readingTheme.secondary }]}>地点显示名称</Text><View style={styles.locationRow}><TextInput maxLength={100} value={locationName} onChangeText={(value) => { stopLocating(); setLocationName(value); }} placeholder="例如：学校、家、咖啡店" placeholderTextColor={readingTheme.secondary} style={[styles.locationInput, { backgroundColor: readingTheme.surface, color: readingTheme.text }]} /><Pressable accessibilityLabel="使用当前位置" disabled={locating} onPress={() => void fillCurrentLocation()} style={[styles.locationButton, { backgroundColor: readingTheme.surface }]}><Text style={[styles.locationButtonText, { color: readingTheme.accent }]}>{locating ? '获取坐标…' : '⌖ 自动定位'}</Text></Pressable></View><View style={styles.locationTools}><Pressable onPress={() => { stopLocating(); setLocationPickerVisible(true); }} style={[styles.locationTool, { backgroundColor: readingTheme.surface }]}><Text style={[styles.locationButtonText, { color: readingTheme.accent }]}>在地图上选择 / 搜索</Text></Pressable>{locationStatus ? <Text numberOfLines={2} style={[styles.locationCoordinate, { color: readingTheme.secondary }]}>{locationStatus}</Text> : latitude != null && longitude != null ? <Text numberOfLines={1} style={[styles.locationCoordinate, { color: readingTheme.secondary }]}>{latitude.toFixed(5)}, {longitude.toFixed(5)}{locationAccuracy != null ? ` · 约 ±${Math.round(locationAccuracy)} 米` : ''}</Text> : <Text style={[styles.locationCoordinate, { color: readingTheme.secondary }]}>还没有坐标，地点不会出现在足迹地图</Text>}</View>{locations.length ? <View style={styles.suggestionArea}><Text style={[styles.suggestionLabel, { color: readingTheme.secondary }]}>常用地点</Text><View style={styles.suggestionRow}>{locations.map((item) => <Pressable key={item} onPress={() => { stopLocating(); setLocationName(item); setLocationAddress(''); setLatitude(null); setLongitude(null); setLocationAccuracy(null); }} style={[styles.suggestionChip, { backgroundColor: readingTheme.surface }]}><Text numberOfLines={1} style={[styles.suggestionText, { color: readingTheme.accent }]}>⌖ {item}</Text></Pressable>)}</View></View> : null}</View> : null}
        {activeMeta === 'tags' ? <View style={[styles.metaEditor, styles.tagEditor, { backgroundColor: readingTheme.background }]}>
          {tags.length ? <View style={styles.selectedTagRow}>{tags.map((tag) => <Pressable accessibilityLabel={`移除标签 ${tag}`} key={tag} onPress={() => setTags((current) => current.filter((item) => item !== tag))} style={[styles.tagChip, { backgroundColor: readingTheme.surface }]}><Text style={[styles.tagChipText, { color: readingTheme.accent }]}>#{tag}　×</Text></Pressable>)}</View> : null}
          {tags.length < 5 ? <View style={[styles.tagInputRow, { backgroundColor: readingTheme.surface }]}><TextInput value={tagValue} onChangeText={changeTagValue} onBlur={() => addTag()} onSubmitEditing={() => addTag()} returnKeyType="done" blurOnSubmit placeholder="输入标签名称" placeholderTextColor={readingTheme.secondary} style={[styles.tagInput, { color: readingTheme.text }]} />{tagValue.trim() ? <Pressable accessibilityLabel="添加标签" hitSlop={6} onPress={() => addTag()} style={styles.tagAddButton}><Text style={styles.tagAddText}>添加</Text></Pressable> : null}</View> : null}
          {tags.length < 5 && suggestedTags.length ? <View style={styles.suggestionArea}><Text style={[styles.suggestionLabel, { color: readingTheme.secondary }]}>常用标签</Text><View style={styles.suggestionRow}>{suggestedTags.map((item) => <Pressable key={item} onPress={() => addTag(item)} style={[styles.suggestionChip, { backgroundColor: readingTheme.surface }]}><Text style={[styles.suggestionText, { color: readingTheme.accent }]}>#{item}</Text></Pressable>)}</View></View> : null}
        </View> : null}
        </View>
        <View style={styles.editorMeta}>{draftStatus === 'error' || (!isEditing && draftStatus !== 'idle')
          ? <Text onPress={draftStatus === 'error' ? () => void retryDraft() : undefined} style={[styles.draft, { color: draftStatus === 'error' ? colors.danger : readingTheme.secondary }]}>
            {draftStatus === 'saving' ? '正在保存草稿…' : draftStatus === 'saved' ? '草稿已保存' : '自动保存失败，点击重试'}
          </Text>
          : <View />}<Text style={[styles.counter, { color: readingTheme.secondary }]}>{content.length}/10000</Text></View>
      </ScrollView>
    </KeyboardAvoidingView>
    <AppDialog visible={imageMenuVisible} title="添加图片或视频" message="拍照会打开系统相机，可在相机中切换照片或视频模式。" onClose={() => setImageMenuVisible(false)} actions={[{ label: '相册', onPress: () => { setImageMenuVisible(false); void chooseFromLibrary(); } }, { label: '拍照', onPress: () => { setImageMenuVisible(false); void openCamera(); } }]} />
    <Modal visible={previewIndex !== null} transparent animationType="fade" onRequestClose={() => setPreviewIndex(null)}>
      <GestureHandlerRootView style={styles.previewOverlay}>
        {previewIndex !== null ? <PagerView initialPage={previewIndex} offscreenPageLimit={1} overdrag={false} style={styles.previewPager} onPageSelected={(event) => setPreviewIndex(event.nativeEvent.position)}>{images.map((image, index) => <View accessibilityLabel={`媒体 ${index + 1}，共 ${images.length} 个`} collapsable={false} key={image.uri} style={styles.previewPage}><MediaViewer media={{ ...image, mediaType: image.mediaType ?? 'image', pairedVideoUri: image.pairedVideoUri ?? null, duration: image.duration ?? null, thumbnailUri: image.thumbnailUri ?? null }} /></View>)}</PagerView> : null}
        {previewIndex !== null && images.length > 1 ? <Text style={[styles.previewCount, { bottom: Math.max(insets.bottom + spacing.md, spacing.xl) }]}>{previewIndex + 1} / {images.length}</Text> : null}
        <Pressable accessibilityLabel="关闭媒体预览" hitSlop={12} onPress={() => setPreviewIndex(null)} style={[styles.previewCloseButton, { top: Math.max(insets.top, spacing.md) }]}><Text style={styles.previewClose}>×</Text></Pressable>
      </GestureHandlerRootView>
    </Modal>
    <AppDialog visible={exitConfirmationVisible} title="退出编辑？" message="尚未保存的修改会丢失。" onClose={() => setExitConfirmationVisible(false)} actions={[{ label: '继续编辑', onPress: () => setExitConfirmationVisible(false) }, { label: '退出', tone: 'danger', onPress: () => void discardChanges() }]} />
    <AppDialog visible={Boolean(locationDialog)} title={locationDialog?.title ?? ''} message={locationDialog?.message} onClose={() => setLocationDialog(null)} actions={locationDialog?.settings ? [{ label: '稍后处理', onPress: () => setLocationDialog(null) }, { label: '打开设置', tone: 'primary', onPress: () => { setLocationDialog(null); void Linking.openSettings(); } }] : [{ label: '知道了', tone: 'primary', onPress: () => setLocationDialog(null) }]} />
    {locationPickerVisible ? <LocationPickerModal visible name={locationName} latitude={latitude} longitude={longitude} accuracy={locationAccuracy} onClose={() => setLocationPickerVisible(false)} onApply={(value) => { setLocationName(value.name); setLocationAddress(value.address); setLatitude(value.latitude); setLongitude(value.longitude); setLocationAccuracy(null); setLocationCoordinateChanged(true); setLocationPickerVisible(false); }} /> : null}
    {templatePickerVisible && <Modal visible transparent animationType="fade" onRequestClose={() => setTemplatePickerVisible(false)}>
      <Pressable accessibilityRole="button" accessibilityLabel="关闭写作模板选择" onPress={() => setTemplatePickerVisible(false)} style={styles.templateOverlay}>
        <Pressable accessibilityRole="none" onPress={(event) => event.stopPropagation()} style={[styles.templateModal, { backgroundColor: readingTheme.background }]}>
          <Text style={[styles.templateTitle, { color: readingTheme.text }]}>选择一个写作模板</Text>
          <Text style={[styles.templateHint, { color: readingTheme.secondary }]}>{content.trim() ? '模板会追加在已有正文后，不会覆盖现在的内容。' : '选好后仍可以自由修改所有文字。'}</Text>
          <ScrollView style={styles.templateList} showsVerticalScrollIndicator={false}>
            {journalTemplates.map((template) => <Pressable key={template.id} onPress={() => applyTemplate(template)} style={({ pressed }) => [styles.templateItem, { backgroundColor: readingTheme.surface }, pressed && styles.pressed]}>
              <View style={[styles.templateLeaf, { backgroundColor: readingTheme.accentSoft }]}><Text style={[styles.templateLeafText, { color: readingTheme.accent }]}>⌁</Text></View>
              <View style={styles.templateCopy}><Text style={[styles.templateItemTitle, { color: readingTheme.text }]}>{template.title}</Text><Text style={[styles.templateDescription, { color: readingTheme.secondary }]}>{template.description}</Text></View>
              <Text style={[styles.templateArrow, { color: readingTheme.accent }]}>›</Text>
            </Pressable>)}
          </ScrollView>
          <Pressable onPress={() => setTemplatePickerVisible(false)} style={styles.templateCancel}><Text style={[styles.templateCancelText, { color: readingTheme.secondary }]}>取消</Text></Pressable>
        </Pressable>
      </Pressable>
    </Modal>}
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background }, keyboard: { flex: 1 },
  toast: { position: 'absolute', top: 94, left: spacing.xl, right: spacing.xl, zIndex: 20, alignItems: 'center' }, toastText: { overflow: 'hidden', paddingHorizontal: spacing.lg, paddingVertical: spacing.sm, borderRadius: radii.pill, backgroundColor: '#31483EED', color: '#FFFFFF', fontSize: 11 },
  fixedTools: { minHeight: 42, justifyContent: 'center', paddingHorizontal: spacing.xl, paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth },
  body: { flexGrow: 1, paddingHorizontal: spacing.xl, paddingTop: spacing.sm },
  editorTools: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md },
  composeQuickTools: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  timeChip: { minHeight: 28, justifyContent: 'center', paddingHorizontal: spacing.sm, borderRadius: radii.sm, backgroundColor: colors.primarySoft }, timeChipText: { color: colors.primary, fontSize: 10 },
  templateButton: { minWidth: 42, minHeight: 28, alignItems: 'center', justifyContent: 'center', borderRadius: radii.sm },
  templateButtonText: { color: colors.primary, fontSize: 11, fontWeight: '700' },
  timeEditor: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.md }, timeInput: { flex: 1, height: 42, paddingHorizontal: spacing.md, borderRadius: radii.md, backgroundColor: colors.surfaceMuted, color: colors.text }, apply: { color: colors.primary, fontWeight: '700' },
  historyActions: { flexDirection: 'row', alignItems: 'center', gap: 10 }, historyButton: { width: 28, height: 28, alignItems: 'center', justifyContent: 'center', borderRadius: radii.pill }, historyButtonDisabled: { opacity: 0.28 },
  metaPanel: { marginTop: spacing.sm },
  metaToolbarScroll: { flexGrow: 0 }, metaToolbar: { alignItems: 'center', gap: spacing.xs }, metaButton: { minHeight: 28, maxWidth: 170, justifyContent: 'center', paddingHorizontal: spacing.sm, borderRadius: radii.pill, backgroundColor: colors.surfaceMuted }, metaButtonActive: { backgroundColor: colors.primarySoft }, metaButtonText: { color: colors.textSecondary, fontSize: 10, fontWeight: '600' }, metaButtonTextActive: { color: colors.primary }, locationMetaText: { maxWidth: 145 }, metaEditor: { marginTop: 4, paddingHorizontal: spacing.xs, paddingVertical: 4, borderRadius: radii.md, backgroundColor: colors.surface }, metaEditorLabel: { marginBottom: 6, fontSize: 11 }, metaChoiceScroll: { flexGrow: 0 }, moods: { alignItems: 'center', gap: spacing.xs },
  moodChip: { minHeight: 28, justifyContent: 'center', paddingHorizontal: spacing.sm, borderRadius: radii.pill, backgroundColor: colors.surfaceMuted }, moodChipActive: { backgroundColor: colors.primary }, moodText: { color: colors.textSecondary, fontSize: 10 }, moodTextActive: { color: '#FFFFFF' },
  locationRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm }, locationInput: { flex: 1, height: 40, paddingHorizontal: spacing.md, borderRadius: radii.md, backgroundColor: colors.surfaceMuted, color: colors.text, fontSize: 12 }, locationButton: { minHeight: 40, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.sm, borderRadius: radii.md, backgroundColor: colors.primarySoft }, locationButtonText: { color: colors.primary, fontSize: 10, fontWeight: '600' },
  locationTools: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginTop: spacing.sm }, locationTool: { minHeight: 34, justifyContent: 'center', paddingHorizontal: spacing.sm, borderRadius: radii.pill }, locationCoordinate: { flex: 1, minWidth: 0, fontSize: 11, lineHeight: 16 },
  tagEditor: { gap: spacing.xs }, selectedTagRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  tagChip: { minHeight: 28, justifyContent: 'center', paddingHorizontal: spacing.sm, borderRadius: radii.pill, backgroundColor: colors.primarySoft }, tagChipText: { color: colors.primary, fontSize: 10 },
  tagInputRow: { width: '100%', height: 42, flexDirection: 'row', alignItems: 'center', borderRadius: radii.md },
  tagInput: { flex: 1, height: 44, paddingHorizontal: spacing.md, paddingVertical: 0, color: colors.text, fontSize: 12 },
  tagAddButton: { minHeight: 30, alignItems: 'center', justifyContent: 'center', marginRight: 4, paddingHorizontal: spacing.sm, borderRadius: radii.pill, backgroundColor: colors.primary }, tagAddText: { color: '#FFFFFF', fontSize: 10, fontWeight: '700' },
  suggestionArea: { marginTop: spacing.sm }, suggestionLabel: { marginBottom: 5, fontSize: 11 }, suggestionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs }, suggestionChip: { minHeight: 30, justifyContent: 'center', paddingHorizontal: spacing.sm, borderRadius: radii.pill }, suggestionText: { color: colors.primary, fontSize: 11 },
  imageRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.md },
  imageItem: { position: 'relative' }, imagePreview: { width: 64, height: 64, borderRadius: radii.sm, backgroundColor: 'transparent' },
  previewOverlay: { flex: 1, backgroundColor: '#101411' }, previewPager: { flex: 1 }, previewPage: { flex: 1 }, previewCount: { position: 'absolute', alignSelf: 'center', overflow: 'hidden', paddingHorizontal: 10, paddingVertical: 5, borderRadius: radii.pill, backgroundColor: '#00000066', color: '#FFFFFF', fontSize: 11, fontWeight: '700' }, previewCloseButton: { position: 'absolute', right: 16, width: 40, height: 40, alignItems: 'center', justifyContent: 'center', borderRadius: 20, backgroundColor: '#00000066' }, previewClose: { color: '#FFFFFF', fontSize: 28, lineHeight: 32, fontWeight: '300' },
  removeImage: { position: 'absolute', top: -8, right: -8, width: 28, height: 28, alignItems: 'center', justifyContent: 'center', borderRadius: 14, backgroundColor: colors.overlay }, removeImageText: { color: '#FFFFFF', fontSize: 18, lineHeight: 21 },
  addImage: { width: 64, height: 64, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderStyle: 'dashed', borderColor: colors.border, borderRadius: radii.sm }, addImageIcon: { color: colors.primary, fontSize: 24, lineHeight: 28 },
  editor: { minHeight: 150, paddingTop: spacing.lg, color: colors.text, fontFamily: fonts.serif, fontSize: 16, lineHeight: 25, includeFontPadding: false }, editorMeta: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: spacing.md }, draft: { color: colors.textFaint, fontSize: 11 }, counter: { color: colors.textFaint, fontSize: 11 },
  quickHidden: { display: 'none' }, expandQuick: { alignSelf: 'flex-start', minHeight: 30, justifyContent: 'center', marginTop: spacing.sm, paddingHorizontal: spacing.sm, borderRadius: radii.pill }, expandQuickText: { color: colors.primary, fontSize: 10, fontWeight: '700' },
  templateOverlay: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xl, backgroundColor: colors.overlay },
  templateModal: { width: '100%', maxWidth: 360, maxHeight: 560, paddingHorizontal: spacing.xl, paddingTop: spacing.xxl, paddingBottom: spacing.sm, borderRadius: radii.lg },
  templateTitle: { fontFamily: fonts.serif, fontSize: 19, fontWeight: '600', textAlign: 'center' },
  templateHint: { marginTop: spacing.sm, fontSize: 12, lineHeight: 18, textAlign: 'center' },
  templateList: { maxHeight: 360, marginTop: spacing.lg },
  templateItem: { minHeight: 66, flexDirection: 'row', alignItems: 'center', gap: spacing.md, marginBottom: spacing.sm, paddingHorizontal: spacing.md, borderRadius: radii.md },
  templateLeaf: { width: 32, height: 32, alignItems: 'center', justifyContent: 'center', borderRadius: 16, backgroundColor: colors.primarySoft },
  templateLeafText: { color: colors.primary, fontSize: 19 },
  templateCopy: { flex: 1, paddingVertical: spacing.sm },
  templateItemTitle: { fontSize: 14, fontWeight: '700' },
  templateDescription: { marginTop: 2, fontSize: 11, lineHeight: 17 },
  templateArrow: { color: colors.primary, fontSize: 22 },
  templateCancel: { minHeight: 44, alignItems: 'center', justifyContent: 'center', marginTop: spacing.xs },
  templateCancelText: { fontSize: 13, fontWeight: '600' },
  pressed: { opacity: 0.62 },
});
