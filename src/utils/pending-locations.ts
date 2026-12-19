import type { PendingLocationGroup } from '../domain/journal';
import { formatLocationName } from './location-name.ts';
import { applyLocationPrivacy, type CoordinatePrivacyChoice } from './location-privacy.ts';

type Point = { latitude: number; longitude: number };
type Geocoder = Pick<typeof import('expo-location'), 'geocodeAsync' | 'reverseGeocodeAsync'>;
export type LocationPreview = PendingLocationGroup & { detail: string; point: Point | null };

// A personal nickname has no reliable meaning to a public address lookup.
export function requiresManualLocation(name: string) {
  return /^(家|家里|我家|老家|学校|宿舍|单位|公司|办公室|home|work|school)$/i.test(name.trim());
}

// No writes here. A single match is still only a suggestion for the user to review.
export async function previewLocations(
  groups: PendingLocationGroup[], privacy: CoordinatePrivacyChoice, geocoder: Geocoder,
  cancelled: () => boolean, progress: (completed: number) => void,
) {
  const rows: LocationPreview[] = [];
  if (privacy === 'nameOnly') return rows;
  for (const group of groups) {
    if (cancelled()) return [];
    const row: LocationPreview = { ...group, detail: '请逐条定位', point: null };
    try {
      const matches = requiresManualLocation(group.locationName) ? [] : await geocoder.geocodeAsync(group.locationName);
      if (cancelled()) return [];
      if (matches.length === 1) {
        const { latitude, longitude } = matches[0];
        if (Number.isFinite(latitude) && Math.abs(latitude) <= 90 &&
            Number.isFinite(longitude) && Math.abs(longitude) <= 180) {
          const point = applyLocationPrivacy(latitude, longitude, privacy);
          if (point.latitude != null && point.longitude != null) {
            row.point = { latitude: point.latitude, longitude: point.longitude };
            const addresses = await geocoder.reverseGeocodeAsync(row.point).catch(() => []);
            if (cancelled()) return [];
            const digits = privacy === 'approximate' ? 2 : 5;
            row.detail = formatLocationName(addresses[0]) ||
              point.latitude.toFixed(digits) + ', ' + point.longitude.toFixed(digits);
          }
        }
      } else if (matches.length > 1) row.detail = '找到多个位置，请逐条定位';
      else row.detail = '未找到唯一位置，请逐条定位';
    } catch {
      row.detail = '查询失败，请重试或逐条定位';
    }
    if (cancelled()) return [];
    rows.push(row);
    progress(rows.length);
  }
  return rows;
}
