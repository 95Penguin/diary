import type { FootprintViewPreferences, LocationMapPreference } from '../database/journal-repository';
import type { FootprintEntry } from '../domain/journal';

import { encodeEntryDateRange, localDateKey, type EntryDateRange } from './entry-time-range.ts';
import { footprintPoint, groupFootprintPlaces, type FootprintPlace } from './footprint.ts';

export type MappedPlace = FootprintPlace & LocationMapPreference & { days: string[] };

export function mappedPlaces(entries: FootprintEntry[], preferences: Record<string, LocationMapPreference>, range: EntryDateRange | null): MappedPlace[] {
  const inRange = range ? entries.filter(entry => {
    const day = localDateKey(new Date(entry.occurredAt));
    return day >= range.start && day <= range.end;
  }) : entries;
  return groupFootprintPlaces(inRange).map(place => ({
    ...place,
    favorite: preferences[place.name]?.favorite === true,
    category: preferences[place.name]?.category ?? null,
    days: [...new Set(place.entries.map(entry => localDateKey(new Date(entry.occurredAt))))],
  }));
}

export function matchingPlaces(places: MappedPlace[], query: string, favoriteOnly: boolean, category: LocationMapPreference['category']) {
  const text = query.trim().toLowerCase();
  return places.filter(place =>
    (!favoriteOnly || place.favorite) && (!category || place.category === category)
    && (!text || place.name.toLowerCase().includes(text)));
}

export function sortedPlaces(places: MappedPlace[], sort: FootprintViewPreferences['sort']) {
  // Stable sorting preserves recency as the last tie-breaker.
  return sort === 'recent' ? places : [...places].sort((a, b) => b.days.length - a.days.length || b.entries.length - a.entries.length);
}

export function footprintStats(places: MappedPlace[]) {
  const days = new Set<string>();
  let records = 0;
  for (const place of places) {
    records += place.entries.length;
    for (const day of place.days) days.add(day);
  }
  return { places: places.length, days: days.size, records };
}

export function footprintLocationParams(place: FootprintPlace, range: EntryDateRange | null) {
  const first = place.entries[0];
  return {
    name: place.name,
    point: footprintPoint(first.latitude, first.longitude),
    ...(range ? { time: encodeEntryDateRange(range.start, range.end) } : {}),
  };
}
