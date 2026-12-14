import { router } from 'expo-router';
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { useAppPreferences } from '@/preferences/app-preferences';
import { colors, fonts, radii, spacing } from '@/theme/tokens';
import { buttonMetrics } from './buttons';

type HeaderAction = {
  label: string;
  accessibilityLabel?: string;
  onPress: () => void;
  disabled?: boolean;
  primary?: boolean;
};

type HeaderProps = {
  title: string;
  onBack?: () => void;
  cancelLabel?: string;
  /** Use the available width for a group of actions on the entry detail page. */
  expandedRight?: boolean;
} & ({ action?: HeaderAction; right?: never } | { action?: never; right: ReactNode });

function goBack() {
  if (router.canGoBack()) router.back();
  else router.replace('/');
}

export function PageHeader({ title, action, right, expandedRight, onBack = goBack, cancelLabel }: HeaderProps) {
  const { readingTheme: theme } = useAppPreferences();
  return <View style={[styles.bar, { borderBottomColor: theme.border, backgroundColor: theme.background }]}>
    <View style={[styles.side, expandedRight && styles.expanded]}>
      <Pressable accessibilityRole="button" accessibilityLabel={cancelLabel ?? '返回'} onPress={onBack}
        style={({ pressed }) => [styles.side, pressed && styles.pressed]}>
        <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.link, { color: cancelLabel ? theme.secondary : theme.accent }]}>
          {cancelLabel ? '取消' : '‹ 返回'}
        </Text>
      </Pressable>
    </View>
    <Text accessibilityRole="header" numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}
      style={[styles.title, expandedRight && styles.groupTitle, { color: theme.text }]}>{title}</Text>
    {action ? <Pressable accessibilityRole="button" accessibilityLabel={action.accessibilityLabel ?? action.label}
      disabled={action.disabled} accessibilityState={{ disabled: !!action.disabled }} onPress={action.onPress}
      style={({ pressed }) => [styles.side, styles.right, action.disabled && styles.disabled, pressed && styles.pressed]}>
      <View style={action.primary ? styles.primary : undefined}>
        <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.link, styles.action, { color: action.primary ? '#FFFFFF' : theme.accent }]}>
          {action.label}
        </Text>
      </View>
    </Pressable> : <View style={[styles.side, styles.right, expandedRight && styles.expanded]}>{right}</View>}
  </View>;
}

const styles = StyleSheet.create({
  bar: { minHeight: 52, flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.xl, borderBottomWidth: StyleSheet.hairlineWidth },
  side: { width: 64, minHeight: buttonMetrics.minimumTouchTarget, justifyContent: 'center' },
  groupTitle: { flex: 0, maxWidth: '32%' },
  right: { alignItems: 'flex-end' },
  expanded: { flex: 1, minWidth: 0 },
  link: { fontSize: 13 },
  title: { flex: 1, fontSize: 17, fontWeight: '600', fontFamily: fonts.serif, textAlign: 'center', includeFontPadding: false },
  action: { fontWeight: '600' },
  primary: { paddingHorizontal: spacing.md, paddingVertical: 6, backgroundColor: colors.primary, borderRadius: radii.pill },
  pressed: { opacity: 0.62 },
  disabled: { opacity: 0.4 },
});
