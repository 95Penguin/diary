import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { colors, radii } from '@/theme/tokens';
import { useAppPreferences } from '@/preferences/app-preferences';

export type HomeView = 'timeline' | 'calendar';

export function BottomNavigation({ view, onChange, onCompose, onQuickCompose }: { view: HomeView; onChange: (view: HomeView) => void; onCompose: () => void; onQuickCompose?: () => void }) {
  const { readingTheme } = useAppPreferences();
  return <View style={[styles.container, { backgroundColor: readingTheme.background, borderTopColor: readingTheme.border }]}> 
    <Pressable accessibilityLabel={view === 'timeline' ? '时间轴，返回顶部' : '时间轴'} style={styles.item} onPress={() => onChange('timeline')}><Text style={[styles.icon, { color: readingTheme.secondary }, view === 'timeline' && [styles.active, { color: readingTheme.accent }]]}>⌂</Text><Text style={[styles.label, { color: readingTheme.secondary }, view === 'timeline' && [styles.active, { color: readingTheme.accent }]]}>时间轴</Text></Pressable>
    <Pressable accessibilityLabel="记录此刻，长按快速记录" delayLongPress={350} onPress={onCompose} onLongPress={onQuickCompose} style={({ pressed }) => [styles.compose, { borderColor: readingTheme.background }, pressed && { opacity: 0.75 }]}><Text style={styles.plus}>＋</Text></Pressable>
    <Pressable accessibilityLabel="日历" accessibilityState={{ selected: view === 'calendar' }} style={styles.item} onPress={() => onChange('calendar')}><Text style={[styles.icon, { color: readingTheme.secondary }, view === 'calendar' && [styles.active, { color: readingTheme.accent }]]}>▦</Text><Text style={[styles.label, { color: readingTheme.secondary }, view === 'calendar' && [styles.active, { color: readingTheme.accent }]]}>日历</Text></Pressable>
  </View>;
}

const styles = StyleSheet.create({
  container: { height: 82, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around', paddingBottom: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, backgroundColor: colors.background },
  item: { width: 90, alignItems: 'center', gap: 2 },
  icon: { color: colors.textFaint, fontSize: 22 }, label: { color: colors.textFaint, fontSize: 10 }, active: { color: colors.primary, fontWeight: '700' },
  compose: { width: 56, height: 56, marginTop: -30, alignItems: 'center', justifyContent: 'center', borderRadius: radii.pill, backgroundColor: colors.primary, borderWidth: 5, borderColor: colors.background, ...Platform.select({ web: { boxShadow: '0 6px 12px rgba(66, 108, 90, 0.25)' }, default: { shadowColor: colors.primary, shadowOpacity: 0.25, shadowRadius: 12, shadowOffset: { width: 0, height: 6 }, elevation: 5 } }) },
  plus: { color: '#FFFFFF', fontSize: 29, marginTop: -2 },
});
