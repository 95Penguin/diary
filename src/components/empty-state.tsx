import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';

import { ButtonLabel, PrimaryButton } from '@/components/ui/buttons';
import { useAppPreferences } from '@/preferences/app-preferences';
import { fonts, spacing } from '@/theme/tokens';

type StateProps = {
  title: string;
  description?: string;
  symbol?: string;
  action?: { label: string; onPress: () => void };
  compact?: boolean;
};

// Embedded states are also used inside lists, which own their scrolling.
export function EmptyState({ title, description, symbol = '◌', action, compact }: StateProps) {
  const { readingTheme } = useAppPreferences();
  return <View style={[styles.container, compact && styles.compact]}>
    {symbol ? <Text accessible={false} style={[styles.symbol, { color: readingTheme.accent }]}>{symbol}</Text> : null}
    <Text style={[styles.title, { color: readingTheme.text }]}>{title}</Text>
    {description ? <Text style={[styles.description, { color: readingTheme.secondary }]}>{description}</Text> : null}
    {action ? <PrimaryButton style={styles.action} onPress={action.onPress}><ButtonLabel>{action.label}</ButtonLabel></PrimaryButton> : null}
  </View>;
}

export function PageState(props: StateProps) {
  return <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.center}><EmptyState {...props} compact /></ScrollView>;
}

export function LoadError({ title, onRetry }: { title: string; onRetry: () => void }) {
  return <PageState title={title} symbol="" action={{ label: '重新加载', onPress: onRetry }} />;
}

export function PageLoading() {
  const { readingTheme } = useAppPreferences();
  return <ActivityIndicator accessibilityLabel="正在加载" color={readingTheme.accent} style={styles.loading} />;
}

const styles = StyleSheet.create({
  loading: { flex: 1 },
  center: { flexGrow: 1, justifyContent: 'center' },
  container: { alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.xxxl, paddingVertical: 90 },
  compact: { paddingVertical: spacing.xxl },
  symbol: { fontSize: 42 },
  title: { marginTop: spacing.md, fontFamily: fonts.serif, fontSize: 18, textAlign: 'center' },
  description: { marginTop: spacing.sm, fontSize: 13, lineHeight: 20, textAlign: 'center' },
  action: { marginTop: spacing.xl },
});
