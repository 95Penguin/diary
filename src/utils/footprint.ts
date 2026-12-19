import type { FootprintEntry } from '@/domain/journal';
import { localDateKey, parseLocalDateKey, type EntryDateRange } from './entry-time-range.ts';

export type FootprintPlace = {
  id: string; name: string; latitude: number; longitude: number; entries: FootprintEntry[];
};
export type FootprintCluster = {
  id: string; latitude: number; longitude: number; places: FootprintPlace[];
};
export type FootprintPlaceSummary = {
  visits: number; visitDays: number; firstVisitedAt: string; lastVisitedAt: string;
};

type Visit = Pick<FootprintEntry, 'occurredAt'>;

export const FOOTPRINT_CATEGORIES = ['家', '学校', '工作', '旅行', '常去', '想再去'] as const;

export function footprintPoint(latitude: number, longitude: number) {
  return latitude.toFixed(3) + ',' + longitude.toFixed(3);
}

export function newestFootprintFirst(a: Visit, b: Visit) {
  return Date.parse(b.occurredAt) - Date.parse(a.occurredAt);
}

export function isValidFootprintRange(start: string, end: string) {
  return Boolean(parseLocalDateKey(start) && parseLocalDateKey(end) && start <= end);
}

export function footprintRangeLabel({ start, end }: EntryDateRange, today = new Date()) {
  const year = start.slice(0, 4);
  const from = year === String(today.getFullYear()) && year === end.slice(0, 4) ? start.slice(5) : start;
  const to = year === end.slice(0, 4) ? end.slice(5) : end;
  return `${from.replace(/-/g, '.')}—${to.replace(/-/g, '.')}`;
}

export function groupFootprintPlaces(entries: FootprintEntry[]) {
  const groups = new Map<string, FootprintEntry[]>();
  for (const entry of entries) {
    const key = entry.locationName.trim() + '|' + footprintPoint(entry.latitude, entry.longitude);
    const group = groups.get(key);
    if (group) group.push(entry);
    else groups.set(key, [entry]);
  }
  return [...groups.entries()].map(([id, items]) => ({
    id,
    name: items[0].locationName.trim(),
    latitude: items.reduce((sum, item) => sum + item.latitude, 0) / items.length,
    longitude: items.reduce((sum, item) => sum + item.longitude, 0) / items.length,
    entries: items.sort(newestFootprintFirst),
  })).sort((a, b) => newestFootprintFirst(a.entries[0], b.entries[0]));
}

export function footprintGridSize(zoom: number) {
  if (zoom < 5) return 5;
  if (zoom < 8) return 0.5;
  if (zoom < 11) return 0.05;
  if (zoom < 13) return 0.01;
  if (zoom < 15) return 0.003;
  if (zoom < 17) return 0.0008;
  return 0.0002;
}

export function clusterFootprintPlaces<T extends FootprintPlace>(places: T[], zoom: number) {
  const grid = footprintGridSize(zoom);
  const groups = new Map<string, T[]>();
  for (const place of places) {
    const key = `${Math.round(place.latitude / grid)}:${Math.round(place.longitude / grid)}`;
    const group = groups.get(key);
    if (group) group.push(place);
    else groups.set(key, [place]);
  }
  return [...groups.entries()].map(([key, items]) => ({
    id: items.length === 1 ? 'place:' + items[0].id : `cluster:${grid}:${key}`,
    latitude: items.reduce((sum, item) => sum + item.latitude, 0) / items.length,
    longitude: items.reduce((sum, item) => sum + item.longitude, 0) / items.length,
    places: items,
  }));
}

function distanceMeters(first: Pick<FootprintPlace, 'latitude' | 'longitude'>, second: Pick<FootprintPlace, 'latitude' | 'longitude'>) {
  const latitude = (first.latitude + second.latitude) / 2;
  const latitudeDistance = (first.latitude - second.latitude) * 111_320;
  const longitudeDistance = (first.longitude - second.longitude) * 111_320 * Math.cos(latitude * Math.PI / 180);
  return Math.hypot(latitudeDistance, longitudeDistance);
}

export function groupFootprintRegions(places: FootprintPlace[], radiusMeters = 500) {
  const remaining = new Set(places.map((_, index) => index));
  const regions: FootprintCluster[] = [];
  while (remaining.size) {
    const seed = remaining.values().next().value as number;
    const memberIndexes = [seed];
    remaining.delete(seed);
    for (let cursor = 0; cursor < memberIndexes.length; cursor += 1) {
      const member = places[memberIndexes[cursor]];
      for (const candidateIndex of [...remaining]) {
        if (distanceMeters(member, places[candidateIndex]) <= radiusMeters) {
          memberIndexes.push(candidateIndex);
          remaining.delete(candidateIndex);
        }
      }
    }
    const members = memberIndexes.map((index) => places[index]);
    regions.push({
      id: `region:${members.map((place) => place.id).sort().join('|')}`,
      latitude: members.reduce((sum, place) => sum + place.latitude, 0) / members.length,
      longitude: members.reduce((sum, place) => sum + place.longitude, 0) / members.length,
      places: members,
    });
  }
  return regions.sort((left, right) => {
    const latest = (region: FootprintCluster) => region.places
      .flatMap((place) => place.entries)
      .reduce((value, entry) => Math.max(value, Date.parse(entry.occurredAt)), -Infinity);
    return latest(right) - latest(left);
  });
}

export function summarizeFootprintPlace(place: { entries: Visit[] }): FootprintPlaceSummary {
  const days = new Set<string>();
  let first = Infinity, last = -Infinity;
  let firstVisitedAt = '', lastVisitedAt = '';
  for (const entry of place.entries) {
    const date = new Date(entry.occurredAt);
    const time = date.getTime();
    days.add(localDateKey(date));
    if (time < first) { first = time; firstVisitedAt = entry.occurredAt; }
    if (time > last) { last = time; lastVisitedAt = entry.occurredAt; }
  }
  return {
    visits: place.entries.length,
    visitDays: days.size,
    firstVisitedAt,
    lastVisitedAt,
  };
}

export function initialFootprintCamera(places: FootprintPlace[]) {
  if (!places.length) return { latitude: 35.8, longitude: 104.2, zoom: 3.5 };
  if (places.length === 1) return { latitude: places[0].latitude, longitude: places[0].longitude, zoom: 14 };
  let north = -90, south = 90, west = 180, east = -180;
  for (const item of places) {
    north = Math.max(north, item.latitude);
    south = Math.min(south, item.latitude);
    east = Math.max(east, item.longitude);
    west = Math.min(west, item.longitude);
  }
  const latitude = (north + south) / 2;
  const longitude = (east + west) / 2;
  const span = Math.max(north - south, east - west);
  const zoom = span < 0.02 ? 14 : span < 0.2 ? 11 : span < 1 ? 9 : span < 5 ? 7 : span < 15 ? 5 : 3.5;
  return { latitude, longitude, zoom };
}
