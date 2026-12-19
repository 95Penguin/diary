import { useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import { BottomSheet } from '@/components/ui/bottom-sheet';
import { ButtonLabel, CompactPillButton, IconButton, PrimaryButton, buttonMetrics } from '@/components/ui/buttons';
import { useAppPreferences } from '@/preferences/app-preferences';
import { colors, fonts, radii, spacing } from '@/theme/tokens';
import { monthKey } from '@/utils/sleep-statistics';

type PeriodProps = {
  /** Local month keys, YYYY-MM. */
  selected: string;
  latest: string;
  first: string | null;
  counts: Record<string, number>;
  annual?: boolean;
  allowEarlier?: boolean;
  onSelect: (key: string) => void;
};

export function SleepPeriodPicker(props: PeriodProps) {
  const { selected, annual, latest, first, allowEarlier, onSelect } = props;
  const { readingTheme: theme } = useAppPreferences();
  const [open, setOpen] = useState(false);
  const [year, month] = selected.split('-').map(Number);
  const label = annual ? year + '年' : year + '年' + month + '月';
  const lower = first ?? latest;
  const atStart = annual ? year <= Number(lower.slice(0, 4)) : selected <= lower;
  const atEnd = annual ? year >= Number(latest.slice(0, 4)) : selected >= latest;

  function choose(key: string) {
    setOpen(false);
    onSelect(key > latest ? latest : key);
  }

  function arrow(delta: -1 | 1) {
    const disabled = delta === 1 ? atEnd : !allowEarlier && atStart;
    return <IconButton disabled={disabled} accessibilityState={{ disabled }}
      accessibilityLabel={(delta === 1 ? '下一' : '上一') + (annual ? '年' : '个月')}
      onPress={() => {
        const date = new Date(year, month - 1 + delta * (annual ? 12 : 1), 1);
        choose(monthKey(date.getFullYear(), date.getMonth() + 1));
      }} style={[styles.arrow, { backgroundColor: theme.surface }]}>
      <Text style={[styles.arrowText, { color: theme.accent }]} maxFontSizeMultiplier={1.4}>{delta === 1 ? '›' : '‹'}</Text>
    </IconButton>;
  }

  return <View style={styles.nav}>
    {arrow(-1)}
    <Pressable accessibilityRole="button" accessibilityLabel={`选择${annual ? '年份' : '年月'}，当前${label}`}
      onPress={() => setOpen(true)} style={styles.period}>
      <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.title, { color: theme.text }]}>{label}</Text>
    </Pressable>
    {arrow(1)}
    {open && <PeriodSheet {...props} onClose={() => setOpen(false)} onSelect={choose} />}
  </View>;
}

function PeriodSheet({ selected, latest, annual, first, counts, onClose, onSelect }: PeriodProps & { onClose: () => void }) {
  const { readingTheme: theme } = useAppPreferences();
  const { fontScale } = useWindowDimensions();
  const strip = useRef<ScrollView>(null);
  const [year, setYear] = useState(Number(selected.slice(0, 4)));
  const [month, setMonth] = useState(Number(selected.slice(5)));
  const currentYear = Number(latest.slice(0, 4));
  const firstYear = Math.min(Number(selected.slice(0, 4)), Number((first ?? selected).slice(0, 4)));
  const years = Array.from({ length: Math.max(1, currentYear - firstYear + 1) }, (_, i) => currentYear - i);
  const yearWidth = Math.max(76, Math.ceil(48 * fontScale) + spacing.xxl);
  const yearHeight = Math.max(32, Math.ceil(18 * fontScale) + spacing.sm);

  const yearButtons = years.map(value => {
    const picked = year === value;
    return <CompactPillButton key={value} accessibilityState={{ selected: picked }}
      onPress={() => {
        if (annual) return onSelect(monthKey(value, month));
        setYear(value);
        if (monthKey(value, month) > latest) setMonth(Number(latest.slice(5)));
      }}
      style={{ width: yearWidth, height: yearHeight, backgroundColor: picked ? colors.primary : theme.surface }}>
      <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.chipText, { color: picked ? '#FFF' : theme.text }]}>{value}年</Text>
    </CompactPillButton>;
  });

  return <BottomSheet visible onClose={onClose} backgroundColor={theme.background} scrollable
    onShow={() => {
      const index = years.indexOf(year);
      strip.current?.scrollTo({ x: Math.max(0, (index - 1) * (yearWidth + spacing.sm)), animated: false });
    }}
    contentHeight={annual ? Math.min(420, 84 + (yearHeight + spacing.md) * Math.ceil(years.length / 3)) : 338}
    contentContainerStyle={styles.sheet}>
    <Text style={[styles.title, { color: theme.text }]}>{annual ? '选择年份' : '选择年月'}</Text>
    {annual ? <View style={[styles.grid, styles.years]}>{yearButtons}</View> : <>
      <ScrollView ref={strip} horizontal showsHorizontalScrollIndicator={false} style={styles.yearRow}
        contentContainerStyle={styles.strip}>{yearButtons}</ScrollView>
      <View style={styles.grid}>{Array.from({ length: 12 }, (_, index) => {
        const value = index + 1;
        const key = monthKey(year, value);
        const count = counts[key] ?? 0;
        const picked = month === value;
        const disabled = key > latest;
        return <Pressable key={key} accessibilityRole="button" accessibilityState={{ selected: picked, disabled }}
          accessibilityLabel={`${year}年${value}月，${count} 晚有记录`} disabled={disabled} onPress={() => setMonth(value)}
          style={[styles.chip, { backgroundColor: picked ? colors.primary : theme.surface, opacity: disabled ? 0.35 : 1 }]}>
          <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.chipText, { color: picked ? '#FFF' : theme.text }]}>{value}月</Text>
          {count > 0 && <View style={[styles.dot, { backgroundColor: picked ? '#FFF' : theme.accent }]} />}
        </Pressable>;
      })}</View>
      <PrimaryButton onPress={() => onSelect(monthKey(year, month))}><ButtonLabel>查看</ButtonLabel></PrimaryButton>
    </>}
  </BottomSheet>;
}

const styles = StyleSheet.create({
  nav: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  arrow: { width: 40, height: 40 },
  arrowText: { fontSize: 23, lineHeight: 26 },
  period: { minHeight: buttonMetrics.minimumTouchTarget, flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.md },
  sheet: { paddingHorizontal: spacing.xl, paddingTop: spacing.xxl, gap: spacing.lg },
  title: { textAlign: 'center', fontFamily: fonts.serif, fontSize: 16, fontWeight: '600' },
  yearRow: { flexGrow: 0, flexShrink: 0 },
  strip: { gap: spacing.sm, alignItems: 'center', minHeight: buttonMetrics.minimumTouchTarget },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, justifyContent: 'center', alignItems: 'center' },
  years: { rowGap: spacing.md },
  chip: { width: '22%', minHeight: buttonMetrics.minimumTouchTarget, paddingVertical: 9, alignItems: 'center', justifyContent: 'center', borderRadius: radii.md },
  chipText: { fontSize: 12, fontWeight: '600' },
  dot: { position: 'absolute', bottom: 4, width: 4, height: 4, borderRadius: 2 },
});
