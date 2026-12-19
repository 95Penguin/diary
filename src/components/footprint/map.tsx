import { Circle, MapType, MapView, Marker, type LatLngBounds, type MapViewRef } from 'expo-gaode-map';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Keyboard, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { RegionCard } from '@/components/footprint/region-card';
import { ButtonLabel, PrimaryButton, SecondaryButton } from '@/components/ui/buttons';
import type { FootprintViewPreferences } from '@/database/journal-repository';
import { useAppPreferences } from '@/preferences/app-preferences';
import { colors, radii, spacing } from '@/theme/tokens';
import { wgs84ToGcj02, type MapCoordinate } from '@/utils/china-coordinates';
import { clusterFootprintPlaces, footprintGridSize, initialFootprintCamera } from '@/utils/footprint';
import type { MappedPlace } from '@/utils/footprint-view';

type Props = {
  places: MappedPlace[];
  camera: FootprintViewPreferences['camera'];
  focusedId?: string;
  onFocus: (id?: string) => void;
  onCamera: (camera: NonNullable<FootprintViewPreferences['camera']>) => void;
  onOpen: (place: MappedPlace) => void;
  onList: () => void;
};

function mapPoint({ latitude, longitude }: MapCoordinate) {
  return wgs84ToGcj02({ latitude, longitude });
}

// Keep a margin while panning. Native bounds and marker positions are both GCJ-02.
function nearViewport({ latitude, longitude }: MapCoordinate, bounds?: LatLngBounds) {
  if (!bounds?.northeast || !bounds.southwest) return true;
  const { northeast: ne, southwest: sw } = bounds;
  const lat = (ne.latitude - sw.latitude) / 3;
  const lng = (ne.longitude - sw.longitude) / 3;
  if (!(lat > 0 && lng > 0)) return true;
  return latitude >= sw.latitude - lat && latitude <= ne.latitude + lat
    && longitude >= sw.longitude - lng && longitude <= ne.longitude + lng;
}

export function FootprintMap({ places, camera, focusedId, onFocus, onCamera, onOpen, onList }: Props) {
  const { readingTheme: theme, isDark } = useAppPreferences();
  const map = useRef<MapViewRef>(null);
  const viewport = useRef<{ width: number; height: number } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<'loading' | 'timeout' | 'ready'>('loading');
  const [bounds, setBounds] = useState<LatLngBounds>();
  const [selected, setSelected] = useState<string>();
  const [restoredCamera] = useState(camera);
  const lastPress = useRef<{ id: string; at: number } | null>(null);
  const initial = useMemo(() => initialFootprintCamera(places), [places]);
  const zoom = camera?.zoom ?? initial.zoom;
  const regions = useMemo(() => clusterFootprintPlaces(places, zoom).map(region => ({
    ...region, point: mapPoint(region), count: region.places.reduce((sum, place) => sum + place.entries.length, 0),
  })), [places, zoom]);
  const visible = useMemo(() => status === 'ready'
    ? regions.filter(region => nearViewport(region.point, bounds)) : [], [regions, bounds, status]);
  const active = visible.find(region => focusedId ? region.places.some(p => p.id === focusedId) : region.id === selected);
  const focused = focusedId && active?.places.find(place => place.id === focusedId);

  const close = useCallback(() => {
    setSelected(undefined);
    onFocus(undefined);
    lastPress.current = null;
  }, [onFocus]);
  useEffect(() => {
    if (status !== 'loading') return;
    const timer = setTimeout(() => setStatus('timeout'), 10000);
    return () => clearTimeout(timer);
  }, [status, attempt]);

  const fit = useCallback(async (duration: number) => {
    const current = map.current;
    if (!current) return;
    const size = viewport.current;
    try {
      await current.fitToCoordinates(places.map(mapPoint), {
        duration, paddingFactor: 1.2, paddingPx: 36, minZoom: 3, maxZoom: 14, singlePointZoom: 14,
        ...(size && size.width > 72 && size.height > 72 && { viewportWidthPx: size.width, viewportHeightPx: size.height }),
      });
    } catch {
      if (map.current === current) {
        void current.moveCamera({ target: mapPoint(initial), zoom: initial.zoom }, duration).catch(() => undefined);
      }
    }
  }, [initial, places]);

  const lastPlaces = useRef(places);
  useEffect(() => {
    if (status !== 'ready') return;
    const previous = lastPlaces.current;
    const first = previous === places;
    if (first && restoredCamera) return;
    // Editing a favorite or category does not change the points on screen.
    if (!first && previous.length === places.length && places.every((p, i) =>
      p.id === previous[i].id && p.latitude === previous[i].latitude && p.longitude === previous[i].longitude)) return;
    const timer = setTimeout(() => {
      lastPlaces.current = places;
      if (!first) close();
      void fit(first ? 0 : 320);
    }, first ? 0 : 180);
    return () => clearTimeout(timer);
  }, [places, status, fit, restoredCamera, close]);

  function move(point: MapCoordinate, level: number) {
    void map.current?.moveCamera({ target: point, zoom: Math.min(17, level) }, 320).catch(() => undefined);
  }

  function press(region: typeof regions[number], at: number) {
    Keyboard.dismiss();
    onFocus(undefined);
    setSelected(region.id);
    const previous = lastPress.current;
    lastPress.current = { id: region.id, at };
    if (previous?.id === region.id && at - previous.at < 320) {
      lastPress.current = null;
      move(region.point, zoom + 3);
    }
  }

  return <View style={styles.shell}>
    <View style={[styles.map, { backgroundColor: theme.surface }]} onLayout={event => { viewport.current = event.nativeEvent.layout; }}>
      <MapView key={attempt} ref={map} style={StyleSheet.absoluteFill}
        mapType={isDark ? MapType.Night : MapType.Standard}
        initialCameraPosition={{ target: camera ? { latitude: camera.latitude, longitude: camera.longitude } : mapPoint(initial), zoom }}
        minZoom={3} maxZoom={17} compassEnabled={false} zoomControlsEnabled={false}
        myLocationButtonEnabled={false} rotateGesturesEnabled={false} tiltGesturesEnabled={false} scrollGesturesEnabled zoomGesturesEnabled
        onLoad={() => setStatus('ready')} onMapPress={() => { Keyboard.dismiss(); close(); }}
        onCameraIdle={({ nativeEvent }) => {
          const { target, zoom: level } = nativeEvent.cameraPosition;
          if (status !== 'ready' || !target || level == null) return;
          if ((active && !nearViewport(active.point, nativeEvent.latLngBounds))
            || (selected && !focusedId && footprintGridSize(zoom) !== footprintGridSize(level))) close();
          setBounds(nativeEvent.latLngBounds);
          onCamera({ latitude: target.latitude, longitude: target.longitude, zoom: level });
        }}>
        {visible.map(region => <Circle key={'halo-' + region.id} center={region.point}
          radius={Math.min(360, 180 + Math.log2(region.count + 1) * 32)}
          fillColor={active === region ? 'rgba(111,156,138,0.25)' : 'rgba(111,156,138,0.14)'}
          strokeColor={active === region ? 'rgba(79,125,107,0.72)' : 'rgba(111,156,138,0.34)'}
          strokeWidth={1} zIndex={Math.max(0, region.count - 1)} onCirclePress={event => press(region, event.timeStamp)} />)}
        {visible.map(region => {
          const leafSize = Math.min(28, 18 + Math.log2(region.count + 1) * 2);
          const highlighted = active === region;
          return <Marker key={region.id} position={region.point} zIndex={highlighted ? 100000 : region.count}
            cacheKey={['footprint', region.places.length, region.count, highlighted].join('-')}
            onMarkerPress={event => press(region, event.timeStamp)}>
            <View style={[styles.memoryMarker, { width: leafSize + 8, height: leafSize + 8 }, highlighted && styles.memoryMarkerActive]}>
              <View style={[styles.memoryLeaf, { width: leafSize * 1.18, height: leafSize * 0.72 }, highlighted && styles.memoryLeafActive]}>
                <View style={styles.memoryLeafVein} />
              </View>
              <View style={styles.memoryLeafStem} />
              {region.places.length > 1 && <View style={styles.clusterBadge}>
                <Text style={styles.clusterBadgeText} allowFontScaling={false}>{region.places.length > 99 ? '99+' : region.places.length}</Text>
              </View>}
            </View>
          </Marker>;
        })}
      </MapView>
      {status === 'ready' ? <Pressable accessibilityRole="button" accessibilityLabel="显示筛选范围内的全部足迹"
        style={[styles.reset, { backgroundColor: theme.background }]} onPress={() => { close(); void fit(360); }}>
        <Text style={[styles.link, { color: theme.accent }]}>查看全图</Text>
      </Pressable> : status === 'timeout' ? <ScrollView style={[StyleSheet.absoluteFill, { backgroundColor: theme.surface }]}
        contentContainerStyle={styles.center}>
        <Text style={[styles.failure, { color: theme.text }]}>地图暂时没有加载出来</Text>
        <Text style={{ color: theme.secondary, fontSize: 12 }}>可以先在地点列表里查看已保存的足迹。</Text>
        <PrimaryButton onPress={() => { setStatus('loading'); setAttempt(value => value + 1); }}>
          <ButtonLabel>重新加载</ButtonLabel>
        </PrimaryButton>
        <SecondaryButton onPress={onList}><ButtonLabel tone="secondary">切换地点列表</ButtonLabel></SecondaryButton>
      </ScrollView> : <View style={[StyleSheet.absoluteFill, styles.center, { backgroundColor: theme.surface }]}>
        <ActivityIndicator accessibilityLabel="正在加载地图" color={theme.accent} />
      </View>}
    </View>
    {active && status === 'ready' && <RegionCard key={focused ? focused.id : active.id}
      places={focused ? [focused] : active.places} onClose={close} onOpen={onOpen}
      onLocate={place => { setSelected(undefined); onFocus(place.id); move(mapPoint(place), 17); }}
      onZoom={zoom < 17 ? () => move(active.point, zoom + 3) : undefined} />}
  </View>;
}

const styles = StyleSheet.create({
  shell: { flex: 1, marginHorizontal: spacing.md, marginTop: spacing.xs, marginBottom: spacing.md },
  map: { flex: 1, overflow: 'hidden', borderRadius: radii.lg },
  reset: { position: 'absolute', right: spacing.md, bottom: spacing.md, minHeight: 40, justifyContent: 'center',
    paddingHorizontal: spacing.md, borderRadius: radii.pill, elevation: 3 },
  link: { fontSize: 12, fontWeight: '600' },
  center: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.lg, gap: spacing.md },
  failure: { fontWeight: '600', fontSize: 16 },
  memoryMarker: { alignItems: 'center', justifyContent: 'center', borderRadius: 24, backgroundColor: '#FFFFFFB8', elevation: 2 },
  memoryMarkerActive: { backgroundColor: '#FFFFFFF2', elevation: 4 },
  memoryLeaf: { overflow: 'hidden', borderTopLeftRadius: 3, borderTopRightRadius: 24, borderBottomRightRadius: 3, borderBottomLeftRadius: 24, backgroundColor: '#7FA593', transform: [{ rotate: '-28deg' }] },
  memoryLeafActive: { backgroundColor: colors.primary, transform: [{ rotate: '-28deg' }, { scale: 1.08 }] },
  memoryLeafVein: { position: 'absolute', left: '15%', top: '46%', width: '70%', height: 1.25, borderRadius: 1, backgroundColor: '#DDEBE5CC' },
  memoryLeafStem: { position: 'absolute', left: '18%', bottom: '17%', width: 7, height: 1.5, borderRadius: 1, backgroundColor: '#7FA593', transform: [{ rotate: '-28deg' }] },
  clusterBadge: { position: 'absolute', top: 0, right: 0, minWidth: 18, height: 18, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4, borderRadius: 9, backgroundColor: colors.primary },
  clusterBadgeText: { color: '#FFFFFF', fontSize: 9, fontWeight: '800' },
});
