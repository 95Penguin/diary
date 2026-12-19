import { router } from 'expo-router';
import { dayRoute, reviewDate } from '@/utils/review-navigation';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Animated, FlatList, PanResponder, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Modal } from '@/components/ui/modal';
import { useSQLiteContext } from 'expo-sqlite';
import { EmptyState } from '@/components/empty-state';
import { EntryCard } from '@/components/entry-card';
import { getCalendarOrder, listCalendarMonthCounts, listEntriesForDate, saveCalendarOrder } from '@/database/journal-repository';
import type { Entry } from '@/domain/journal';
import { colors, fonts, radii, spacing } from '@/theme/tokens';
import { lunarDayLabel } from '@/utils/lunar';
import { useAppPreferences } from '@/preferences/app-preferences';

function CalendarViewComponent({ todayKey, refreshKey, selected, onSelect, onOpen, onLongPress }: { todayKey: string; refreshKey: number; selected: string; onSelect: (date: string) => void; onOpen: (entry: Entry) => void; onLongPress: (entry: Entry) => void }) {
  const db = useSQLiteContext();
  const { readingTheme } = useAppPreferences();
  const now = useMemo(() => new Date(todayKey + 'T12:00:00'), [todayKey]);
  const [calendarWidth, setCalendarWidth] = useState(0);
  const [calendarOrder, setCalendarOrder] = useState<'asc' | 'desc'>('asc');
  const [monthPickerVisible, setMonthPickerVisible] = useState(false);
  const [pickerYear, setPickerYear] = useState(now.getFullYear());
  const monthPickerYearsRef = useRef<ScrollView>(null);
  const [monthCounts, setMonthCounts] = useState<Record<string, number>>({});
  const [selectedEntries, setSelectedEntries] = useState<Entry[]>([]);
  const [loadedDate, setLoadedDate] = useState<string | null>(null);
  const [failedMonth, setFailedMonth] = useState<string | null>(null);
  const [failedDate, setFailedDate] = useState<string | null>(null);
  const dateLoadError = failedDate === selected;
  const [calendarRetry, setCalendarRetry] = useState(0);
  const [monthTransition] = useState(() => new Animated.Value(1));
  const [monthDirection, setMonthDirection] = useState(1);
  const monthTransitionReady = useRef(false);
  useEffect(() => {
    let active = true;
    void getCalendarOrder(db).then((order) => { if (active) setCalendarOrder(order); })
      .catch(() => { /* Keep the default order if no preference can be read. */ });
    return () => { active = false; };
  }, [db]);
  const selectedMonth = selected.slice(0, 7);
  const monthLoadError = failedMonth === selectedMonth;
  const month = useMemo(() => new Date(selectedMonth + '-01T12:00:00'), [selectedMonth]);
  const year = month.getFullYear(); const monthIndex = month.getMonth();
  useEffect(() => {
    if (!monthTransitionReady.current) { monthTransitionReady.current = true; return; }
    monthTransition.stopAnimation();
    monthTransition.setValue(0);
    Animated.timing(monthTransition, { toValue: 1, duration: 180, useNativeDriver: true }).start();
  }, [selectedMonth, monthTransition]);
  useEffect(() => {
    if (refreshKey === 0) return;
    const start = new Date(year, monthIndex, 1);
    const end = new Date(year, monthIndex + 1, 1);
    let active = true;
    void listCalendarMonthCounts(db, start.toISOString(), end.toISOString()).then((counts) => {
      if (active) { setMonthCounts(counts); setFailedMonth(null); }
    }).catch(() => { if (active) setFailedMonth(selectedMonth); });
    return () => { active = false; };
  }, [calendarRetry, db, monthIndex, refreshKey, selectedMonth, year]);
  useEffect(() => {
    if (refreshKey === 0) return;
    let active = true;
    void listEntriesForDate(db, selected, 'card').then((items) => {
      if (active) {
        setSelectedEntries(items);
        setLoadedDate(selected);
        setFailedDate(null);
      }
    }).catch(() => { if (active) setFailedDate(selected); });
    return () => { active = false; };
  }, [calendarRetry, db, refreshKey, selected]);
  const cells = useMemo(() => {
    const firstWeekday = (month.getDay() + 6) % 7;
    const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
    const cellCount = Math.ceil((firstWeekday + daysInMonth) / 7) * 7;
    return Array.from({ length: cellCount }, (_, index) => {
      const day = index - firstWeekday + 1;
      if (day < 1 || day > daysInMonth) return null;
      const key = `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      return { day, key, lunar: lunarDayLabel(year, monthIndex + 1, day) };
    });
  }, [month, monthIndex, year]);
  const dateLoading = loadedDate !== selected;
  const orderedSelectedEntries = useMemo(() => {
    if (dateLoading) return [];
    return calendarOrder === 'asc' ? selectedEntries
      : [...selectedEntries].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
  }, [calendarOrder, dateLoading, selectedEntries]);
  const awayFromToday = selected !== todayKey;

  const changeMonth = useCallback((delta: number) => {
    setMonthDirection(delta < 0 ? -1 : 1);
    const nextMonth = new Date(year, monthIndex + delta, 1);
    onSelect(`${nextMonth.getFullYear()}-${String(nextMonth.getMonth() + 1).padStart(2, '0')}-01`);
  }, [year, monthIndex, onSelect]);

  function jumpToMonth(targetYear: number, targetMonth: number) {
    setMonthDirection((targetYear - year) * 12 + targetMonth - monthIndex < 0 ? -1 : 1);
    onSelect(`${targetYear}-${String(targetMonth + 1).padStart(2, '0')}-01`);
    setMonthPickerVisible(false);
  }

  function toggleCalendarOrder() {
    const next = calendarOrder === 'asc' ? 'desc' : 'asc';
    setCalendarOrder(next);
    void saveCalendarOrder(db, next).catch(() => setCalendarOrder(calendarOrder));
  }

  const monthSwipeResponder = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_, gesture) => (
      Math.abs(gesture.dx) > 12
      && Math.abs(gesture.dx) > Math.abs(gesture.dy) * 1.35
    ),
    onPanResponderRelease: (_, gesture) => {
      const intentionalSwipe = Math.abs(gesture.dx) >= 48 || (Math.abs(gesture.vx) >= 0.45 && Math.abs(gesture.dx) >= 24);
      if (intentionalSwipe) changeMonth(gesture.dx < 0 ? 1 : -1);
    },
    onPanResponderTerminationRequest: () => true,
  }), [changeMonth]);

  const cellSize = Math.floor(calendarWidth / 7);
  const monthTransitionStyle = {
    opacity: monthTransition.interpolate({ inputRange: [0, 1], outputRange: [0.82, 1] }),
    transform: [{ translateX: monthTransition.interpolate({ inputRange: [0, 1], outputRange: [monthDirection * 16, 0] }) }],
  };

  const calendarHeader = <><View style={styles.monthHeader}>
      <Pressable accessibilityLabel="上个月" onPress={() => changeMonth(-1)} style={[styles.monthButton, { backgroundColor: readingTheme.surface }]}><View style={[styles.monthArrow, styles.monthArrowLeft, { borderColor: readingTheme.text }]} /></Pressable>
      <View style={styles.monthCenter}><Pressable accessibilityLabel={`选择年月，当前 ${year} 年 ${monthIndex + 1} 月`} onPress={() => { setPickerYear(year); setMonthPickerVisible(true); }} style={styles.monthTitleButton}><Text style={[styles.monthTitle, { color: readingTheme.text }]}>{year} 年 {monthIndex + 1} 月</Text></Pressable>{awayFromToday ? <Pressable accessibilityLabel="回到今天" onPress={() => { onSelect(todayKey); }} style={[styles.todayButton, { backgroundColor: readingTheme.surface }]}><Text style={[styles.todayText, { color: readingTheme.accent }]}>今天</Text></Pressable> : null}</View>
      <Pressable accessibilityLabel="下个月" onPress={() => changeMonth(1)} style={[styles.monthButton, { backgroundColor: readingTheme.surface }]}><View style={[styles.monthArrow, styles.monthArrowRight, { borderColor: readingTheme.text }]} /></Pressable>
    </View>
    {monthLoadError ? <Pressable onPress={() => setCalendarRetry((value) => value + 1)} style={styles.calendarFailure}><Text style={styles.calendarFailureText}>月份标记暂时无法刷新　重试</Text></Pressable> : null}
    <Animated.View accessibilityLabel="日历，可左右滑动切换月份" {...monthSwipeResponder.panHandlers} style={[styles.calendarBoard, monthTransitionStyle]} onLayout={(event) => setCalendarWidth(event.nativeEvent.layout.width)}>
      {cellSize > 0 ? <>
        <View style={[styles.weekRow, { width: cellSize * 7 }]}>{['一','二','三','四','五','六','日'].map((item) => <Text allowFontScaling={false} key={item} style={[styles.weekLabel, { width: cellSize, color: readingTheme.secondary }]}>{item}</Text>)}</View>
        <View style={[styles.grid, { width: cellSize * 7 }]}>{cells.map((cell, index) => {
          if (!cell) return <View key={`empty-${index}`} style={[styles.dayCell, { width: cellSize, height: cellSize }]} />;
          const count = monthCounts[cell.key] ?? 0; const active = selected === cell.key;
          return <Pressable key={cell.key} onPress={() => onSelect(cell.key)} style={[styles.dayCell, { width: cellSize, height: cellSize }]}>
            <View style={[styles.dayCellInner, active ? { backgroundColor: colors.primary, borderRadius: 20, overflow: 'hidden' } : null]}><Text allowFontScaling={false} style={[styles.dayNumber, { color: readingTheme.text }, active && styles.dayNumberActive]}>{cell.day}</Text><Text allowFontScaling={false} style={[styles.lunarDay, { color: readingTheme.secondary }, active && styles.lunarDayActive]}>{cell.lunar}</Text>{count > 0 ? <View style={[styles.dayDot, active && styles.dayDotActive]} /> : null}</View>
          </Pressable>;
        })}</View>
      </> : null}
    </Animated.View>
    <View style={[styles.selectedHeader, { borderTopColor: readingTheme.border }]}>
      <Text style={[styles.selectedCount, { color: readingTheme.secondary }]}>{dateLoading ? (dateLoadError ? '读取失败' : '读取中…') : `${orderedSelectedEntries.length} 条记录`}</Text>
      {reviewDate(selected, todayKey) && <Pressable accessibilityRole="button" hitSlop={7}
        onPress={() => router.push(dayRoute(selected))}><Text style={[styles.selectedCount, { color: readingTheme.accent }]}>日期详情 ›</Text></Pressable>}
      {orderedSelectedEntries.length > 1 ? <Pressable accessibilityLabel={`当前${calendarOrder === 'asc' ? '正序' : '倒序'}，点击切换`} hitSlop={8} onPress={toggleCalendarOrder} style={[styles.calendarOrderButton, { backgroundColor: readingTheme.surface }]}><Text style={[styles.calendarOrderText, { color: readingTheme.accent }]}>{calendarOrder === 'asc' ? '正序' : '倒序'}</Text><View style={styles.calendarOrderChevron} /></Pressable> : null}
    </View>{dateLoadError ? <Pressable onPress={() => setCalendarRetry((value) => value + 1)} style={styles.calendarFailure}><Text style={styles.calendarFailureText}>这一天暂时没有加载出来，点按重试</Text></Pressable> : null}</>;

  return <><FlatList
    data={orderedSelectedEntries}
    keyExtractor={(entry) => entry.id}
    renderItem={({ item }) => <EntryCard entry={item} onPress={onOpen} onLongPress={onLongPress} />}
    ListHeaderComponent={calendarHeader}
    ListEmptyComponent={dateLoading && !dateLoadError ? <ActivityIndicator style={styles.pageLoader} color={readingTheme.accent} /> : dateLoadError ? null : <EmptyState title="这一天还没有记录" description="可以修改日期，补记发生过的事情。" />}
    contentContainerStyle={styles.calendar}
    showsVerticalScrollIndicator={false}
    initialNumToRender={5}
    maxToRenderPerBatch={4}
    windowSize={5}
    removeClippedSubviews={Platform.OS === 'android'}
  />{monthPickerVisible && <Modal visible transparent animationType="fade" onRequestClose={() => setMonthPickerVisible(false)} onShow={() => {
    const index = pickerYear - (now.getFullYear() - 50);
    requestAnimationFrame(() => monthPickerYearsRef.current?.scrollTo({ x: Math.max(0, index * 66), animated: false }));
  }}><Pressable accessibilityRole="button" accessibilityLabel="关闭年月选择" onPress={() => setMonthPickerVisible(false)} style={styles.monthPickerOverlay}><Pressable accessibilityRole="none" onPress={(event) => event.stopPropagation()} style={[styles.monthPickerModal, { backgroundColor: readingTheme.background }]}><View style={styles.monthPicker}><Text style={[styles.monthPickerTitle, { color: readingTheme.text }]}>跳转到年月</Text><ScrollView ref={monthPickerYearsRef} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.monthPickerYears}>{Array.from({ length: 51 }, (_, index) => now.getFullYear() - 50 + index).map((itemYear) => <Pressable accessibilityRole="radio" accessibilityState={{ checked: pickerYear === itemYear }} key={itemYear} onPress={() => setPickerYear(itemYear)} style={[styles.monthPickerYear, { backgroundColor: readingTheme.surface }, pickerYear === itemYear && styles.monthPickerYearActive]}><Text style={[styles.monthPickerYearText, { color: readingTheme.secondary }, pickerYear === itemYear && styles.monthPickerYearTextActive]}>{itemYear}</Text></Pressable>)}</ScrollView><View style={styles.monthPickerGrid}>{Array.from({ length: 12 }, (_, index) => <Pressable accessibilityLabel={`${pickerYear} 年 ${index + 1} 月`} key={index} onPress={() => jumpToMonth(pickerYear, index)} style={[styles.monthPickerMonth, { backgroundColor: readingTheme.surface }, pickerYear === year && index === monthIndex && styles.monthPickerMonthActive]}><Text style={[styles.monthPickerMonthText, { color: readingTheme.text }, pickerYear === year && index === monthIndex && styles.monthPickerMonthTextActive]}>{index + 1} 月</Text></Pressable>)}</View><View style={styles.monthPickerActions}><Pressable onPress={() => { onSelect(todayKey); setMonthPickerVisible(false); }}><Text style={[styles.monthPickerToday, { color: readingTheme.accent }]}>回到今天</Text></Pressable><Pressable onPress={() => setMonthPickerVisible(false)}><Text style={[styles.monthPickerCancel, { color: readingTheme.secondary }]}>取消</Text></Pressable></View></View></Pressable></Pressable></Modal>}</>;
}

export const CalendarView = memo(CalendarViewComponent);

const styles = StyleSheet.create({
  pageLoader: { marginVertical: spacing.lg },
  calendar: { paddingHorizontal: spacing.md, paddingBottom: spacing.xxxl },
  monthHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  monthButton: { width: 30, height: 30, alignItems: 'center', justifyContent: 'center', borderRadius: radii.pill, backgroundColor: colors.surfaceMuted },
  monthArrow: { width: 9, height: 9, borderLeftWidth: 2, borderBottomWidth: 2, borderColor: colors.text },
  monthArrowLeft: { transform: [{ rotate: '45deg' }] },
  monthArrowRight: { transform: [{ rotate: '225deg' }] },
  monthCenter: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm }, monthTitleButton: { minHeight: 36, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 3 }, monthTitle: { fontFamily: fonts.serif, fontSize: 18, lineHeight: 28, fontWeight: '600', includeFontPadding: false },
  todayButton: { paddingHorizontal: spacing.sm, paddingVertical: 4, borderRadius: radii.pill, backgroundColor: colors.primarySoft }, todayText: { color: colors.primary, fontSize: 9, fontWeight: '700' },
  calendarBoard: { width: '100%', alignItems: 'center' },
  weekRow: { flexDirection: 'row', marginTop: spacing.xs }, weekLabel: { color: colors.textFaint, fontFamily: fonts.sans, textAlign: 'center', fontSize: 11 },
  grid: { flexDirection: 'row', flexWrap: 'wrap' },
  dayCell: { alignItems: 'center', justifyContent: 'center' }, dayCellInner: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center', borderRadius: 20, overflow: 'hidden' },
  dayNumber: { color: colors.text, fontFamily: fonts.sans, fontSize: 13, lineHeight: 17 }, dayNumberActive: { color: '#FFFFFF' },
  lunarDay: { color: colors.textFaint, fontFamily: fonts.sans, fontSize: 8, lineHeight: 11 }, lunarDayActive: { color: '#E8F0EB' },
  dayDot: { position: 'absolute', bottom: 1, alignSelf: 'center', width: 4, height: 4, borderRadius: 2, backgroundColor: colors.primary }, dayDotActive: { backgroundColor: '#FFFFFF' },
  selectedHeader: { minHeight: 34, marginTop: spacing.xs, paddingTop: spacing.sm, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  selectedCount: { color: colors.textSecondary, fontFamily: fonts.sans, fontSize: 11, lineHeight: 16, includeFontPadding: false },
  calendarFailure: { alignItems: 'center', marginVertical: spacing.xs, paddingVertical: spacing.sm, borderRadius: radii.md, backgroundColor: colors.primarySoft }, calendarFailureText: { color: colors.primary, fontSize: 11 },
  calendarOrderButton: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: spacing.sm, paddingVertical: 4, borderRadius: radii.pill, backgroundColor: colors.surfaceMuted },
  calendarOrderText: { color: colors.primary, fontSize: 11, lineHeight: 14 },
  calendarOrderChevron: { width: 5, height: 5, marginTop: -2, borderRightWidth: 1.25, borderBottomWidth: 1.25, borderColor: colors.primary, transform: [{ rotate: '45deg' }] },
  monthPickerOverlay: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xl, backgroundColor: colors.overlay }, monthPickerModal: { width: '100%', maxWidth: 380, maxHeight: 520, borderRadius: radii.lg, overflow: 'hidden' }, monthPicker: { width: '100%', alignSelf: 'center', paddingHorizontal: spacing.xl, paddingTop: spacing.xl, paddingBottom: spacing.sm }, monthPickerTitle: { fontFamily: fonts.serif, fontSize: 18, fontWeight: '600', textAlign: 'center' }, monthPickerYears: { gap: spacing.xs, paddingVertical: spacing.lg }, monthPickerYear: { minWidth: 58, minHeight: 34, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.sm, borderRadius: radii.pill }, monthPickerYearActive: { backgroundColor: colors.primary }, monthPickerYearText: { fontSize: 11 }, monthPickerYearTextActive: { color: '#FFFFFF', fontWeight: '700' }, monthPickerGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }, monthPickerMonth: { width: '22%', minHeight: 42, flexGrow: 1, alignItems: 'center', justifyContent: 'center', borderRadius: radii.md }, monthPickerMonthActive: { backgroundColor: colors.primary }, monthPickerMonthText: { fontSize: 12 }, monthPickerMonthTextActive: { color: '#FFFFFF', fontWeight: '700' }, monthPickerActions: { minHeight: 42, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: spacing.md, paddingHorizontal: spacing.sm }, monthPickerToday: { color: colors.primary, fontSize: 12, fontWeight: '700' }, monthPickerCancel: { fontSize: 12 },
});
