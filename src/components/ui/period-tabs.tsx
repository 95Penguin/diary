import { Pressable, StyleSheet, Text, View } from 'react-native';

import { useAppPreferences } from '@/preferences/app-preferences';
import { colors, radii, spacing } from '@/theme/tokens';

export function PeriodTabs<T extends string>({ options, selected, onSelect }: {
  options: readonly { value: T; label: string }[];
  selected: T;
  onSelect: (value: T) => void;
}) {
  const { readingTheme: theme } = useAppPreferences();
  return <View accessibilityRole="tablist" style={[styles.tabs, { backgroundColor: theme.surface }]}>
    {options.map(({ value, label }) => {
      const picked = value === selected;
      return <Pressable key={value} accessibilityRole="tab" accessibilityState={{ selected: picked }}
        onPress={() => { if (!picked) onSelect(value); }} style={[styles.tab, picked && styles.picked]}>
        <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.label, { color: picked ? '#FFF' : theme.secondary }]}>{label}</Text>
      </Pressable>;
    })}
  </View>;
}

const styles = StyleSheet.create({
  tabs: { flexDirection: 'row', padding: spacing.xs, borderRadius: radii.pill },
  tab: { flex: 1, alignItems: 'center', justifyContent: 'center', minHeight: 36, borderRadius: radii.pill },
  picked: { backgroundColor: colors.primary },
  label: { fontSize: 12, fontWeight: '600' },
});
