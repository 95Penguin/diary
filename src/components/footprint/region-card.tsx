import { router } from 'expo-router';
import { useState } from 'react';
import { FlatList, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { PlaceRow } from '@/components/footprint/place-row';
import { BottomSheet } from '@/components/ui/bottom-sheet';
import { useAppPreferences } from '@/preferences/app-preferences';
import { fonts, radii, spacing } from '@/theme/tokens';
import { dayRoute } from '@/utils/review-navigation';
import { footprintStats, type MappedPlace } from '@/utils/footprint-view';

type Props = {
  places: MappedPlace[];
  onOpen: (place: MappedPlace) => void;
  onLocate: (place: MappedPlace) => void;
  onZoom?: () => void;
  onClose: () => void;
};

export function RegionCard({ places, onOpen, onLocate, onZoom, onClose }: Props) {
  const { readingTheme: theme, readingBodyStyle, readingFontFamily } = useAppPreferences();
  const [expanded, setExpanded] = useState(false);
  const multiple = places.length > 1;
  const first = places[0];
  const latest = first.entries[0];
  const { days, records } = footprintStats(places);
  return <><ScrollView style={[styles.card, { backgroundColor: theme.surface }]} contentContainerStyle={styles.content}>
    <View style={styles.row}>
      <View style={styles.heading}>
        <Text numberOfLines={1} style={[styles.title, { color: theme.text }]}>{multiple ? places.length + ' 个地点' : first.name}</Text>
        <Text style={[styles.caption, { color: theme.secondary }]}>{days} 天 · {records} 条日记</Text>
      </View>
      {multiple && onZoom && <Pressable accessibilityRole="button" onPress={onZoom} style={styles.action}>
        <Text style={[styles.link, { color: theme.accent }]}>放大</Text>
      </Pressable>}
      <Pressable accessibilityRole="button" accessibilityLabel="关闭地点预览" onPress={onClose} style={styles.action}>
        <Text style={{ color: theme.secondary, fontSize: 21 }}>×</Text>
      </Pressable>
    </View>
    <Pressable accessibilityRole="button" onPress={() => router.push({ pathname: '/entry/[id]', params: { id: latest.id } })}
      style={[styles.latest, { backgroundColor: theme.background }]}>
      <Text numberOfLines={1} style={[styles.caption, { color: theme.accent }]}>最近 · {first.days[0].replace(/-/g, '/')}{multiple ? ' · ' + first.name : ''}</Text>
      <Text style={{ fontSize: 13, color: readingBodyStyle.color, fontFamily: readingFontFamily, letterSpacing: readingBodyStyle.letterSpacing }}
        numberOfLines={1}>{latest.content.trim() || '查看这条日记'}</Text>
    </Pressable>
    <View style={styles.links}>
      <Pressable accessibilityRole="button" onPress={() => multiple ? setExpanded(true) : onOpen(first)} style={styles.action}>
        <Text style={[styles.link, { color: theme.accent }]}>{multiple ? '查看这 ' + places.length + ' 个地点' : '查看这里的记录'} ›</Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={first.days[0] + ' 日期详情'}
        onPress={() => router.push(dayRoute(first.days[0]))} style={styles.action}>
        <Text style={[styles.link, { color: theme.accent }]}>最近到访日 ›</Text>
      </Pressable>
    </View>
  </ScrollView>
    {expanded && <BottomSheet visible onClose={() => setExpanded(false)} backgroundColor={theme.background}>
      <Text style={[styles.title, styles.sheetTitle, { color: theme.text }]}>这片区域的 {places.length} 个地点</Text>
      <FlatList data={places} keyExtractor={place => place.id} contentContainerStyle={styles.list}
        renderItem={({ item }) => <PlaceRow place={item}
          onOpen={place => { setExpanded(false); onOpen(place); }}
          onLocate={place => { setExpanded(false); onLocate(place); }} />} />
    </BottomSheet>}
  </>;
}

const styles = StyleSheet.create({
  card: { marginTop: spacing.sm, borderRadius: radii.lg, flexGrow: 0, maxHeight: '48%' },
  content: { paddingHorizontal: spacing.md, paddingTop: spacing.sm },
  links: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: spacing.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs },
  heading: { flex: 1, minWidth: 0, gap: 2 },
  title: { fontSize: 16, fontFamily: fonts.serif, fontWeight: '600' },
  caption: { fontSize: 11 },
  latest: { marginTop: spacing.sm, padding: spacing.sm, borderRadius: radii.md, gap: spacing.xs },
  link: { fontWeight: '600', fontSize: 12 },
  action: { minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center' },
  sheetTitle: { paddingTop: spacing.xxl, paddingBottom: spacing.sm, textAlign: 'center' },
  list: { paddingHorizontal: spacing.xl, paddingBottom: spacing.md },
});
