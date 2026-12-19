import { Pressable, StyleSheet, Text, View } from 'react-native';

import { useAppPreferences } from '@/preferences/app-preferences';
import { colors, radii, spacing } from '@/theme/tokens';

export function PeriodTabs<T extends string>({ options, selected, onSelect, compact = false }: {
  options: readonly { value: T; label: string }[];
  selected: T;
  compact?: boolean;
  onSelect: (value: T) => void;
}) {
  const { readingTheme: theme } = useAppPreferences();
  return <View accessibilityRole="tablist" style={styles.tabs}>
    <View pointerEvents="none" style={[styles.track, compact && styles.compact, { backgroundColor: theme.surface }]} />
    {options.map(({ value, label }) => {
      const picked = value === selected;
      return <Pressable key={value} accessibilityRole="tab" accessibilityState={{ selected: picked }}
        onPress={() => { if (!picked) onSelect(value); }} style={styles.tab}>
        {picked && <View pointerEvents="none" style={[styles.picked, compact && styles.compactPicked]} />}
        <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.label, { color: picked ? '#FFF' : theme.secondary }]}>{label}</Text>
      </Pressable>;
    })}
  </View>;
}

const styles = StyleSheet.create({
  tabs: { flexDirection: 'row', minHeight: 44, paddingHorizontal: spacing.xs },
  track: { ...StyleSheet.absoluteFill, top: 2, bottom: 2, borderRadius: radii.pill },
  compact: { top: 5, bottom: 5 },
  compactPicked: { top: 8, bottom: 8 },
  tab: { flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 44, paddingVertical: 10 },
  picked: { ...StyleSheet.absoluteFill, top: 5, bottom: 5, borderRadius: radii.pill, backgroundColor: colors.primary },
  label: { fontSize: 12, fontWeight: '600' },
});
