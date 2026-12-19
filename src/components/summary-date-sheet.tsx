import { useMemo, useState } from 'react';
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { NUMBER_WHEEL_ITEM_HEIGHT, NumberWheelColumn } from '@/components/number-wheel-column';
import { BottomSheet } from '@/components/ui/bottom-sheet';
import { ButtonLabel, IconButton, PrimaryButton } from '@/components/ui/buttons';
import { useAppPreferences } from '@/preferences/app-preferences';
import { fonts, radii, spacing } from '@/theme/tokens';
import { FIRST_SUMMARY_YEAR, summaryDate, summaryPeriodLabel, type ShortPeriod } from '@/utils/summary-navigation';

type Props = {
  period: ShortPeriod;
  forDay?: boolean;
  value: Date;
  today: Date;
  onClose: () => void;
  onSelect: (date: Date) => void;
};

const WHEEL_ROWS = 3;
const WHEEL_HEIGHT = NUMBER_WHEEL_ITEM_HEIGHT * WHEEL_ROWS;

function useSequence(length: number, start = 1) {
  return useMemo(() => Array.from({ length }, (_, i) => start + i), [length, start]);
}

// Wheel rows are fixed-height. At accessibility font sizes use flexible rows
// so that all four year digits remain visible without shrinking the text.
export function DateStep({ label, value, minimum, maximum, onSelect }: {
  label: string; value: number; minimum: number; maximum: number; onSelect: (value: number) => void;
}) {
  const { readingTheme: theme } = useAppPreferences();
  function step(delta: -1 | 1) {
    const next = value + delta;
    const disabled = next < minimum || next > maximum;
    return <IconButton accessibilityLabel={(delta < 0 ? '上一' : '下一') + label}
      disabled={disabled} accessibilityState={{ disabled }} onPress={() => onSelect(next)}
      style={{ backgroundColor: theme.surface }}>
      <Text maxFontSizeMultiplier={1.4} style={{ color: theme.accent }}>{delta < 0 ? '−' : '＋'}</Text>
    </IconButton>;
  }
  return <View style={styles.header}>
    {step(-1)}
    <Text accessibilityLiveRegion="polite" style={[styles.title, { color: theme.text }]}>{value}{label}</Text>
    {step(1)}
  </View>;
}

export function SummaryDateSheet({ period, value, today, onClose, onSelect, forDay }: Props) {
  const { readingTheme: theme } = useAppPreferences();
  const { width, fontScale } = useWindowDimensions();
  // Preserve a preferred day while scrolling past a shorter month.
  const [requested, setRequested] = useState({ year: value.getFullYear(), month: value.getMonth() + 1, day: value.getDate() });
  const lastYear = today.getFullYear();
  const lastMonth = requested.year === lastYear ? today.getMonth() + 1 : 12;
  const draft = summaryDate(requested.year, Math.min(requested.month, lastMonth), requested.day, today);
  const week = period === 'week';
  const year = draft.getFullYear();
  const month = draft.getMonth() + 1;
  const day = draft.getDate();
  const lastDay = year === lastYear && month === lastMonth ? today.getDate() : new Date(year, month, 0).getDate();
  const years = useSequence(lastYear - FIRST_SUMMARY_YEAR + 1, FIRST_SUMMARY_YEAR);
  const months = useSequence(lastMonth);
  const days = useSequence(lastDay);

  // At large text sizes the year needs more room than the two-digit columns.
  const available = width - spacing.xl * 2;
  const compact = available < (week ? 210 : 150) * fontScale;
  const useSteps = fontScale > 1.65 || available < (week ? 150 : 105) * fontScale;
  function change(part: 'year' | 'month' | 'day', value: number) {
    setRequested(previous => ({ ...previous, [part]: value }));
  }

  return <BottomSheet visible onClose={onClose} backgroundColor={theme.background} scrollable
    contentHeight={useSteps ? 366 : WHEEL_HEIGHT + 190} contentContainerStyle={styles.sheet}>
    <View style={styles.header}>
      <Pressable accessibilityRole="button" hitSlop={8} onPress={onClose}>
        <Text style={[styles.cancel, { color: theme.secondary }]}>取消</Text>
      </Pressable>
      <Text accessibilityRole="header" style={[styles.title, { color: theme.text }]}>{week ? '选择日期' : '选择月份'}</Text>
      <View style={styles.spacer} />
    </View>
    {useSteps ? <>
      <DateStep label="年" value={year} minimum={FIRST_SUMMARY_YEAR} maximum={lastYear} onSelect={n => change('year', n)} />
      <DateStep label="月" value={month} minimum={1} maximum={lastMonth} onSelect={n => change('month', n)} />
      {week && <DateStep label="日" value={day} minimum={1} maximum={lastDay} onSelect={n => change('day', n)} />}
    </> : <View style={styles.wheels}>
      <View pointerEvents="none" style={[styles.selection, { backgroundColor: theme.surface }]} />
      <View style={styles.year}>
        <NumberWheelColumn visibleRows={WHEEL_ROWS} values={years} selected={year} suffix={compact ? '' : '年'} onSelect={n => change('year', n)} />
      </View>
      <NumberWheelColumn visibleRows={WHEEL_ROWS} values={months} selected={month} suffix={compact ? '' : '月'} onSelect={n => change('month', n)} />
      {week && <NumberWheelColumn visibleRows={WHEEL_ROWS} values={days} selected={day} suffix={compact ? '' : '日'} onSelect={n => change('day', n)} />}
    </View>}
    <Text accessibilityLiveRegion="polite" style={[styles.preview, { color: theme.accent }]}>
      {forDay ? draft.toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' }) : summaryPeriodLabel(period, draft, today)}
    </Text>
    <PrimaryButton onPress={() => onSelect(draft)}>
      <ButtonLabel>{forDay ? '查看这一天' : week ? '查看周总结' : '查看月总结'}</ButtonLabel>
    </PrimaryButton>
  </BottomSheet>;
}

const styles = StyleSheet.create({
  sheet: { gap: spacing.md, paddingHorizontal: spacing.xl, paddingTop: spacing.xl, paddingBottom: spacing.md },
  header: { flexDirection: 'row', alignItems: 'center', minHeight: 44 },
  cancel: { minWidth: 48, fontSize: 13, fontWeight: '600' },
  spacer: { width: 48 },
  title: { flex: 1, textAlign: 'center', fontFamily: fonts.serif, fontSize: 16, fontWeight: '600' },
  wheels: { height: WHEEL_HEIGHT, flexDirection: 'row' },
  year: { flex: 1.5 },
  selection: { position: 'absolute', left: 0, right: 0, top: (WHEEL_HEIGHT - NUMBER_WHEEL_ITEM_HEIGHT) / 2, height: NUMBER_WHEEL_ITEM_HEIGHT, borderRadius: radii.md },
  preview: { textAlign: 'center', fontSize: 12 },
});
