import DateTimePicker from '@react-native-community/datetimepicker';
import { useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { useAppPreferences } from '@/preferences/app-preferences';
import { fonts, radii, spacing } from '@/theme/tokens';
import { parseLocalDateTime, toLocalDateTimeInput } from '@/utils/date';
import { BottomSheet } from './ui/bottom-sheet';
import { ButtonLabel, PrimaryButton } from './ui/buttons';

export function OccurrencePicker({ iso, onSelect, onClose }: {
  iso: string; onSelect: (value: string) => void; onClose: () => void;
}) {
  const { readingTheme: theme } = useAppPreferences();
  const [value, setValue] = useState(() => toLocalDateTimeInput(iso));
  const [mode, setMode] = useState<'date' | 'time' | null>(null);
  const parsed = value === toLocalDateTimeInput(iso) ? iso : parseLocalDateTime(value);
  const [day, clock] = value.split(' ');
  return <BottomSheet visible onClose={onClose} backgroundColor={theme.background} scrollable
    contentHeight={mode && Platform.OS === 'ios' ? 460 : 232} contentContainerStyle={styles.body}>
    <View style={styles.header}>
      <Pressable accessibilityRole="button" onPress={onClose} hitSlop={10}><Text style={{ color: theme.secondary }}>取消</Text></Pressable>
      <Text style={[styles.title, { color: theme.text }]}>发生时间</Text>
      <Pressable accessibilityRole="button" hitSlop={10} onPress={() => { setMode(null); setValue(toLocalDateTimeInput(new Date().toISOString())); }}>
        <Text style={{ color: theme.accent }}>现在</Text>
      </Pressable>
    </View>
    {Platform.OS === 'web' ? <TextInput value={value} onChangeText={setValue} accessibilityLabel="发生时间"
      style={[styles.field, { color: theme.text, backgroundColor: theme.surface }]} /> :
      <View style={styles.header}>
        {(['date', 'time'] as const).map(kind => <Pressable key={kind} accessibilityRole="button"
          onPress={() => setMode(kind)} style={[styles.field, { flex: kind === 'date' ? 1.6 : 1, backgroundColor: theme.surface }]}>
          <Text style={{ fontSize: 15, fontWeight: '600', color: theme.accent }}>{kind === 'date' ? day.replace(/-/g, '/') : clock} ›</Text>
        </Pressable>)}
      </View>}
    {mode && <DateTimePicker key={mode} mode={mode} value={new Date(parsed ?? iso)}
      display={Platform.OS === 'ios' ? 'spinner' : 'default'} is24Hour
      onChange={(event, selected) => {
        if (Platform.OS !== 'ios') setMode(null);
        if (!selected || event.type === 'dismissed') return;
        const [nextDate, nextTime] = toLocalDateTimeInput(selected.toISOString()).split(' ');
        setValue(mode === 'date' ? nextDate + ' ' + clock : day + ' ' + nextTime);
      }} />}
    {!parsed && <Text style={{ color: theme.danger }}>请检查日期与时间，例如 2026-09-23 17:45</Text>}
    <PrimaryButton disabled={!parsed} onPress={() => parsed && onSelect(parsed)}><ButtonLabel>确定</ButtonLabel></PrimaryButton>
  </BottomSheet>;
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: spacing.xl, gap: spacing.lg, paddingVertical: spacing.md },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md, minHeight: 40 },
  title: { fontFamily: fonts.serif, fontSize: 17, fontWeight: '600' },
  field: { minHeight: 46, alignItems: 'center', justifyContent: 'center', borderRadius: radii.md, paddingHorizontal: spacing.sm },
});
