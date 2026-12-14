import { router, type Href } from 'expo-router';
import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';

import { useAppPreferences } from '@/preferences/app-preferences';
import { colors, radii, spacing } from '@/theme/tokens';
import { buttonMetrics } from './buttons';

export function SectionTitle({ children, first = false }: { children: ReactNode; first?: boolean }) {
  const { readingTheme } = useAppPreferences();
  return <Text accessibilityRole="header" style={[styles.section, first && styles.first, { color: readingTheme.secondary }]}>
    {children}
  </Text>;
}

type RowProps = {
  title: string;
  description?: string;
  warning?: boolean;
  disabled?: boolean;
} & (
  | { route: Href; onPress?: never; checked?: never; trailing?: ReactNode }
  | { route?: never; onPress: () => void; checked?: never; trailing?: ReactNode }
  | { route?: never; onPress: () => void; checked: boolean; trailing?: never }
);

export function SettingRow(props: RowProps) {
  const { readingTheme: theme } = useAppPreferences();
  const { title, description, warning, checked, disabled } = props;
  const toggle = checked !== undefined;
  return <Pressable
    accessibilityRole={toggle ? 'switch' : 'button'}
    accessibilityLabel={[title, description].filter(Boolean).join('，')}
    accessibilityState={{ checked, disabled }}
    onPress={props.onPress ?? (() => router.push(props.route))}
    disabled={disabled}
    style={({ pressed }) => [styles.card, styles.row, { backgroundColor: theme.surface }, pressed && styles.pressed, disabled && styles.disabled]}
  >
    <View style={styles.copy}>
      <Text style={[styles.title, { color: theme.text }]}>{title}</Text>
      {description ? <Text style={[styles.description, { color: warning ? theme.danger : theme.secondary }]}>{description}</Text> : null}
    </View>
    {toggle ? <View style={[styles.track, { backgroundColor: checked ? colors.primary : theme.border }]}>
      <View style={[styles.thumb, checked && styles.checked]} />
    </View> : <>
      {props.trailing}
      <Text style={[styles.chevron, { color: theme.secondary }]}>›</Text>
    </>}
  </Pressable>;
}

type ChoiceProps<T extends string | number> = {
  title: string;
  options: readonly (readonly [T, string])[];
  value: T;
  onChange: (value: T) => void;
};

export function SettingChoice<T extends string | number>({ title, options, value, onChange }: ChoiceProps<T>) {
  const { readingTheme: theme } = useAppPreferences();
  const { width, fontScale } = useWindowDimensions();
  const stacked = width / fontScale < 350 || options.length > 4;
  return <View style={[styles.card, styles.choiceRow, stacked && styles.stacked, { backgroundColor: theme.surface }]}>
    <Text style={[styles.title, { color: theme.text }]}>{title}</Text>
    <View accessibilityRole="radiogroup" accessibilityLabel={title} style={[styles.options, stacked && styles.stackedOptions]}>
      {options.map(([key, label]) => {
        const active = value === key;
        return <Pressable key={key} accessibilityRole="radio" accessibilityState={{ checked: active }}
          accessibilityLabel={title + '，' + label} onPress={() => onChange(key)}
          style={({ pressed }) => [styles.target, pressed && styles.pressed]}>
          <Text style={[styles.option, { color: theme.secondary }, active && styles.active]}>{label}</Text>
        </Pressable>;
      })}
    </View>
  </View>;
}

export const settingsLayout = StyleSheet.create({
  content: { paddingHorizontal: spacing.xl, paddingTop: spacing.md, paddingBottom: spacing.xxxl },
  group: { gap: spacing.sm },
});

const styles = StyleSheet.create({
  section: { marginTop: spacing.xl, marginBottom: spacing.sm, fontSize: 12, lineHeight: 18, fontWeight: '600' },
  first: { marginTop: 0 },
  card: { paddingHorizontal: spacing.lg, borderRadius: radii.md },
  row: { minHeight: 52, paddingVertical: spacing.md, flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  copy: { flex: 1, minWidth: 0 },
  title: { fontSize: 13, lineHeight: 19, fontWeight: '600' },
  description: { marginTop: 2, fontSize: 11, lineHeight: 17 },
  chevron: { fontSize: 22 },
  track: { width: 44, height: 26, justifyContent: 'center', paddingHorizontal: 3, borderRadius: radii.pill },
  thumb: { width: 20, height: 20, borderRadius: radii.pill, backgroundColor: '#FFFFFF' },
  checked: { alignSelf: 'flex-end' },
  choiceRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, paddingVertical: spacing.xs },
  stacked: { flexDirection: 'column', alignItems: 'stretch', gap: 0, paddingTop: spacing.md },
  options: { flex: 1, flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end' },
  stackedOptions: { flex: 0, justifyContent: 'space-between' },
  target: { minWidth: buttonMetrics.minimumTouchTarget, minHeight: buttonMetrics.minimumTouchTarget, alignItems: 'center', justifyContent: 'center' },
  option: { fontSize: 12, lineHeight: 18, minWidth: 32, textAlign: 'center', paddingHorizontal: spacing.sm, paddingVertical: 7, borderRadius: radii.pill, overflow: 'hidden' },
  active: { backgroundColor: colors.primary, color: '#FFFFFF', fontWeight: '600' },
  pressed: { opacity: 0.62 },
  disabled: { opacity: 0.45 },
});
