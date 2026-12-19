import { ScrollView, StyleSheet, Text, useWindowDimensions } from 'react-native';

import { useAppPreferences } from '@/preferences/app-preferences';
import { colors, spacing } from '@/theme/tokens';
import { CompactPillButton } from './buttons';

type FilterOption = {
  key: string;
  label: string;
  accessibilityLabel?: string;
  selected?: boolean;
  onPress: () => void;
};

export function FilterStrip({ options }: { options: FilterOption[] }) {
  const { readingTheme: theme } = useAppPreferences();
  const { width } = useWindowDimensions();
  return <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
    style={styles.strip} contentContainerStyle={styles.content}>
    {options.map(option => <CompactPillButton key={option.key}
      accessibilityLabel={option.accessibilityLabel ?? option.label}
      accessibilityState={{ selected: !!option.selected }} onPress={option.onPress}
      style={[styles.pill, { paddingHorizontal: width < 340 ? spacing.sm : 10, backgroundColor: option.selected ? colors.primary : theme.surface }]}>
      <Text numberOfLines={1} style={[styles.label, { color: option.selected ? '#FFF' : theme.accent }]}>{option.label}</Text>
    </CompactPillButton>)}
  </ScrollView>;
}

const styles = StyleSheet.create({
  strip: { flexGrow: 0, flexShrink: 0, minHeight: 44 },
  content: { paddingHorizontal: spacing.xl, alignItems: 'center', gap: spacing.xs },
  pill: { maxWidth: 240, height: 'auto', minHeight: 28, paddingVertical: 6 },
  label: { fontSize: 10, flexShrink: 1 },
});
