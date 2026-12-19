import { PageHeader } from '@/components/ui/page-header';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Modal } from '@/components/ui/modal';
import DateTimePicker, { type DateTimePickerEvent } from '@react-native-community/datetimepicker';
import { dayRoute } from '@/utils/review-navigation';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useSQLiteContext } from 'expo-sqlite';
import { SafeAreaView } from 'react-native-safe-area-context';

import { createSleepRecord, deleteSleepRecord, getSleepRecordBounds, getSleepRecordMonthCounts, listSleepRecords, saveSleepRecord, sleepNightDate, type SleepRecord } from '@/database/sleep-repository';
import { showAppDialog } from '@/components/app-dialog-host';
import { colors, fonts, radii, spacing } from '@/theme/tokens';
import { useAppPreferences } from '@/preferences/app-preferences';
import { SleepPeriodPicker } from '@/components/sleep/period-picker';
import { monthKey } from '@/utils/sleep-statistics';
import { useLocalDay } from '@/hooks/use-local-day';

function timeLabel(value: string) { return new Date(value).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }); }
function nightLabel(value: string) {
  const [, month, day] = value.split('-');
  return `${Number(month)}月${Number(day)}日`;
}
function fullNightLabel(value: string) {
  const [year, month, day] = value.split('-');
  return `${year}年${Number(month)}月${Number(day)}日夜`;
}

export default function SleepHistoryScreen() {
  const db = useSQLiteContext();
  const params = useLocalSearchParams<{ year?: string; month?: string; editId?: string }>();
  const { readingTheme } = useAppPreferences();
  const latest = useLocalDay().slice(0, 7);
  const [year, setYear] = useState(() => Number(params.year) || Number(latest.slice(0, 4)));
  const [month, setMonth] = useState(() => Number(params.month) || Number(latest.slice(5)));
  const [records, setRecords] = useState<SleepRecord[]>([]);
  const [loadedMonth, setLoadedMonth] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const monthReady = loadedMonth === monthKey(year, month);
  const [first, setFirst] = useState<string | null>(null);
  const [monthCounts, setMonthCounts] = useState<Record<string, number>>({});
  const [editing, setEditing] = useState<SleepRecord | null>(null);
  const [editorVisible, setEditorVisible] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);
  const [saveNotice, setSaveNotice] = useState('');
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [editValue, setEditValue] = useState<Date | null>(null);
  const [pickerMode, setPickerMode] = useState<'date' | 'time'>('date');
  const [pickerOpen, setPickerOpen] = useState(false);
  const loadSequence = useRef(0);
  const autoEditHandled = useRef(false);
  useEffect(() => () => { if (noticeTimer.current) clearTimeout(noticeTimer.current); }, []);

  function showSaveNotice(message: string) {
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    setSaveNotice(message);
    noticeTimer.current = setTimeout(() => { setSaveNotice(''); noticeTimer.current = null; }, 3500);
  }

  const load = useCallback(async () => {
    const sequence = ++loadSequence.current;
    setLoadedMonth(null);
    setLoadFailed(false);
    try {
      const [items, nextBounds, nextMonthCounts] = await Promise.all([
        listSleepRecords(db, monthKey(year, month) + '-01', monthKey(month === 12 ? year + 1 : year, month % 12 + 1) + '-01'),
        getSleepRecordBounds(db),
        getSleepRecordMonthCounts(db),
      ]);
      if (sequence !== loadSequence.current) return;
      setRecords(items);
      setFirst(nextBounds?.first_date?.slice(0, 7) ?? null);
      setMonthCounts(nextMonthCounts);
      setLoadedMonth(monthKey(year, month));
    } catch { if (sequence === loadSequence.current) setLoadFailed(true); }
  }, [db, month, year]);
  useFocusEffect(useCallback(() => {
    void load();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void load();
    });
    return () => subscription.remove();
  }, [load]));

  useEffect(() => {
    if (autoEditHandled.current || !params.editId || !records.length) return;
    const record = records.find((item) => String(item.id) === params.editId);
    if (record) { autoEditHandled.current = true; openEdit(record); }
  }, [params.editId, records]);

  function openEdit(record: SleepRecord) {
    setEditing(record); setEditValue(new Date(record.occurredAt)); setPickerMode('date'); setPickerOpen(false); setEditorVisible(true);
  }

  function openAdd() {
    const now = new Date();
    const lastDay = new Date(year, month, 0).getDate();
    const currentMonth = year === now.getFullYear() && month === now.getMonth() + 1;
    setEditing(null); setEditValue(currentMonth ? now : new Date(year, month - 1, lastDay, 23, 0)); setPickerMode('date'); setPickerOpen(false); setEditorVisible(true);
  }

  function onPickerChange(event: DateTimePickerEvent, selected?: Date) {
    if (event.type === 'dismissed') { setPickerOpen(false); return; }
    if (selected) setEditValue(selected);
    if (Platform.OS === 'android' && (event.type === 'set' || event.type === 'neutralButtonPressed')) setPickerOpen(false);
  }

  async function saveEdit() {
    if (!editValue || savingEdit) return;
    if (editValue.getTime() > Date.now()) { await showAppDialog({ title: '时间还没到', message: '请选择已经过去的时间。' }); return; }
    setSavingEdit(true);
    try {
      const updated = editing
        ? await saveSleepRecord(db, editValue.toISOString(), editing.id)
        : await createSleepRecord(db, editValue.toISOString());
      if (!updated) throw new Error('sleep-record-not-found');
      const notice = editing
        ? `${updated.nightDate === editing.nightDate ? '已更新' : '已移至'} ${fullNightLabel(updated.nightDate)}`
        : `已补记至 ${fullNightLabel(updated.nightDate)}`;
      setEditing(null); setPickerOpen(false); setEditorVisible(false);
      const [nextYear, nextMonth] = updated.nightDate.split('-').map(Number);
      if (nextYear !== year || nextMonth !== month) { setYear(nextYear); setMonth(nextMonth); }
      else await load();
      showSaveNotice(notice);
    } catch {
      await showAppDialog({ title: editing ? '修改没有保存' : '补记没有保存', message: '这一晚可能已有记录，请长按原记录修改，或换一个日期后重试。' });
    } finally { setSavingEdit(false); }
  }

  async function remove(record: SleepRecord) {
    const answer = await showAppDialog({ title: '删除这条睡眠记录？', message: `${nightLabel(record.nightDate)} · ${timeLabel(record.occurredAt)}`, actions: [{ label: '取消', value: 'cancel' }, { label: '删除', value: 'delete', tone: 'danger' }] });
    if (answer !== 'delete') return;
    try { await deleteSleepRecord(db, record.id); await load(); }
    catch { await showAppDialog({ title: '删除失败', message: '这条记录暂时无法删除，请稍后重试。' }); }
  }

  async function manageRecord(record: SleepRecord) {
    const answer = await showAppDialog({ title: `${nightLabel(record.nightDate)} · ${timeLabel(record.occurredAt)}`, actions: [{ label: '编辑时间', value: 'edit' }, { label: '删除记录', value: 'delete', tone: 'danger' }] });
    if (answer === 'edit') openEdit(record);
    else if (answer === 'delete') await remove(record);
  }

  return <SafeAreaView edges={['top', 'bottom']} style={[styles.safe, { backgroundColor: readingTheme.background }]}>
    <PageHeader title="睡眠历史" action={{ label: '补记', accessibilityLabel: '补记睡眠时间', onPress: openAdd }} />
    <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
      <SleepPeriodPicker selected={monthKey(year, month)} latest={latest} first={first} counts={monthCounts} allowEarlier
        onSelect={key => {
          const [nextYear, nextMonth] = key.split('-').map(Number);
          setYear(nextYear);
          setMonth(nextMonth);
        }} />
      <View style={styles.monthSummary}><Text style={[styles.summaryCount, { color: readingTheme.text }]}>{monthReady ? records.length : '—'}</Text><Text style={[styles.summaryLabel, { color: readingTheme.secondary }]}>晚有记录</Text><Text style={[styles.summaryAside, { color: readingTheme.secondary }]}>本月</Text></View>
      {saveNotice ? <Text accessibilityLiveRegion="polite" style={[styles.saveNotice, { color: readingTheme.accent }]}>{saveNotice}</Text> : null}
      {loadFailed ? <Pressable accessibilityRole="button" accessibilityLabel="重新加载睡眠历史" onPress={() => void load()} style={[styles.empty, { backgroundColor: readingTheme.surface }]}><Text style={[styles.emptyTitle, { color: readingTheme.secondary }]}>暂时无法读取，点击重试</Text></Pressable> : !monthReady ? <View style={styles.empty}><ActivityIndicator accessibilityLabel="正在读取睡眠历史" color={readingTheme.accent} /></View> : records.length ? <View style={[styles.recordList, { backgroundColor: readingTheme.surface }]}>
        {records.map((record, index) => <Pressable key={record.id} accessibilityRole="button" accessibilityLabel={`${nightLabel(record.nightDate)} ${timeLabel(record.occurredAt)}，查看日期详情，长按编辑或删除`} onPress={() => router.push(dayRoute(record.nightDate))} onLongPress={() => void manageRecord(record)} delayLongPress={350} style={({ pressed }) => [styles.recordRow, index > 0 && { borderTopColor: readingTheme.border, borderTopWidth: StyleSheet.hairlineWidth }, pressed && styles.rowPressed]}>
          <View style={styles.recordInfo}><Text style={[styles.recordDate, { color: readingTheme.text }]}>{nightLabel(record.nightDate)}</Text></View>
          <Text style={[styles.recordTime, { color: readingTheme.text }]}>{timeLabel(record.occurredAt)}</Text>
        </Pressable>)}
      </View> : <View style={[styles.empty, { backgroundColor: readingTheme.surface }]}><SymbolView name={{ ios: 'moon', android: 'bedtime', web: 'bedtime' }} size={21} tintColor={readingTheme.accent} /><Text style={[styles.emptyTitle, { color: readingTheme.secondary }]}>这个月还没有记录</Text></View>}
    </ScrollView>

    <Modal transparent animationType="slide" visible={editorVisible} onRequestClose={() => { setEditorVisible(false); setEditing(null); setPickerOpen(false); }}>
      <Pressable style={styles.overlay} onPress={() => { setEditorVisible(false); setEditing(null); setPickerOpen(false); }}>
        <Pressable style={[styles.editorCard, { backgroundColor: readingTheme.surface }]} onPress={(event) => event.stopPropagation()}>
          <Text style={[styles.editorTitle, { color: readingTheme.text }]}>{editing ? '修改睡眠时间' : '补记睡眠时间'}</Text>
          <View style={styles.editActions}>
            <Pressable onPress={() => { setPickerMode('date'); setPickerOpen(true); }} style={[styles.editField, { backgroundColor: readingTheme.background }]}><Text style={[styles.fieldLabel, { color: readingTheme.secondary }]}>日期</Text><Text style={[styles.fieldValue, { color: readingTheme.text }]}>{editValue?.toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' })}</Text></Pressable>
            <Pressable onPress={() => { setPickerMode('time'); setPickerOpen(true); }} style={[styles.editField, { backgroundColor: readingTheme.background }]}><Text style={[styles.fieldLabel, { color: readingTheme.secondary }]}>时间</Text><Text style={[styles.fieldValue, { color: readingTheme.text }]}>{editValue?.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })}</Text></Pressable>
          </View>
          {editValue ? <Text style={[styles.nightPreview, { color: readingTheme.secondary }]}>归入 {fullNightLabel(sleepNightDate(editValue))}</Text> : null}
          {pickerOpen && editValue ? <View style={styles.pickerControl}><DateTimePicker value={editValue} mode={pickerMode} display={Platform.OS === 'ios' ? 'spinner' : 'default'} maximumDate={new Date()} onChange={onPickerChange} /></View> : null}
          <View style={styles.editorButtons}><Pressable onPress={() => { setEditorVisible(false); setEditing(null); setPickerOpen(false); }} style={styles.cancelAction}><Text style={[styles.cancelText, { color: readingTheme.secondary }]}>取消</Text></Pressable><Pressable disabled={savingEdit} onPress={() => void saveEdit()} style={[styles.saveAction, savingEdit && styles.disabled]}><Text style={styles.saveText}>{editing ? '保存修改' : '保存补记'}</Text></Pressable></View>
        </Pressable>
      </Pressable>
    </Modal>
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  content: { paddingHorizontal: spacing.xl, paddingTop: spacing.xs, paddingBottom: 28 }, disabled: { opacity: 0.35 }, monthSummary: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.sm, marginTop: 0, marginBottom: spacing.sm }, summaryCount: { fontFamily: fonts.serif, fontSize: 21, fontWeight: '600' }, summaryLabel: { fontSize: 12 }, summaryAside: { marginLeft: 'auto', fontSize: 11 },
  saveNotice: { marginBottom: spacing.xs, color: colors.primary, fontSize: 11, textAlign: 'center' },
  recordList: { paddingHorizontal: spacing.md, borderRadius: radii.lg }, recordRow: { minHeight: 58, flexDirection: 'row', alignItems: 'center', gap: spacing.sm }, rowPressed: { opacity: 0.72 }, recordInfo: { flex: 1, minWidth: 0 }, recordDate: { fontFamily: fonts.serif, fontSize: 13 }, recordTime: { width: 48, fontSize: 14, fontWeight: '600', fontVariant: ['tabular-nums'], textAlign: 'right' }, empty: { alignItems: 'center', padding: spacing.lg, borderRadius: radii.lg }, emptyTitle: { marginTop: spacing.sm, fontSize: 13 },
  overlay: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: spacing.xl, backgroundColor: colors.overlay }, cancelText: { fontSize: 12 },
  editorCard: { width: '100%', maxWidth: 430, borderRadius: radii.lg, padding: spacing.lg }, editorTitle: { fontFamily: fonts.serif, fontSize: 17, fontWeight: '600' }, editActions: { flexDirection: 'row', gap: spacing.md, marginTop: spacing.lg }, editField: { flex: 1, minHeight: 64, justifyContent: 'center', paddingHorizontal: spacing.md, borderRadius: radii.md }, fieldLabel: { fontSize: 10 }, fieldValue: { marginTop: 4, fontSize: 13, fontWeight: '600' }, nightPreview: { marginTop: spacing.sm, fontSize: 12 }, pickerControl: { alignItems: 'center', marginTop: spacing.md }, editorButtons: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: spacing.md, marginTop: spacing.md }, cancelAction: { minHeight: 42, paddingHorizontal: spacing.md, justifyContent: 'center' }, saveAction: { minHeight: 42, paddingHorizontal: spacing.lg, borderRadius: radii.pill, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' }, saveText: { color: '#FFFFFF', fontSize: 12, fontWeight: '600' },
});
