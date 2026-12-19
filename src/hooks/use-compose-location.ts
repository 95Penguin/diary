import { useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import * as Location from 'expo-location';
import { ExpoGaodeMapModule, reGeocode } from 'expo-gaode-map';
import { useSQLiteContext } from 'expo-sqlite';
import { configureGaode, hasGaodeConsent } from '@/utils/gaode-privacy';
import { formatLocationName } from '@/utils/location-name';
import { wgs84ToGcj02 } from '@/utils/china-coordinates';
import { rankNearbyPois } from '@/utils/location-poi';

export function useComposeLocation() {
  const db = useSQLiteContext();
  const [locationName, setLocationName] = useState('');
  const [locationAddress, setLocationAddress] = useState('');
  const [latitude, setLatitude] = useState<number | null>(null);
  const [longitude, setLongitude] = useState<number | null>(null);
  const [locationAccuracy, setLocationAccuracy] = useState<number | null>(null);
  const [locationCoordinateChanged, setLocationCoordinateChanged] = useState(false);
  const [locating, setLocating] = useState(false);
  const [locationStatus, setLocationStatus] = useState('');
  const [locationDialog, setLocationDialog] = useState<{ title: string; message: string; settings?: boolean } | null>(null);
  const locationRequestRef = useRef(0);
  const addressRequestRef = useRef(0);

  useEffect(() => () => {
    locationRequestRef.current += 1;
    addressRequestRef.current += 1;
  }, []);

  function stopLocating() {
    locationRequestRef.current += 1;
    addressRequestRef.current += 1;
    setLocationStatus('');
    setLocating(false);
  }

  async function fillCurrentLocation() {
    if (locating) return;
    const requestId = ++locationRequestRef.current;
    const startedAt = Date.now();
    setLocating(true);
    setLocationStatus('正在查找可用位置…');

    const formatElapsed = () => {
      const elapsed = Date.now() - startedAt;
      return elapsed < 1000 ? `${elapsed} 毫秒` : `${(elapsed / 1000).toFixed(1)} 秒`;
    };

    const resolveAddress = async (position: Location.LocationObject, source: string) => {
      const addressRequest = ++addressRequestRef.current;
      const { latitude: nextLatitude, longitude: nextLongitude, accuracy } = position.coords;
      if (requestId !== locationRequestRef.current) return;
      setLocationStatus(`${source}${accuracy != null ? ` · 约 ±${Math.max(1, Math.round(accuracy))} 米` : ''} · 地址解析中…`);
      try {
        const systemAddressPromise = Location.reverseGeocodeAsync({ latitude: nextLatitude, longitude: nextLongitude }).catch(() => []);
        const current = () => requestId === locationRequestRef.current && addressRequest === addressRequestRef.current;
        const resolveWithGaode = async () => {
          if (!(await hasGaodeConsent(db)) || !current()) return null;
          await configureGaode(ExpoGaodeMapModule);
          if (!current()) return null;
          return reGeocode({ location: wgs84ToGcj02({ latitude: nextLatitude, longitude: nextLongitude }), radius: 200 });
        };
        const gaodeResult = Platform.OS === 'android' ? await Promise.race([
          resolveWithGaode(),
          new Promise<never>((_, reject) => {
            setTimeout(() => reject(new Error('gaode-address-timeout')), 4000);
          }),
        ]).catch(() => null) : null;
        const nearbyPoi = gaodeResult ? rankNearbyPois(gaodeResult.pois)[0] : null;
        const addresses = nearbyPoi ? [] : await Promise.race([
          systemAddressPromise,
          new Promise<never>((_, reject) => {
            setTimeout(() => reject(new Error('address-timeout')), 6000);
          }),
        ]);
        if (requestId !== locationRequestRef.current || addressRequest !== addressRequestRef.current) return;
        const nextLocationName = nearbyPoi?.name || formatLocationName(addresses[0]);
        if (nextLocationName) {
          const systemAddress = addresses[0]?.formattedAddress?.trim();
          setLocationAddress(gaodeResult?.formattedAddress?.trim() || systemAddress || nearbyPoi?.address?.trim() || '');
          setLocationName(nextLocationName);
          setLocationStatus(`${source}${accuracy != null ? ` · 约 ±${Math.max(1, Math.round(accuracy))} 米` : ''} · ${formatElapsed()}`);
        } else {
          setLocationStatus(`${source} · 坐标已保存，未查询到地址`);
        }
      } catch {
        if (requestId === locationRequestRef.current && addressRequest === addressRequestRef.current) {
          setLocationStatus(`${source} · 坐标已保存，地址解析暂不可用`);
        }
      }
    };

    const applyPosition = (position: Location.LocationObject, source: string) => {
      if (requestId !== locationRequestRef.current) return;
      const { latitude: nextLatitude, longitude: nextLongitude, accuracy } = position.coords;
      setLatitude(nextLatitude);
      setLongitude(nextLongitude);
      setLocationCoordinateChanged(true);
      setLocationAccuracy(accuracy);
      setLocationAddress('');
      setLocationName(`${nextLatitude.toFixed(5)}, ${nextLongitude.toFixed(5)}`);
      setLocationStatus(`${source}${accuracy != null ? ` · 约 ±${Math.max(1, Math.round(accuracy))} 米` : ''} · ${formatElapsed()}`);
      setLocating(false);
      void resolveAddress(position, source);
    };

    try {
      const provider = await Location.getProviderStatusAsync();
      if (requestId !== locationRequestRef.current) return;
      if (!provider.locationServicesEnabled) {
        setLocationStatus('系统定位服务未开启');
        setLocationDialog({ title: '定位服务未开启', message: '请先打开手机定位服务，或直接手动填写地点。' });
        return;
      }
      let permission = await Location.getForegroundPermissionsAsync();
      if (!permission.granted && permission.canAskAgain) {
        permission = await Location.requestForegroundPermissionsAsync();
      }
      if (requestId !== locationRequestRef.current) return;
      if (!permission.granted) {
        setLocationStatus('没有位置权限');
        setLocationDialog({
          title: '没有定位权限',
          message: permission.canAskAgain
            ? '请允许拾时在使用期间获取位置，或直接手动填写地点。'
            : '定位权限已被关闭，请前往系统设置允许拾时获取位置。',
          settings: !permission.canAskAgain,
        });
        return;
      }
      if (Platform.OS === 'android' && provider.networkAvailable === false) {
        try {
          await Location.enableNetworkProviderAsync();
        } catch {
          // The user can decline Google's high-accuracy prompt; GPS may still work.
        }
      }
      const freshPosition = Promise.race([
        Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.Balanced,
          mayShowUserSettingsDialog: true,
        }),
        new Promise<never>((_, reject) => {
          setTimeout(() => reject(new Error('coordinate-timeout')), 12_000);
        }),
      ]);
      // The current request may fail before the cached lookup settles.
      void freshPosition.catch(() => undefined);
      const recentPosition = await Location.getLastKnownPositionAsync({
        maxAge: 2 * 60 * 60 * 1000,
        requiredAccuracy: 1000,
      }).catch(() => null);
      if (recentPosition) {
        applyPosition(recentPosition, '快速定位');
        void freshPosition.then((position) => {
          if (requestId !== locationRequestRef.current) return;
          const recentAccuracy = recentPosition.coords.accuracy ?? Number.POSITIVE_INFINITY;
          const freshAccuracy = position.coords.accuracy ?? Number.POSITIVE_INFINITY;
          if (freshAccuracy < recentAccuracy * 0.8) applyPosition(position, '精准定位');
        }).catch(() => {
          // A cached coordinate is already usable; a failed refinement is non-blocking.
        });
      } else {
        applyPosition(await freshPosition, '精准定位');
      }
    } catch (error) {
      if (requestId !== locationRequestRef.current) return;
      const timedOut = error instanceof Error && error.message === 'coordinate-timeout';
      setLocationDialog({
        title: timedOut ? '定位超时' : '无法获取坐标',
        message: timedOut
          ? '12 秒内没有收到系统坐标，也没有可用的最近坐标。请打开 Wi-Fi 或移动网络后重试，也可以直接填写地点。'
          : '系统定位暂时没有返回坐标。请检查拾时的位置权限后重试，或直接填写地点。',
        settings: true,
      });
      setLocationStatus(timedOut ? '定位超时，可尝试地图选点' : '暂时无法获取坐标');
    }
    finally {
      if (requestId === locationRequestRef.current) setLocating(false);
    }
  }

  return {
    locationName, setLocationName, locationAddress, setLocationAddress,
    latitude, setLatitude, longitude, setLongitude, locationAccuracy, setLocationAccuracy,
    locationCoordinateChanged, setLocationCoordinateChanged, locationDialog, setLocationDialog,
    locationStatus, locating, fillCurrentLocation, stopLocating,
  };
}
