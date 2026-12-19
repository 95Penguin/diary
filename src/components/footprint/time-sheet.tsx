import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { NUMBER_WHEEL_ITEM_HEIGHT, NumberWheelColumn } from '@/components/number-wheel-column';
import { DateStep } from '@/components/summary-date-sheet';
import { BottomSheet } from '@/components/ui/bottom-sheet';
import { ButtonLabel, PrimaryButton, SecondaryButton } from '@/components/ui/buttons';
import { PeriodTabs } from '@/components/ui/period-tabs';
import { useAppPreferences } from '@/preferences/app-preferences';
import { fonts, radii, spacing } from '@/theme/tokens';
import { localDateKey } from '@/utils/entry-time-range';
import { isValidFootprintRange } from '@/utils/footprint';
import { footprintTimeRange, type FootprintTime } from '@/utils/footprint-time';
import { FIRST_SUMMARY_YEAR, summaryDate } from '@/utils/summary-navigation';

type Props = {
  value: FootprintTime;
  today: Date;
  onSelect: (value: FootprintTime) => void;
  onClose: () => void;
};

const modes = [
  { value: 'all', label: '全部' }, { value: 'year', label: '按年' },
  { value: 'month', label: '按月' }, { value: 'range', label: '自定义' },
] as const;
const rows = 3;
const wheelHeight = NUMBER_WHEEL_ITEM_HEIGHT * rows;

function useValues(first: number, last: number) {
  return useMemo(() => Array.from({ length: last - first + 1 }, (_, i) => first + i), [first, last]);
}

export function FootprintTimeSheet({ value, today, onClose, onSelect }: Props) {
  const { readingTheme: theme } = useAppPreferences();
  const { width, fontScale } = useWindowDimensions();
  const now = localDateKey(today);
  const [mode, setMode] = useState(value.kind);
  const [endpoint, setEndpoint] = useState<'start' | 'end'>('start');
  const [cursor, setCursor] = useState(() => {
    const range = footprintTimeRange(value);
    return {
      year: value.kind === 'year' ? value.year : Number((range?.start ?? now).slice(0, 4)),
      month: value.kind === 'month' ? value.month : (range?.start ?? now).slice(0, 7),
      start: range?.start ?? now.slice(0, 7) + '-01',
      end: range && range.end < now ? range.end : now,
    };
  });
  const range = mode === 'range';
  const editing = range ? cursor[endpoint] : cursor.month;
  const year = mode === 'year' ? cursor.year : Number(editing.slice(0, 4));
  const month = Number(editing.slice(5, 7));
  const day = Number(editing.slice(8));
  const lastYear = today.getFullYear();
  const lastMonth = year === lastYear ? today.getMonth() + 1 : 12;
  const lastDay = year === lastYear && month === lastMonth ? today.getDate() : new Date(year, month, 0).getDate();
  const years = useValues(FIRST_SUMMARY_YEAR, lastYear);
  const months = useValues(1, lastMonth);
  const days = useValues(1, lastDay);
  const available = width - spacing.xl * 2;
  const compact = available < (range ? 210 : 150) * fontScale;
  const steps = fontScale > 1.65 || available < (range ? 150 : 105) * fontScale;
  const valid = !range || isValidFootprintRange(cursor.start, cursor.end);

  function change(unit: '年' | '月' | '日', number: number) {
    setCursor(previous => {
      if (mode === 'year') return { ...previous, year: number };
      const target = range ? endpoint : 'month';
      const [y, m, d = 1] = previous[target].split('-').map(Number);
      const next = summaryDate(unit === '年' ? number : y, unit === '月' ? number : m, unit === '日' ? number : d, today);
      return { ...previous, [target]: localDateKey(next).slice(0, range ? 10 : 7) };
    });
  }

  function confirm() {
    if (!valid) return;
    if (mode === 'year') onSelect({ kind: mode, year: cursor.year });
    else if (mode === 'month') onSelect({ kind: mode, month: cursor.month });
    else if (mode === 'range') onSelect({ kind: mode, start: cursor.start, end: cursor.end });
    else onSelect({ kind: 'all' });
  }

  function shortcut(kind: 'year' | 'month') {
    const label = kind === 'year' ? '今年' : '本月';
    return <SecondaryButton style={styles.quick} onPress={() => {
      setCursor(previous => kind === 'year' ? { ...previous, year: lastYear } : { ...previous, month: now.slice(0, 7) });
      setMode(kind);
    }}><ButtonLabel tone="secondary">{label}</ButtonLabel></SecondaryButton>;
  }

  function field(label: '年' | '月' | '日', values: number[], selected: number) {
    const set = (next: number) => change(label, next);
    if (steps) return <DateStep label={label} minimum={values[0]} maximum={values[values.length - 1]} value={selected} onSelect={set} />;
    return <View style={{ flex: label === '年' ? 1.5 : 1 }}>
      <NumberWheelColumn visibleRows={rows} values={values} selected={selected}
        suffix={compact ? '' : label} onSelect={set} />
    </View>;
  }

  return <BottomSheet visible onClose={onClose} backgroundColor={theme.background} scrollable
    contentHeight={mode === 'all' ? 270 : range ? (steps ? 500 : 448) : 392}
    contentContainerStyle={styles.sheet}>
    <View style={styles.row}>
      <Pressable accessibilityRole="button" hitSlop={8} onPress={onClose}>
        <Text style={[styles.cancel, { color: theme.secondary }]}>取消</Text>
      </Pressable>
      <Text accessibilityRole="header" style={[styles.title, { color: theme.text }]}>足迹时间</Text>
      <View style={styles.spacer} />
    </View>
    <PeriodTabs options={modes} selected={mode} onSelect={setMode} />
    {range ? <View style={[styles.row, steps && styles.stack]}>
      {(['start', 'end'] as const).map(side => {
        const active = side === endpoint;
        const label = side === 'start' ? '开始日期' : '结束日期';
        const text = cursor[side].replace(/-/g, '.');
        return <Pressable key={side} accessibilityRole="button" accessibilityLabel={label + '，' + text}
          accessibilityState={{ selected: active }} onPress={() => setEndpoint(side)}
          style={[styles.date, !steps && styles.quick, { backgroundColor: theme.surface, borderColor: active ? theme.accent : theme.surface }]}>
          <Text style={[styles.label, { color: theme.secondary }]}>{label}</Text>
          <Text style={[styles.dateText, { color: active ? theme.accent : theme.text }]}>{text}</Text>
        </Pressable>;
      })}
    </View> : <View style={styles.row}>{shortcut('year')}{shortcut('month')}</View>}
    {mode !== 'all' && <View key={range ? endpoint : mode} style={steps ? styles.steps : styles.wheels}>
      {!steps && <View pointerEvents="none" style={[styles.selection, { backgroundColor: theme.surface }]} />}
      {field('年', years, year)}
      {mode !== 'year' && field('月', months, month)}
      {range && field('日', days, day)}
    </View>}
    {!valid && <Text accessibilityRole="alert" style={[styles.alert, { color: theme.danger }]}>结束日期不能早于开始日期</Text>}
    <PrimaryButton disabled={!valid} accessibilityState={{ disabled: !valid }} onPress={confirm}>
      <ButtonLabel>{mode === 'all' ? '查看全部足迹' : '查看足迹'}</ButtonLabel>
    </PrimaryButton>
  </BottomSheet>;
}

const styles = StyleSheet.create({
  sheet: { gap: spacing.md, paddingTop: spacing.xl, paddingHorizontal: spacing.xl, paddingBottom: spacing.md },
  row: { flexDirection: 'row', gap: spacing.sm, alignItems: 'center', minHeight: 44 },
  title: { flex: 1, textAlign: 'center', fontFamily: fonts.serif, fontSize: 16, fontWeight: '600' },
  cancel: { minWidth: 48, fontSize: 13, fontWeight: '600' },
  spacer: { width: 48 },
  quick: { flex: 1 },
  stack: { flexDirection: 'column', alignItems: 'stretch' },
  date: { alignItems: 'center', borderWidth: 1, paddingVertical: spacing.sm, borderRadius: radii.md },
  label: { fontSize: 10 },
  dateText: { fontSize: 13, fontWeight: '600' },
  steps: { gap: spacing.xs },
  wheels: { height: wheelHeight, flexDirection: 'row' },
  selection: { position: 'absolute', left: 0, right: 0, top: (wheelHeight - NUMBER_WHEEL_ITEM_HEIGHT) / 2, height: NUMBER_WHEEL_ITEM_HEIGHT, borderRadius: radii.md },
  alert: { textAlign: 'center', fontSize: 12 },
});
