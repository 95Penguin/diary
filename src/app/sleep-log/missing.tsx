import DateTimePicker, { type DateTimePickerEvent } from '@react-native-community/datetimepicker';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useMemo, useRef, useState } from 'react';
import { FlatList, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { EmptyState, LoadError, PageLoading } from '@/components/empty-state';
import { NUMBER_WHEEL_ITEM_HEIGHT, NumberWheelColumn } from '@/components/number-wheel-column';
import { BottomSheet } from '@/components/ui/bottom-sheet';
import { ButtonLabel, PrimaryButton } from '@/components/ui/buttons';
import { PageHeader } from '@/components/ui/page-header';
import { createSleepRecord, getSleepRecordBounds, listSleepRecords, SLEEP_DAY_START_HOUR, sleepNightDate } from '@/database/sleep-repository';
import { useSleepNight } from '@/hooks/use-sleep-night';
import { useAppPreferences } from '@/preferences/app-preferences';
import { fonts, radii, spacing } from '@/theme/tokens';
import { localDateKey, parseLocalDateKey } from '@/utils/entry-time-range';
import { missingNights, shiftNight, timeOnNight } from '@/utils/sleep-statistics';

const hours = Array.from({ length: 24 }, (_, i) => (i + SLEEP_DAY_START_HOUR) % 24);
const minutes = Array.from({ length: 60 }, (_, i) => i);
const readable = (key: string) => key.replace(/-/g, '/');

function AddNight({ night, onClose, onSaved }: { night: string; onClose: () => void; onSaved: () => void }) {
  const { readingTheme: theme } = useAppPreferences();
  const db = useSQLiteContext();
  const [hour, setHour] = useState(0);
  const [minute, setMinute] = useState(0);
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const [error, setError] = useState('');
  const date = timeOnNight(night, hour, minute);
  async function save() {
    if (busy.current || !date) return;
    if (night >= sleepNightDate(new Date()) || sleepNightDate(date) !== night) {
      setError('夜晚日期已变化，请返回并重新选择。');
      return;
    }
    busy.current = true;
    setSaving(true);
    try {
      await createSleepRecord(db, date.toISOString());
      onSaved();
    } catch {
      busy.current = false;
      setSaving(false);
      setError('未能保存，请检查这一晚是否已有记录。');
    }
  }
  return <BottomSheet visible onClose={() => { if (!busy.current) onClose(); }} scrollable contentHeight={400}
    backgroundColor={theme.background} contentContainerStyle={styles.sheet}>
    <Text style={[styles.title, { color: theme.text }]}>补记 {readable(night)} 夜</Text>
    <View pointerEvents={saving ? 'none' : 'auto'} style={styles.wheels}>
      <View pointerEvents="none" style={[styles.selection, { backgroundColor: theme.surface }]} />
      <NumberWheelColumn values={hours} selected={hour} suffix="时" onSelect={setHour} />
      <NumberWheelColumn values={minutes} selected={minute} suffix="分" onSelect={setMinute} />
    </View>
    <Text accessibilityLiveRegion="polite" style={[styles.preview, { color: date ? theme.accent : theme.danger }]}>
      {date ? `实际入睡时间　${readable(localDateKey(date))} ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}` : '当地没有这个时间，请重新选择'}
    </Text>
    {error && <Text accessibilityRole="alert" style={{ color: theme.danger }}>{error}</Text>}
    <PrimaryButton disabled={saving || !date} onPress={() => void save()}><ButtonLabel>{saving ? '正在保存' : '保存补记'}</ButtonLabel></PrimaryButton>
  </BottomSheet>;
}

export default function MissingSleepScreen() {
  const db = useSQLiteContext();
  const { readingTheme: theme } = useAppPreferences();
  const active = useSleepNight();
  const last = shiftNight(active, -1);
  const params = useLocalSearchParams<{ start?: string; end?: string }>();
  const [start, setStart] = useState(() => params.start && parseLocalDateKey(params.start) ? params.start : last.slice(0, 7) + '-01');
  const [end, setEnd] = useState(() => params.end && parseLocalDateKey(params.end) ? params.end : last);
  const [editing, setEditing] = useState<'start' | 'end' | null>(null);
  const [night, setNight] = useState<string | null>(null);
  const [first, setFirst] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [loaded, setLoaded] = useState<{ start: string; end: string; gaps: string[] } | null>(null);
  const [saved, setSaved] = useState('');
  const from = first && first > start ? first : start;
  const through = end < last ? end : last;
  const ready = loaded && loaded.start === start && loaded.end === through;
  useFocusEffect(useCallback(() => {
    void retry;
    let current = true;
    setFailed(false);
    async function load() {
      try {
        const firstKey = (await getSleepRecordBounds(db))?.first_date ?? null;
        const lower = firstKey && firstKey > start ? firstKey : start;
        const rows = !firstKey || lower > through ? [] : await listSleepRecords(db, lower, shiftNight(through, 1));
        if (!current) return;
        setFirst(firstKey);
        setLoaded({ start, end: through, gaps: missingNights(rows, lower, through, firstKey, active).reverse() });
      } catch { if (current) setFailed(true); }
    }
    void load();
    return () => { current = false; };
  }, [db, start, through, active, retry]));

  function changeRange(event: DateTimePickerEvent, selected?: Date) {
    if (Platform.OS !== 'ios' || event.type === 'dismissed') setEditing(null);
    if (!selected || event.type === 'dismissed') return;
    setSaved('');
    const key = localDateKey(selected);
    if (editing === 'start') setStart(key);
    else setEnd(key);
  }
  const pickerDates = useMemo(() => ({
    start: new Date(from + 'T12:00:00'), end: new Date(through + 'T12:00:00'),
  }), [from, through]);
  const available = first && from <= through;
  return <SafeAreaView edges={['top', 'bottom']} style={[styles.safe, { backgroundColor: theme.background }]}>
    <PageHeader title="未记录日期" />
    {failed ? <LoadError title="暂时无法检查睡眠记录" onRetry={() => setRetry(v => v + 1)} /> : !ready ? <PageLoading />
      : !available ? <EmptyState title="这段时间还没有可检查的夜晚" />
      : <>
        <View style={styles.header}>
          <View style={styles.range}>
            {(['start', 'end'] as const).map(side => <Pressable key={side} accessibilityRole="button"
              onPress={() => setEditing(editing === side ? null : side)} style={[styles.date, { backgroundColor: theme.surface }]}>
              <Text style={[styles.small, { color: theme.secondary }]}>{side === 'start' ? '开始日期' : '结束日期'}</Text>
              <Text style={[styles.key, { color: theme.accent }]}>{readable(side === 'start' ? from : through)}</Text>
            </Pressable>)}
          </View>
          {editing && <DateTimePicker mode="date" value={pickerDates[editing]} display={Platform.OS === 'ios' ? 'compact' : 'default'}
            minimumDate={editing === 'start' ? new Date(first + 'T00:00:00') : pickerDates.start}
            maximumDate={editing === 'start' ? pickerDates.end : new Date(last + 'T23:59:59')} onChange={changeRange} />}
          <Text style={[styles.small, { color: theme.secondary }]}>从首次记录起，只检查已结束的夜晚。</Text>
          <Text accessibilityLiveRegion="polite" style={[styles.key, { color: theme.text }]}>
            {saved && `已补记 ${readable(saved)} 夜 · `}缺少 {loaded.gaps.length} 晚
          </Text>
        </View>
        <FlatList data={loaded.gaps} keyExtractor={item => item} contentContainerStyle={styles.list}
          ListEmptyComponent={<EmptyState compact title="这段时间每晚都有记录" />}
          renderItem={({ item }) => <Pressable accessibilityRole="button" onPress={() => setNight(item)}
            style={[styles.row, { borderBottomColor: theme.border }]}>
            <Text style={[styles.key, { color: theme.text }]}>{readable(item)} 夜</Text>
            <Text style={[styles.key, { color: theme.accent }]}>补记</Text>
          </Pressable>} />
      </>}
    {night && <AddNight night={night} onClose={() => setNight(null)} onSaved={() => {
      setSaved(night);
      setNight(null);
      setLoaded(value => value ? { ...value, gaps: value.gaps.filter(key => key !== night) } : value);
    }} />}
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  sheet: { paddingTop: spacing.xxl, paddingHorizontal: spacing.xl, gap: spacing.lg },
  title: { fontFamily: fonts.serif, fontSize: 16, fontWeight: '600', textAlign: 'center' },
  wheels: { flexDirection: 'row', height: NUMBER_WHEEL_ITEM_HEIGHT * 4, overflow: 'hidden' },
  selection: { position: 'absolute', left: 0, right: 0, top: NUMBER_WHEEL_ITEM_HEIGHT * 1.5, height: NUMBER_WHEEL_ITEM_HEIGHT, borderRadius: radii.md },
  preview: { fontSize: 13, textAlign: 'center', fontWeight: '600' },
  header: { gap: spacing.md, paddingHorizontal: spacing.xl, paddingVertical: spacing.md },
  range: { flexDirection: 'row', gap: spacing.sm },
  date: { flex: 1, gap: spacing.xs, borderRadius: radii.md, padding: spacing.md },
  small: { fontSize: 11 },
  key: { fontSize: 13, fontWeight: '600', fontVariant: ['tabular-nums'] },
  list: { paddingHorizontal: spacing.xl, paddingBottom: spacing.xl },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', minHeight: 50, borderBottomWidth: StyleSheet.hairlineWidth },
});
