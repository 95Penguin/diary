import { useCallback, useMemo, useRef, useState } from 'react';
import { FlatList, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useSQLiteContext } from 'expo-sqlite';

import { AppDialog } from '@/components/app-dialog';
import { EmptyState, LoadError, PageLoading, PageState } from '@/components/empty-state';
import { EntryCard } from '@/components/entry-card';
import { LocationPickerModal } from '@/components/location-picker-modal';
import { MediaThumbnail } from '@/components/media-view';
import { BottomSheet } from '@/components/ui/bottom-sheet';
import { ButtonLabel, PrimaryButton, SecondaryButton } from '@/components/ui/buttons';
import { Modal } from '@/components/ui/modal';
import { PageHeader } from '@/components/ui/page-header';
import { PeriodTabs } from '@/components/ui/period-tabs';
import { SectionTitle, SettingChoice } from '@/components/ui/settings';
import {
  clearCoordinatesForLocation, getLocationPageDetail, renameLocationEverywhere, updateLocationCoordinates,
  updateLocationPreferences, type LocationCategory, type LocationPageDetail,
} from '@/database/journal-repository';
import type { Entry, EntryImage } from '@/domain/journal';
import { useAppPreferences, type LocationPrivacyMode } from '@/preferences/app-preferences';
import { colors, fonts, radii, spacing } from '@/theme/tokens';
import { dateKey } from '@/utils/date';
import { parseEntryDateRange } from '@/utils/entry-time-range';
import {
  FOOTPRINT_CATEGORIES, footprintPoint, footprintRangeLabel, newestFootprintFirst, summarizeFootprintPlace,
} from '@/utils/footprint';
import { applyLocationPrivacy } from '@/utils/location-privacy';

const categories = [['', '未分类'], ...FOOTPRINT_CATEGORIES.map(value => [value, value] as const)] as const;

function openEntry(entry: Pick<Entry, 'id'>) {
  router.push({ pathname: '/entry/[id]', params: { id: entry.id } });
}

function formatDay(value: string) {
  return dateKey(value).replace(/-/g, '/');
}

export default function LocationDetailScreen() {
  const db = useSQLiteContext();
  const { preferences, readingTheme: theme } = useAppPreferences();
  const { name, time, point } = useLocalSearchParams<{ name: string; time?: string; point?: string }>();
  const locationName = typeof name === 'string' ? name.trim() : '';
  const [detail, setDetail] = useState<LocationPageDetail | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const loadId = useRef(0);
  const [editing, setEditing] = useState<'category' | 'name' | 'confirmName' | null>(null);
  const [editValue, setEditValue] = useState('');
  const savingPreference = useRef(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [pickerVisible, setPickerVisible] = useState(false);
  const [pendingCoordinate, setPendingCoordinate] = useState<{
    address: string; latitude: number; longitude: number; privacy: LocationPrivacyMode;
  } | null>(null);

  const load = useCallback(async () => {
    const request = ++loadId.current;
    setLoadError(false);
    try {
      const place = await getLocationPageDetail(db, locationName);
      if (request !== loadId.current) return;
      if (place) place.entries.sort(newestFootprintFirst);
      setDetail(place);
    } catch {
      if (request === loadId.current) setLoadError(true);
    } finally {
      if (request === loadId.current) setLoading(false);
    }
  }, [db, locationName]);
  useFocusEffect(useCallback(() => {
    void load();
    return () => { loadId.current++; };
  }, [load]));

  const hasFilter = Boolean(time || point);
  const filtered = hasFilter && !showAll;
  const range = useMemo(() => parseEntryDateRange(typeof time === 'string' ? time : null), [time]);
  const entries = useMemo(() => {
    if (!detail) return [];
    if (!filtered) return detail.entries;
    if (time && !range) return [];
    return detail.entries.filter(entry => {
      if (entry.latitude == null || entry.longitude == null) return false;
      if (point && footprintPoint(entry.latitude, entry.longitude) !== point) return false;
      if (!range) return true;
      const day = dateKey(entry.occurredAt);
      return day >= range.start && day <= range.end;
    });
  }, [detail, filtered, point, range, time]);

  const { stats, mediaCount, gallery } = useMemo(() => {
    let mediaCount = 0;
    const gallery: { entryId: string; item: EntryImage }[] = [];
    for (const entry of entries) {
      mediaCount += entry.images.length;
      for (const item of entry.images) {
        if (gallery.length >= 30) break;
        gallery.push({ entryId: entry.id, item });
      }
    }
    return { stats: entries.length ? summarizeFootprintPlace({ entries }) : null, mediaCount, gallery };
  }, [entries]);

  async function saveAlias() {
    const next = editValue.trim();
    if (!detail || !next || next === detail.name) return;
    await renameLocationEverywhere(db, detail.name, next);
    setEditing(null);
    router.replace({ pathname: '/location/[name]', params: { name: next, ...(time && { time }), ...(point && { point }) } });
  }

  async function savePreference(change: { category?: LocationCategory | null; favorite?: boolean }) {
    if (!detail || savingPreference.current) return;
    savingPreference.current = true;
    setSaving(true);
    setSaveError(false);
    try {
      await updateLocationPreferences(db, detail.name, change);
      setDetail(current => current?.name === detail.name ? { ...current, ...change } : current);
      setEditing(null);
    } catch {
      setSaveError(true);
    } finally {
      savingPreference.current = false;
      setSaving(false);
    }
  }

  async function confirmCoordinateUpdate() {
    if (!detail || !pendingCoordinate || pendingCoordinate.privacy === 'ask') return;
    const { latitude, longitude, address, privacy } = pendingCoordinate;
    if (privacy === 'nameOnly') {
      await clearCoordinatesForLocation(db, detail.name);
      setPendingCoordinate(null);
      // Without coordinates the repository no longer returns a map detail.
      if (router.canGoBack()) router.back();
      else router.replace('/footprint-map');
      return;
    }
    const coordinates = applyLocationPrivacy(latitude, longitude, privacy);
    if (coordinates.latitude == null || coordinates.longitude == null) return;
    await updateLocationCoordinates(db, detail.name, {
      address: privacy === 'precise' ? address : detail.name, latitude: coordinates.latitude, longitude: coordinates.longitude,
    });
    setPendingCoordinate(null);
    if (point) router.setParams({ point: footprintPoint(coordinates.latitude, coordinates.longitude) });
    await load();
  }

  const safe = [styles.safe, { backgroundColor: theme.background }];
  if (loading || loadError || !detail || detail.name !== locationName) {
    return <SafeAreaView style={safe}>
      <PageHeader title="地点详情" />
      {loading ? <PageLoading /> : loadError
        ? <LoadError title="地点详情暂时没有加载出来" onRetry={() => void load()} />
        : <PageState title="没有找到这个地点" description="地点可能已被重命名、合并或清除坐标。" />}
    </SafeAreaView>;
  }

  const scope = `“${detail.name}”的全部 ${detail.entries.length} 条同名记录和所有同名草稿`;
  const cancelUpdate = () => setPendingCoordinate(null);
  const clearing = pendingCoordinate?.privacy === 'nameOnly';
  const precision = pendingCoordinate?.privacy === 'approximate' ? '约 1 公里范围的模糊坐标' : '精确坐标';
  const selected = filtered ? entries[0] : null;
  const latitude = selected?.latitude ?? detail.latitude;
  const longitude = selected?.longitude ?? detail.longitude;
  const address = detail.address && detail.address !== detail.name
    && footprintPoint(latitude, longitude) === footprintPoint(detail.latitude, detail.longitude)
    ? detail.address : `${latitude.toFixed(5)}, ${longitude.toFixed(5)}`;
  const closeEditor = () => { if (!saving) { setEditing(null); setSaveError(false); } };
  const canRename = !!editValue.trim() && editValue.trim() !== detail.name;
  const confirmRename = () => { if (canRename) setEditing('confirmName'); };
  const preferenceError = saveError && <Text accessibilityRole="alert" style={[styles.hint, { color: theme.danger }]}>
    地点偏好没有保存，请重试。
  </Text>;

  return <SafeAreaView edges={['top', 'bottom']} style={safe}>
    <PageHeader title="地点详情" action={{ label: '改名', accessibilityLabel: '改名或合并地点', disabled: saving,
      onPress: () => { setEditValue(detail.name); setEditing('name'); } }} />
    <FlatList data={entries} keyExtractor={entry => entry.id} contentContainerStyle={styles.scroll}
      showsVerticalScrollIndicator={false} initialNumToRender={12} maxToRenderPerBatch={10} windowSize={7}
      renderItem={({ item }) => <EntryCard entry={item} showDate onPress={openEntry} />}
      ListEmptyComponent={<EmptyState compact title="当前范围没有记录" description="可以切换到全部同名记录查看。" />}
      ListHeaderComponent={<>
        <View style={styles.nameRow}>
          <Text selectable style={[styles.name, { color: theme.text }]}>{detail.name}</Text>
          <SecondaryButton disabled={saving} accessibilityLabel={detail.favorite ? '取消收藏地点' : '收藏地点'}
            accessibilityState={{ selected: detail.favorite }} onPress={() => void savePreference({ favorite: !detail.favorite })}>
            <ButtonLabel tone="secondary">{detail.favorite ? '★ 已收藏' : '☆ 收藏'}</ButtonLabel>
          </SecondaryButton>
        </View>
        {stats && <Text selectable style={[styles.hint, { color: theme.secondary }]}>{address}</Text>}
        <View style={styles.actions}>
          <SecondaryButton disabled={saving} accessibilityLabel="设置地点分类" style={styles.action}
            onPress={() => { setSaveError(false); setEditing('category'); }}>
            <ButtonLabel tone="secondary">{detail.category ? '分类 · ' + detail.category : '设置分类'}  ›</ButtonLabel>
          </SecondaryButton>
          <SecondaryButton disabled={saving || !stats} accessibilityLabel="修正地点位置" style={styles.action}
            onPress={() => setPickerVisible(true)}><ButtonLabel tone="secondary">修正位置  ›</ButtonLabel></SecondaryButton>
        </View>
        {editing !== 'category' && preferenceError}
        <Text style={[styles.hint, { color: theme.secondary }]}>收藏和分类按地点名称保存，修正位置会同步所有同名记录和草稿。</Text>
        {hasFilter && <View style={styles.scope}>
          <PeriodTabs options={[{ value: 'map', label: '地图所选' }, { value: 'all', label: '全部同名' }]}
            selected={filtered ? 'map' : 'all'} onSelect={value => setShowAll(value === 'all')} />
          <Text style={[styles.scopeHint, { color: theme.secondary }]}>{filtered
            ? [point ? '所选位置' : '有坐标的记录', range ? footprintRangeLabel(range) : time ? '日期无效' : '全部时间'].join(' · ')
            : '全部时间 · 含未保存坐标的同名记录'}</Text>
        </View>}
        {stats && <View style={[styles.stats, { backgroundColor: theme.surface }]}>
          <View style={styles.counts}>
            <Text style={[styles.count, { color: theme.accent }]}>到访 {stats.visitDays} 天</Text>
            <Text style={[styles.count, { color: theme.accent }]}>共 {stats.visits} 条日记</Text>
          </View>
          <View style={styles.dates}>
            <Text style={[styles.hint, { color: theme.secondary }]}>初次到访 {formatDay(stats.firstVisitedAt)}</Text>
            <Text style={[styles.hint, { color: theme.secondary }]}>最近到访 {formatDay(stats.lastVisitedAt)}</Text>
          </View>
        </View>}
        {mediaCount > 0 && <>
          <SectionTitle>{`这里的影像 · ${mediaCount} 个${mediaCount > gallery.length ? '（最近 30 个）' : ''}`}</SectionTitle>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.gallery}>
            {gallery.map(({ entryId, item }, index) => <Pressable key={item.id} accessibilityRole="button"
              accessibilityLabel={`查看第 ${index + 1} 个媒体的原记录`} onPress={() => openEntry({ id: entryId })}>
              <MediaThumbnail media={item} style={styles.photo} />
            </Pressable>)}
          </ScrollView>
        </>}
        {stats && <SectionTitle>{`在这里留下的时光 · ${entries.length} 条`}</SectionTitle>}
      </>}
    />

    {editing === 'category' && <BottomSheet visible scrollable contentHeight={270} onClose={closeEditor}
      backgroundColor={theme.background} contentContainerStyle={styles.categorySheet}>
      <SettingChoice title="地点分类" options={categories} value={detail.category ?? ''}
        onChange={value => { if ((value || null) === detail.category) closeEditor(); else void savePreference({ category: value || null }); }} />
      <Text style={[styles.hint, { color: theme.secondary }]}>此分类适用于所有同名地点。</Text>
      {preferenceError}
      <SecondaryButton onPress={closeEditor} disabled={saving}><ButtonLabel tone="secondary">取消</ButtonLabel></SecondaryButton>
    </BottomSheet>}

    {editing === 'name' && <Modal visible transparent animationType="fade" onRequestClose={closeEditor}>
      <Pressable accessible={false} onPress={closeEditor} style={styles.overlay}>
        <Pressable accessible={false} onPress={event => event.stopPropagation()} style={[styles.editor, { backgroundColor: theme.background }]}>
          <ScrollView keyboardShouldPersistTaps="handled">
            <Text style={[styles.editorTitle, { color: theme.text }]}>改名或合并地点</Text>
            <TextInput accessibilityLabel="新地点名称" autoFocus maxLength={100} value={editValue} onChangeText={setEditValue}
              onSubmitEditing={confirmRename} returnKeyType="done" placeholder="例如学校、家" placeholderTextColor={theme.secondary}
              style={[styles.input, { backgroundColor: theme.surface, color: theme.text }]} />
            <Text style={[styles.hint, { color: theme.secondary }]}>改名会更新所有同名记录和草稿，包括回收站中的记录。已有同名地点将自动合并。</Text>
            <View style={styles.actions}>
              <SecondaryButton style={styles.action} onPress={closeEditor}><ButtonLabel tone="secondary">取消</ButtonLabel></SecondaryButton>
              <PrimaryButton style={styles.action} disabled={!canRename} onPress={confirmRename}><ButtonLabel>下一步</ButtonLabel></PrimaryButton>
            </View>
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>}
    {editing === 'confirmName' && <AppDialog visible title="确认改名或合并？"
      message={`将“${detail.name}”的所有同名记录和草稿改为“${editValue.trim()}”，包括回收站中的记录。已有同名地点将合并，原坐标保留。`}
      onClose={closeEditor} actions={[
        { label: '返回修改', onPress: () => setEditing('name') },
        { label: '确认改名', tone: 'primary', onPress: saveAlias },
      ]} />}
    {pickerVisible && <LocationPickerModal visible name={detail.name} latitude={latitude} longitude={longitude}
      accuracy={null} onClose={() => setPickerVisible(false)} onApply={({ address, latitude, longitude }) => {
        setPickerVisible(false);
        setPendingCoordinate({ address, latitude, longitude, privacy: preferences.locationPrivacyMode });
      }} />}
    {pendingCoordinate?.privacy === 'ask' ? <AppDialog visible title="怎样保存这个地点？"
      message={`选择后会请你确认是否同步更新${scope}。`} onClose={cancelUpdate}
      actions={[
        { label: '只存名称', onPress: () => setPendingCoordinate({ ...pendingCoordinate, privacy: 'nameOnly' }) },
        { label: '约 1 公里', onPress: () => setPendingCoordinate({ ...pendingCoordinate, privacy: 'approximate' }) },
        { label: '精确坐标', tone: 'primary', onPress: () => setPendingCoordinate({ ...pendingCoordinate, privacy: 'precise' }) },
        { label: '取消', onPress: cancelUpdate },
      ]} /> : pendingCoordinate ? <AppDialog visible
      title={clearing ? '清除这个地点的坐标？' : '更新这个地点的位置？'}
      message={clearing
        ? `只存名称会清除${scope}的已有坐标，同时清除地点资料里的坐标和详细地址。此操作无法撤销。`
        : `将为${scope}同步保存新位置的${precision}，并更新地点资料。记录正文和收藏状态不变。`}
      onClose={cancelUpdate} actions={[
        { label: '取消', onPress: cancelUpdate },
        { label: clearing ? '清除坐标' : '确认更新', tone: clearing ? 'danger' : 'primary', onPress: confirmCoordinateUpdate },
      ]} /> : null}
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  scroll: { paddingHorizontal: spacing.xl, paddingTop: spacing.lg, paddingBottom: spacing.xxxl },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  name: { flex: 1, minWidth: 0, fontFamily: fonts.serif, fontSize: 22, lineHeight: 32, fontWeight: '600' },
  hint: { fontSize: 11, lineHeight: 18 },
  scope: { marginTop: spacing.lg },
  scopeHint: { marginTop: spacing.sm, fontSize: 11, lineHeight: 18, textAlign: 'center' },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.md, marginBottom: spacing.xs },
  action: { flexGrow: 1, flexBasis: 112 },
  stats: { marginTop: spacing.md, padding: spacing.lg, borderRadius: radii.lg, gap: spacing.sm },
  counts: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: spacing.xs },
  count: { fontSize: 15, fontWeight: '700' },
  dates: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: spacing.xs },
  gallery: { gap: spacing.sm },
  photo: { width: 96, height: 96, borderRadius: radii.md },
  categorySheet: { gap: spacing.md, paddingTop: spacing.xxl, paddingHorizontal: spacing.xl },
  overlay: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.xl, backgroundColor: colors.overlay },
  editor: { width: '100%', maxWidth: 380, maxHeight: '95%', padding: spacing.xl, borderRadius: radii.lg },
  editorTitle: { fontFamily: fonts.serif, fontSize: 18, fontWeight: '600' },
  input: { minHeight: 46, marginVertical: spacing.md, paddingHorizontal: spacing.md, borderRadius: radii.md, fontSize: 14 },
});
