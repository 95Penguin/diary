import DateTimePicker, { type DateTimePickerEvent } from '@react-native-community/datetimepicker';
import { router, type Href } from 'expo-router';
import { usePreventRemove } from 'expo-router/react-navigation';
import { useSQLiteContext } from 'expo-sqlite';
import { useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { showAppDialog } from '@/components/app-dialog-host';
import { LoadError, PageLoading } from '@/components/empty-state';
import { MediaThumbnail } from '@/components/media-view';
import { PageHeader } from '@/components/ui/page-header';
import { sealTimeCapsule } from '@/database/seal-time-capsule';
import { hasCapsuleContent } from '@/database/time-capsule-draft';
import { setTimeCapsuleNotification } from '@/database/time-capsule-repository';
import { useTimeCapsuleDraft } from '@/hooks/use-time-capsule-draft';
import { useAppPreferences } from '@/preferences/app-preferences';
import { colors, radii, spacing } from '@/theme/tokens';
import { recordAppError } from '@/utils/app-error-log';
import { pickCapsuleMedia } from '@/utils/capsule-media';
import { capsuleOpenValue, formatFullDate, parseLocalDateTime, toLocalDateTimeInput } from '@/utils/date';
import { inspectMediaFile } from '@/utils/media-metadata';
import { scheduleTimeCapsuleNotification } from '@/utils/time-capsule-notifications';

const offsets = [[1, '一个月后'], [6, '半年后'], [12, '一年后']] as const;

export default function TimeCapsuleComposeScreen() {
  const db = useSQLiteContext();
  const { preferences, readingTheme: theme, readingFontFamily, readingBodyStyle, fontScale } = useAppPreferences();
  const { draft, saved, error, pendingChanges, change, finish, resume, retry } = useTimeCapsuleDraft();
  const [busy, setBusy] = useState<'media' | 'exit' | 'seal' | null>(null);
  const [exit, setExit] = useState<{ id?: string } | null>(null);
  const action = useRef(false);
  const [pickerMode, setPickerMode] = useState<'date' | 'time' | 'datetime' | null>(null);
  const [pickedDate, setPickedDate] = useState<Date | null>(null);
  const dirty = !!draft && hasCapsuleContent(draft);

  // System back and modal swipes go through the same decision as the cancel button.
  usePreventRemove(!exit && (dirty || pendingChanges || !!busy), () => { void cancelCompose(); });
  useEffect(() => {
    if (!exit) return;
    if (exit.id) router.replace({ pathname: '/time-capsule/[id]', params: { id: exit.id } });
    else if (router.canGoBack()) router.back();
    else router.replace('/time-capsules' as Href);
  }, [exit]);

  async function cancelCompose() {
    if (action.current) return;
    action.current = true;
    setBusy('exit');
    const decision = error === 'conflict' ? await showAppDialog({
      title: '本机草稿已变更',
      message: '这份草稿已在别处修改或封存。请先复制想保留的文字。放弃本页修改不会影响已保存的内容。',
      actions: [{ label: '留在此页', value: 'stay' }, { label: '放弃本页修改', value: 'discard', tone: 'danger' }],
    }) : dirty ? await showAppDialog({
      title: '离开前保留草稿？',
      message: '草稿只保存在这台设备上。下次进入时间胶囊，点「继续写」就能接着编辑。',
      actions: [
        { label: '保留并退出', value: 'keep', tone: 'primary' },
        { label: '继续编辑', value: 'stay' },
        { label: '放弃草稿', value: 'discard', tone: 'danger' },
      ],
    }) : 'keep';
    if (decision === 'keep' || decision === 'discard') {
      if (await finish(decision === 'discard')) {
        setExit({});
        return;
      }
      await showAppDialog({ title: '草稿未能更新', message: '当前内容仍在编辑页，请稍后重试。' });
    }
    action.current = false;
    setBusy(null);
  }

  async function pickMedia() {
    if (action.current || !draft || draft.images.length >= 5) return;
    action.current = true;
    setBusy('media');
    try {
      const picked = await pickCapsuleMedia(5 - draft.images.length, preferences.imageSaveQuality);
      if (picked) {
        change({ images: [...draft.images, ...picked.images] });
        await showAppDialog({ title: '媒体已准备好', message: picked.message });
      }
    } catch {
      await showAppDialog({ title: '无法添加媒体', message: '请检查相册权限和剩余存储空间后重试。' });
    } finally {
      action.current = false;
      setBusy(null);
    }
  }

  function changeDate(event: DateTimePickerEvent, selected?: Date) {
    if (event.type === 'dismissed' || !selected) {
      setPickedDate(null);
      setPickerMode(null);
      return;
    }
    if (Platform.OS === 'android' && pickerMode === 'date') {
      setPickedDate(selected);
      setPickerMode('time');
      return;
    }
    const value = new Date(pickedDate ?? selected);
    value.setHours(selected.getHours(), selected.getMinutes(), 0, 0);
    change({ openValue: toLocalDateTimeInput(value.toISOString()) });
    setPickedDate(null);
    setPickerMode(null);
  }

  async function arrangeReminder(capsule: { id: string; openAt: string }) {
    let message = '请在系统设置中允许时间胶囊通知，再到胶囊详情中开启提醒。';
    try {
      if (await scheduleTimeCapsuleNotification(capsule)) return;
    } catch (cause) {
      void recordAppError('time-capsule.notification', cause);
      message = '到期提醒暂时无法设置。可以稍后在这枚胶囊的详情页重试。';
    }
    await setTimeCapsuleNotification(db, capsule.id, false).catch(cause => recordAppError('time-capsule.reminder-state', cause));
    if (Date.parse(capsule.openAt) > Date.now()) {
      await showAppDialog({ title: '胶囊已封存，提醒未开启', message });
    }
  }

  async function save() {
    if (action.current || !draft) return;
    action.current = true;
    setBusy('seal');
    let sealed: Awaited<ReturnType<typeof sealTimeCapsule>> | undefined;
    try {
      const openAt = parseLocalDateTime(draft.openValue);
      if (!openAt || Date.parse(openAt) <= Date.now()) {
        await showAppDialog({ title: '请重新选择开启时间', message: '开启时间需要晚于现在。' });
        return;
      }
      const decision = await showAppDialog({
        title: '确定封存这枚胶囊？',
        message: formatFullDate(openAt) + '开启' + (draft.images.length ? ' · ' + draft.images.length + ' 个媒体' : '') +
          '\n封存后，正文、媒体和开启时间都不能修改。',
        actions: [{ label: '再检查一下', value: 'cancel' }, { label: '确定封存', value: 'save', tone: 'primary' }],
      });
      if (decision !== 'save') return;
      for (const image of draft.images) {
        const file = await inspectMediaFile(image.uri);
        if (!file.exists || (Platform.OS !== 'web' && file.bytes === 0)) {
          await showAppDialog({ title: '草稿中的媒体已丢失', message: '请移除或重新选择缺失的媒体，再封存胶囊。' });
          return;
        }
      }
      if (!await finish()) {
        await showAppDialog({ title: '没有封存', message: '草稿暂时无法保存，请稍后再试。' });
        return;
      }
      sealed = await sealTimeCapsule(db, draft);
      if (draft.reminderEnabled) await arrangeReminder(sealed);
    } catch (cause) {
      if (!sealed) {
        resume(cause);
        const expired = cause instanceof Error && cause.message === 'capsule-open-time-must-be-future';
        await showAppDialog({ title: '没有封存', message: expired ? '约定时间已到，请重新选择开启时间。' : '当前内容已保留，请稍后重试。' });
      } else {
        void recordAppError('time-capsule.after-seal', cause);
      }
    } finally {
      if (sealed) setExit({ id: sealed.id });
      else {
        action.current = false;
        setBusy(null);
      }
    }
  }

  if (!draft || exit) return <SafeAreaView style={[styles.safe, { backgroundColor: theme.background }]}>
    <PageHeader title="写给未来" onBack={() => { if (!exit) void cancelCompose(); }} />
    {error === 'read' ? <LoadError title="无法读取本机草稿" onRetry={retry} /> : <PageLoading />}
  </SafeAreaView>;

  const { title, content, images, openValue, reminderEnabled } = draft;
  const pickerMinimum = new Date(Date.now() + 60_000);
  const pickerValue = pickedDate ?? new Date(Math.max(Date.parse(parseLocalDateTime(openValue) ?? '') || 0, pickerMinimum.getTime()));
  const disabled = !!busy;
  const label = [styles.label, { color: theme.secondary }];
  const field = { backgroundColor: theme.surface, color: theme.text };
  return <SafeAreaView style={[styles.safe, { backgroundColor: theme.background }]}>
    <KeyboardAvoidingView style={styles.safe} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      <PageHeader title="写给未来" cancelLabel="取消编写时间胶囊" onBack={() => void cancelCompose()}
        action={{ label: busy === 'seal' ? '保存中' : '封存', primary: true,
          disabled: disabled || error === 'conflict' || !title.trim() || !content.trim(), onPress: () => void save() }} />
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        <Text style={label}>胶囊标题</Text>
        <TextInput autoFocus={!dirty} editable={!disabled} maxLength={60} value={title} onChangeText={value => change({ title: value })}
          placeholder="例如：写给明年的我" placeholderTextColor={theme.secondary} style={[styles.titleInput, field]} />
        <Text style={label}>想留给未来的话</Text>
        <TextInput multiline editable={!disabled} maxLength={10000} value={content} onChangeText={value => change({ content: value })}
          placeholder="现在的你，想对未来说些什么？" placeholderTextColor={theme.secondary} textAlignVertical="top"
          style={[styles.contentInput, { backgroundColor: theme.surface, color: readingBodyStyle.color, fontFamily: readingFontFamily,
            fontSize: 15 * fontScale, lineHeight: 24 * fontScale * readingBodyStyle.lineHeightMultiplier,
            letterSpacing: readingBodyStyle.letterSpacing }]} />
        <View style={styles.counterRow}>
          {error === 'conflict' ? <Text style={[styles.privateHint, { color: theme.danger }]}>
            草稿已变更，请复制文字后退出
          </Text> : error === 'write' ? <Text accessibilityRole="button" onPress={retry} style={[styles.privateHint, { color: theme.danger }]}>
            暂存失败，点击重试
          </Text> : <Text style={[styles.privateHint, { color: theme.secondary }]}>
            {saved ? '草稿已存到本机' : '封存后，到期前正文和媒体不可查看'}
          </Text>}
          <Text style={[styles.counter, { color: theme.secondary }]}>{content.length}/10000</Text>
        </View>
        <Text style={label}>图片与视频（最多 5 个）</Text>
        <View style={styles.mediaRow}>
          {images.map((image, index) => <View key={image.uri}>
            <MediaThumbnail media={image} allowRuntimeVideoPoster style={styles.media} />
            <Pressable accessibilityLabel={'移除第 ' + (index + 1) + ' 个媒体'} disabled={disabled}
              hitSlop={8} onPress={() => change({ images: images.filter((_, i) => i !== index) })} style={styles.remove}>
              <Text style={styles.removeText}>×</Text>
            </Pressable>
          </View>)}
          {images.length < 5 && <Pressable disabled={disabled} accessibilityRole="button" accessibilityLabel="添加图片或视频"
            onPress={() => void pickMedia()} style={[styles.addMedia, { borderColor: theme.border }]}>
            <Text style={[styles.addMediaText, { color: theme.accent }]}>{busy === 'media' ? '…' : '＋'}</Text>
          </Pressable>}
        </View>
        <Text style={label}>约定开启时间</Text>
        {Platform.OS === 'web'
          ? <TextInput editable={!disabled} value={openValue} onChangeText={value => change({ openValue: value })}
              placeholder="YYYY-MM-DD HH:mm" placeholderTextColor={theme.secondary} style={[styles.timeInput, field]} />
          : <Pressable accessibilityLabel="选择胶囊开启时间" disabled={disabled}
              onPress={() => setPickerMode(Platform.OS === 'ios' ? 'datetime' : 'date')} style={[styles.timeInput, styles.timePickerButton, field]}>
              <Text style={[styles.timePickerText, { color: theme.text }]}>{openValue}</Text>
              <Text style={[styles.timePickerAction, { color: theme.accent }]}>选择</Text>
            </Pressable>}
        {pickerMode && <DateTimePicker key={pickerMode} value={pickerValue} mode={pickerMode}
          minimumDate={pickerMode === 'time' ? undefined : pickerMinimum} onChange={changeDate} />}
        <View style={styles.quickRow}>
          {offsets.map(([months, title]) => <Pressable key={months} disabled={disabled} onPress={() => change({ openValue: capsuleOpenValue(months) })}
            style={[styles.quick, { backgroundColor: theme.surface }]}>
            <Text style={[styles.quickText, { color: theme.accent }]}>{title}</Text>
          </Pressable>)}
        </View>
        <Pressable accessibilityRole="switch" accessibilityState={{ checked: reminderEnabled }} disabled={disabled}
          onPress={() => change({ reminderEnabled: !reminderEnabled })} style={[styles.reminderRow, { backgroundColor: theme.surface }]}>
          <View>
            <Text style={[styles.reminderTitle, { color: theme.text }]}>到期提醒</Text>
            <Text style={[styles.reminderText, { color: theme.secondary }]}>通知不会显示胶囊标题或正文</Text>
          </View>
          <View style={[styles.switchTrack, reminderEnabled && styles.switchActive]}>
            <View style={[styles.switchThumb, reminderEnabled && styles.switchThumbActive]} />
          </View>
        </Pressable>
        <View style={[styles.notice, { backgroundColor: theme.surface }]}>
          <Text style={[styles.noticeIcon, { color: theme.accent }]}>◇</Text>
          <Text style={[styles.noticeText, { color: theme.secondary }]}>即使没有通知权限或错过提醒，胶囊也不会消失，到期后仍会进入“可开启”。</Text>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  scroll: { padding: spacing.xl, paddingBottom: spacing.xxxl },
  label: { marginTop: spacing.lg, marginBottom: spacing.sm, fontSize: 11 },
  titleInput: { minHeight: 46, paddingHorizontal: spacing.md, borderRadius: radii.md, fontSize: 14 },
  contentInput: { minHeight: 220, padding: spacing.md, borderRadius: radii.md },
  counterRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: spacing.xs },
  privateHint: { fontSize: 9 },
  counter: { fontSize: 9 },
  mediaRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  media: { width: 58, height: 58, borderRadius: radii.sm },
  remove: { position: 'absolute', top: -5, right: -5, width: 18, height: 18, alignItems: 'center', justifyContent: 'center', borderRadius: 9, backgroundColor: colors.overlay },
  removeText: { color: '#FFFFFF', fontSize: 13 },
  addMedia: { width: 58, height: 58, alignItems: 'center', justifyContent: 'center', borderWidth: StyleSheet.hairlineWidth, borderRadius: radii.sm },
  addMediaText: { color: colors.primary, fontSize: 22 },
  timeInput: { height: 46, paddingHorizontal: spacing.md, borderRadius: radii.md, fontSize: 13 },
  timePickerButton: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  timePickerText: { fontSize: 13 },
  timePickerAction: { color: colors.primary, fontSize: 11, fontWeight: '700' },
  quickRow: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm },
  quick: { flex: 1, minHeight: 36, alignItems: 'center', justifyContent: 'center', borderRadius: radii.pill },
  quickText: { color: colors.primary, fontSize: 10, fontWeight: '700' },
  reminderRow: { minHeight: 62, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: spacing.xl, paddingHorizontal: spacing.md, borderRadius: radii.md },
  reminderTitle: { fontSize: 12, fontWeight: '700' },
  reminderText: { marginTop: 2, fontSize: 9 },
  switchTrack: { width: 42, height: 24, justifyContent: 'center', paddingHorizontal: 3, borderRadius: 12, backgroundColor: colors.border },
  switchActive: { backgroundColor: colors.primary },
  switchThumb: { width: 18, height: 18, borderRadius: 9, backgroundColor: '#FFFFFF' },
  switchThumbActive: { alignSelf: 'flex-end' },
  notice: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.md, padding: spacing.md, borderRadius: radii.md },
  noticeIcon: { color: colors.primary, fontSize: 16 },
  noticeText: { flex: 1, fontSize: 10, lineHeight: 17 },
});
