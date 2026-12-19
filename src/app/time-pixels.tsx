import { LoadError, PageLoading } from '@/components/empty-state';
import { PageHeader } from '@/components/ui/page-header';
import { type ReactNode, useCallback, useMemo, useRef, useState } from 'react';
import { BackHandler, Keyboard, KeyboardAvoidingView, PanResponder, SectionList, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View, type StyleProp, type ViewStyle } from 'react-native';
import { Modal } from '@/components/ui/modal';
import DateTimePicker, { type DateTimePickerEvent } from '@react-native-community/datetimepicker';
import { router, useFocusEffect, useIsFocused, useLocalSearchParams } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useSQLiteContext } from 'expo-sqlite';
import { SafeAreaView } from 'react-native-safe-area-context';

import { TimePixelColorPicker } from '@/components/time-pixel-color-picker';
import { ButtonLabel, CompactPillButton, PrimaryButton, buttonMetrics } from '@/components/ui/buttons';
import {
  createTimePixelCategory,
  deleteTimePixelRange,
  getTimePixelSnapshot,
  initializeTimePixels,
  saveTimePixelPreferences,
  saveTimePixelRange,
  updateTimePixelCategory,
  type TimePixelCategory,
  type TimePixelKind,
  type TimePixelRange,
  type TimePixelRangeMode,
  type TimePixelSettings,
  type TimePixelSnapshot,
  type TimePixelUnit,
} from '@/database/time-pixel-repository';
import { useAppPreferences } from '@/preferences/app-preferences';
import { colors, fonts, radii, spacing } from '@/theme/tokens';
import { buildPixelGroups, pixelDistribution, pixelGridRows } from '@/utils/time-pixel-display';
import { timePixelSaveImpact } from '@/utils/time-pixel-impact';
import { EARLIEST_TIME_PIXEL_DATE, EARLIEST_TIME_PIXEL_YEAR, isTimePixelDate } from '@/utils/time-pixels';

import { TIME_PIXEL_PALETTE as PALETTE, suggestedTimePixelColor, timePixelColor as categoryColor } from '@/utils/time-pixel-colors';

import { NumberWheelColumn, NUMBER_WHEEL_ITEM_HEIGHT as YEAR_WHEEL_ITEM_HEIGHT } from '@/components/number-wheel-column';
import { PixelDetail } from '@/components/pixels/detail';
import { PixelDistribution } from '@/components/pixels/distribution';
import { PixelRow } from '@/components/pixels/grid';
import { PeriodTabs } from '@/components/ui/period-tabs';
import { useLocalDay } from '@/hooks/use-local-day';
import type { EntryDateRange } from '@/utils/entry-time-range';
import { reviewDate, reviewRange, reviewRoute } from '@/utils/review-navigation';

type Zoom = { range: EntryDateRange; unit: TimePixelUnit; colorMode?: TimePixelKind; offset: number | null };
type EditorState = { kind: TimePixelKind; range: TimePixelRange | null } | null;
type ViewPreferences = Partial<Pick<TimePixelSettings, 'originDate' | 'endYear' | 'unitCustomized' | 'rangeMode' | 'selectedYear' | 'unit' | 'colorMode'>>;
type InlineNotice = { title: string; message: string };

function dateKey(date: Date) { return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`; }
function formatDate(value: string) { const [year, month, day] = value.split('-').map(Number); return `${year}年${month}月${day}日`; }
function formatRange(start: string, end: string) { return start === end ? formatDate(start) : `${formatDate(start)}—${formatDate(end)}`; }
function kindLabel(kind: TimePixelKind) { return kind === 'location' ? '地点' : '人生阶段'; }
function unitLabel(unit: TimePixelUnit) { return unit === 'day' ? '天' : unit === 'month' ? '月' : '年'; }

export default function TimePixelsScreen() {
  const db = useSQLiteContext();
  const { readingTheme } = useAppPreferences();
  const { width } = useWindowDimensions();
  const today = useLocalDay();
  const isFocused = useIsFocused();
  const params = useLocalSearchParams<{ time?: string; day?: string }>();
  const [singleDate] = useState(() => reviewDate(params.day, today));
  const [detailKey, setDetailKey] = useState<string | null>(singleDate);
  const [zoom, setZoom] = useState<Zoom[]>(() => {
    if (singleDate) {
      const [year, month] = singleDate.split('-').map(Number);
      const range = { start: singleDate.slice(0, 7) + '-01', end: new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10) };
      return [{ range, unit: 'day', offset: null }];
    }
    const requested = reviewRange(params.time, today);
    if (!requested) return [];
    const unit = Date.parse(requested.end) - Date.parse(requested.start) < 31 * 86_400_000 ? 'day' : 'month';
    return [{ range: requested, unit, offset: null }];
  });
  const frame = zoom.at(-1);
  const currentYear = Number(today.slice(0, 4));
  const [snapshot, setSnapshot] = useState<TimePixelSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [rangeVisible, setRangeVisible] = useState(false);
  const [rangeModeDraft, setRangeModeDraft] = useState<TimePixelRangeMode>('all');
  const [rangeYearDraft, setRangeYearDraft] = useState(currentYear);
  const [rangeStartDraft, setRangeStartDraft] = useState(currentYear);
  const [rangeEndDraft, setRangeEndDraft] = useState<number | null>(null);
  const [editor, setEditor] = useState<EditorState>(null);
  const [managerVisible, setManagerVisible] = useState(false);
  const [managerCategory, setManagerCategory] = useState<TimePixelCategory | null>(null);
  const [pageNotice, setPageNotice] = useState<string | null>(null);
  const [savedOutsideYear, setSavedOutsideYear] = useState<number | null>(null);
  const [editorNotice, setEditorNotice] = useState<InlineNotice | null>(null);
  const [managerNotice, setManagerNotice] = useState<InlineNotice | null>(null);
  const [deleteCandidate, setDeleteCandidate] = useState<TimePixelRange | null>(null);
  const [deleteNotice, setDeleteNotice] = useState<string | null>(null);
  const [focusedCategoryId, setFocusedCategoryId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const saveLock = useRef(false);
  const [confirmation, setConfirmation] = useState<{ signature: string; message: string } | null>(null);
  const [restoreOffset, setRestoreOffset] = useState<number | null>(null);
  const visibleOffset = useRef(0);
  const [editorCategoryId, setEditorCategoryId] = useState<string | 'new'>('new');
  const [editorName, setEditorName] = useState('');
  const [editorColor, setEditorColor] = useState<string>(PALETTE[0].token);
  const [editorStart, setEditorStart] = useState(today);
  const [editorEnd, setEditorEnd] = useState(today);
  const [editorDateMode, setEditorDateMode] = useState<'day' | 'range'>('day');
  const [editorNote, setEditorNote] = useState('');
  const [managerName, setManagerName] = useState('');
  const [managerColor, setManagerColor] = useState<string>(PALETTE[0].token);
  const preferenceQueue = useRef<Promise<void>>(Promise.resolve());
  const loadSequence = useRef(0);

  const load = useCallback(async () => {
    const sequence = ++loadSequence.current;
    try {
      let pending: Promise<void>;
      let data: TimePixelSnapshot;
      do {
        pending = preferenceQueue.current;
        await pending;
        data = await getTimePixelSnapshot(db);
        if (!data.settings) {
          await initializeTimePixels(db, `${new Date().getFullYear()}-01-01`);
          await saveTimePixelPreferences(db, { rangeMode: 'year', selectedYear: new Date().getFullYear(), unit: 'day' });
          data = await getTimePixelSnapshot(db);
        }
      } while (pending !== preferenceQueue.current);
      if (sequence !== loadSequence.current) return;
      setSnapshot(data);
      setLoadError(false);
    } catch { if (sequence === loadSequence.current) setLoadError(true); }
    finally { if (sequence === loadSequence.current) setLoading(false); }
  }, [db]);
  useFocusEffect(useCallback(() => { void load(); }, [load]));

  const settings = useMemo(() => {
    if (!snapshot?.settings) return null;
    return frame ? { ...snapshot.settings, unit: frame.unit, colorMode: frame.colorMode ?? snapshot.settings.colorMode } : snapshot.settings;
  }, [frame, snapshot]);
  const built = useMemo(() => snapshot && settings ? buildPixelGroups(snapshot, settings, today, frame?.range) : null,
    [settings, snapshot, today, frame]);
  const detail = detailKey ? built?.groups.find(group => group.key === detailKey) : null;
  const activeCategories = useMemo(() => snapshot && settings ? snapshot.categories.filter((item) => item.kind === settings.colorMode) : [], [settings, snapshot]);
  const categoryById = useMemo(() => new Map((snapshot?.categories ?? []).map((item) => [item.id, item])), [snapshot]);
  const activeCategoryOrder = useMemo(() => new Map(activeCategories.map((item, index) => [item.id, index])), [activeCategories]);
  const distribution = useMemo(() => built ? pixelDistribution(activeCategories, built.totals, built.elapsedDays) : [], [activeCategories, built]);
  const focusedCategory = distribution.find(item => item.id === focusedCategoryId) ?? null;
  const dayCount = built?.groups.length ?? 0;
  const calendar = settings?.unit === 'day' && !!frame && dayCount <= 31;
  const short = calendar && dayCount <= 7;
  const columns = settings?.unit === 'day' ? calendar ? 7 : 16 : settings?.unit === 'month' && width >= 340 ? 6 : 4;
  const sections = useMemo(() => pixelGridRows(built?.groups ?? [], settings?.unit ?? 'day', columns, calendar),
    [built?.groups, columns, settings?.unit, calendar]);
  const yearSwipeHandlers = useYearSwipeHandlers(!frame && settings?.rangeMode === 'year' && !saving, changeYearFromSwipe);

  async function updatePreferences(next: ViewPreferences) {
    if (!settings) return;
    setSnapshot((current) => current?.settings ? { ...current, settings: { ...current.settings, ...next } } : current);
    if (next.colorMode) setFocusedCategoryId(null);
    const pending = preferenceQueue.current.then(() => saveTimePixelPreferences(db, next));
    preferenceQueue.current = pending.catch(() => undefined);
    try { await pending; setPageNotice(null); return true; }
    catch { await load(); setPageNotice('设置没有保存，请稍后重试。'); return false; }
  }

  function pushFrame(range: EntryDateRange, unit: TimePixelUnit) {
    setDetailKey(null);
    const offset = visibleOffset.current;
    visibleOffset.current = 0;
    setZoom(previous => [...previous, { range, unit, offset, colorMode: frame?.colorMode }]);
  }

  function showMonth(month: string) {
    const days = built?.groups.filter(group => group.startDate.startsWith(month));
    if (days?.length) pushFrame({ start: days[0].startDate, end: days[days.length - 1].endDate }, 'day');
  }

  const restoreView = useCallback(() => {
    if (!frame) return;
    setDetailKey(null);
    visibleOffset.current = frame.offset ?? 0;
    setRestoreOffset(visibleOffset.current);
    setZoom(previous => previous.slice(0, -1));
  }, [frame]);
  const nested = frame?.offset != null;
  useFocusEffect(useCallback(() => {
    if (!nested || Platform.OS !== 'android') return;
    const listener = BackHandler.addEventListener('hardwareBackPress', () => {
      restoreView();
      return true;
    });
    return () => listener.remove();
  }, [nested, restoreView]));

  function closePanel() {
    if (saveLock.current || saving) return;
    if (confirmation) setConfirmation(null);
    else if (editor) setEditor(null);
    else if (deleteCandidate) setDeleteCandidate(null);
    else setDetailKey(null);
  }

  function changeLayer(colorMode: TimePixelKind) {
    if (!frame) {
      void updatePreferences({ colorMode });
      return;
    }
    setFocusedCategoryId(null);
    setZoom(previous => [...previous.slice(0, -1), { ...frame, colorMode }]);
  }

  function changeUnit(unit: TimePixelUnit) {
    if (frame) setZoom(previous => [...previous.slice(0, -1), { ...frame, unit }]);
    else void updatePreferences({ unit, unitCustomized: true });
  }

  function openRangePicker() {
    if (!settings) return;
    const selectedYear = settings.rangeMode === 'year' && settings.selectedYear !== null ? settings.selectedYear : currentYear;
    setRangeModeDraft(frame ? 'year' : settings.rangeMode);
    setRangeYearDraft(frame ? Number(frame.range.start.slice(0, 4)) : selectedYear);
    setRangeStartDraft(Number(settings.originDate.slice(0, 4)));
    setRangeEndDraft(settings.endYear ?? null);
    setRangeVisible(true);
  }

  function openManagerSettings() {
    if (!settings || saving) return;
    setManagerCategory(null);
    setManagerNotice(null);
    setManagerVisible(true);
  }

  async function applyRange() {
    if (saving || !settings) return;
    const single = rangeModeDraft === 'year' || rangeStartDraft === rangeEndDraft;
    if (!single && rangeStartDraft > (rangeEndDraft ?? currentYear)) return;
    setSaving(true);
    const next: ViewPreferences = single
      ? { rangeMode: 'year', selectedYear: rangeModeDraft === 'year' ? rangeYearDraft : rangeStartDraft }
      : { rangeMode: 'all', selectedYear: null, originDate: `${rangeStartDraft}-01-01`, endYear: rangeEndDraft };
    if (!settings.unitCustomized) next.unit = single ? 'day' : 'month';
    const saved = await updatePreferences(next);
    if (saved) { setRangeVisible(false); setZoom([]); setSavedOutsideYear(null); }
    setSaving(false);
  }

  async function changeYear(delta: number) {
    if (!settings || settings.rangeMode !== 'year' || saving) return;
    const year = (settings.selectedYear ?? currentYear) + delta;
    if (year < EARLIEST_TIME_PIXEL_YEAR || year > currentYear) return;
    setSaving(true);
    setRestoreOffset(visibleOffset.current);
    await updatePreferences({ rangeMode: 'year', selectedYear: year });
    setSavedOutsideYear(null);
    setSaving(false);
  }

  function changeYearFromSwipe(horizontalDistance: number) {
    // Right swipe moves back in time; left swipe moves forward.
    void changeYear(horizontalDistance > 0 ? -1 : 1);
  }

  function openCreate(kind: TimePixelKind, date = today, source?: TimePixelRange) {
    setConfirmation(null);
    setEditorNotice(null);
    setDeleteCandidate(null);
    const categories = snapshot?.categories.filter((item) => item.kind === kind) ?? [];
    setEditor({ kind, range: null });
    setEditorDateMode('day');
    setEditorCategoryId(source?.categoryId ?? (focusedCategory?.kind === kind ? focusedCategory.id : categories[0]?.id ?? 'new'));
    setEditorName('');
    setEditorColor(suggestedTimePixelColor(snapshot?.categories ?? [], kind));
    setEditorStart(date);
    setEditorEnd(date);
    setEditorNote(source?.note ?? '');
  }

  function openEdit(range: TimePixelRange) {
    setConfirmation(null);
    setEditorNotice(null);
    setDeleteCandidate(null);
    setEditor({ kind: range.kind, range });
    setEditorCategoryId(range.categoryId);
    setEditorName('');
    setEditorColor(suggestedTimePixelColor(snapshot?.categories ?? [], range.kind));
    setEditorStart(range.startDate);
    setEditorEnd(range.endDate);
    setEditorDateMode(range.startDate === range.endDate ? 'day' : 'range');
    setEditorNote(range.note ?? '');
  }

  async function saveRange(confirmedSignature?: string) {
    if (!editor || !settings || saveLock.current) return;
    if (!isTimePixelDate(editorStart) || !isTimePixelDate(editorEnd) || editorStart > editorEnd || editorStart < EARLIEST_TIME_PIXEL_DATE || editorEnd > today) {
      setEditorNotice({ title: '日期范围不正确', message: `请选择 ${formatDate(EARLIEST_TIME_PIXEL_DATE)} 至今天之间的日期。` });
      return;
    }
    if (editorCategoryId === 'new' && !editorName.trim()) {
      setEditorNotice({ title: '还没有名称', message: '请先填写名称。' });
      return;
    }
    setEditorNotice(null);
    saveLock.current = true;
    setSaving(true);
    let createdCategory = false;
    try {
      const latest = await getTimePixelSnapshot(db);
      const impact = timePixelSaveImpact(latest.ranges, { kind: editor.kind, id: editor.range?.id, startDate: editorStart, endDate: editorEnd, note: editorNote });
      if ((impact.overwrittenDays > 0 || impact.removedDays > 0) && confirmedSignature !== impact.signature) {
        Keyboard.dismiss();
        const names = new Map(latest.categories.map((item) => [item.id, item.name]));
        const affected = impact.byCategory.map((item) => `「${names.get(item.categoryId) ?? '未命名'}」${item.days} 天`).join('、');
        setConfirmation({
          signature: impact.signature,
          message: [
            `本次保存 ${impact.totalDays} 天。`,
            impact.overwrittenDays ? `其中 ${impact.overwrittenDays} 天已有记录：${affected}。这些日期将使用本次的分类和备注。` : '',
            impact.changedNotes ? `涉及 ${impact.changedNotes} 段不同的原备注；重叠日期内的原备注将被替换（本次留空则清除）。` : '',
            impact.removedDays ? `调整日期后，原记录中有 ${impact.removedDays} 天不再保留。` : '',
            '重叠范围外的其他记录及另一条时间层不受影响。',
          ].filter(Boolean).join('\n\n'),
        });
        return;
      }
      let categoryId = editorCategoryId;
      if (categoryId === 'new') {
        categoryId = await createTimePixelCategory(db, { kind: editor.kind, name: editorName, colorToken: editorColor });
        createdCategory = true;
        setEditorCategoryId(categoryId);
      }
      await saveTimePixelRange(db, { id: editor.range?.id, categoryId, startDate: editorStart, endDate: editorEnd, note: editorNote, expectedImpactSignature: impact.signature });
      setEditor(null);
      setConfirmation(null);
      await load();
      if (built && (editorStart < built.bounds.start || editorEnd > built.bounds.end)) {
        setDetailKey(null);
        setSavedOutsideYear(Number((editorStart < built.bounds.start ? editorStart : editorEnd).slice(0, 4)));
      } else setSavedOutsideYear(null);
    } catch (error) {
      setConfirmation(null);
      // If category creation succeeded but range saving failed, refresh so the
      // newly created category remains selectable when the editor stays open.
      if (createdCategory) await load();
      const duplicate = error instanceof Error && error.message === 'duplicate-category';
      const changed = error instanceof Error && error.message === 'time-pixel-conflict-changed';
      setEditorNotice({ title: changed ? '记录已发生变化' : duplicate ? '名称已经存在' : '保存失败', message: changed ? '本次没有覆盖任何日期。请再次保存，重新确认受影响的记录。' : duplicate ? '请选择已有项目，或换一个名称。' : '这段时间没有保存，请稍后重试。' });
    } finally { saveLock.current = false; setSaving(false); }
  }

  async function removeRange() {
    if (!deleteCandidate || saving) return;
    setSaving(true);
    setDeleteNotice(null);
    try { await deleteTimePixelRange(db, deleteCandidate.id); setDeleteCandidate(null); await load(); }
    catch { setDeleteNotice('删除没有完成，请稍后重试。'); }
    finally { setSaving(false); }
  }

  function openManagerCategory(category: TimePixelCategory) {
    setManagerNotice(null);
    setManagerCategory(category);
    setManagerName(category.name);
    setManagerColor(category.colorToken);
  }

  async function saveManager() {
    if (!settings || saving) return;
    setManagerNotice(null);
    setSaving(true);
    try {
      if (managerCategory) {
        await updateTimePixelCategory(db, managerCategory.id, { name: managerName, colorToken: managerColor });
        setManagerCategory(null);
      }
      await load();
    } catch (error) {
      const duplicate = error instanceof Error && error.message === 'duplicate-category';
      setManagerNotice({ title: duplicate ? '名称已经存在' : '保存失败', message: duplicate ? '请换一个名称。' : '修改没有保存，请稍后重试。' });
    } finally { setSaving(false); }
  }

  if (loading) return <SafeAreaView style={[styles.safe, { backgroundColor: readingTheme.background }]}><PageHeader title="时光像素" /><PageLoading /></SafeAreaView>;
  if (loadError || !snapshot) return <SafeAreaView style={[styles.safe, { backgroundColor: readingTheme.background }]}><PageHeader title="时光像素" /><LoadError title="时光像素暂时没有打开" onRetry={() => { setLoading(true); void load(); }} /></SafeAreaView>;

  if (!settings || !built) return null;
  const originYear = Number(settings.originDate.slice(0, 4));
  const selectedLabel = frame ? frame.range.start.slice(0, 7) === frame.range.end.slice(0, 7)
    ? frame.range.start.slice(0, 7).replace('-', ' 年 ') + ' 月' : '指定时段'
    : settings.rangeMode === 'all' ? settings.endYear ? `${originYear}—${settings.endYear}年` : `${originYear}年至今` : `${settings.selectedYear}年`;
  const detailRanges = detail ? snapshot.ranges.filter(range => range.startDate <= detail.endDate && range.endDate >= detail.startDate)
    .sort((a, b) => a.startDate.localeCompare(b.startDate)) : [];
  const interval = { start: built.bounds.start, end: built.bounds.end < today ? built.bounds.end : today };
  const create = () => openCreate(settings.colorMode, interval.end);
  const listHeader = <>
    <PeriodTabs options={[{ value: 'location', label: '地点' }, { value: 'stage', label: '人生阶段' }]}
      selected={settings.colorMode} onSelect={changeLayer} />
    <View style={styles.controlsRow}>
      <Pressable accessibilityLabel={`查看范围，${selectedLabel}`} onPress={openRangePicker} accessibilityRole="button" style={styles.rangeButton}><Text numberOfLines={1} adjustsFontSizeToFit style={[styles.rangeButtonText, { color: readingTheme.accent }]}>{selectedLabel}</Text><View style={[styles.chevron, { borderColor: readingTheme.accent }]} /></Pressable>
      <View style={{ flex: 1.2 }}>
        <PeriodTabs compact options={[{ value: 'year', label: '年' }, { value: 'month', label: '月' }, { value: 'day', label: '天' }]}
          selected={settings.unit} onSelect={changeUnit} />
      </View>
    </View>
    {frame && <View style={styles.scope}>
      <Pressable onPress={restoreView} hitSlop={8}>
        <Text style={[styles.returnText, { color: readingTheme.accent }]}>{nested ? '‹ 返回上一级' : '恢复常用范围'}</Text>
      </Pressable>
      <Text style={[styles.axisText, { color: readingTheme.secondary }]}>{interval.start.replace(/-/g, '/')} – {interval.end.replace(/-/g, '/')}</Text>
    </View>}
    <PixelDistribution items={distribution} elapsed={built.elapsedDays} recorded={built.recordedDays}
      selected={focusedCategory} onSelect={setFocusedCategoryId} label={kindLabel(settings.colorMode)} onCreate={create} />
  </>;

  const listFooter = <>
    <View style={styles.legend}>
      <Text style={[styles.legendText, { color: readingTheme.secondary }]}>浅色未标记 · 空框未来 · 角点有备注</Text>
      {settings.unit === 'day' && !calendar && <Text style={[styles.legendText, { color: readingTheme.accent }]}>点月份展开日历</Text>}
    </View>
    <PrimaryButton onPress={create} style={styles.addButton}><ButtonLabel>＋ {settings.colorMode === 'location' ? '记录所在地点' : '添加人生阶段'}</ButtonLabel></PrimaryButton>
    <View style={styles.scope}>
      {(['search', 'footprint-map'] as const).map(target => <Pressable key={target} accessibilityRole="button"
        onPress={() => router.push(reviewRoute(target, interval))} style={styles.jump}>
        <Text style={[styles.returnText, { color: readingTheme.accent }]}>{target === 'search' ? '这段时间的日记 ›' : '足迹地图 ›'}</Text>
      </Pressable>)}
    </View>
  </>;

  return <SafeAreaView style={[styles.safe, { backgroundColor: readingTheme.background }]}>
    <PageHeader title="时光像素" onBack={nested ? restoreView : undefined} right={<Pressable accessibilityLabel="时光像素设置" hitSlop={12} onPress={openManagerSettings}><SymbolView name={{ ios: 'slider.horizontal.3', android: 'tune', web: 'tune' }} size={19} tintColor={readingTheme.accent} /></Pressable>} />
    {pageNotice ? <View accessibilityRole="alert" style={[styles.pageNotice, { backgroundColor: readingTheme.surface }]}><Text style={[styles.pageNoticeText, { color: readingTheme.text }]}>{pageNotice}</Text><Pressable onPress={() => setPageNotice(null)} hitSlop={10}><Text style={[styles.pageNoticeAction, { color: readingTheme.accent }]}>知道了</Text></Pressable></View> : null}
    {savedOutsideYear !== null ? <View accessibilityRole="alert" style={[styles.pageNotice, { backgroundColor: readingTheme.surface }]}><Text style={[styles.pageNoticeText, { color: readingTheme.text }]}>已保存，记录在当前范围之外</Text><Pressable disabled={saving} onPress={() => { void updatePreferences({ rangeMode: 'year', selectedYear: savedOutsideYear, ...(!settings.unitCustomized ? { unit: 'day' as const } : {}) }).then((ok) => { if (ok) { setSavedOutsideYear(null); setZoom([]); } }); }}><Text style={[styles.pageNoticeAction, { color: readingTheme.accent }]}>查看 {savedOutsideYear} 年</Text></Pressable><Pressable accessibilityLabel="关闭保存提示" onPress={() => setSavedOutsideYear(null)} hitSlop={8}><Text style={[styles.pageNoticeAction, { color: readingTheme.accent }]}>×</Text></Pressable></View> : null}
    <SectionList
      key={`${zoom.length}-${interval.start}-${interval.end}-${settings.rangeMode}-${settings.selectedYear}-${settings.unit}-${settings.originDate}-${settings.endYear}`}
      sections={sections}
      contentOffset={restoreOffset === null ? undefined : { x: 0, y: restoreOffset }}
      onLayout={() => { if (restoreOffset !== null) requestAnimationFrame(() => setRestoreOffset(null)); }}
      onScroll={(event) => { visibleOffset.current = event.nativeEvent.contentOffset.y; }}
      scrollEventThrottle={16}
      stickySectionHeadersEnabled
      renderSectionHeader={({ section }) => <View><View style={[styles.yearHeader, { backgroundColor: readingTheme.surface, borderBottomColor: readingTheme.border }]}>
        {!frame && settings.rangeMode === 'year' ? <View style={styles.yearNavigation}><Pressable accessibilityLabel="上一年" disabled={saving || settings.selectedYear === EARLIEST_TIME_PIXEL_YEAR} onPress={() => void changeYear(-1)} style={[styles.yearArrow, (saving || settings.selectedYear === EARLIEST_TIME_PIXEL_YEAR) && styles.disabledText]}><Text style={[styles.returnText, { color: readingTheme.accent }]}>‹</Text></Pressable><Pressable accessibilityLabel="选择查看年份" onPress={openRangePicker}><Text style={[styles.yearTitle, { color: readingTheme.text }]}>{settings.selectedYear}年</Text></Pressable><Pressable accessibilityLabel="下一年" disabled={saving || settings.selectedYear === currentYear} onPress={() => void changeYear(1)} style={[styles.yearArrow, (saving || settings.selectedYear === currentYear) && styles.disabledText]}><Text style={[styles.returnText, { color: readingTheme.accent }]}>›</Text></Pressable></View> : <Text accessibilityRole="header" numberOfLines={1} adjustsFontSizeToFit style={[styles.yearTitle, { color: readingTheme.text, flexShrink: 1 }]}>{short ? section.title : calendar && selectedLabel !== '指定时段' ? selectedLabel : section.title}</Text>}
        {!frame && section.year !== null && settings.rangeMode === 'all' ? <Pressable accessibilityLabel={`单独查看${section.year}年`} onPress={() => pushFrame({ start: section.data[0][0].startDate, end: section.data.at(-1)!.at(-1)!.endDate }, settings.unit === 'day' ? 'day' : 'month')} style={styles.yearAction}><Text style={[styles.returnText, { color: readingTheme.accent }]}>单独查看 ›</Text></Pressable> : short ? null : <Text style={[styles.axisText, { color: readingTheme.secondary }]}>每格一{unitLabel(settings.unit)}</Text>}
      </View>
        {calendar && <View style={[styles.weekdays, { backgroundColor: readingTheme.surface }]}>
          {Array.from('一二三四五六日', (_, i) => <Text key={i} style={[styles.weekday, { color: readingTheme.secondary }]}>{'一二三四五六日'[(i + (short ? (new Date(interval.start + 'T12:00:00').getDay() + 6) % 7 : 0)) % 7]}</Text>)}
        </View>}
      </View>}
      keyExtractor={(row) => row[0]?.key ?? 'empty'}
      renderItem={({ item: row, index, section }) => <View {...yearSwipeHandlers}>
        <PixelRow row={row} short={short} last={index === section.data.length - 1} unit={settings.unit} calendar={calendar} rangeStart={built.bounds.start} columns={columns} today={today}
          categories={categoryById} order={activeCategoryOrder} focus={focusedCategory?.id}
          onMonth={showMonth} onSelect={group => setDetailKey(group.key)} />
      </View>}
      ListHeaderComponent={listHeader}
      ListFooterComponent={listFooter}
      ListEmptyComponent={<View style={styles.emptyPixels}><Text style={[styles.failureText, { color: readingTheme.secondary }]}>这个范围内还没有可显示的时间。</Text></View>}
      contentContainerStyle={styles.list}
      initialNumToRender={18}
      windowSize={9}
      removeClippedSubviews={Platform.OS === 'android'}
      showsVerticalScrollIndicator={false}
    />

    <CenteredPanel resetKey={`range-${rangeVisible}`} visible={rangeVisible} onClose={() => { if (!saving) setRangeVisible(false); }} backgroundColor={readingTheme.background} closeColor={readingTheme.secondary} contentContainerStyle={styles.rangeDialogContent}>
      <Text style={[styles.sheetTitle, { color: readingTheme.text }]}>查看范围</Text>
      <View accessibilityRole="radiogroup" style={[styles.rangeModeSwitch, { backgroundColor: readingTheme.surface }]}>
        {(['year', 'all'] as const).map((mode) => <Pressable key={mode} accessibilityRole="radio" accessibilityState={{ checked: rangeModeDraft === mode }} disabled={saving} onPress={() => setRangeModeDraft(mode)} style={[styles.rangeModeChoice, rangeModeDraft === mode && styles.rangeModeChoiceActive]}><Text style={[styles.rangeModeChoiceText, {color: readingTheme.secondary}, rangeModeDraft === mode && styles.rangeModeChoiceTextActive]}>{mode === 'year' ? '一年' : '多年'}</Text></Pressable>)}
      </View>
      <View pointerEvents={saving ? 'none' : 'auto'}>
        {rangeModeDraft === 'year' ? <YearWheelPicker key={`single-${rangeVisible}`} value={rangeYearDraft} onChange={setRangeYearDraft} minimumYear={EARLIEST_TIME_PIXEL_YEAR} maximumYear={currentYear} surfaceColor={readingTheme.surface} /> : <View style={styles.rangeWheels}>
          <View style={styles.rangeWheelColumn}><Text style={[styles.wheelCaption, { color: readingTheme.secondary }]}>开始年份</Text><YearWheelPicker key={`start-${rangeVisible}`} value={rangeStartDraft} onChange={setRangeStartDraft} minimumYear={EARLIEST_TIME_PIXEL_YEAR} maximumYear={currentYear} surfaceColor={readingTheme.surface} /></View>
          <View style={styles.rangeWheelColumn}><Text style={[styles.wheelCaption, { color: readingTheme.secondary }]}>结束年份</Text><YearWheelPicker key={`end-${rangeVisible}`} includePresent value={rangeEndDraft ?? currentYear + 1} onChange={(year) => setRangeEndDraft(year === currentYear + 1 ? null : year)} minimumYear={EARLIEST_TIME_PIXEL_YEAR} maximumYear={currentYear} surfaceColor={readingTheme.surface} /></View>
        </View>}
      </View>
      {rangeModeDraft === 'all' && rangeStartDraft > (rangeEndDraft ?? currentYear) ? <Text accessibilityRole="alert" style={[styles.inlineError, { color: readingTheme.danger }]}>开始年份不能晚于结束年份</Text> : null}
      <PrimaryButton disabled={saving || (rangeModeDraft === 'all' && rangeStartDraft > (rangeEndDraft ?? currentYear))} onPress={() => void applyRange()} style={styles.rangeApply}><ButtonLabel>{saving ? '正在切换…' : rangeModeDraft === 'year' ? `查看 ${rangeYearDraft} 年` : rangeEndDraft === null ? `查看 ${rangeStartDraft} 年至今` : rangeStartDraft === rangeEndDraft ? `查看 ${rangeStartDraft} 年` : `查看 ${rangeStartDraft}—${rangeEndDraft} 年`}</ButtonLabel></PrimaryButton>
    </CenteredPanel>

    <CenteredPanel resetKey={editor ? (confirmation ? 'confirm' : 'form') : deleteCandidate ? 'delete' : `detail-${detail?.key ?? ''}`} visible={isFocused && Boolean(detail || editor || deleteCandidate)} onClose={closePanel} backgroundColor={readingTheme.background} closeColor={readingTheme.secondary} contentContainerStyle={styles.dialogContent}>
      <View pointerEvents={saving ? 'none' : 'auto'}>
      {editor && confirmation ? <View><Text style={[styles.sheetTitle, { color: readingTheme.text }]}>确认修改这些日子？</Text><Text style={[styles.confirmationCopy, { color: readingTheme.text }]}>{confirmation.message}</Text><PrimaryButton disabled={saving} onPress={() => void saveRange(confirmation.signature)} style={styles.sheetPrimary}><ButtonLabel>{saving ? '正在保存…' : '确认修改'}</ButtonLabel></PrimaryButton><Pressable disabled={saving} onPress={() => setConfirmation(null)} style={styles.sheetCancel}><Text style={[styles.sheetCancelText, { color: readingTheme.secondary }]}>返回修改，不保存</Text></Pressable></View> : editor ? <><Text style={[styles.sheetTitle, styles.formSheetTitle, { color: readingTheme.text }]}>{editor.range ? `编辑${kindLabel(editor.kind)}` : editor.kind === 'location' ? '记录所在地点' : '添加人生阶段'}</Text>{editorNotice ? <InlineNoticeCard notice={editorNotice} backgroundColor={readingTheme.surface} textColor={readingTheme.text} secondaryColor={readingTheme.secondary} /> : null}<Text style={[styles.formLabel, styles.firstFormLabel, { color: readingTheme.secondary }]}>{kindLabel(editor.kind)}</Text>
        <CategoryBar categories={snapshot.categories.filter(item => item.kind === editor.kind)}
          selected={editorCategoryId} onSelect={setEditorCategoryId} />
        {editorCategoryId === 'new' ? <><Text style={[styles.formLabel, { color: readingTheme.secondary }]}>名称</Text><TextInput value={editorName} onChangeText={setEditorName} maxLength={30} placeholder={editor.kind === 'location' ? '例如：老家、学校宿舍、上海' : '例如：上小学、上大学、工作'} placeholderTextColor={readingTheme.secondary} style={[styles.input, { backgroundColor: readingTheme.surface, color: readingTheme.text }]} /><TimePixelColorPicker key={`${editor.kind}-${editor.range?.id ?? "new"}`} collapsible value={editorColor} onChange={setEditorColor} categories={snapshot.categories} kind={editor.kind} name={editorName} /></> : null}<View style={{ marginTop: spacing.sm }}>
        <PeriodTabs compact options={[{ value: 'day', label: '单日' }, { value: 'range', label: '一段时间' }]}
          selected={editorDateMode} onSelect={mode => { setEditorDateMode(mode); if (mode === 'day') setEditorEnd(editorStart); }} />
      </View><View style={styles.dateRow}><DateField label={editorDateMode === 'day' ? '日期' : '开始日期'} value={editorStart} onChange={(date) => { setEditorStart(date); if (editorDateMode === 'day' || date > editorEnd) setEditorEnd(date); }} minimumDate={EARLIEST_TIME_PIXEL_DATE} maximumDate={today} backgroundColor={readingTheme.surface} textColor={readingTheme.text} secondaryColor={readingTheme.secondary} />{editorDateMode === 'range' ? <DateField label="结束日期" value={editorEnd} onChange={setEditorEnd} minimumDate={isTimePixelDate(editorStart) ? editorStart : EARLIEST_TIME_PIXEL_DATE} maximumDate={today} backgroundColor={readingTheme.surface} textColor={readingTheme.text} secondaryColor={readingTheme.secondary} /> : null}</View><Text style={[styles.formLabel, { color: readingTheme.secondary }]}>备注（选填）</Text><TextInput multiline value={editorNote} onChangeText={setEditorNote} maxLength={160} placeholder={editorDateMode === 'day' ? '写下这一天发生的事' : '写下这段时间发生的事'} placeholderTextColor={readingTheme.secondary} textAlignVertical="top" style={[styles.input, styles.noteInput, { backgroundColor: readingTheme.surface, color: readingTheme.text }]} /><PrimaryButton disabled={saving} onPress={() => void saveRange()} style={styles.sheetPrimary}><ButtonLabel>{saving ? '正在保存…' : editor.range ? '保存修改' : '保存'}</ButtonLabel></PrimaryButton></> : deleteCandidate ? <View><Text style={[styles.sheetTitle, { color: readingTheme.text }]}>删除这段记录？</Text><Text style={[styles.confirmationCopy, { color: readingTheme.text }]}>{categoryById.get(deleteCandidate.categoryId)?.name ?? kindLabel(deleteCandidate.kind)}{`\n${formatRange(deleteCandidate.startDate, deleteCandidate.endDate)}`}</Text>{deleteNotice ? <Text accessibilityRole="alert" style={[styles.inlineError, { color: readingTheme.danger }]}>{deleteNotice}</Text> : null}<PrimaryButton disabled={saving} onPress={() => void removeRange()} style={styles.sheetPrimary}><ButtonLabel>{saving ? '正在删除…' : '确认删除'}</ButtonLabel></PrimaryButton><Pressable disabled={saving} onPress={() => { setDeleteCandidate(null); setDeleteNotice(null); }} style={styles.sheetCancel}><Text style={[styles.sheetCancelText, { color: readingTheme.secondary }]}>取消</Text></Pressable></View> : detail ?
        <PixelDetail group={detail} today={today} ranges={detailRanges} categories={categoryById}
          onCreate={openCreate} onEdit={openEdit} fromDay={singleDate === detail.key}
          onRemove={range => { setDeleteNotice(null); setDeleteCandidate(range); }}
          onExpand={unit => pushFrame({ start: detail.startDate, end: detail.endDate }, unit)} /> : null}
      </View>
    </CenteredPanel>

    <CenteredPanel resetKey={managerCategory ? `manager-${managerCategory.id}` : `manager-settings-${settings.originDate}`} visible={managerVisible} onClose={() => { if (saving) return; setManagerVisible(false); setManagerCategory(null); setManagerNotice(null); }} backgroundColor={readingTheme.background} closeColor={readingTheme.secondary} contentContainerStyle={styles.dialogContent}>
      <Text style={[styles.sheetTitle, styles.formSheetTitle, { color: readingTheme.text }]}>{managerCategory ? `编辑${kindLabel(managerCategory.kind)}` : '时光像素设置'}</Text>
      {managerNotice ? <InlineNoticeCard notice={managerNotice} backgroundColor={readingTheme.surface} textColor={readingTheme.text} secondaryColor={readingTheme.secondary} /> : null}
      {managerCategory ? <><Text style={[styles.formLabel, styles.firstFormLabel, { color: readingTheme.secondary }]}>名称</Text><TextInput value={managerName} onChangeText={setManagerName} maxLength={30} style={[styles.input, { backgroundColor: readingTheme.surface, color: readingTheme.text }]} /><TimePixelColorPicker value={managerColor} onChange={setManagerColor} categories={snapshot.categories} kind={managerCategory.kind} categoryId={managerCategory.id} name={managerName} /><PrimaryButton disabled={saving} onPress={() => void saveManager()} style={styles.sheetPrimary}><ButtonLabel>保存名称和颜色</ButtonLabel></PrimaryButton><Pressable onPress={() => { setManagerCategory(null); setManagerNotice(null); }} style={styles.sheetCancel}><Text style={[styles.sheetCancelText, { color: readingTheme.secondary }]}>返回设置</Text></Pressable></> : <>{(['location', 'stage'] as TimePixelKind[]).map((kind) => <View key={kind}><Text style={[styles.managerSection, { color: readingTheme.text }]}>{kind === 'location' ? '地点颜色' : '人生阶段颜色'}</Text>{snapshot.categories.filter((item) => item.kind === kind).length ? snapshot.categories.filter((item) => item.kind === kind).map((category) => <Pressable key={category.id} onPress={() => openManagerCategory(category)} style={[styles.managerRow, { borderBottomColor: readingTheme.border }]}><View style={[styles.managerSwatch, { backgroundColor: categoryColor(category.colorToken) }]} /><Text style={[styles.managerName, { color: readingTheme.text }]}>{category.name}</Text><Text style={[styles.managerAction, { color: readingTheme.secondary }]}>编辑 ›</Text></Pressable>) : <Text style={[styles.managerEmpty, { color: readingTheme.secondary }]}>还没有记录</Text>}</View>)}</>}
    </CenteredPanel>
  </SafeAreaView>;
}

function CenteredPanel({ visible, onClose, backgroundColor, closeColor, resetKey, contentContainerStyle, scrollEnabled = true, children }: { visible: boolean; onClose: () => void; backgroundColor: string; closeColor: string; resetKey: string; contentContainerStyle?: StyleProp<ViewStyle>; scrollEnabled?: boolean; children: ReactNode }) {
  const { height } = useWindowDimensions();
  return <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.dialogKeyboard}>
      <Pressable accessible={false} onPress={onClose} style={styles.dialogOverlay}>
        <Pressable accessibilityViewIsModal onPress={(event) => event.stopPropagation()} style={[styles.dialogCard, { backgroundColor, maxHeight: Math.max(1, Math.min(680, height - spacing.xxl * 2)) }]}>
          <Pressable accessibilityRole="button" accessibilityLabel="关闭弹窗" hitSlop={10} onPress={onClose} style={styles.dialogClose}><Text style={[styles.dialogCloseText, { color: closeColor }]}>×</Text></Pressable>
          <ScrollView key={resetKey} bounces={false} keyboardShouldPersistTaps="handled" scrollEnabled={scrollEnabled} showsVerticalScrollIndicator={false} contentContainerStyle={contentContainerStyle}>{children}</ScrollView>
        </Pressable>
      </Pressable>
    </KeyboardAvoidingView>
  </Modal>;
}

function CategoryBar({ categories, selected, onSelect }: {
  categories: TimePixelCategory[]; selected: string; onSelect: (id: string) => void;
}) {
  const { readingTheme: theme } = useAppPreferences();
  // Start with the active category in view, but keep the order stable while choosing.
  const [initial] = useState(selected);
  const first = categories.find(item => item.id === initial);
  const ordered = first ? [first, ...categories.filter(item => item !== first)] : categories;
  if (!ordered.length) return null;
  return <View style={styles.categoryBar}>
    <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
      contentContainerStyle={styles.categoryRow}>
      {ordered.map(category => {
        const active = selected === category.id;
        return <CompactPillButton key={category.id} accessibilityState={{ selected: active }}
          onPress={() => onSelect(category.id)} accessibilityLabel={category.name}
          style={[styles.categoryChoice, { backgroundColor: active ? theme.accentSoft : theme.surface }]}>
          <View style={[styles.swatch, { backgroundColor: categoryColor(category.colorToken) }]} />
          <Text numberOfLines={1} style={[styles.categoryChoiceText, { color: active ? theme.accent : theme.text }]}>{category.name}</Text>
        </CompactPillButton>;
      })}
    </ScrollView>
    <CompactPillButton accessibilityState={{ selected: selected === 'new' }} onPress={() => onSelect('new')}
      style={[styles.categoryChoice, { backgroundColor: selected === 'new' ? theme.accentSoft : theme.surface }]}>
      <Text style={[styles.newChoiceText, { color: theme.accent }]}>＋ 新建</Text>
    </CompactPillButton>
  </View>;
}

function DateField({ label, value, onChange, minimumDate, maximumDate, backgroundColor, textColor, secondaryColor }: { label: string; value: string; onChange: (value: string) => void; minimumDate?: string; maximumDate?: string; backgroundColor: string; textColor: string; secondaryColor: string }) {
  const [visible, setVisible] = useState(false);
  function changed(event: DateTimePickerEvent, selected?: Date) {
    if (Platform.OS !== 'ios' || event.type === 'dismissed') setVisible(false);
    if (selected && event.type !== 'dismissed') onChange(dateKey(selected));
  }
  return <View style={styles.dateField}>{label ? <Text style={[styles.formLabel, { color: secondaryColor }]}>{label}</Text> : null}{Platform.OS === 'web' ? <TextInput value={value} onChangeText={onChange} placeholder="YYYY-MM-DD" placeholderTextColor={secondaryColor} style={[styles.input, { backgroundColor, color: textColor }]} /> : <><Pressable onPress={() => setVisible(true)} style={[styles.dateButton, { backgroundColor }]}><Text style={[styles.dateButtonText, { color: textColor }]} numberOfLines={1} adjustsFontSizeToFit>{value.replace(/-/g, '/')}</Text><Text style={[styles.dateButtonAction, {color: secondaryColor}]}>›</Text></Pressable>{visible ? <DateTimePicker value={new Date(`${value}T12:00:00`)} mode="date" minimumDate={minimumDate ? new Date(`${minimumDate}T12:00:00`) : undefined} maximumDate={maximumDate ? new Date(`${maximumDate}T12:00:00`) : undefined} onChange={changed} /> : null}</>}</View>;
}

function YearWheelPicker({ value, onChange, minimumYear, maximumYear, surfaceColor, includePresent = false }: { includePresent?: boolean; value: number; onChange: (year: number) => void; minimumYear: number; maximumYear: number; surfaceColor: string }) {
  const { readingTheme } = useAppPreferences();
  const years = useMemo(() => [...(includePresent ? [maximumYear + 1] : []), ...Array.from({ length: maximumYear - minimumYear + 1 }, (_, index) => maximumYear - index)], [includePresent, maximumYear, minimumYear]);
  return <View style={[styles.yearWheel, { backgroundColor: surfaceColor }]}>
    <View pointerEvents="none" style={[styles.yearWheelSelection, { backgroundColor: readingTheme.accentSoft }]} />
    <NumberWheelColumn values={years} selected={value} suffix="年" visibleRows={5}
      format={year => year > maximumYear ? '至今' : year + '年'} onSelect={onChange} />
  </View>;
}

function InlineNoticeCard({ notice, backgroundColor, textColor, secondaryColor }: { notice: InlineNotice; backgroundColor: string; textColor: string; secondaryColor: string }) {
  return <View accessibilityRole="alert" style={[styles.inlineNotice, { backgroundColor }]}><Text style={[styles.inlineNoticeTitle, { color: textColor }]}>{notice.title}</Text><Text style={[styles.inlineNoticeMessage, { color: secondaryColor }]}>{notice.message}</Text></View>;
}

function useYearSwipeHandlers(enabled: boolean, onChangeYear: (distance: number) => void) {
  return useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_event, gesture) => enabled && Math.abs(gesture.dx) > 24 && Math.abs(gesture.dx) > Math.abs(gesture.dy) * 2,
    onPanResponderRelease: (_event, gesture) => {
      if (enabled && Math.abs(gesture.dx) > 60 && Math.abs(gesture.dx) > Math.abs(gesture.dy) * 2) onChangeYear(gesture.dx);
    },
    onPanResponderTerminationRequest: () => true,
  }).panHandlers, [enabled, onChangeYear]);
}

const styles = StyleSheet.create({
  scope: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'space-between', minHeight: 36 },
  jump: { minHeight: 44, justifyContent: 'center' },
  weekdays: { flexDirection: 'row', paddingHorizontal: spacing.md, paddingVertical: spacing.sm, gap: 6 },
  weekday: { flex: 1, fontSize: 11, textAlign: 'center' },
  rangeWheels: { flexDirection: 'row', gap: spacing.md },
  rangeWheelColumn: { flex: 1, minWidth: 0 },
  wheelCaption: { fontSize: 11, textAlign: 'center', marginBottom: spacing.sm },
  yearNavigation: { flexDirection: 'row', alignItems: 'center' },
  yearArrow: { minWidth: 32, minHeight: 36, alignItems: 'center', justifyContent: 'center' },
  confirmationCopy: { fontSize: 12, lineHeight: 22 },
  pageNotice: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, marginHorizontal: spacing.md, marginTop: spacing.sm, paddingHorizontal: spacing.md, paddingVertical: spacing.sm, borderRadius: radii.md },
  pageNoticeText: { flex: 1, fontSize: 12, lineHeight: 16 },
  pageNoticeAction: { color: colors.primary, fontSize: 12, fontWeight: '700' },
  inlineNotice: { marginBottom: spacing.md, padding: spacing.md, borderRadius: radii.md },
  inlineNoticeTitle: { fontSize: 11, fontWeight: '700' },
  inlineNoticeMessage: { marginTop: 3, fontSize: 12, lineHeight: 16 },
  inlineError: { marginTop: spacing.md, color: colors.danger, fontSize: 12, lineHeight: 16, textAlign: 'center' },
  dialogKeyboard: { flex: 1 },
  dialogOverlay: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xl, backgroundColor: colors.overlay },
  dialogCard: { width: '100%', maxWidth: 440, overflow: 'hidden', borderRadius: radii.lg, elevation: 14, shadowColor: '#000000', shadowOpacity: 0.18, shadowRadius: 18, shadowOffset: { width: 0, height: 6 } },
  dialogContent: { paddingHorizontal: spacing.xl, paddingTop: spacing.xxl, paddingBottom: spacing.xl },
  dialogClose: { position: 'absolute', zIndex: 2, top: spacing.sm, right: spacing.sm, width: 36, height: 36, alignItems: 'center', justifyContent: 'center', borderRadius: radii.pill },
  dialogCloseText: { fontSize: 24, lineHeight: 28, fontWeight: '300' },
  yearHeader: { borderTopLeftRadius: radii.lg, borderTopRightRadius: radii.lg, minHeight: 40, paddingHorizontal: spacing.md, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderBottomWidth: StyleSheet.hairlineWidth },
  yearTitle: { fontFamily: fonts.serif, fontSize: 13, fontWeight: '600' },
  yearAction: { minHeight: 36, paddingLeft: spacing.md, justifyContent: 'center' },
  returnText: { fontSize: 11, color: colors.primary, fontWeight: '600' },
  safe: { flex: 1 },
  failureText: { fontSize: 11, lineHeight: 18, textAlign: 'center' },
  list: { maxWidth: 720, width: '100%', alignSelf: 'center', paddingHorizontal: spacing.xl, paddingTop: spacing.sm, paddingBottom: 44 },
  controlsRow: { marginTop: 2, marginBottom: 6, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md },
  rangeButton: { minHeight: 44, flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingLeft: spacing.xs },
  rangeButtonText: { flexShrink: 1, color: colors.primary, fontSize: 13, fontWeight: '700' },
  chevron: { width: 6, height: 6, marginTop: -3, marginRight: 2, borderRightWidth: 1.5, borderBottomWidth: 1.5, borderColor: colors.primary, transform: [{ rotate: '45deg' }] },
  swatch: { width: 9, height: 9, borderRadius: 3 },
  axisText: { fontSize: 11 },
  legend: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, paddingTop: spacing.lg },
  legendText: { fontSize: 11 },
  addButton: { marginTop: spacing.lg },
  emptyPixels: { padding: spacing.xl },
  sheetTitle: { marginBottom: spacing.lg, fontFamily: fonts.serif, fontSize: 17, fontWeight: '600', textAlign: 'center' },
  formSheetTitle: { marginBottom: spacing.xs },
  firstFormLabel: { marginTop: 0 },
  rangeDialogContent: { paddingHorizontal: spacing.xl, paddingTop: spacing.xxl, paddingBottom: spacing.xl },
  rangeModeSwitch: { flexDirection: 'row', padding: 3, borderRadius: radii.md, marginBottom: spacing.lg },
  rangeModeChoice: { flex: 1, minHeight: 30, alignItems: 'center', justifyContent: 'center', borderRadius: radii.sm },
  rangeModeChoiceActive: { backgroundColor: colors.primary },
  rangeModeChoiceText: { color: colors.textSecondary, fontSize: 12 },
  rangeModeChoiceTextActive: { color: '#FFFFFF', fontWeight: '700' },
  yearWheel: { height: YEAR_WHEEL_ITEM_HEIGHT * 5, overflow: 'hidden', borderRadius: radii.md },
  yearWheelSelection: { position: 'absolute', zIndex: 0, top: YEAR_WHEEL_ITEM_HEIGHT * 2, left: spacing.sm, right: spacing.sm, height: YEAR_WHEEL_ITEM_HEIGHT, borderRadius: radii.md, backgroundColor: colors.primarySoft },
  rangeApply: { marginTop: spacing.lg },
  formLabel: { marginTop: spacing.md, marginBottom: spacing.sm, fontSize: 12 },
  categoryBar: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  categoryRow: { minHeight: buttonMetrics.minimumTouchTarget, alignItems: 'center', gap: spacing.xs },
  categoryChoice: { gap: spacing.xs, paddingHorizontal: spacing.sm },
  categoryChoiceText: { maxWidth: 132, fontSize: 12 },
  newChoiceText: { color: colors.primary, fontSize: 12, fontWeight: '700' },
  input: { minHeight: 46, paddingHorizontal: spacing.md, borderRadius: radii.md, fontSize: 13 },
  noteInput: { minHeight: 92, paddingTop: spacing.md },
  dateRow: { flexDirection: 'row', gap: spacing.md },
  dateField: { flex: 1 },
  dateButton: { minHeight: 40, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.md, borderRadius: radii.md },
  dateButtonText: { fontSize: 13, flexShrink: 1 },
  dateButtonAction: { color: colors.primary, fontSize: 17, fontWeight: '700' },
  sheetPrimary: { marginTop: spacing.xl },
  sheetCancel: { minHeight: 44, alignItems: 'center', justifyContent: 'center', marginTop: spacing.sm },
  sheetCancelText: { fontSize: 11 },
  disabledText: { opacity: 0.32 },
  managerSection: { marginTop: spacing.xl, marginBottom: spacing.xs, fontFamily: fonts.serif, fontSize: 14, fontWeight: '600' },
  managerRow: { minHeight: 52, flexDirection: 'row', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth },
  managerSwatch: { width: 18, height: 18, borderRadius: 6 },
  managerName: { flex: 1, marginLeft: spacing.md, fontSize: 12 },
  managerAction: { fontSize: 12 },
  managerEmpty: { paddingVertical: spacing.md, fontSize: 12 },
});
