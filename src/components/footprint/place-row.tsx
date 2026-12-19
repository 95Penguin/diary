import { SymbolView } from 'expo-symbols';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { useAppPreferences } from '@/preferences/app-preferences';
import { radii, spacing } from '@/theme/tokens';
import type { MappedPlace } from '@/utils/footprint-view';

type Props = {
  place: MappedPlace;
  onOpen: (place: MappedPlace) => void;
  onLocate: (place: MappedPlace) => void;
};

export function PlaceRow({ place, onOpen, onLocate }: Props) {
  const { readingTheme: theme, fontScale } = useAppPreferences();
  return <View style={[styles.card, { backgroundColor: theme.surface }]}>
    <Pressable accessibilityRole="button" onPress={() => onOpen(place)} style={({ pressed }) => [styles.info, pressed && styles.pressed]}>
      <View style={styles.titleRow}>
        {place.favorite && <SymbolView name={{ ios: 'star.fill', android: 'star', web: 'star' }} size={14} tintColor={theme.accent} />}
        <Text numberOfLines={1} style={[styles.title, { color: theme.text, fontSize: 14 * fontScale }]}>{place.name}</Text>
        {place.category && <Text style={[styles.category, { color: theme.accent, backgroundColor: theme.background }]}>{place.category}</Text>}
      </View>
      <Text style={[styles.meta, { color: theme.secondary }]}>{place.days.length} 天 · {place.entries.length} 条日记 · 最近 {place.days[0].replace(/-/g, '/')}</Text>
    </Pressable>
    <Pressable accessibilityLabel={'在地图上查看' + place.name} accessibilityRole="button"
      style={({ pressed }) => [styles.locate, pressed && styles.pressed]} onPress={() => onLocate(place)}>
      <SymbolView name={{ ios: 'map', android: 'map', web: 'map' }} size={18} tintColor={theme.accent} />
    </Pressable>
  </View>;
}

const styles = StyleSheet.create({
  card: { flexDirection: 'row', alignItems: 'stretch', borderRadius: radii.lg, marginTop: spacing.sm },
  info: { flex: 1, minWidth: 0, paddingLeft: spacing.lg, paddingVertical: spacing.md, gap: spacing.xs },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  title: { fontWeight: '600', flexShrink: 1 },
  category: { fontSize: 11, paddingHorizontal: 7, paddingVertical: 2, borderRadius: radii.sm, overflow: 'hidden' },
  meta: { fontSize: 11, lineHeight: 17 },
  locate: { minWidth: 48, alignItems: 'center', justifyContent: 'center' },
  pressed: { opacity: 0.6 },
});
