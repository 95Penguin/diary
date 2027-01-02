import { router, useLocalSearchParams, type Href } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useMemo, useRef, useState } from 'react';
import { FlatList, Keyboard, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { EmptyState, LoadError, PageLoading, PageState } from '@/components/empty-state';
import { FootprintMap } from '@/components/footprint/map';
import { PendingLocations } from '@/components/footprint/pending';
import { PlaceRow } from '@/components/footprint/place-row';
import { FootprintTimeSheet } from '@/components/footprint/time-sheet';
import { GaodeMapPrivacyGate } from '@/components/gaode-map-privacy-gate';
import { FilterStrip } from '@/components/ui/filter-strip';
import { PageHeader } from '@/components/ui/page-header';
import { SettingRow } from '@/components/ui/settings';
import type { FootprintViewPreferences } from '@/database/journal-repository';
import { useFootprints } from '@/hooks/use-footprints';
import { useLocalDay } from '@/hooks/use-local-day';
import { useAppPreferences } from '@/preferences/app-preferences';
import { radii, spacing } from '@/theme/tokens';
import { wgs84ToGcj02 } from '@/utils/china-coordinates';
import { reviewRange } from '@/utils/review-navigation';
import { parseLocalDateKey } from '@/utils/entry-time-range';
import { FOOTPRINT_CATEGORIES, type FootprintPlace } from '@/utils/footprint';
import { footprintTimeLabel, footprintTimeRange, type FootprintTime } from '@/utils/footprint-time';
import { footprintLocationParams, footprintStats, mappedPlaces, matchingPlaces, sortedPlaces, type MappedPlace } from '@/utils/footprint-view';

export default function FootprintMapScreen() {
  const { readingTheme: theme } = useAppPreferences();
  const params = useLocalSearchParams<{ pending?: string; time?: string }>();
  const todayKey = useLocalDay();
  const requested = reviewRange(params.time, todayKey);
  const { data, view, update, busy, setBusy, failed, retry, duplicateCount } = useFootprints(params.pending === '1', !!requested);
  const today = useMemo(() => parseLocalDateKey(todayKey)!, [todayKey]);
  const [time, setTime] = useState<FootprintTime>(() => requested ? { kind: 'range', ...requested } : { kind: 'all' });
  const [pickingTime, setPickingTime] = useState(false);
  const [query, setQuery] = useState('');
  const [focusedId, setFocusedId] = useState<string>();
  const [temporaryCamera, setTemporaryCamera] = useState<FootprintViewPreferences['camera']>(null);
  const list = useRef<FlatList<MappedPlace>>(null);

  const range = useMemo(() => footprintTimeRange(time), [time]);
  const all = useMemo(() => data ? mappedPlaces(data.entries, data.preferences, range) : [], [data, range]);
  const places = useMemo(() => matchingPlaces(all, query, !!view?.favoriteOnly, view?.category ?? null),
    [all, query, view?.favoriteOnly, view?.category]);
  const rows = useMemo(() => sortedPlaces(places, view?.sort ?? 'recent'), [places, view?.sort]);
  const stats = useMemo(() => footprintStats(places), [places]);
  const categories = useMemo(() => FOOTPRINT_CATEGORIES.filter(value =>
    value === view?.category || all.some(place => place.category === value)), [all, view?.category]);

  if (failed || !data || !view) return <SafeAreaView style={[styles.page, { backgroundColor: theme.background }]}>
    <PageHeader title="足迹地图" />
    {failed ? <LoadError title="足迹暂时没有加载出来" onRetry={retry} /> : <PageLoading />}
  </SafeAreaView>;

  const isList = view.viewMode === 'list';
  const temporary = Boolean(range || query.trim());
  const filtered = temporary || view.favoriteOnly || !!view.category;
  const dayLabel = footprintTimeLabel(time, today);
  const pending = data.missingCoordinates > 0;
  const showList = () => { Keyboard.dismiss(); update({ viewMode: 'list' }); };
  function resetFocus() {
    list.current?.scrollToOffset({ offset: 0, animated: false });
    setFocusedId(undefined);
    setTemporaryCamera(null);
  }
  function filter(change: Partial<FootprintViewPreferences>) {
    resetFocus();
    update({ ...change, camera: null });
  }
  function clearAll() {
    Keyboard.dismiss();
    setQuery('');
    setTime({ kind: 'all' });
    filter({ favoriteOnly: false, category: null });
  }
  function open(place: FootprintPlace) {
    router.push({ pathname: '/location/[name]', params: footprintLocationParams(place, range) } as Href);
  }
  function locate(place: MappedPlace) {
    Keyboard.dismiss();
    setFocusedId(place.id);
    const camera = { ...wgs84ToGcj02({ latitude: place.latitude, longitude: place.longitude }), zoom: 16 };
    if (temporary) setTemporaryCamera(camera);
    update({ viewMode: 'map', ...(!temporary && { camera }) });
  }

  const empty = filtered ? {
    title: '没有符合条件的地点',
    description: view.favoriteOnly && !all.some(place => place.favorite) && !temporary
      ? '在地点详情里点收藏，就能在这里找到它。' : '可以更换时间、地点名称或分类。',
    action: { label: '清除筛选', onPress: clearAll },
  } : {
    title: '还没有点亮的地点',
    description: pending ? '有些日记保存了地点名称，补上坐标就能在地图上看到。' : '写日记时选择地点并保存坐标，就能在这里回看足迹。',
    action: pending && !isList ? { label: '查看待补点日记', onPress: showList } : undefined,
  };

  return <SafeAreaView edges={['top', 'bottom']} style={[styles.page, { backgroundColor: theme.background }]}>
    <PageHeader title="足迹地图" action={{ label: isList ? '返回地图' : '地点列表', disabled: busy,
      onPress: isList ? () => { Keyboard.dismiss(); update({ viewMode: 'map' }); } : showList }} />
    {data.entries.length || filtered ? <>
      <View style={[styles.search, { backgroundColor: theme.surface }]}>
        <SymbolView name={{ ios: 'magnifyingglass', android: 'search', web: 'search' }} size={17} tintColor={theme.secondary} />
        <TextInput accessibilityLabel="搜索地点" placeholder="搜索地点" value={query} returnKeyType="search" autoCorrect={false}
          placeholderTextColor={theme.secondary} style={[styles.input, { color: theme.text }]}
          onChangeText={text => { setQuery(text); resetFocus(); }} />
        {!!query && <Pressable accessibilityRole="button" accessibilityLabel="清空地点搜索" style={styles.clear}
          onPress={() => { setQuery(''); resetFocus(); }}><Text style={{ fontSize: 20, color: theme.secondary }}>×</Text></Pressable>}
        <Pressable accessibilityRole="button" accessibilityLabel={'选择时间，' + dayLabel} hitSlop={{ top: 8, bottom: 8 }}
          style={[styles.period, { borderLeftColor: theme.border }]} onPress={() => { Keyboard.dismiss(); setPickingTime(true); }}>
          <Text numberOfLines={2} style={[styles.periodLabel, { color: theme.accent }]}>{dayLabel}</Text>
          <View style={[styles.chevron, { borderColor: theme.accent }]} />
        </Pressable>
      </View>
      <FilterStrip options={[
        { key: 'all', label: '全部地点', selected: !view.favoriteOnly && !view.category, onPress: () => filter({ favoriteOnly: false, category: null }) },
        { key: 'favorite', label: '已收藏', accessibilityLabel: '仅看已收藏地点', selected: view.favoriteOnly, onPress: () => filter({ favoriteOnly: !view.favoriteOnly }) },
        ...categories.map(category => ({ key: category, label: category, selected: category === view.category,
          onPress: () => filter({ category: category === view.category ? null : category }) })),
      ]} />
      <View style={styles.summary}>
        <Text style={[styles.count, { color: theme.secondary }]}>{stats.places} 个地点 · {stats.days} 天 · {stats.records} 条日记</Text>
        {filtered && places.length > 0 && <Pressable accessibilityRole="button" hitSlop={4} onPress={clearAll}>
          <Text style={[styles.link, { color: theme.accent }]}>清除筛选</Text>
        </Pressable>}
        {isList && rows.length > 1 && <Pressable accessibilityRole="button" hitSlop={4}
          accessibilityLabel={view.sort === 'recent' ? '当前按最近到访排序，改按到访天数' : '当前按到访天数排序，改按最近到访'}
          onPress={() => { list.current?.scrollToOffset({ offset: 0, animated: false }); update({ sort: view.sort === 'recent' ? 'visits' : 'recent' }); }}>
          <Text style={[styles.link, { color: theme.accent }]}>{view.sort === 'recent' ? '最近到访' : '到访天数'} ⇅</Text>
        </Pressable>}
      </View>
    </> : null}
    {isList && !rows.length && (filtered || (!pending && !duplicateCount)) ? <PageState symbol="" {...empty} />
      : isList ? <FlatList ref={list} data={rows} keyExtractor={place => place.id} contentContainerStyle={styles.list}
      keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" initialNumToRender={10} maxToRenderPerBatch={10} windowSize={7}
      ListHeaderComponent={!filtered ? <View>
        <PendingLocations count={data.missingCoordinates} entries={data.pendingEntries} groups={data.pendingGroups} onBusyChange={setBusy} />
        {duplicateCount > 0 && <View style={styles.duplicates}>
          <SettingRow title={duplicateCount + ' 组相近地点'} description="核对名称与距离，确认后再合并"
            onPress={() => router.push({ pathname: '/metadata', params: { duplicates: '1' } } as Href)} />
        </View>}
      </View> : null}
      ListEmptyComponent={<EmptyState {...empty} compact symbol="" />}
      renderItem={({ item }) => <PlaceRow place={item} onOpen={open} onLocate={locate} />} />
      : places.length ? <GaodeMapPrivacyGate onDecline={showList} declineLabel="查看地点列表">
        <FootprintMap places={places} camera={temporary ? temporaryCamera : view.camera} focusedId={focusedId}
          onCamera={camera => temporary ? setTemporaryCamera(camera) : update({ camera })}
          onOpen={open} onList={showList} onFocus={setFocusedId} />
      </GaodeMapPrivacyGate> : <PageState symbol="" {...empty} />}
    {pickingTime && <FootprintTimeSheet value={time} today={today} onClose={() => setPickingTime(false)}
      onSelect={next => { resetFocus(); setTime(next); setPickingTime(false); }} />}
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  search: { flexDirection: 'row', alignItems: 'center', marginHorizontal: spacing.xl, marginTop: spacing.md,
    minHeight: 44, paddingLeft: spacing.md, borderRadius: radii.md },
  input: { flex: 1, minWidth: 0, paddingHorizontal: spacing.sm, paddingVertical: spacing.sm, fontSize: 13 },
  clear: { minHeight: 44, minWidth: 36, alignItems: 'center', justifyContent: 'center' },
  period: { flexDirection: 'row', maxWidth: '55%', paddingHorizontal: spacing.md, paddingVertical: spacing.xs, gap: spacing.sm,
    alignItems: 'center', justifyContent: 'center', borderLeftWidth: StyleSheet.hairlineWidth },
  periodLabel: { fontSize: 12, flexShrink: 1, textAlign: 'center', fontWeight: '600' },
  chevron: { width: 7, height: 7, marginTop: -3, borderBottomWidth: 1.5, borderRightWidth: 1.5, transform: [{ rotate: '45deg' }] },
  summary: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 32, marginHorizontal: spacing.xl, gap: spacing.sm },
  count: { fontSize: 11, flex: 1, lineHeight: 17 },
  link: { fontSize: 11, fontWeight: '600', paddingVertical: spacing.sm },
  list: { paddingHorizontal: spacing.xl, paddingBottom: spacing.xxl },
  duplicates: { marginTop: spacing.sm },
});
