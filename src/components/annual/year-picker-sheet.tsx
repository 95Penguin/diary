import { useRef } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { BottomSheet } from '@/components/ui/bottom-sheet';
import { useAppPreferences } from '@/preferences/app-preferences';
import { fonts, spacing } from '@/theme/tokens';

type Props = {
  title: string;
  visible: boolean;
  options: readonly { year: number; count: number }[];
  year: number;
  onSelect: (year: number) => void;
  onClose: () => void;
};

export function YearPickerSheet({ title, visible, options, year, onSelect, onClose }: Props) {
  const { readingTheme } = useAppPreferences();
  const list = useRef<ScrollView>(null);
  const selectedOffset = useRef(0);
  const revealSelected = () => list.current?.scrollTo({ y: selectedOffset.current, animated: false });
  return (
    <BottomSheet visible={visible} onClose={onClose} onShow={revealSelected}
      backgroundColor={readingTheme.background} contentHeight={420} sheetStyle={styles.sheet}>
      <Text accessibilityRole="header" style={[styles.title, { color: readingTheme.text }]}>{title}</Text>
      <ScrollView ref={list} style={styles.list} showsVerticalScrollIndicator onContentSizeChange={revealSelected}>
        {visible && [...options].reverse().map((item) => {
          const active = item.year === year;
          return (
            <Pressable key={item.year} accessibilityRole="menuitem" accessibilityState={{ selected: active }}
              onPress={() => onSelect(item.year)}
              onLayout={active ? (event) => {
                // Large system fonts can make the rows taller than their minimum height.
                selectedOffset.current = event.nativeEvent.layout.y;
                revealSelected();
              } : undefined}
              style={({ pressed }) => [styles.row, { borderBottomColor: readingTheme.border },
                (active || pressed) && { backgroundColor: readingTheme.surface }]}>
              <View style={styles.copy}>
                <Text style={[styles.year, { color: active ? readingTheme.accent : readingTheme.text }]}>{item.year} 年</Text>
                <Text style={[styles.count, { color: readingTheme.secondary }]}>
                  {item.count ? `${item.count} 条记录` : '这一年还没有记录'}
                </Text>
              </View>
              {active && <Text style={[styles.check, { color: readingTheme.accent }]}>✓</Text>}
            </Pressable>
          );
        })}
      </ScrollView>
      <Pressable accessibilityRole="button" onPress={onClose} style={styles.cancel}>
        <Text style={[styles.cancelText, { color: readingTheme.secondary }]}>取消</Text>
      </Pressable>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  sheet: { paddingHorizontal: spacing.lg, paddingTop: spacing.xxl },
  title: { marginBottom: spacing.md, fontFamily: fonts.serif, fontSize: 18, fontWeight: '600', textAlign: 'center' },
  list: { flex: 1 },
  row: { minHeight: 58, flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.md, paddingVertical: spacing.xs, borderBottomWidth: StyleSheet.hairlineWidth },
  copy: { flex: 1 },
  year: { fontSize: 13, fontWeight: '700' },
  count: { marginTop: 3, fontSize: 9 },
  check: { fontSize: 12, fontWeight: '700', marginLeft: spacing.sm },
  cancel: { minHeight: 44, alignItems: 'center', justifyContent: 'center', marginTop: spacing.sm },
  cancelText: { fontSize: 12, fontWeight: '600' },
});
