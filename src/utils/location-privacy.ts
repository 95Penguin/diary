import type { LocationPrivacyMode } from '@/preferences/app-preferences';

export type CoordinatePrivacyChoice = Exclude<LocationPrivacyMode, 'ask'>;
export type PrivateCoordinates = { latitude: number | null; longitude: number | null };

// A coordinate used as a fallback display name must obey the same choice as the fields.
export function privateLocationLabel(name: string, latitude: number, longitude: number, choice: CoordinatePrivacyChoice) {
  if (choice === 'precise' || name.trim() !== latitude.toFixed(5) + ', ' + longitude.toFixed(5)) return name;
  if (choice === 'nameOnly') return '';
  return (Math.round(latitude * 100) / 100).toFixed(2) + ', ' + (Math.round(longitude * 100) / 100).toFixed(2);
}

export function applyLocationPrivacy(
  latitude: number | null,
  longitude: number | null,
  mode: LocationPrivacyMode,
  askChoice: CoordinatePrivacyChoice = 'precise',
): PrivateCoordinates {
  if (latitude == null || longitude == null) return { latitude: null, longitude: null };
  const resolved = mode === 'ask' ? askChoice : mode;
  if (resolved === 'nameOnly') return { latitude: null, longitude: null };
  if (resolved === 'approximate') {
    return {
      latitude: Math.round(latitude * 100) / 100,
      longitude: Math.round(longitude * 100) / 100,
    };
  }
  return { latitude, longitude };
}
