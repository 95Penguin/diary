import { checkReplyDraft, clearReplyDraft, type ReplyDraft } from './follow-up-draft.ts';
import type { SQLiteDatabase } from 'expo-sqlite';

import { getMetadataCatalog, saveMetadataCatalog, type LocationCategory, type LocationDetail } from './metadata-catalog.ts';
import { writeEditState } from './edit-recovery.ts';
import { createId, parseJsonArray } from './row-helpers.ts';
import type { Entry, EntryInput, EntryVersion, FootprintEntry, JournalMediaType, JournalStats, MemoryEntryIndex, PendingMedia, PendingFootprintEntry, PendingLocationGroup } from '@/domain/journal';
import { findLocationDuplicates, type LocationDuplicateSuggestion } from '../utils/location-duplicates.ts';
import { FOOTPRINT_CATEGORIES, footprintPoint } from '../utils/footprint.ts';
import { cleanupOrphanMediaMetadata, releaseUnusedMedia } from './media-maintenance.ts';
import { publishJournalDataChange } from '../utils/journal-data-events.ts';
import { attachFollowUps, type EntryRow, type EntryVersionRow, type TagRow } from './entry-rows.ts';
import { withWriteTransaction } from './write-transaction.ts';

// Preserve the public repository API for screens and backup consumers.
export type { EntryFilterKind, EntryListFilter, EntryListFilters, EntryPageCursor } from './entry-filters.ts';
export type { LocationCategory } from './metadata-catalog.ts';
export * from './backup-repository.ts';
export * from './entry-browse.ts';
export * from './entry-links.ts';
export * from './entry-search.ts';
export * from './entry-trash.ts';
export * from './draft-repository.ts';
export * from './entry-management.ts';
export * from './library-repository.ts';
export { listReferencedMediaUris } from './media-maintenance.ts';

export type EntryFilterOptions = { locations: string[]; tags: string[]; moods: string[]; weather: string[] };
export type MetadataUsageItem = { value: string; count: number; pinned: boolean; address?: string };
export type MetadataUsage = { tags: MetadataUsageItem[]; locations: MetadataUsageItem[] };
export type LocationMapPreference = { category: LocationCategory | null; favorite: boolean };
export type FootprintViewPreferences = {
  viewMode: 'map' | 'list';
  sort: 'recent' | 'visits';
  favoriteOnly: boolean;
  category: LocationCategory | null;
  camera: { latitude: number; longitude: number; zoom: number } | null;
};
export type LocationPageDetail = {
  name: string;
  address: string | null;
  latitude: number;
  longitude: number;
  category: LocationCategory | null;
  favorite: boolean;
  entries: Entry[];
};
export async function listMemoryEntryIndex(db: SQLiteDatabase): Promise<MemoryEntryIndex[]> {
  const rows = await db.getAllAsync<{ id: string; occurred_at: string; image_count: number }>(`
    SELECT e.id, e.occurred_at,
      (SELECT COUNT(*) FROM entry_images i WHERE i.entry_id = e.id) +
      (SELECT COUNT(*) FROM follow_ups f JOIN follow_up_images i ON i.follow_up_id = f.id
        WHERE f.entry_id = e.id AND f.deleted_at IS NULL) AS image_count
    FROM entries e
    WHERE e.deleted_at IS NULL
    ORDER BY e.occurred_at DESC
  `);
  return rows.map((row) => ({
    id: row.id,
    occurredAt: row.occurred_at,
    imageCount: row.image_count,
  }));
}

export async function getRandomMemoryEntry(db: SQLiteDatabase, before: string): Promise<Entry | null> {
  const row = await db.getFirstAsync<EntryRow>(`
    SELECT e.id, e.content, e.occurred_at, e.created_at, e.updated_at, e.mood, e.weather,
      e.favorited_at, e.location_name, e.latitude, e.longitude
    FROM entries e
    WHERE e.deleted_at IS NULL AND julianday(e.occurred_at) <= julianday(?)
      AND NOT EXISTS (
        SELECT 1 FROM memory_suppressed_entries s WHERE s.entry_id = e.id
      )
    ORDER BY RANDOM()
    LIMIT 1
  `, before);
  if (!row) return null;
  return (await attachFollowUps(db, [row]))[0];
}

export async function listMemoryTagIndex(db: SQLiteDatabase) {
  return listMemoryAttributeIndex(db, 'tag');
}

export async function listMemoryAttributeIndex(db: SQLiteDatabase, kind: 'tag' | 'location' | 'mood') {
  const column = kind === 'location' ? 'location_name' : 'mood';
  const rows = await db.getAllAsync<TagRow>(kind === 'tag' ? `
    SELECT t.entry_id, t.label FROM entry_tags t
    INNER JOIN entries e ON e.id = t.entry_id
    WHERE e.deleted_at IS NULL
    ORDER BY t.label COLLATE NOCASE ASC, t.entry_id ASC
  ` : `
    SELECT id AS entry_id, ${column} AS label FROM entries
    WHERE deleted_at IS NULL AND ${column} IS NOT NULL AND ${column} != ''
  `);
  return rows.map((row) => ({ entryId: row.entry_id, label: row.label }));
}

export async function restoreMemoryRecommendation(db: SQLiteDatabase, entryId: string) {
  const result = await db.runAsync('DELETE FROM memory_suppressed_entries WHERE entry_id = ?', entryId);
  if (result.changes) publishJournalDataChange('metadata');
}


export async function saveMediaMetadata(db: SQLiteDatabase, uri: string, metadata: { capturedAt: string | null; mimeType: string | null; originalFilename: string | null }) {
  await db.runAsync(
    `INSERT INTO media_metadata (uri, captured_at, mime_type, original_filename) VALUES (?, ?, ?, ?)
     ON CONFLICT(uri) DO UPDATE SET captured_at = excluded.captured_at, mime_type = excluded.mime_type, original_filename = excluded.original_filename`,
    uri, metadata.capturedAt, metadata.mimeType, metadata.originalFilename,
  );
}

export async function listEntryFilterOptions(db: SQLiteDatabase): Promise<EntryFilterOptions> {
  const [locations, tags, moods, weather, catalog] = await Promise.all([
    db.getAllAsync<{ value: string }>(`SELECT DISTINCT location_name AS value FROM entries
      WHERE deleted_at IS NULL AND location_name IS NOT NULL AND location_name != '' ORDER BY value COLLATE NOCASE`),
    db.getAllAsync<{ value: string }>(`SELECT t.label AS value FROM entry_tags t
      INNER JOIN entries e ON e.id = t.entry_id WHERE e.deleted_at IS NULL
      GROUP BY t.label ORDER BY COUNT(*) DESC, t.label COLLATE NOCASE`),
    db.getAllAsync<{ value: string }>(`SELECT DISTINCT mood AS value FROM entries
      WHERE deleted_at IS NULL AND mood IS NOT NULL AND mood != '' ORDER BY value COLLATE NOCASE`),
    db.getAllAsync<{ value: string }>(`SELECT DISTINCT weather AS value FROM entries
      WHERE deleted_at IS NULL AND weather IS NOT NULL AND weather != '' ORDER BY value COLLATE NOCASE`),
    getMetadataCatalog(db),
  ]);
  const locationValues = [...new Set([...catalog.pinnedLocations, ...catalog.locations, ...locations.map((row) => row.value)])];
  const tagValues = [...new Set([...catalog.pinnedTags, ...catalog.tags, ...tags.map((row) => row.value)])];
  return {
    locations: locationValues,
    tags: tagValues,
    moods: moods.map((row) => row.value),
    weather: weather.map((row) => row.value),
  };
}

const pendingLocation = `deleted_at IS NULL AND location_name IS NOT NULL AND TRIM(location_name) != ''
  AND (latitude IS NULL OR longitude IS NULL)`;
export async function countPendingLocations(db: SQLiteDatabase) {
  const row = await db.getFirstAsync<{ count: number }>('SELECT COUNT(*) AS count FROM entries WHERE ' + pendingLocation);
  return row?.count ?? 0;
}

export const PENDING_FOOTPRINT_PAGE_SIZE = 30;

export async function listPendingFootprintEntries(
  db: SQLiteDatabase, after?: Pick<PendingFootprintEntry, 'occurredAt' | 'id'>, search = '',
): Promise<PendingFootprintEntry[]> {
  const conditions = [pendingLocation];
  const args: string[] = [];
  if (search.trim()) {
    conditions.push('instr(lower(location_name), lower(?)) > 0');
    args.push(search.trim());
  }
  if (after) {
    conditions.push('(julianday(occurred_at), id) < (julianday(?), ?)');
    args.push(after.occurredAt, after.id);
  }
  const rows = await db.getAllAsync<PendingFootprintEntry>(
    `SELECT id, substr(content, 1, 140) AS content, occurred_at AS occurredAt, location_name AS locationName
     FROM entries WHERE ${conditions.join(' AND ')}
     ORDER BY julianday(occurred_at) DESC, id DESC LIMIT ${PENDING_FOOTPRINT_PAGE_SIZE}`, args,
  );
  return rows.map(item => ({ ...item }));
}

export async function listFootprintEntries(db: SQLiteDatabase): Promise<{ entries: FootprintEntry[]; missingCoordinates: number; pendingEntries: PendingFootprintEntry[]; pendingGroups: PendingLocationGroup[] }> {
  const [entries, pendingEntries, pendingGroups] = await Promise.all([
    db.getAllAsync<FootprintEntry>(
      `SELECT id, substr(content, 1, 140) AS content, occurred_at AS occurredAt, location_name AS locationName, latitude, longitude
       FROM entries
       WHERE deleted_at IS NULL
         AND location_name IS NOT NULL AND TRIM(location_name) != ''
         AND latitude IS NOT NULL AND longitude IS NOT NULL
       ORDER BY occurred_at DESC`,
    ),
    listPendingFootprintEntries(db),
    db.getAllAsync<{ location_name: string; count: number }>(
      `SELECT location_name, COUNT(*) AS count
       FROM entries WHERE ${pendingLocation}
       GROUP BY location_name
       ORDER BY count DESC, location_name COLLATE NOCASE, location_name`,
    ),
  ]);
  return {
    entries: entries.map(item => ({ ...item })), pendingEntries,
    pendingGroups: pendingGroups.map(row => ({ locationName: row.location_name, count: row.count })),
    missingCoordinates: pendingGroups.reduce((total, item) => total + item.count, 0),
  };
}

export async function getSavedAddress(db: SQLiteDatabase, name: string) {
  return name ? (await getMetadataCatalog(db)).locationDetails[name.trim()]?.address ?? '' : '';
}

export async function getLocationPageDetail(db: SQLiteDatabase, name: string): Promise<LocationPageDetail | null> {
  const normalizedName = name.trim();
  if (!normalizedName) return null;
  const [rows, catalog] = await Promise.all([
    db.getAllAsync<EntryRow>(
      `SELECT id, content, occurred_at, created_at, updated_at, mood, weather, favorited_at, location_name, latitude, longitude
       FROM entries
       WHERE deleted_at IS NULL AND location_name = ?
       ORDER BY occurred_at DESC, created_at DESC`,
      normalizedName,
    ),
    getMetadataCatalog(db),
  ]);
  if (!rows.length) return null;
  const entries = await attachFollowUps(db, rows);
  const coordinateEntry = entries.find((entry) => entry.latitude != null && entry.longitude != null);
  const savedDetail = catalog.locationDetails[normalizedName];
  const latitude = coordinateEntry?.latitude ?? savedDetail?.latitude;
  const longitude = coordinateEntry?.longitude ?? savedDetail?.longitude;
  if (latitude == null || longitude == null) return null;
  return {
    name: normalizedName,
    address: savedDetail?.latitude != null && savedDetail.longitude != null
      && footprintPoint(savedDetail.latitude, savedDetail.longitude) === footprintPoint(latitude, longitude)
      ? savedDetail.address || null : null,
    latitude,
    longitude,
    category: savedDetail?.category ?? null,
    favorite: savedDetail?.favorite ?? false,
    entries,
  };
}

export async function listLocationMapPreferences(db: SQLiteDatabase): Promise<Record<string, LocationMapPreference>> {
  const catalog = await getMetadataCatalog(db);
  return Object.fromEntries(Object.entries(catalog.locationDetails).map(([name, detail]) => [
    name,
    { category: detail.category ?? null, favorite: detail.favorite ?? false },
  ]));
}

export async function getFootprintViewPreferences(db: SQLiteDatabase): Promise<FootprintViewPreferences> {
  const fallback: FootprintViewPreferences = { viewMode: 'map', sort: 'recent', favoriteOnly: false, category: null, camera: null };
  const row = await db.getFirstAsync<{ value: string }>("SELECT value FROM kv_store WHERE key = 'footprint-view-preferences'");
  if (!row) return fallback;
  try {
    const value = JSON.parse(row.value) as Partial<FootprintViewPreferences>;
    const camera = value.camera
      && Number.isFinite(value.camera.latitude) && Math.abs(value.camera.latitude) <= 90
      && Number.isFinite(value.camera.longitude) && Math.abs(value.camera.longitude) <= 180
      && Number.isFinite(value.camera.zoom) && value.camera.zoom >= 3 && value.camera.zoom <= 17
      ? value.camera : null;
    return {
      viewMode: value.viewMode === 'list' ? 'list' : 'map',
      sort: value.sort === 'visits' ? 'visits' : 'recent',
      favoriteOnly: value.favoriteOnly === true,
      category: value.category && FOOTPRINT_CATEGORIES.includes(value.category) ? value.category : null,
      camera,
    };
  } catch {
    return fallback;
  }
}

export async function saveFootprintViewPreferences(db: SQLiteDatabase, value: FootprintViewPreferences) {
  await db.runAsync(
    `INSERT INTO kv_store (key, value) VALUES ('footprint-view-preferences', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    JSON.stringify(value),
  );
}

export async function listLocationDuplicateSuggestions(db: SQLiteDatabase): Promise<LocationDuplicateSuggestion[]> {
  const rows = await db.getAllAsync<{ name: string; count: number; latitude: number; longitude: number }>(
    `SELECT location_name AS name, COUNT(*) AS count, AVG(latitude) AS latitude, AVG(longitude) AS longitude
     FROM entries
     WHERE deleted_at IS NULL AND location_name IS NOT NULL AND TRIM(location_name) != ''
       AND latitude IS NOT NULL AND longitude IS NOT NULL
     GROUP BY location_name
     ORDER BY count DESC, location_name COLLATE NOCASE`,
  );
  return findLocationDuplicates(rows);
}

export async function isNewFootprintLocation(
  db: SQLiteDatabase,
  name: string,
  latitude: number,
  longitude: number,
) {
  if (!name.trim() || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return false;
  const rows = await db.getAllAsync<{ location_name: string; latitude: number; longitude: number }>(
    `SELECT location_name, latitude, longitude FROM entries
     WHERE deleted_at IS NULL AND location_name IS NOT NULL
       AND latitude IS NOT NULL AND longitude IS NOT NULL`,
  );
  const normalized = name.trim().toLocaleLowerCase();
  return !rows.some((row) => {
    if (row.location_name.trim().toLocaleLowerCase() === normalized) return true;
    const latitudeDistance = (row.latitude - latitude) * 111_320;
    const longitudeDistance = (row.longitude - longitude) * 111_320 * Math.cos(latitude * Math.PI / 180);
    return Math.hypot(latitudeDistance, longitudeDistance) <= 120;
  });
}

type LocationCoordinatesUpdate = { locationName: string; latitude: number; longitude: number };

export async function applyCoordinatesToLocations(
  db: SQLiteDatabase, updates: LocationCoordinatesUpdate[],
  options: { includeDrafts?: boolean; cancelled?: () => boolean } = {},
) {
  for (const update of updates) {
    if (!update.locationName.trim()) throw new Error('无效地点名称');
    if (!Number.isFinite(update.latitude) || !Number.isFinite(update.longitude) || Math.abs(update.latitude) > 90 || Math.abs(update.longitude) > 180) {
      throw new Error('无效地点坐标');
    }
  }
  const changed = { entries: 0, drafts: 0 };
  if (!updates.length) return changed;
  const now = new Date().toISOString();
  await withWriteTransaction(db, async txn => {
    for (const update of updates) {
      if (options.cancelled?.()) throw new Error('backfill-cancelled');
      const entries = await txn.runAsync(
        `UPDATE entries SET latitude = ?, longitude = ?, updated_at = ?
         WHERE deleted_at IS NULL AND location_name = ? AND (latitude IS NULL OR longitude IS NULL)`,
        update.latitude, update.longitude, now, update.locationName,
      );
      changed.entries += entries.changes;
      if (options.includeDrafts === false) continue;
      const drafts = await txn.runAsync(
        `UPDATE drafts SET latitude = ?, longitude = ?, updated_at = ?
         WHERE location_name = ? AND (latitude IS NULL OR longitude IS NULL)`,
        update.latitude, update.longitude, now, update.locationName,
      );
      changed.drafts += drafts.changes;
    }
    if (options.cancelled?.()) throw new Error('backfill-cancelled');
  });
  if (changed.entries || changed.drafts) publishJournalDataChange('entries', 'metadata', 'drafts');
  return changed;
}

export async function applyCoordinatesToLocation(
  db: SQLiteDatabase,
  locationName: string,
  latitude: number,
  longitude: number,
) {
  await applyCoordinatesToLocations(db, [{ locationName, latitude, longitude }]);
}

export async function listMetadataUsage(db: SQLiteDatabase): Promise<MetadataUsage> {
  const [tagRows, locationRows, catalog] = await Promise.all([
    db.getAllAsync<{ value: string; count: number }>(`SELECT t.label AS value, COUNT(*) AS count
      FROM entry_tags t INNER JOIN entries e ON e.id = t.entry_id
      WHERE e.deleted_at IS NULL
      GROUP BY t.label ORDER BY count DESC, value COLLATE NOCASE`),
    db.getAllAsync<{ value: string; count: number }>(`SELECT location_name AS value, COUNT(*) AS count
      FROM entries WHERE deleted_at IS NULL AND location_name IS NOT NULL AND location_name != ''
      GROUP BY location_name ORDER BY count DESC, value COLLATE NOCASE`),
    getMetadataCatalog(db),
  ]);
  const tagsByName = new Map(tagRows.map((item) => [item.value, item.count]));
  const locationsByName = new Map(locationRows.map((item) => [item.value, item.count]));
  const tags = [...new Set([...catalog.pinnedTags, ...catalog.tags, ...tagsByName.keys()])]
    .map((value) => ({ value, count: tagsByName.get(value) ?? 0, pinned: catalog.pinnedTags.includes(value) }));
  const locations = [...new Set([...catalog.pinnedLocations, ...catalog.locations, ...locationsByName.keys()])]
    .map((value) => ({ value, count: locationsByName.get(value) ?? 0, pinned: catalog.pinnedLocations.includes(value), address: catalog.locationDetails[value]?.address }));
  return { tags, locations };
}

export async function saveLocationDetail(db: SQLiteDatabase, name: string, detail: LocationDetail) {
  const next = name.trim();
  if (!next || !detail.address.trim()) return;
  const catalog = await getMetadataCatalog(db);
  catalog.locationDetails[next] = { ...catalog.locationDetails[next], ...detail, address: detail.address.trim() };
  if (!catalog.locations.includes(next)) catalog.locations.push(next);
  await saveMetadataCatalog(db, catalog);
  publishJournalDataChange('metadata');
}

export async function updateLocationPreferences(
  db: SQLiteDatabase,
  name: string,
  preferences: { category?: LocationCategory | null; favorite?: boolean },
) {
  const next = name.trim();
  if (!next) return;
  const catalog = await getMetadataCatalog(db);
  const current = catalog.locationDetails[next];
  const savedCoordinate = current?.latitude != null && current.longitude != null
    ? { latitude: current.latitude, longitude: current.longitude }
    : null;
  const coordinate = savedCoordinate ?? await db.getFirstAsync<{ latitude: number; longitude: number }>(
    `SELECT latitude, longitude FROM entries
     WHERE deleted_at IS NULL AND location_name = ? AND latitude IS NOT NULL AND longitude IS NOT NULL
     ORDER BY occurred_at DESC LIMIT 1`,
    next,
  );
  if (!coordinate) return;
  catalog.locationDetails[next] = {
    address: current?.address || next,
    latitude: coordinate.latitude,
    longitude: coordinate.longitude,
    category: preferences.category === undefined ? current?.category : preferences.category,
    favorite: preferences.favorite === undefined ? current?.favorite : preferences.favorite,
  };
  if (!catalog.locations.includes(next)) catalog.locations.push(next);
  await saveMetadataCatalog(db, catalog);
  publishJournalDataChange('metadata');
}

export async function updateLocationCoordinates(
  db: SQLiteDatabase,
  name: string,
  detail: { address: string; latitude: number; longitude: number },
) {
  const next = name.trim();
  if (!next || !Number.isFinite(detail.latitude) || !Number.isFinite(detail.longitude)
    || Math.abs(detail.latitude) > 90 || Math.abs(detail.longitude) > 180) {
    throw new Error('无效地点坐标');
  }
  await db.withTransactionAsync(async () => {
    const now = new Date().toISOString();
    await db.runAsync(
      `UPDATE entries SET latitude = ?, longitude = ?, updated_at = ?
       WHERE deleted_at IS NULL AND location_name = ?`,
      detail.latitude, detail.longitude, now, next,
    );
    await db.runAsync(
      `UPDATE drafts SET latitude = ?, longitude = ?, updated_at = ?
       WHERE location_name = ?`,
      detail.latitude, detail.longitude, now, next,
    );
    const catalog = await getMetadataCatalog(db);
    const current = catalog.locationDetails[next];
    catalog.locationDetails[next] = {
      ...current,
      address: detail.address.trim() || current?.address || next,
      latitude: detail.latitude,
      longitude: detail.longitude,
    };
    if (!catalog.locations.includes(next)) catalog.locations.push(next);
    await saveMetadataCatalog(db, catalog);
  });
  publishJournalDataChange('entries', 'metadata', 'drafts');
}

export async function addMetadataItem(db: SQLiteDatabase, kind: 'tag' | 'location', value: string) {
  const next = kind === 'tag' ? value.trim().replace(/^#+/, '') : value.trim();
  if (!next) return;
  const catalog = await getMetadataCatalog(db);
  const key = kind === 'tag' ? 'tags' : 'locations';
  if (!catalog[key].includes(next)) catalog[key].push(next);
  await saveMetadataCatalog(db, catalog);
  publishJournalDataChange('metadata');
}

export async function toggleMetadataPinned(db: SQLiteDatabase, kind: 'tag' | 'location', value: string) {
  const catalog = await getMetadataCatalog(db);
  const catalogKey = kind === 'tag' ? 'tags' : 'locations';
  const pinnedKey = kind === 'tag' ? 'pinnedTags' : 'pinnedLocations';
  const max = 4;
  if (!catalog[catalogKey].includes(value)) catalog[catalogKey].push(value);
  if (catalog[pinnedKey].includes(value)) catalog[pinnedKey] = catalog[pinnedKey].filter((item) => item !== value);
  else {
    if (catalog[pinnedKey].length >= max) throw new Error(`最多置顶 ${max} 个`);
    catalog[pinnedKey].push(value);
  }
  await saveMetadataCatalog(db, catalog);
  publishJournalDataChange('metadata');
}

export async function renameTagEverywhere(db: SQLiteDatabase, from: string, to: string) {
  const next = to.trim().replace(/^#+/, '');
  if (!next || next === from) return;
  await db.withTransactionAsync(async () => {
    await db.runAsync(
      `INSERT OR IGNORE INTO entry_tags (entry_id, label, sort_order)
       SELECT entry_id, ?, sort_order FROM entry_tags WHERE label = ?`,
      next, from,
    );
    await db.runAsync('DELETE FROM entry_tags WHERE label = ?', from);
    const catalog = await getMetadataCatalog(db);
    catalog.tags = [...new Set(catalog.tags.map((item) => item === from ? next : item))];
    catalog.pinnedTags = [...new Set(catalog.pinnedTags.map((item) => item === from ? next : item))];
    await saveMetadataCatalog(db, catalog);
  });
  publishJournalDataChange('entries', 'metadata');
}

export async function removeTagEverywhere(db: SQLiteDatabase, value: string) {
  await db.withTransactionAsync(async () => {
    await db.runAsync('DELETE FROM entry_tags WHERE label = ?', value);
    const catalog = await getMetadataCatalog(db);
    catalog.tags = catalog.tags.filter((item) => item !== value);
    catalog.pinnedTags = catalog.pinnedTags.filter((item) => item !== value);
    await saveMetadataCatalog(db, catalog);
  });
  publishJournalDataChange('entries', 'metadata');
}

export async function renameLocationEverywhere(db: SQLiteDatabase, from: string, to: string) {
  const next = to.trim();
  if (!next || next === from) return;
  await db.withTransactionAsync(async () => {
    await db.runAsync('UPDATE entries SET location_name = ? WHERE location_name = ?', next, from);
    await db.runAsync('UPDATE drafts SET location_name = ? WHERE location_name = ?', next, from);
    const catalog = await getMetadataCatalog(db);
    catalog.locations = [...new Set(catalog.locations.map((item) => item === from ? next : item))];
    catalog.pinnedLocations = [...new Set(catalog.pinnedLocations.map((item) => item === from ? next : item))];
    if (!catalog.locationDetails[next] && catalog.locationDetails[from]) catalog.locationDetails[next] = catalog.locationDetails[from];
    delete catalog.locationDetails[from];
    await saveMetadataCatalog(db, catalog);
  });
  publishJournalDataChange('entries', 'metadata', 'drafts');
}

export async function removeLocationEverywhere(db: SQLiteDatabase, value: string) {
  await db.withTransactionAsync(async () => {
    await db.runAsync(
      'UPDATE entries SET location_name = NULL, latitude = NULL, longitude = NULL WHERE location_name = ?',
      value,
    );
    await db.runAsync(
      'UPDATE drafts SET location_name = NULL, latitude = NULL, longitude = NULL WHERE location_name = ?',
      value,
    );
    const catalog = await getMetadataCatalog(db);
    catalog.locations = catalog.locations.filter((item) => item !== value);
    catalog.pinnedLocations = catalog.pinnedLocations.filter((item) => item !== value);
    delete catalog.locationDetails[value];
    await saveMetadataCatalog(db, catalog);
  });
  publishJournalDataChange('entries', 'metadata', 'drafts');
}

type PendingTextKind = 'edit' | 'follow-up';

export async function getPendingText(db: SQLiteDatabase, kind: PendingTextKind, id: string) {
  const row = await db.getFirstAsync<{ value: string }>('SELECT value FROM kv_store WHERE key = ?', kind + ':' + id);
  return row?.value ?? null;
}

// Null means discard. An empty edit may be intentional when an entry has photos.
export async function setPendingText(db: SQLiteDatabase, kind: PendingTextKind, id: string, text: string | null) {
  const key = kind + ':' + id;
  if (text === null) {
    await db.runAsync('DELETE FROM kv_store WHERE key = ?', key);
  } else {
    await db.runAsync(
      'INSERT OR REPLACE INTO kv_store (key, value) SELECT ?, ? WHERE EXISTS (SELECT 1 FROM entries WHERE id = ? AND deleted_at IS NULL)',
      key, text, id,
    );
  }
}

export async function createEntry(db: SQLiteDatabase, input: EntryInput): Promise<string> {
  const id = createId(); const now = new Date().toISOString();
  await db.runAsync(
    'INSERT INTO entries (id, content, occurred_at, created_at, updated_at, mood, weather, location_name, latitude, longitude) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    id, input.content.trim(), input.occurredAt, now, now, input.mood ?? null, input.weather ?? null, input.locationName?.trim() || null, input.latitude ?? null, input.longitude ?? null,
  );
  publishJournalDataChange('entries', 'metadata');
  return id;
}

type EntryAssetInput = { uri: string; width: number; height: number; mediaType?: JournalMediaType; pairedVideoUri?: string | null; duration?: number | null; thumbnailUri?: string | null };

export async function createEntryWithDetails(
  db: SQLiteDatabase,
  input: EntryInput,
  images: EntryAssetInput[],
  tags: string[],
  draftId?: string | null,
): Promise<string> {
  const id = createId(); const now = new Date().toISOString();
  await db.withTransactionAsync(async () => {
    const txn = db;
    await txn.runAsync(
      'INSERT INTO entries (id, content, occurred_at, created_at, updated_at, mood, weather, location_name, latitude, longitude) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id, input.content.trim(), input.occurredAt, now, now, input.mood ?? null, input.weather ?? null,
      input.locationName?.trim() || null, input.latitude ?? null, input.longitude ?? null,
    );
    for (const [index, image] of images.entries()) await txn.runAsync(
      'INSERT INTO entry_images (id, entry_id, uri, width, height, sort_order, created_at, media_type, paired_video_uri, duration, thumbnail_uri) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      createId(), id, image.uri, image.width, image.height, index, now, image.mediaType ?? 'image', image.pairedVideoUri ?? null, image.duration ?? null, image.thumbnailUri ?? null,
    );
    for (const [index, label] of tags.entries()) await txn.runAsync(
      'INSERT INTO entry_tags (entry_id, label, sort_order) VALUES (?, ?, ?)', id, label, index,
    );
    if (draftId) await txn.runAsync('DELETE FROM drafts WHERE id = ?', draftId);
  });
  publishJournalDataChange('entries', 'metadata', 'media');
  if (draftId) publishJournalDataChange('drafts');
  return id;
}

export async function updateEntry(db: SQLiteDatabase, id: string, input: EntryInput) {
  // Read and persist the old value on the database's primary connection. On
  // Android, preparing read statements on expo-sqlite's temporary exclusive
  // connection can lose the NativeStatement shared-object reference.
  await snapshotEntry(db, id);
  await db.withTransactionAsync(async () => {
    const txn = db;
    await txn.runAsync(
      'UPDATE entries SET content = ?, occurred_at = ?, mood = ?, weather = ?, location_name = ?, latitude = ?, longitude = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
      input.content.trim(), input.occurredAt, input.mood ?? null, input.weather ?? null, input.locationName?.trim() || null, input.latitude ?? null, input.longitude ?? null, new Date().toISOString(), id,
    );
  });
  publishJournalDataChange('entries', 'metadata');
}

export async function updateEntryWithDetails(
  db: SQLiteDatabase,
  id: string,
  input: EntryInput,
  images: EntryAssetInput[],
  tags: string[],
): Promise<string[]> {
  const existing = await db.getAllAsync<{ uri: string }>(
    `SELECT uri FROM entry_images WHERE entry_id = ?
     UNION ALL SELECT paired_video_uri AS uri FROM entry_images WHERE entry_id = ? AND paired_video_uri IS NOT NULL
     UNION ALL SELECT thumbnail_uri AS uri FROM entry_images WHERE entry_id = ? AND thumbnail_uri IS NOT NULL`,
    id, id, id,
  );
  const keptUris = new Set(images.flatMap((image) => [image.uri, image.pairedVideoUri, image.thumbnailUri].filter((uri): uri is string => Boolean(uri))));
  await snapshotEntry(db, id);
  await db.withTransactionAsync(async () => {
    const txn = db;
    const now = new Date().toISOString();
    const updated = await txn.runAsync(
      'UPDATE entries SET content = ?, occurred_at = ?, mood = ?, weather = ?, location_name = ?, latitude = ?, longitude = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
      input.content.trim(), input.occurredAt, input.mood ?? null, input.weather ?? null,
      input.locationName?.trim() || null, input.latitude ?? null, input.longitude ?? null, now, id,
    );
    if (!updated.changes) throw new Error('entry-no-longer-available');
    await txn.runAsync('DELETE FROM entry_images WHERE entry_id = ?', id);
    for (const [index, image] of images.entries()) await txn.runAsync(
      'INSERT INTO entry_images (id, entry_id, uri, width, height, sort_order, created_at, media_type, paired_video_uri, duration, thumbnail_uri) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      createId(), id, image.uri, image.width, image.height, index, now, image.mediaType ?? 'image', image.pairedVideoUri ?? null, image.duration ?? null, image.thumbnailUri ?? null,
    );
    await txn.runAsync('DELETE FROM entry_tags WHERE entry_id = ?', id);
    for (const [index, label] of tags.entries()) await txn.runAsync(
      'INSERT INTO entry_tags (entry_id, label, sort_order) VALUES (?, ?, ?)', id, label, index,
    );
    await writeEditState(txn, id, null);
  });
  publishJournalDataChange('entries', 'metadata', 'media');
  return existing.filter((image) => !keptUris.has(image.uri)).map((image) => image.uri);
}

async function snapshotEntry(db: SQLiteDatabase, entryId: string) {
  const entry = await db.getFirstAsync<EntryRow>('SELECT id, content, occurred_at, created_at, updated_at, mood, weather, favorited_at, location_name, latitude, longitude FROM entries WHERE id = ? AND deleted_at IS NULL', entryId);
  if (!entry) return;
  const tags = await db.getAllAsync<{ label: string }>('SELECT label FROM entry_tags WHERE entry_id = ? ORDER BY sort_order ASC', entryId);
  await db.runAsync(
    `INSERT INTO entry_versions (id, entry_id, content, occurred_at, mood, weather, location_name, latitude, longitude, tags_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    createId(), entryId, entry.content, entry.occurred_at, entry.mood, entry.weather, entry.location_name,
    entry.latitude, entry.longitude, JSON.stringify(tags.map((tag) => tag.label)), new Date().toISOString(),
  );
  const expired = await db.getAllAsync<{ id: string }>(
    'SELECT id FROM entry_versions WHERE entry_id = ? ORDER BY created_at DESC LIMIT -1 OFFSET 50', entryId,
  );
  for (const version of expired) await db.runAsync('DELETE FROM entry_versions WHERE id = ?', version.id);
}


function mapEntryVersion(row: EntryVersionRow): EntryVersion {
  return { id: row.id, entryId: row.entry_id, content: row.content, occurredAt: row.occurred_at, mood: row.mood,
    weather: row.weather, locationName: row.location_name, latitude: row.latitude, longitude: row.longitude,
    tags: parseJsonArray<string>(row.tags_json), createdAt: row.created_at };
}

export async function listEntryVersions(db: SQLiteDatabase, entryId: string): Promise<EntryVersion[]> {
  const rows = await db.getAllAsync<EntryVersionRow>(
    `SELECT id, entry_id, content, occurred_at, mood, weather, location_name, latitude, longitude, tags_json, created_at
     FROM entry_versions WHERE entry_id = ? ORDER BY created_at DESC`, entryId,
  );
  return rows.map(mapEntryVersion);
}

export async function restoreEntryVersion(db: SQLiteDatabase, versionId: string) {
  const version = await db.getFirstAsync<EntryVersionRow>(
    `SELECT id, entry_id, content, occurred_at, mood, weather, location_name, latitude, longitude, tags_json, created_at
     FROM entry_versions WHERE id = ?`, versionId,
  );
  if (!version) return false;
  const tags = parseJsonArray<string>(version.tags_json);
  await snapshotEntry(db, version.entry_id);
  await db.withTransactionAsync(async () => {
    const txn = db;
    await txn.runAsync(
      `UPDATE entries SET content = ?, occurred_at = ?, mood = ?, weather = ?, location_name = ?, latitude = ?, longitude = ?, updated_at = ?
       WHERE id = ? AND deleted_at IS NULL`,
      version.content, version.occurred_at, version.mood, version.weather, version.location_name, version.latitude, version.longitude, new Date().toISOString(), version.entry_id,
    );
    await txn.runAsync('DELETE FROM entry_tags WHERE entry_id = ?', version.entry_id);
    for (const [index, label] of tags.entries()) await txn.runAsync('INSERT INTO entry_tags (entry_id, label, sort_order) VALUES (?, ?, ?)', version.entry_id, label, index);
  });
  publishJournalDataChange('entries', 'metadata');
  return true;
}

export async function setEntryFavorite(db: SQLiteDatabase, id: string, favorite: boolean, originalTime?: string) {
  const favoritedAt = favorite ? originalTime ?? new Date().toISOString() : null;
  const result = await db.runAsync('UPDATE entries SET favorited_at = ? WHERE id = ? AND deleted_at IS NULL', favoritedAt, id);
  if (!result.changes) throw new Error('entry-not-found');
  publishJournalDataChange('entries');
  return favoritedAt;
}

export async function transformHistoricalCoordinates(db: SQLiteDatabase, action: 'approximate' | 'remove') {
  const count = await db.getFirstAsync<{ count: number }>(
    'SELECT COUNT(*) AS count FROM entries WHERE deleted_at IS NULL AND latitude IS NOT NULL AND longitude IS NOT NULL',
  );
  const now = new Date().toISOString();
  await db.withTransactionAsync(async () => {
    const txn = db;
    if (action === 'remove') {
      await txn.runAsync('UPDATE entries SET latitude = NULL, longitude = NULL, updated_at = ? WHERE deleted_at IS NULL AND latitude IS NOT NULL AND longitude IS NOT NULL', now);
      await txn.runAsync('UPDATE drafts SET latitude = NULL, longitude = NULL, updated_at = ? WHERE latitude IS NOT NULL AND longitude IS NOT NULL', now);
    } else {
      await txn.runAsync('UPDATE entries SET latitude = ROUND(latitude, 2), longitude = ROUND(longitude, 2), updated_at = ? WHERE deleted_at IS NULL AND latitude IS NOT NULL AND longitude IS NOT NULL', now);
      await txn.runAsync('UPDATE drafts SET latitude = ROUND(latitude, 2), longitude = ROUND(longitude, 2), updated_at = ? WHERE latitude IS NOT NULL AND longitude IS NOT NULL', now);
    }
  });
  const catalog = await getMetadataCatalog(db);
  if (action === 'remove') {
    for (const detail of Object.values(catalog.locationDetails)) {
      detail.latitude = null;
      detail.longitude = null;
    }
  } else {
    for (const detail of Object.values(catalog.locationDetails)) {
      if (detail.latitude != null) detail.latitude = Math.round(detail.latitude * 100) / 100;
      if (detail.longitude != null) detail.longitude = Math.round(detail.longitude * 100) / 100;
    }
  }
  await saveMetadataCatalog(db, catalog);
  publishJournalDataChange('entries', 'metadata', 'drafts');
  return count?.count ?? 0;
}

export async function clearCoordinatesForLocation(db: SQLiteDatabase, name: string) {
  const normalized = name.trim();
  if (!normalized) return;
  const now = new Date().toISOString();
  await withWriteTransaction(db, async txn => {
    await txn.runAsync('UPDATE entries SET latitude = NULL, longitude = NULL, updated_at = ? WHERE deleted_at IS NULL AND location_name = ?', now, normalized);
    await txn.runAsync('UPDATE drafts SET latitude = NULL, longitude = NULL, updated_at = ? WHERE location_name = ?', now, normalized);
    const catalog = await getMetadataCatalog(txn);
    const detail = catalog.locationDetails[normalized];
    if (detail) {
      catalog.locationDetails[normalized] = { ...detail, latitude: null, longitude: null, address: normalized };
      await saveMetadataCatalog(txn, catalog);
    }
  });
  publishJournalDataChange('entries', 'metadata', 'drafts');
}

export async function listEntriesForReadableExport(db: SQLiteDatabase, startAt?: string, endAt?: string): Promise<Entry[]> {
  const where = ['deleted_at IS NULL'];
  const params: string[] = [];
  if (startAt) { where.push('occurred_at >= ?'); params.push(startAt); }
  if (endAt) { where.push('occurred_at < ?'); params.push(endAt); }
  const rows = await db.getAllAsync<EntryRow>(
    `SELECT id, content, occurred_at, created_at, updated_at, mood, weather, favorited_at, location_name, latitude, longitude
     FROM entries WHERE ${where.join(' AND ')}
     ORDER BY occurred_at ASC, created_at ASC, id ASC`,
    params,
  );
  return attachFollowUps(db, rows);
}

export type LocationHealthReport = {
  savedCoordinates: number;
  missingCoordinates: number;
  unnamedCoordinates: number;
  longLocationNames: number;
  duplicateSuggestions: number;
};

export async function getLocationHealthReport(db: SQLiteDatabase): Promise<LocationHealthReport> {
  const [saved, missing, unnamed, longNames, duplicates] = await Promise.all([
    db.getFirstAsync<{ count: number }>(`SELECT COUNT(*) AS count FROM entries WHERE deleted_at IS NULL
      AND latitude IS NOT NULL AND longitude IS NOT NULL`),
    db.getFirstAsync<{ count: number }>(`SELECT COUNT(*) AS count FROM entries WHERE deleted_at IS NULL
      AND location_name IS NOT NULL AND TRIM(location_name) != '' AND (latitude IS NULL OR longitude IS NULL)`),
    db.getFirstAsync<{ count: number }>(`SELECT COUNT(*) AS count FROM entries WHERE deleted_at IS NULL
      AND (location_name IS NULL OR TRIM(location_name) = '') AND latitude IS NOT NULL AND longitude IS NOT NULL`),
    db.getFirstAsync<{ count: number }>(`SELECT COUNT(*) AS count FROM entries WHERE deleted_at IS NULL
      AND location_name IS NOT NULL AND LENGTH(TRIM(location_name)) > 40`),
    listLocationDuplicateSuggestions(db),
  ]);
  return {
    savedCoordinates: saved?.count ?? 0,
    missingCoordinates: missing?.count ?? 0,
    unnamedCoordinates: unnamed?.count ?? 0,
    longLocationNames: longNames?.count ?? 0,
    duplicateSuggestions: duplicates.length,
  };
}

export async function listSuppressedMemoryEntryIds(db: SQLiteDatabase): Promise<string[]> {
  const rows = await db.getAllAsync<{ entry_id: string }>('SELECT entry_id FROM memory_suppressed_entries');
  return rows.map((row) => row.entry_id);
}

export async function suppressMemoryEntry(db: SQLiteDatabase, entryId: string) {
  await db.runAsync(
    'INSERT OR REPLACE INTO memory_suppressed_entries (entry_id, suppressed_at) VALUES (?, ?)',
    entryId, new Date().toISOString(),
  );
  publishJournalDataChange('metadata');
}

export async function getJournalStats(db: SQLiteDatabase): Promise<JournalStats> {
  const row = await db.getFirstAsync<JournalStats>(`
    SELECT
      (SELECT COUNT(*) FROM entries WHERE deleted_at IS NULL) AS entries,
      (SELECT COUNT(*) FROM follow_ups f JOIN entries e ON e.id = f.entry_id
       WHERE f.deleted_at IS NULL AND e.deleted_at IS NULL) AS followUps,
      ((SELECT COUNT(*) FROM entry_images i JOIN entries e ON e.id = i.entry_id WHERE e.deleted_at IS NULL)
       + (SELECT COUNT(*) FROM follow_up_images i
          JOIN follow_ups f ON f.id = i.follow_up_id
          JOIN entries e ON e.id = f.entry_id
          WHERE e.deleted_at IS NULL AND f.deleted_at IS NULL)) AS images,
      (SELECT COUNT(*) FROM entries WHERE deleted_at IS NOT NULL) AS deleted
  `);
  return row ?? { entries: 0, followUps: 0, images: 0, deleted: 0 };
}

// Pre-1.0.13 exports included dismissed share sheets. Preserve that history separately.
export async function getLegacyExportAt(db: SQLiteDatabase) {
  const row = await db.getFirstAsync<{ value: string }>("SELECT value FROM kv_store WHERE key = 'last-export-at'");
  return row?.value ?? null;
}

export async function getLastExportAt(db: SQLiteDatabase) {
  const row = await db.getFirstAsync<{ value: string }>("SELECT value FROM kv_store WHERE key = 'last-complete-backup-at'");
  return row?.value ?? null;
}

export async function recordVerifiedBackup(db: SQLiteDatabase, value: string, missingMedia: number) {
  if (missingMedia !== 0) return;
  await db.runAsync(
    `INSERT INTO kv_store (key, value) VALUES ('last-complete-backup-at', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE excluded.value > kv_store.value`, value,
  );
}

export async function getFollowUpOrder(db: SQLiteDatabase): Promise<'asc' | 'desc'> {
  const row = await db.getFirstAsync<{ value: string }>("SELECT value FROM kv_store WHERE key = 'follow-up-order'");
  return row?.value === 'desc' ? 'desc' : 'asc';
}

export async function saveFollowUpOrder(db: SQLiteDatabase, value: 'asc' | 'desc') {
  await db.runAsync(
    `INSERT INTO kv_store (key, value) VALUES ('follow-up-order', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`, value,
  );
}

export async function getCalendarOrder(db: SQLiteDatabase): Promise<'asc' | 'desc'> {
  const row = await db.getFirstAsync<{ value: string }>("SELECT value FROM kv_store WHERE key = 'calendar-entry-order'");
  return row?.value === 'desc' ? 'desc' : 'asc';
}

export async function saveCalendarOrder(db: SQLiteDatabase, value: 'asc' | 'desc') {
  await db.runAsync(
    `INSERT INTO kv_store (key, value) VALUES ('calendar-entry-order', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`, value,
  );
}

export async function createFollowUp(db: SQLiteDatabase, entryId: string, content: string) {
  const id = createId(); const now = new Date().toISOString();
  await db.runAsync(
    'INSERT INTO follow_ups (id, entry_id, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    id, entryId, content.trim(), now, now,
  );
  publishJournalDataChange('entries');
  return id;
}

export async function createFollowUpWithImages(
  db: SQLiteDatabase,
  entryId: string,
  content: string,
  images: EntryAssetInput[],
  expectedDraft?: ReplyDraft | null,
) {
  const id = createId(); const now = new Date().toISOString();
  await withWriteTransaction(db, async txn => {
    if (expectedDraft !== undefined) {
      const active = await txn.getFirstAsync('SELECT id FROM entries WHERE id = ? AND deleted_at IS NULL', entryId);
      if (!active) throw new Error('entry-no-longer-available');
      await checkReplyDraft(txn, entryId, expectedDraft);
      for (const image of expectedDraft?.images ?? []) await saveMediaMetadata(txn, image.uri, image.metadata);
    }
    await txn.runAsync(
      'INSERT INTO follow_ups (id, entry_id, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      id, entryId, content.trim(), now, now,
    );
    for (const [index, image] of images.entries()) await txn.runAsync(
      'INSERT INTO follow_up_images (id, follow_up_id, uri, width, height, sort_order, created_at, media_type, paired_video_uri, duration, thumbnail_uri) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      createId(), id, image.uri, image.width, image.height, index, now, image.mediaType ?? 'image', image.pairedVideoUri ?? null, image.duration ?? null, image.thumbnailUri ?? null,
    );
    await clearReplyDraft(txn, entryId);
  }, async () => Boolean(await db.getFirstAsync(
    'SELECT 1 FROM follow_ups WHERE id = ? AND entry_id = ?', id, entryId,
  )));
  publishJournalDataChange('entries', 'media');
  return id;
}

export async function updateFollowUp(db: SQLiteDatabase, id: string, content: string) {
  await db.runAsync(
    'UPDATE follow_ups SET content = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
    content.trim(), new Date().toISOString(), id,
  );
  publishJournalDataChange('entries');
}

export async function updateFollowUpWithImages(
  db: SQLiteDatabase,
  id: string,
  content: string,
  images: (EntryAssetInput & { id?: string; metadata?: PendingMedia['metadata'] })[],
) {
  const existing = await db.getAllAsync<{ id: string; uri: string; paired_video_uri: string | null; thumbnail_uri: string | null; created_at: string }>(
    'SELECT id, uri, paired_video_uri, thumbnail_uri, created_at FROM follow_up_images WHERE follow_up_id = ?',
    id,
  );
  const existingById = new Map(existing.map((image) => [image.id, image]));
  const keptIds = new Set(images.flatMap((image) => image.id ? [image.id] : []));
  const removedUris = existing
    .filter((image) => !keptIds.has(image.id))
    .flatMap((image) => [image.uri, image.paired_video_uri, image.thumbnail_uri].filter((uri): uri is string => Boolean(uri)));
  const now = new Date().toISOString();
  await db.withTransactionAsync(async () => {
    const txn = db;
    const updated = await txn.runAsync(
      `UPDATE follow_ups SET content = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL
       AND EXISTS (SELECT 1 FROM entries WHERE id = follow_ups.entry_id AND deleted_at IS NULL)`,
      content.trim(), now, id,
    );
    if (!updated.changes) throw new Error('follow-up-no-longer-available');
    for (const image of images) {
      if (image.metadata) await saveMediaMetadata(txn, image.uri, image.metadata);
    }
    await txn.runAsync('DELETE FROM follow_up_images WHERE follow_up_id = ?', id);
    for (const [index, image] of images.entries()) await txn.runAsync(
      'INSERT INTO follow_up_images (id, follow_up_id, uri, width, height, sort_order, created_at, media_type, paired_video_uri, duration, thumbnail_uri) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      image.id ?? createId(), id, image.uri, image.width, image.height, index, image.id ? existingById.get(image.id)?.created_at ?? now : now, image.mediaType ?? 'image', image.pairedVideoUri ?? null, image.duration ?? null, image.thumbnailUri ?? null,
    );
  });
  publishJournalDataChange('entries', 'media');
  return releaseUnusedMedia(db, removedUris);
}

export async function deleteFollowUp(db: SQLiteDatabase, id: string) {
  const now = new Date().toISOString();
  const removedUris: string[] = [];
  let deleted = false;
  await db.withTransactionAsync(async () => {
    const result = await db.runAsync(
      `UPDATE follow_ups SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL
       AND EXISTS (SELECT 1 FROM entries WHERE id = follow_ups.entry_id AND deleted_at IS NULL)`, now, now, id,
    );
    if (!result.changes) return;
    const images = await db.getAllAsync<{ uri: string; paired_video_uri: string | null; thumbnail_uri: string | null }>(
      'SELECT uri, paired_video_uri, thumbnail_uri FROM follow_up_images WHERE follow_up_id = ?', id,
    );
    for (const image of images) {
      for (const uri of [image.uri, image.paired_video_uri, image.thumbnail_uri]) if (uri) removedUris.push(uri);
    }
    await db.runAsync('DELETE FROM follow_up_images WHERE follow_up_id = ?', id);
    deleted = true;
  });
  if (!deleted) return [];
  publishJournalDataChange('entries', 'media');
  return releaseUnusedMedia(db, removedUris);
}

export async function replaceEntryImages(
  db: SQLiteDatabase,
  entryId: string,
  images: EntryAssetInput[],
) {
  const existing = await db.getAllAsync<{ uri: string }>(
    `SELECT uri FROM entry_images WHERE entry_id = ?
     UNION ALL SELECT paired_video_uri AS uri FROM entry_images WHERE entry_id = ? AND paired_video_uri IS NOT NULL
     UNION ALL SELECT thumbnail_uri AS uri FROM entry_images WHERE entry_id = ? AND thumbnail_uri IS NOT NULL`,
    entryId, entryId, entryId,
  );
  const keptUris = new Set(images.flatMap((image) => [image.uri, image.pairedVideoUri, image.thumbnailUri].filter((uri): uri is string => Boolean(uri))));
  await db.withTransactionAsync(async () => {
    const txn = db;
    await txn.runAsync('DELETE FROM entry_images WHERE entry_id = ?', entryId);
    const now = new Date().toISOString();
    for (const [index, image] of images.entries()) {
      await txn.runAsync(
        'INSERT INTO entry_images (id, entry_id, uri, width, height, sort_order, created_at, media_type, paired_video_uri, duration, thumbnail_uri) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        createId(), entryId, image.uri, image.width, image.height, index, now, image.mediaType ?? 'image', image.pairedVideoUri ?? null, image.duration ?? null, image.thumbnailUri ?? null,
      );
    }
  });
  await cleanupOrphanMediaMetadata(db).catch(() => undefined);
  publishJournalDataChange('entries', 'media');
  return existing.filter((image) => !keptUris.has(image.uri)).map((image) => image.uri);
}

export async function replaceEntryTags(db: SQLiteDatabase, entryId: string, tags: string[]) {
  await db.withTransactionAsync(async () => {
    const txn = db;
    await txn.runAsync('DELETE FROM entry_tags WHERE entry_id = ?', entryId);
    for (const [index, label] of tags.entries()) {
      await txn.runAsync(
        'INSERT INTO entry_tags (entry_id, label, sort_order) VALUES (?, ?, ?)',
        entryId, label, index,
      );
    }
  });
  publishJournalDataChange('entries', 'metadata');
}
