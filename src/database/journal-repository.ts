import type { SQLiteDatabase } from 'expo-sqlite';

import { localDateKey, parseEntryDateRange, parseLocalDateKey } from '../utils/entry-time-range.ts';
import type { DeletedEntry, Draft, DraftImage, Entry, EntryImage, EntryInput, EntryVersion, FollowUp, FollowUpImage, FootprintEntry, ImportResult, JournalBackup, JournalMediaType, JournalStats, LibraryMedia, MemoryEntryIndex, PendingFootprintEntry, PendingLocationGroup, SearchResult, SearchResultSummary } from '@/domain/journal';
import { getJournalTemplateSettings, saveJournalTemplateSettings } from './template-repository.ts';
import { mergeJournalTemplateSettings } from '../utils/journal-templates.ts';
import { findLocationDuplicates, type LocationDuplicateSuggestion } from '../utils/location-duplicates.ts';
import { cleanupOrphanMediaMetadata, deleteMediaMetadataForUris } from './media-maintenance.ts';
import { publishJournalDataChange } from '../utils/journal-data-events.ts';
import { mergeRestoredTimePixelRanges, type TimePixelRange } from './time-pixel-repository.ts';
import { normalizeTimePixelSettings } from '../utils/time-pixels.ts';

type EntryRow = { id: string; content: string; occurred_at: string; created_at: string; updated_at: string; mood: string | null; weather: string | null; favorited_at: string | null; location_name: string | null; latitude: number | null; longitude: number | null };
type FollowUpRow = { id: string; entry_id: string; content: string; created_at: string; updated_at: string };
type ImageRow = { id: string; entry_id: string; uri: string; width: number; height: number; sort_order: number; media_type: JournalMediaType; paired_video_uri: string | null; duration: number | null; thumbnail_uri: string | null };
type TagRow = { entry_id: string; label: string };
type DeletedEntryRow = EntryRow & { deleted_at: string };
export type EntryFilterKind = 'none' | 'time' | 'location' | 'tag' | 'mood' | 'weather' | 'media' | 'favorite' | 'followUp';
export type EntryListFilter = { kind: EntryFilterKind; value: string | null };
export type EntryListFilters = Partial<Record<Exclude<EntryFilterKind, 'none'>, string | null>>;
export type EntryPageCursor = { occurredAt: string; createdAt: string; id: string };
export type EntryPage = { entries: Entry[]; nextCursor: EntryPageCursor | null };
export type EntryMonthIndexItem = { key: string; count: number };
export type EntryFilterOptions = { locations: string[]; tags: string[]; moods: string[]; weather: string[] };
export type EntryManagementSummary = Pick<Entry, 'id' | 'content' | 'occurredAt' | 'locationName' | 'tags'>;
export type DeletedEntrySummary = Pick<DeletedEntry, 'id' | 'content' | 'occurredAt' | 'deletedAt'>;
export type MetadataUsageItem = { value: string; count: number; pinned: boolean; address?: string };
export type MetadataUsage = { tags: MetadataUsageItem[]; locations: MetadataUsageItem[] };
export type LocationCategory = '家' | '学校' | '工作' | '旅行' | '常去' | '想再去';
export type LocationMapPreference = { category: LocationCategory | null; favorite: boolean };
export type FootprintViewPreferences = {
  viewMode: 'map' | 'list';
  sort: 'recent' | 'visits';
  favoriteOnly: boolean;
  category: LocationCategory | null;
  camera: { latitude: number; longitude: number; zoom: number } | null;
};
type LocationDetail = { address: string; latitude: number | null; longitude: number | null; category?: LocationCategory | null; favorite?: boolean };
export type LocationPageDetail = {
  name: string;
  address: string | null;
  latitude: number;
  longitude: number;
  category: LocationCategory | null;
  favorite: boolean;
  entries: Entry[];
};
type MetadataCatalog = { tags: string[]; locations: string[]; pinnedTags: string[]; pinnedLocations: string[]; locationDetails: Record<string, LocationDetail> };

function emptyMetadataCatalog(): MetadataCatalog {
  return { tags: [], locations: [], pinnedTags: [], pinnedLocations: [], locationDetails: {} };
}

function createId() { return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`; }
function mapFollowUp(row: FollowUpRow, images: FollowUpImage[] = []): FollowUp {
  return { id: row.id, entryId: row.entry_id, content: row.content, createdAt: row.created_at, updatedAt: row.updated_at, images };
}

async function attachFollowUps(db: SQLiteDatabase, rows: EntryRow[]): Promise<Entry[]> {
  if (!rows.length) return [];
  const placeholders = rows.map(() => '?').join(', ');
  const followUpRows = await db.getAllAsync<FollowUpRow>(
    `SELECT id, entry_id, content, created_at, updated_at FROM follow_ups
     WHERE deleted_at IS NULL AND entry_id IN (${placeholders}) ORDER BY created_at ASC`,
    rows.map((row) => row.id),
  );
  const followUpImageRows = followUpRows.length ? await db.getAllAsync<{ id: string; follow_up_id: string; uri: string; width: number; height: number; sort_order: number; media_type: JournalMediaType; paired_video_uri: string | null; duration: number | null; thumbnail_uri: string | null }>(
    `SELECT id, follow_up_id, uri, width, height, sort_order, media_type, paired_video_uri, duration, thumbnail_uri FROM follow_up_images
     WHERE follow_up_id IN (${followUpRows.map(() => '?').join(', ')}) ORDER BY sort_order ASC`,
    followUpRows.map((row) => row.id),
  ) : [];
  const imagesByFollowUp = new Map<string, FollowUpImage[]>();
  for (const image of followUpImageRows) {
    const items = imagesByFollowUp.get(image.follow_up_id) ?? [];
    items.push({ id: image.id, followUpId: image.follow_up_id, uri: image.uri, width: image.width, height: image.height, sortOrder: image.sort_order, mediaType: image.media_type, pairedVideoUri: image.paired_video_uri, duration: image.duration, thumbnailUri: image.thumbnail_uri });
    imagesByFollowUp.set(image.follow_up_id, items);
  }
  const byEntry = new Map<string, FollowUp[]>();
  for (const row of followUpRows) {
    const items = byEntry.get(row.entry_id) ?? [];
    items.push(mapFollowUp(row, imagesByFollowUp.get(row.id) ?? []));
    byEntry.set(row.entry_id, items);
  }
  const imageRows = await db.getAllAsync<ImageRow>(
    `SELECT id, entry_id, uri, width, height, sort_order, media_type, paired_video_uri, duration, thumbnail_uri FROM entry_images
     WHERE entry_id IN (${placeholders}) ORDER BY sort_order ASC`,
    rows.map((row) => row.id),
  );
  const imagesByEntry = new Map<string, EntryImage[]>();
  for (const row of imageRows) {
    const items = imagesByEntry.get(row.entry_id) ?? [];
    items.push({ id: row.id, entryId: row.entry_id, uri: row.uri, width: row.width, height: row.height, sortOrder: row.sort_order, mediaType: row.media_type, pairedVideoUri: row.paired_video_uri, duration: row.duration, thumbnailUri: row.thumbnail_uri });
    imagesByEntry.set(row.entry_id, items);
  }
  const tagRows = await db.getAllAsync<TagRow>(
    `SELECT entry_id, label FROM entry_tags WHERE entry_id IN (${placeholders}) ORDER BY sort_order ASC`,
    rows.map((row) => row.id),
  );
  const tagsByEntry = new Map<string, string[]>();
  for (const row of tagRows) {
    const items = tagsByEntry.get(row.entry_id) ?? [];
    items.push(row.label);
    tagsByEntry.set(row.entry_id, items);
  }
  return rows.map((row) => ({
    id: row.id, content: row.content, occurredAt: row.occurred_at, createdAt: row.created_at,
    updatedAt: row.updated_at, mood: row.mood, weather: row.weather, favoritedAt: row.favorited_at, locationName: row.location_name, latitude: row.latitude, longitude: row.longitude,
    followUps: byEntry.get(row.id) ?? [], images: imagesByEntry.get(row.id) ?? [], tags: tagsByEntry.get(row.id) ?? [],
  }));
}

// Timeline cards only show the first media item and the latest follow-up. Avoid
// hydrating every related row while scrolling; the detail screen still uses the
// full attachFollowUps path through getEntry.
async function attachTimelineSummaries(db: SQLiteDatabase, rows: EntryRow[]): Promise<Entry[]> {
  if (!rows.length) return [];
  const ids = rows.map((row) => row.id);
  const placeholders = ids.map(() => '?').join(', ');
  const followUpRows = await db.getAllAsync<FollowUpRow & { follow_up_count: number }>(
      `SELECT f.id, f.entry_id, f.content, f.created_at, f.updated_at,
        (SELECT COUNT(*) FROM follow_ups counted
         WHERE counted.entry_id = f.entry_id AND counted.deleted_at IS NULL) AS follow_up_count
       FROM follow_ups f
       WHERE f.deleted_at IS NULL AND f.entry_id IN (${placeholders})
         AND f.id = (SELECT latest.id FROM follow_ups latest
           WHERE latest.entry_id = f.entry_id AND latest.deleted_at IS NULL
           ORDER BY latest.created_at DESC, latest.id DESC LIMIT 1)`,
      ids,
    );
  const imageRows = await db.getAllAsync<ImageRow>(
      `SELECT id, entry_id, uri, width, height, sort_order, media_type, paired_video_uri, duration, thumbnail_uri
       FROM (SELECT i.*, ROW_NUMBER() OVER (PARTITION BY i.entry_id ORDER BY i.sort_order ASC, i.id ASC) AS row_number
         FROM entry_images i WHERE i.entry_id IN (${placeholders}))
       WHERE row_number = 1`,
      ids,
    );
  const latestByEntry = new Map(followUpRows.map((row) => [row.entry_id, row]));
  const imageByEntry = new Map(imageRows.map((row) => [row.entry_id, row]));
  return rows.map((row) => {
    const followUp = latestByEntry.get(row.id);
    const image = imageByEntry.get(row.id);
    return {
      id: row.id, content: row.content, occurredAt: row.occurred_at, createdAt: row.created_at,
      updatedAt: row.updated_at, mood: row.mood, weather: row.weather, favoritedAt: row.favorited_at,
      locationName: row.location_name, latitude: row.latitude, longitude: row.longitude,
      followUps: followUp ? [mapFollowUp(followUp)] : [],
      followUpCount: followUp?.follow_up_count ?? 0,
      images: image ? [{ id: image.id, entryId: image.entry_id, uri: image.uri, width: image.width, height: image.height, sortOrder: image.sort_order, mediaType: image.media_type, pairedVideoUri: image.paired_video_uri, duration: image.duration, thumbnailUri: image.thumbnail_uri }] : [],
      tags: [],
    };
  });
}

export async function listEntries(db: SQLiteDatabase, query = ''): Promise<Entry[]> {
  const keyword = query.trim();
  const params: string[] = [];
  let where = 'e.deleted_at IS NULL';
  if (keyword) {
    where += ` AND (e.content LIKE ? ESCAPE '\\' OR EXISTS (
      SELECT 1 FROM follow_ups f WHERE f.entry_id = e.id AND f.deleted_at IS NULL
      AND f.content LIKE ? ESCAPE '\\') OR EXISTS (
      SELECT 1 FROM entry_tags t WHERE t.entry_id = e.id AND t.label LIKE ? ESCAPE '\\'))`;
    const escaped = keyword.replace(/[\\%_]/g, '\\$&');
    params.push(`%${escaped}%`, `%${escaped}%`, `%${escaped}%`);
  }
  const rows = await db.getAllAsync<EntryRow>(
    `SELECT e.id, e.content, e.occurred_at, e.created_at, e.updated_at, e.mood, e.weather, e.favorited_at, e.location_name, e.latitude, e.longitude FROM entries e
     WHERE ${where} ORDER BY e.occurred_at DESC, e.created_at DESC`, params,
  );
  return attachFollowUps(db, rows);
}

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
  await db.runAsync('DELETE FROM memory_suppressed_entries WHERE entry_id = ?', entryId);
}


export async function listEntryManagementSummaries(db: SQLiteDatabase): Promise<EntryManagementSummary[]> {
  const [rows, tagRows] = await Promise.all([
    db.getAllAsync<{ id: string; content: string; occurred_at: string; location_name: string | null }>(`
      SELECT id, content, occurred_at, location_name FROM entries
      WHERE deleted_at IS NULL ORDER BY occurred_at DESC, created_at DESC, id DESC
    `),
    db.getAllAsync<TagRow>(`
      SELECT t.entry_id, t.label FROM entry_tags t
      INNER JOIN entries e ON e.id = t.entry_id
      WHERE e.deleted_at IS NULL ORDER BY t.entry_id, t.sort_order ASC
    `),
  ]);
  const tagsByEntry = new Map<string, string[]>();
  for (const row of tagRows) {
    const tags = tagsByEntry.get(row.entry_id) ?? [];
    tags.push(row.label);
    tagsByEntry.set(row.entry_id, tags);
  }
  return rows.map((row) => ({ id: row.id, content: row.content, occurredAt: row.occurred_at, locationName: row.location_name, tags: tagsByEntry.get(row.id) ?? [] }));
}

export async function listJournalMedia(db: SQLiteDatabase): Promise<LibraryMedia[]> {
  const rows = await db.getAllAsync<{
    id: string; entry_id: string; source: 'entry' | 'followUp'; source_id: string;
    uri: string; width: number; height: number; sort_order: number; media_type: JournalMediaType;
    paired_video_uri: string | null; duration: number | null; thumbnail_uri: string | null;
    occurred_at: string; attached_at: string; entry_content: string; source_content: string;
    captured_at: string | null; mime_type: string | null; original_filename: string | null;
  }>(`
    SELECT * FROM (
    SELECT i.id, i.entry_id, 'entry' AS source, i.entry_id AS source_id,
      i.uri, i.width, i.height, i.sort_order, i.media_type, i.paired_video_uri, i.duration, i.thumbnail_uri,
      e.occurred_at, i.created_at AS attached_at, SUBSTR(e.content, 1, 500) AS entry_content, SUBSTR(e.content, 1, 500) AS source_content,
      m.captured_at, m.mime_type, m.original_filename
    FROM entry_images i
    INNER JOIN entries e ON e.id = i.entry_id
    LEFT JOIN media_metadata m ON m.uri = i.uri
    WHERE e.deleted_at IS NULL
    UNION ALL
    SELECT i.id, f.entry_id, 'followUp' AS source, i.follow_up_id AS source_id,
      i.uri, i.width, i.height, i.sort_order, i.media_type, i.paired_video_uri, i.duration, i.thumbnail_uri,
      e.occurred_at, i.created_at AS attached_at, SUBSTR(e.content, 1, 500) AS entry_content, SUBSTR(f.content, 1, 500) AS source_content,
      m.captured_at, m.mime_type, m.original_filename
    FROM follow_up_images i
    INNER JOIN follow_ups f ON f.id = i.follow_up_id
    INNER JOIN entries e ON e.id = f.entry_id
    LEFT JOIN media_metadata m ON m.uri = i.uri
    WHERE f.deleted_at IS NULL AND e.deleted_at IS NULL
    )
    ORDER BY occurred_at DESC,
      CASE source WHEN 'entry' THEN 0 ELSE 1 END ASC,
      CASE source WHEN 'entry' THEN sort_order END ASC,
      CASE source WHEN 'followUp' THEN attached_at END ASC,
      sort_order ASC
  `);
  return rows.map((row) => ({
    id: row.id, entryId: row.entry_id, source: row.source, sourceId: row.source_id,
    uri: row.uri, width: row.width, height: row.height, sortOrder: row.sort_order, mediaType: row.media_type,
    pairedVideoUri: row.paired_video_uri, duration: row.duration, thumbnailUri: row.thumbnail_uri,
    occurredAt: row.occurred_at, attachedAt: row.attached_at, entryContent: row.entry_content, sourceContent: row.source_content,
    capturedAt: row.captured_at, mimeType: row.mime_type, originalFilename: row.original_filename,
  }));
}

export async function saveMediaMetadata(db: SQLiteDatabase, uri: string, metadata: { capturedAt: string | null; mimeType: string | null; originalFilename: string | null }) {
  await db.runAsync(
    `INSERT INTO media_metadata (uri, captured_at, mime_type, original_filename) VALUES (?, ?, ?, ?)
     ON CONFLICT(uri) DO UPDATE SET captured_at = excluded.captured_at, mime_type = excluded.mime_type, original_filename = excluded.original_filename`,
    uri, metadata.capturedAt, metadata.mimeType, metadata.originalFilename,
  );
}

function startOfLocalDay(date: Date) {
  const result = new Date(date);
  result.setHours(0, 0, 0, 0);
  return result.toISOString();
}

function appendEntryFilter(where: string[], params: (string | number)[], filter?: EntryListFilter) {
  if (!filter?.value || filter.kind === 'none') return;
  if (filter.kind === 'favorite') {
    where.push('e.favorited_at IS NOT NULL');
  } else if (filter.kind === 'followUp') {
    const exists = 'EXISTS (SELECT 1 FROM follow_ups f WHERE f.entry_id = e.id AND f.deleted_at IS NULL)';
    where.push(filter.value === 'no' ? 'NOT ' + exists : exists);
  } else if (filter.kind === 'media') {
    const mediaType = filter.value === 'video' ? " AND i.media_type = 'video'"
      : filter.value === 'image' ? " AND i.media_type IN ('image', 'livePhoto')" : '';
    const hasMedia = `(EXISTS (SELECT 1 FROM entry_images i WHERE i.entry_id = e.id${mediaType})
      OR EXISTS (SELECT 1 FROM follow_ups f JOIN follow_up_images i ON i.follow_up_id = f.id
        WHERE f.entry_id = e.id AND f.deleted_at IS NULL${mediaType}))`;
    where.push(filter.value === 'none' ? 'NOT ' + hasMedia : hasMedia);
  } else if (filter.kind === 'location') {
    where.push('e.location_name = ?');
    params.push(filter.value);
  } else if (filter.kind === 'tag') {
    where.push('EXISTS (SELECT 1 FROM entry_tags t WHERE t.entry_id = e.id AND t.label = ?)');
    params.push(filter.value);
  } else if (filter.kind === 'mood') {
    where.push('e.mood = ?');
    params.push(filter.value);
  } else if (filter.kind === 'weather') {
    where.push('e.weather = ?');
    params.push(filter.value);
  } else if (filter.kind === 'time') {
    const now = new Date();
    let start: Date | null = null;
    let end: Date | null = null;
    const customRange = parseEntryDateRange(filter.value);
    if (customRange) {
      start = parseLocalDateKey(customRange.start);
      end = parseLocalDateKey(customRange.end);
      if (end) end.setDate(end.getDate() + 1);
    } else if (filter.value === 'today') {
      start = new Date(startOfLocalDay(now));
      end = new Date(start);
      end.setDate(end.getDate() + 1);
    } else if (filter.value === '7days' || filter.value === '30days') {
      start = new Date(startOfLocalDay(now));
      end = new Date(start);
      end.setDate(end.getDate() + 1);
      start.setDate(start.getDate() - (filter.value === '7days' ? 6 : 29));
    } else if (filter.value === 'year') {
      start = new Date(now.getFullYear(), 0, 1);
      end = new Date(now.getFullYear() + 1, 0, 1);
    }
    if (start) {
      where.push('julianday(e.occurred_at) >= julianday(?)');
      params.push(start.toISOString());
    }
    if (end) {
      where.push('julianday(e.occurred_at) < julianday(?)');
      params.push(end.toISOString());
    }
  }
}

export async function listEntryPage(
  db: SQLiteDatabase,
  options: { limit?: number; cursor?: EntryPageCursor | null; filter?: EntryListFilter; filters?: EntryListFilters } = {},
): Promise<EntryPage> {
  const limit = Math.max(1, Math.min(options.limit ?? 30, 100));
  const where = ['e.deleted_at IS NULL'];
  const params: (string | number)[] = [];
  appendEntryFilter(where, params, options.filter);
  if (options.filters) {
    (Object.entries(options.filters) as [Exclude<EntryFilterKind, 'none'>, string | null][])
      .forEach(([kind, value]) => appendEntryFilter(where, params, { kind, value }));
  }
  if (options.cursor) {
    where.push(`(
      e.occurred_at < ? OR
      (e.occurred_at = ? AND e.created_at < ?) OR
      (e.occurred_at = ? AND e.created_at = ? AND e.id < ?)
    )`);
    params.push(
      options.cursor.occurredAt,
      options.cursor.occurredAt,
      options.cursor.createdAt,
      options.cursor.occurredAt,
      options.cursor.createdAt,
      options.cursor.id,
    );
  }
  params.push(limit + 1);
  const rows = await db.getAllAsync<EntryRow>(
    `SELECT e.id, SUBSTR(e.content, 1, 500) AS content, e.occurred_at, e.created_at, e.updated_at, e.mood, e.weather,
       e.favorited_at, e.location_name, e.latitude, e.longitude
     FROM entries e
     WHERE ${where.join(' AND ')}
     ORDER BY e.occurred_at DESC, e.created_at DESC, e.id DESC
     LIMIT ?`,
    params,
  );
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const entries = await attachTimelineSummaries(db, pageRows);
  const last = pageRows.at(-1);
  return {
    entries,
    nextCursor: hasMore && last
      ? { occurredAt: last.occurred_at, createdAt: last.created_at, id: last.id }
      : null,
  };
}

export async function listNewerEntryPage(
  db: SQLiteDatabase,
  options: { limit?: number; cursor: EntryPageCursor; filters?: EntryListFilters },
): Promise<EntryPage> {
  const limit = Math.max(1, Math.min(options.limit ?? 30, 100));
  const where = ['e.deleted_at IS NULL', `(
    e.occurred_at > ? OR
    (e.occurred_at = ? AND e.created_at > ?) OR
    (e.occurred_at = ? AND e.created_at = ? AND e.id > ?)
  )`];
  const params: (string | number)[] = [
    options.cursor.occurredAt, options.cursor.occurredAt, options.cursor.createdAt,
    options.cursor.occurredAt, options.cursor.createdAt, options.cursor.id,
  ];
  if (options.filters) {
    (Object.entries(options.filters) as [Exclude<EntryFilterKind, 'none'>, string | null][])
      .forEach(([kind, value]) => appendEntryFilter(where, params, { kind, value }));
  }
  params.push(limit + 1);
  const rows = await db.getAllAsync<EntryRow>(
    `SELECT e.id, SUBSTR(e.content, 1, 500) AS content, e.occurred_at, e.created_at, e.updated_at, e.mood, e.weather,
       e.favorited_at, e.location_name, e.latitude, e.longitude
     FROM entries e WHERE ${where.join(' AND ')}
     ORDER BY e.occurred_at ASC, e.created_at ASC, e.id ASC LIMIT ?`, params,
  );
  const hasMore = rows.length > limit;
  const pageRows = (hasMore ? rows.slice(0, limit) : rows).reverse();
  const entries = await attachTimelineSummaries(db, pageRows);
  const first = pageRows[0];
  return {
    entries,
    nextCursor: hasMore && first ? { occurredAt: first.occurred_at, createdAt: first.created_at, id: first.id } : null,
  };
}

export async function listEntryMonthIndex(db: SQLiteDatabase, filters: EntryListFilters = {}): Promise<EntryMonthIndexItem[]> {
  const where = ['e.deleted_at IS NULL'];
  const params: (string | number)[] = [];
  (Object.entries(filters) as [Exclude<EntryFilterKind, 'none'>, string | null][])
    .forEach(([kind, value]) => appendEntryFilter(where, params, { kind, value }));
  const rows = await db.getAllAsync<{ occurred_at: string }>(
    `SELECT e.occurred_at FROM entries e WHERE ${where.join(' AND ')} ORDER BY e.occurred_at DESC`, params,
  );
  const counts = new Map<string, number>();
  for (const row of rows) {
    const date = new Date(row.occurred_at);
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts].map(([key, count]) => ({ key, count }));
}

export async function countEntriesForLocalDate(db: SQLiteDatabase, year: number, month: number, day: number, filters: EntryListFilters = {}) {
  const start = new Date(year, month - 1, day);
  const end = new Date(year, month - 1, day + 1);
  const where = ['e.deleted_at IS NULL', 'e.occurred_at >= ?', 'e.occurred_at < ?'];
  const params: (string | number)[] = [start.toISOString(), end.toISOString()];
  (Object.entries(filters) as [Exclude<EntryFilterKind, 'none'>, string | null][])
    .forEach(([kind, value]) => appendEntryFilter(where, params, { kind, value }));
  const row = await db.getFirstAsync<{ count: number }>(
    `SELECT COUNT(*) AS count FROM entries e WHERE ${where.join(' AND ')}`,
    params,
  );
  return row?.count ?? 0;
}

export async function countEntriesMatchingFilters(db: SQLiteDatabase, filters: EntryListFilters = {}, query = '') {
  const { where, params } = searchConditions(query.trim(), filters);
  const row = await db.getFirstAsync<{ count: number }>(
    `SELECT COUNT(*) AS count FROM entries e WHERE ${where.join(' AND ')}`,
    params,
  );
  return row?.count ?? 0;
}

export async function findTimelineJumpTarget(db: SQLiteDatabase, before: string, filters: EntryListFilters = {}) {
  const where = ['e.deleted_at IS NULL', 'e.occurred_at < ?'];
  const params: (string | number)[] = [before];
  (Object.entries(filters) as [Exclude<EntryFilterKind, 'none'>, string | null][])
    .forEach(([kind, value]) => appendEntryFilter(where, params, { kind, value }));
  const previous = await db.getFirstAsync<{ occurred_at: string }>(
    `SELECT e.occurred_at FROM entries e WHERE ${where.join(' AND ')} ORDER BY e.occurred_at DESC, e.created_at DESC, e.id DESC LIMIT 1`, params,
  );
  if (previous) return { occurredAt: previous.occurred_at, exact: sameLocalDay(previous.occurred_at, new Date(new Date(before).getFullYear(), new Date(before).getMonth(), new Date(before).getDate() - 1).toISOString()) };
  const fallbackWhere = ['e.deleted_at IS NULL'];
  const fallbackParams: (string | number)[] = [];
  (Object.entries(filters) as [Exclude<EntryFilterKind, 'none'>, string | null][])
    .forEach(([kind, value]) => appendEntryFilter(fallbackWhere, fallbackParams, { kind, value }));
  const earliest = await db.getFirstAsync<{ occurred_at: string }>(
    `SELECT e.occurred_at FROM entries e WHERE ${fallbackWhere.join(' AND ')} ORDER BY e.occurred_at ASC, e.created_at ASC, e.id ASC LIMIT 1`, fallbackParams,
  );
  return earliest ? { occurredAt: earliest.occurred_at, exact: false } : null;
}

function sameLocalDay(left: string, right: string) {
  const a = new Date(left); const b = new Date(right);
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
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

export async function listFootprintEntries(db: SQLiteDatabase): Promise<{ entries: FootprintEntry[]; missingCoordinates: number; pendingEntries: PendingFootprintEntry[]; pendingGroups: PendingLocationGroup[] }> {
  const [rows, missing, pendingRows, pendingGroupRows] = await Promise.all([
    db.getAllAsync<{
      id: string; content: string; occurred_at: string; location_name: string; latitude: number; longitude: number;
    }>(
      `SELECT id, content, occurred_at, location_name, latitude, longitude
       FROM entries
       WHERE deleted_at IS NULL
         AND location_name IS NOT NULL AND TRIM(location_name) != ''
         AND latitude IS NOT NULL AND longitude IS NOT NULL
       ORDER BY occurred_at DESC`,
    ),
    db.getFirstAsync<{ count: number }>(
      `SELECT COUNT(*) AS count FROM entries
       WHERE deleted_at IS NULL
         AND location_name IS NOT NULL AND TRIM(location_name) != ''
         AND (latitude IS NULL OR longitude IS NULL)`,
    ),
    db.getAllAsync<{
      id: string; content: string; occurred_at: string; location_name: string;
    }>(
      `SELECT id, content, occurred_at, location_name
       FROM entries
       WHERE deleted_at IS NULL
         AND location_name IS NOT NULL AND TRIM(location_name) != ''
         AND (latitude IS NULL OR longitude IS NULL)
       ORDER BY occurred_at DESC
       LIMIT 6`,
    ),
    db.getAllAsync<{ location_name: string; count: number }>(
      `SELECT location_name, COUNT(*) AS count
       FROM entries
       WHERE deleted_at IS NULL
         AND location_name IS NOT NULL AND TRIM(location_name) != ''
         AND (latitude IS NULL OR longitude IS NULL)
       GROUP BY location_name
       ORDER BY count DESC, location_name COLLATE NOCASE`,
    ),
  ]);
  return {
    entries: rows.map((row) => ({
      id: row.id, content: row.content, occurredAt: row.occurred_at, locationName: row.location_name,
      latitude: row.latitude, longitude: row.longitude,
    })),
    missingCoordinates: missing?.count ?? 0,
    pendingEntries: pendingRows.map((row) => ({
      id: row.id, content: row.content, occurredAt: row.occurred_at, locationName: row.location_name,
    })),
    pendingGroups: pendingGroupRows.map((row) => ({ locationName: row.location_name, count: row.count })),
  };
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
    address: savedDetail?.address || null,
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
    const categories: (LocationCategory | null | undefined)[] = [null, '家', '学校', '工作', '旅行', '常去', '想再去'];
    const camera = value.camera
      && Number.isFinite(value.camera.latitude) && Math.abs(value.camera.latitude) <= 90
      && Number.isFinite(value.camera.longitude) && Math.abs(value.camera.longitude) <= 180
      && Number.isFinite(value.camera.zoom) && value.camera.zoom >= 3 && value.camera.zoom <= 17
      ? value.camera : null;
    return {
      viewMode: value.viewMode === 'list' ? 'list' : 'map',
      sort: value.sort === 'visits' ? 'visits' : 'recent',
      favoriteOnly: value.favoriteOnly === true,
      category: categories.includes(value.category) ? value.category ?? null : null,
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

export async function applyCoordinatesToLocations(db: SQLiteDatabase, updates: LocationCoordinatesUpdate[]) {
  for (const update of updates) {
    if (!Number.isFinite(update.latitude) || !Number.isFinite(update.longitude) || Math.abs(update.latitude) > 90 || Math.abs(update.longitude) > 180) {
      throw new Error('无效地点坐标');
    }
  }
  if (!updates.length) return;
  const now = new Date().toISOString();
  await db.withTransactionAsync(async () => {
    for (const update of updates) {
      await db.runAsync(
        `UPDATE entries SET latitude = ?, longitude = ?, updated_at = ?
         WHERE deleted_at IS NULL AND location_name = ? AND (latitude IS NULL OR longitude IS NULL)`,
        update.latitude, update.longitude, now, update.locationName,
      );
      await db.runAsync(
        `UPDATE drafts SET latitude = ?, longitude = ?, updated_at = ?
         WHERE location_name = ? AND (latitude IS NULL OR longitude IS NULL)`,
        update.latitude, update.longitude, now, update.locationName,
      );
    }
  });
  publishJournalDataChange('entries', 'metadata', 'drafts');
}

export async function applyCoordinatesToLocation(
  db: SQLiteDatabase,
  locationName: string,
  latitude: number,
  longitude: number,
) {
  await applyCoordinatesToLocations(db, [{ locationName, latitude, longitude }]);
}

async function getMetadataCatalog(db: SQLiteDatabase): Promise<MetadataCatalog> {
  const row = await db.getFirstAsync<{ value: string }>("SELECT value FROM kv_store WHERE key = 'metadata-catalog'");
  if (!row) return emptyMetadataCatalog();
  try {
    const value = JSON.parse(row.value) as Partial<MetadataCatalog>;
    return {
      tags: Array.isArray(value.tags) ? value.tags : [],
      locations: Array.isArray(value.locations) ? value.locations : [],
      pinnedTags: Array.isArray(value.pinnedTags) ? value.pinnedTags : [],
      pinnedLocations: Array.isArray(value.pinnedLocations) ? value.pinnedLocations : [],
      locationDetails: value.locationDetails && typeof value.locationDetails === 'object' ? value.locationDetails : {},
    };
  } catch { return emptyMetadataCatalog(); }
}

async function saveMetadataCatalog(db: SQLiteDatabase, catalog: MetadataCatalog) {
  await db.runAsync(
    `INSERT INTO kv_store (key, value) VALUES ('metadata-catalog', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    JSON.stringify(catalog),
  );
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

export async function listCalendarMonthCounts(
  db: SQLiteDatabase,
  start: string,
  end: string,
): Promise<Record<string, number>> {
  const rows = await db.getAllAsync<{ occurred_at: string }>(
    `SELECT occurred_at FROM entries
     WHERE deleted_at IS NULL
       AND julianday(occurred_at) >= julianday(?)
       AND julianday(occurred_at) < julianday(?)`,
    start,
    end,
  );
  const counts: Record<string, number> = {};
  for (const row of rows) {
    const value = new Date(row.occurred_at);
    const key = `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

export async function listEntriesForDate(db: SQLiteDatabase, date: string): Promise<Entry[]> {
  const start = new Date(`${date}T00:00:00`);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  const rows = await db.getAllAsync<EntryRow>(
    `SELECT id, content, occurred_at, created_at, updated_at, mood, weather, favorited_at,
       location_name, latitude, longitude
     FROM entries WHERE deleted_at IS NULL
       AND julianday(occurred_at) >= julianday(?)
       AND julianday(occurred_at) < julianday(?)
     ORDER BY occurred_at ASC, created_at ASC, id ASC`,
    start.toISOString(),
    end.toISOString(),
  );
  return attachFollowUps(db, rows);
}

function searchConditions(keyword: string, filters: EntryListFilters = {}, range?: { start: string; end: string }) {
  const where = ['e.deleted_at IS NULL'];
  const params: (string | number)[] = [];
  (Object.entries(filters) as [Exclude<EntryFilterKind, 'none'>, string | null][])
    .forEach(([kind, value]) => appendEntryFilter(where, params, { kind, value }));
  if (range) {
    where.push('julianday(e.occurred_at) >= julianday(?) AND julianday(e.occurred_at) < julianday(?)');
    params.push(range.start, range.end);
  }
  const like = `%${keyword.replace(/[\\%_]/g, '\\$&')}%`;
  if (keyword) {
    // The trigram index covers the body, follow-ups and tags. Locations live on entries.
    const indexed = /[\p{L}\p{N}]{3}/u.test(keyword);
    if (indexed) params.push(`"${keyword.replace(/"/g, '""')}"`);
    where.push(`((${indexed ? 'e.rowid IN (SELECT rowid FROM entry_search WHERE entry_search MATCH ?) AND ' : ''}(
      e.content LIKE ? ESCAPE '\\'
      OR EXISTS (SELECT 1 FROM follow_ups f WHERE f.entry_id = e.id AND f.deleted_at IS NULL AND f.content LIKE ? ESCAPE '\\')
      OR EXISTS (SELECT 1 FROM entry_tags t WHERE t.entry_id = e.id AND t.label LIKE ? ESCAPE '\\')
    )) OR e.location_name LIKE ? ESCAPE '\\')`);
    params.push(like, like, like, like);
  }
  return { where, params, like };
}

export async function searchEntrySummaries(
  db: SQLiteDatabase,
  query: string,
  options: { filters?: EntryListFilters; range?: { start: string; end: string }; limit?: number; offset?: number } = {},
): Promise<{ results: SearchResultSummary[]; hasMore: boolean }> {
  const keyword = query.trim();
  if (!keyword && !options.range && !Object.values(options.filters ?? {}).some(Boolean)) return { results: [], hasMore: false };
  const { where, params, like } = searchConditions(keyword, options.filters, options.range);
  const limit = Math.max(1, Math.min(options.limit ?? 20, 50));
  const offset = Math.max(0, options.offset ?? 0);
  const matchColumns = keyword ? `
    (SELECT f.id FROM follow_ups f WHERE f.entry_id = e.id AND f.deleted_at IS NULL AND f.content LIKE ? ESCAPE '\\' ORDER BY f.created_at, f.id LIMIT 1) AS matching_follow_up_id,
    (SELECT f.content FROM follow_ups f WHERE f.entry_id = e.id AND f.deleted_at IS NULL AND f.content LIKE ? ESCAPE '\\' ORDER BY f.created_at, f.id LIMIT 1) AS matching_follow_up,
    (SELECT t.label FROM entry_tags t WHERE t.entry_id = e.id AND t.label LIKE ? ESCAPE '\\' ORDER BY t.sort_order LIMIT 1) AS matching_tag,` : '';
  if (keyword) params.unshift(like, like, like);
  const rows = await db.getAllAsync<{
    id: string; content: string; occurred_at: string; location_name: string | null; favorited_at: string | null; media_count: number;
    matching_follow_up_id?: string; matching_follow_up?: string; matching_tag?: string;
  }>(`
    SELECT e.id, e.content, e.occurred_at, e.location_name, e.favorited_at, ${matchColumns}
      (SELECT COUNT(*) FROM entry_images i WHERE i.entry_id = e.id) +
      (SELECT COUNT(*) FROM follow_ups f JOIN follow_up_images i ON f.id = i.follow_up_id
        WHERE f.entry_id = e.id AND f.deleted_at IS NULL) AS media_count
    FROM entries e WHERE ${where.join(' AND ')}
    ORDER BY e.occurred_at DESC, e.created_at DESC, e.id DESC
    LIMIT ? OFFSET ?
  `, [...params, limit + 1, offset]);
  const normalized = keyword.toLocaleLowerCase();
  return {
    hasMore: rows.length > limit,
    results: rows.slice(0, limit).map((row) => {
      const sources: SearchResultSummary['sources'] = [];
      if (keyword && row.content.toLocaleLowerCase().includes(normalized)) sources.push('content');
      if (row.matching_follow_up) sources.push('followUp');
      if (row.matching_tag) sources.push('tag');
      const matchingLocation = keyword && row.location_name?.toLocaleLowerCase().includes(normalized) ? row.location_name : undefined;
      if (matchingLocation) sources.push('location');
      return {
        entry: { id: row.id, content: row.content, occurredAt: row.occurred_at }, sources,
        favorite: Boolean(row.favorited_at), mediaCount: row.media_count, matchingLocation,
        matchingFollowUp: row.matching_follow_up ?? undefined,
        matchingFollowUpId: row.matching_follow_up_id ?? undefined,
        matchingTag: row.matching_tag ?? undefined,
      };
    }),
  };
}

export async function searchEntries(
  db: SQLiteDatabase,
  query: string,
  range?: { start: string; end: string },
): Promise<SearchResult[]> {
  const keyword = query.trim();
  if (!keyword) return [];
  const { where, params } = searchConditions(keyword, {}, range);
  const rows = await db.getAllAsync<EntryRow>(
    `SELECT e.id, e.content, e.occurred_at, e.created_at, e.updated_at, e.mood, e.weather, e.favorited_at, e.location_name, e.latitude, e.longitude FROM entries e
     WHERE ${where.join(' AND ')}
     ORDER BY e.occurred_at DESC, e.created_at DESC, e.id DESC`, params,
  );
  const entries = await attachFollowUps(db, rows);
  const normalized = keyword.toLocaleLowerCase();
  return entries.map((entry) => {
    const sources: SearchResult['sources'] = [];
    if (entry.content.toLocaleLowerCase().includes(normalized)) sources.push('content');
    const followUpMatch = entry.followUps.find((item) => item.content.toLocaleLowerCase().includes(normalized));
    const matchingFollowUp = followUpMatch?.content;
    if (matchingFollowUp) sources.push('followUp');
    const matchingTag = entry.tags.find((tag) => tag.toLocaleLowerCase().includes(normalized));
    if (matchingTag) sources.push('tag');
    const matchingLocation = entry.locationName?.toLocaleLowerCase().includes(normalized) ? entry.locationName : undefined;
    if (matchingLocation) sources.push('location');
    return { entry, sources, matchingLocation, matchingFollowUp, matchingFollowUpId: followUpMatch?.id, matchingTag };
  });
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

export async function getEntry(db: SQLiteDatabase, id: string, filters?: EntryListFilters): Promise<Entry | null> {
  const where = ['e.id = ?', 'e.deleted_at IS NULL'];
  const params: (string | number)[] = [id];
  if (filters) {
    (Object.entries(filters) as [Exclude<EntryFilterKind, 'none'>, string | null][])
      .forEach(([kind, value]) => appendEntryFilter(where, params, { kind, value }));
  }
  const row = await db.getFirstAsync<EntryRow>(
    `SELECT id, content, occurred_at, created_at, updated_at, mood, weather, favorited_at, location_name, latitude, longitude FROM entries e WHERE ${where.join(' AND ')}`, ...params,
  );
  if (!row) return null;
  return (await attachFollowUps(db, [row]))[0];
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
  });
  publishJournalDataChange('entries', 'metadata', 'media');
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
    await txn.runAsync(
      'UPDATE entries SET content = ?, occurred_at = ?, mood = ?, weather = ?, location_name = ?, latitude = ?, longitude = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
      input.content.trim(), input.occurredAt, input.mood ?? null, input.weather ?? null,
      input.locationName?.trim() || null, input.latitude ?? null, input.longitude ?? null, now, id,
    );
    await txn.runAsync('DELETE FROM entry_images WHERE entry_id = ?', id);
    for (const [index, image] of images.entries()) await txn.runAsync(
      'INSERT INTO entry_images (id, entry_id, uri, width, height, sort_order, created_at, media_type, paired_video_uri, duration, thumbnail_uri) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      createId(), id, image.uri, image.width, image.height, index, now, image.mediaType ?? 'image', image.pairedVideoUri ?? null, image.duration ?? null, image.thumbnailUri ?? null,
    );
    await txn.runAsync('DELETE FROM entry_tags WHERE entry_id = ?', id);
    for (const [index, label] of tags.entries()) await txn.runAsync(
      'INSERT INTO entry_tags (entry_id, label, sort_order) VALUES (?, ?, ?)', id, label, index,
    );
    await setPendingText(txn, 'edit', id, null);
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

type EntryVersionRow = { id: string; entry_id: string; content: string; occurred_at: string; mood: string | null; weather: string | null; location_name: string | null; latitude: number | null; longitude: number | null; tags_json: string; created_at: string };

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

export async function listFavoriteEntries(db: SQLiteDatabase): Promise<Entry[]> {
  const rows = await db.getAllAsync<EntryRow>(
    `SELECT id, content, occurred_at, created_at, updated_at, mood, weather, favorited_at, location_name, latitude, longitude FROM entries
     WHERE deleted_at IS NULL AND favorited_at IS NOT NULL ORDER BY favorited_at DESC`,
  );
  return attachFollowUps(db, rows);
}

export async function listFavoriteEntryPage(
  db: SQLiteDatabase,
  options: { limit?: number; cursor?: { favoritedAt: string; id: string } | null } = {},
): Promise<{ entries: Entry[]; nextCursor: { favoritedAt: string; id: string } | null }> {
  const limit = Math.max(1, Math.min(options.limit ?? 30, 100));
  const params: (string | number)[] = [];
  const before = options.cursor ? 'AND (favorited_at < ? OR (favorited_at = ? AND id < ?))' : '';
  if (options.cursor) params.push(options.cursor.favoritedAt, options.cursor.favoritedAt, options.cursor.id);
  params.push(limit + 1);
  const rows = await db.getAllAsync<EntryRow>(
    `SELECT id, content, occurred_at, created_at, updated_at, mood, weather, favorited_at, location_name, latitude, longitude FROM entries
     WHERE deleted_at IS NULL AND favorited_at IS NOT NULL ${before}
     ORDER BY favorited_at DESC, id DESC LIMIT ?`,
    params,
  );
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  return {
    entries: await attachFollowUps(db, pageRows),
    nextCursor: hasMore && pageRows.at(-1)?.favorited_at
      ? { favoritedAt: pageRows.at(-1)!.favorited_at!, id: pageRows.at(-1)!.id }
      : null,
  };
}

export async function setEntryFavorite(db: SQLiteDatabase, id: string, favorite: boolean) {
  await db.runAsync('UPDATE entries SET favorited_at = ? WHERE id = ? AND deleted_at IS NULL', favorite ? new Date().toISOString() : null, id);
  publishJournalDataChange('entries');
}

function sqlPlaceholders(values: string[]) {
  return values.map(() => '?').join(', ');
}

export async function batchSetEntryFavorite(db: SQLiteDatabase, ids: string[], favorite: boolean) {
  if (!ids.length) return;
  await db.runAsync(
    `UPDATE entries SET favorited_at = ?, updated_at = ? WHERE deleted_at IS NULL AND id IN (${sqlPlaceholders(ids)})`,
    favorite ? new Date().toISOString() : null, new Date().toISOString(), ...ids,
  );
  publishJournalDataChange('entries');
}

export async function batchAddEntryTag(db: SQLiteDatabase, ids: string[], label: string) {
  const normalized = label.trim();
  if (!ids.length || !normalized) return;
  await db.withTransactionAsync(async () => {
    const txn = db;
    for (const id of ids) {
      const row = await txn.getFirstAsync<{ next_order: number }>(
        'SELECT COALESCE(MAX(sort_order), -1) + 1 AS next_order FROM entry_tags WHERE entry_id = ?', id,
      );
      await txn.runAsync(
        'INSERT OR IGNORE INTO entry_tags (entry_id, label, sort_order) VALUES (?, ?, ?)',
        id, normalized, row?.next_order ?? 0,
      );
    }
  });
  publishJournalDataChange('entries', 'metadata');
}

export async function batchRemoveEntryTag(db: SQLiteDatabase, ids: string[], label: string) {
  const normalized = label.trim();
  if (!ids.length || !normalized) return;
  await db.runAsync(
    `DELETE FROM entry_tags WHERE label = ? AND entry_id IN (${sqlPlaceholders(ids)})`,
    normalized, ...ids,
  );
  publishJournalDataChange('entries', 'metadata');
}

export async function batchSetEntryLocation(
  db: SQLiteDatabase,
  ids: string[],
  locationName: string | null,
  coordinateMode: 'precise' | 'approximate' | 'nameOnly' = 'precise',
) {
  if (!ids.length) return;
  const normalized = locationName?.trim() || null;
  let latitude: number | null = null;
  let longitude: number | null = null;
  if (normalized) {
    const known = await db.getFirstAsync<{ latitude: number; longitude: number }>(
      `SELECT latitude, longitude FROM entries
       WHERE deleted_at IS NULL AND location_name = ? AND latitude IS NOT NULL AND longitude IS NOT NULL
       ORDER BY updated_at DESC LIMIT 1`, normalized,
    );
    latitude = known?.latitude ?? null;
    longitude = known?.longitude ?? null;
    if (coordinateMode === 'nameOnly') { latitude = null; longitude = null; }
    if (coordinateMode === 'approximate' && latitude != null && longitude != null) {
      latitude = Math.round(latitude * 100) / 100;
      longitude = Math.round(longitude * 100) / 100;
    }
  }
  await db.runAsync(
    `UPDATE entries SET location_name = ?, latitude = ?, longitude = ?, updated_at = ?
     WHERE deleted_at IS NULL AND id IN (${sqlPlaceholders(ids)})`,
    normalized, latitude, longitude, new Date().toISOString(), ...ids,
  );
  publishJournalDataChange('entries', 'metadata');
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
  await db.withTransactionAsync(async () => {
    const txn = db;
    await txn.runAsync('UPDATE entries SET latitude = NULL, longitude = NULL, updated_at = ? WHERE deleted_at IS NULL AND location_name = ?', now, normalized);
    await txn.runAsync('UPDATE drafts SET latitude = NULL, longitude = NULL, updated_at = ? WHERE location_name = ?', now, normalized);
  });
  const catalog = await getMetadataCatalog(db);
  if (catalog.locationDetails[normalized]) {
    catalog.locationDetails[normalized].latitude = null;
    catalog.locationDetails[normalized].longitude = null;
  }
  await saveMetadataCatalog(db, catalog);
  publishJournalDataChange('entries', 'metadata', 'drafts');
}

export async function batchDeleteEntries(db: SQLiteDatabase, ids: string[]) {
  if (!ids.length) return;
  const now = new Date().toISOString();
  const placeholders = sqlPlaceholders(ids);
  await db.withTransactionAsync(async () => {
    const txn = db;
    await txn.runAsync(`UPDATE entries SET deleted_at = ?, updated_at = ? WHERE id IN (${placeholders}) AND deleted_at IS NULL`, now, now, ...ids);
    await txn.runAsync(`UPDATE follow_ups SET deleted_at = ?, updated_at = ? WHERE entry_id IN (${placeholders}) AND deleted_at IS NULL`, now, now, ...ids);
  });
  publishJournalDataChange('entries', 'metadata', 'media');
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
}

export async function deleteEntry(db: SQLiteDatabase, id: string) {
  const now = new Date().toISOString();
  await db.withTransactionAsync(async () => {
    const txn = db;
    await txn.runAsync('UPDATE entries SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL', now, now, id);
    await txn.runAsync('UPDATE follow_ups SET deleted_at = ?, updated_at = ? WHERE entry_id = ? AND deleted_at IS NULL', now, now, id);
  });
  publishJournalDataChange('entries', 'metadata', 'media');
  return [];
}

export async function listDeletedEntries(db: SQLiteDatabase): Promise<DeletedEntry[]> {
  const rows = await db.getAllAsync<DeletedEntryRow>(
    `SELECT id, content, occurred_at, created_at, updated_at, mood, weather, favorited_at, location_name, latitude, longitude, deleted_at FROM entries
     WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC`,
  );
  const attached = await attachFollowUps(db, rows);
  return attached.map((entry, index) => ({ ...entry, deletedAt: rows[index].deleted_at }));
}

export async function listDeletedEntrySummaries(db: SQLiteDatabase): Promise<DeletedEntrySummary[]> {
  const rows = await db.getAllAsync<{ id: string; content: string; occurred_at: string; deleted_at: string }>(`
    SELECT id, content, occurred_at, deleted_at FROM entries
    WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC
  `);
  return rows.map((row) => ({ id: row.id, content: row.content, occurredAt: row.occurred_at, deletedAt: row.deleted_at }));
}

export async function restoreEntry(db: SQLiteDatabase, id: string) {
  const row = await db.getFirstAsync<{ deleted_at: string }>('SELECT deleted_at FROM entries WHERE id = ? AND deleted_at IS NOT NULL', id);
  if (!row) return;
  const now = new Date().toISOString();
  await db.withTransactionAsync(async () => {
    const txn = db;
    await txn.runAsync('UPDATE entries SET deleted_at = NULL, updated_at = ? WHERE id = ?', now, id);
    await txn.runAsync('UPDATE follow_ups SET deleted_at = NULL, updated_at = ? WHERE entry_id = ? AND deleted_at = ?', now, id, row.deleted_at);
  });
  publishJournalDataChange('entries', 'metadata', 'media');
}

export async function permanentlyDeleteEntry(db: SQLiteDatabase, id: string) {
  const deleted = await db.getFirstAsync<{ id: string }>(
    'SELECT id FROM entries WHERE id = ? AND deleted_at IS NOT NULL',
    id,
  );
  if (!deleted) return [];
  const images = await db.getAllAsync<{ uri: string }>(
    `SELECT uri FROM entry_images WHERE entry_id = ?
     UNION ALL SELECT paired_video_uri AS uri FROM entry_images WHERE entry_id = ? AND paired_video_uri IS NOT NULL
     UNION ALL SELECT thumbnail_uri AS uri FROM entry_images WHERE entry_id = ? AND thumbnail_uri IS NOT NULL
     UNION ALL
     SELECT i.uri FROM follow_up_images i JOIN follow_ups f ON f.id = i.follow_up_id WHERE f.entry_id = ?
     UNION ALL
     SELECT i.paired_video_uri AS uri FROM follow_up_images i JOIN follow_ups f ON f.id = i.follow_up_id WHERE f.entry_id = ? AND i.paired_video_uri IS NOT NULL
     UNION ALL
     SELECT i.thumbnail_uri AS uri FROM follow_up_images i JOIN follow_ups f ON f.id = i.follow_up_id WHERE f.entry_id = ? AND i.thumbnail_uri IS NOT NULL`,
    id, id, id, id, id, id,
  );
  await db.withTransactionAsync(async () => {
    await db.runAsync('DELETE FROM entries WHERE id = ? AND deleted_at IS NOT NULL', id);
    await db.runAsync('DELETE FROM kv_store WHERE key IN (?, ?)', 'edit:' + id, 'follow-up:' + id);
  });
  await cleanupOrphanMediaMetadata(db).catch(() => undefined);
  publishJournalDataChange('entries', 'metadata', 'media');
  return images.map((image) => image.uri);
}

export async function cleanupExpiredTrash(db: SQLiteDatabase, retentionDays = 30) {
  if (!Number.isFinite(retentionDays) || retentionDays < 0) {
    throw new Error('retentionDays must be a non-negative finite number');
  }
  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
  const images = await db.getAllAsync<{ uri: string }>(
    `SELECT i.uri FROM entry_images i JOIN entries e ON e.id = i.entry_id
     WHERE e.deleted_at IS NOT NULL AND e.deleted_at < ?
     UNION ALL
     SELECT i.paired_video_uri AS uri FROM entry_images i JOIN entries e ON e.id = i.entry_id
     WHERE e.deleted_at IS NOT NULL AND e.deleted_at < ? AND i.paired_video_uri IS NOT NULL
     UNION ALL
     SELECT i.thumbnail_uri AS uri FROM entry_images i JOIN entries e ON e.id = i.entry_id
     WHERE e.deleted_at IS NOT NULL AND e.deleted_at < ? AND i.thumbnail_uri IS NOT NULL
     UNION ALL
     SELECT i.uri FROM follow_up_images i
     JOIN follow_ups f ON f.id = i.follow_up_id
     JOIN entries e ON e.id = f.entry_id
     WHERE e.deleted_at IS NOT NULL AND e.deleted_at < ?
     UNION ALL
     SELECT i.paired_video_uri AS uri FROM follow_up_images i
     JOIN follow_ups f ON f.id = i.follow_up_id
     JOIN entries e ON e.id = f.entry_id
     WHERE e.deleted_at IS NOT NULL AND e.deleted_at < ? AND i.paired_video_uri IS NOT NULL
     UNION ALL
     SELECT i.thumbnail_uri AS uri FROM follow_up_images i
     JOIN follow_ups f ON f.id = i.follow_up_id
     JOIN entries e ON e.id = f.entry_id
     WHERE e.deleted_at IS NOT NULL AND e.deleted_at < ? AND i.thumbnail_uri IS NOT NULL`,
    cutoff, cutoff, cutoff, cutoff, cutoff, cutoff,
  );
  const deleted = await db.runAsync('DELETE FROM entries WHERE deleted_at IS NOT NULL AND deleted_at < ?', cutoff);
  await db.runAsync(`DELETE FROM kv_store
    WHERE (key LIKE 'edit:%' OR key LIKE 'follow-up:%')
    AND NOT EXISTS (SELECT 1 FROM entries WHERE id = substr(key, instr(key, ':') + 1))`);
  await cleanupOrphanMediaMetadata(db).catch(() => undefined);
  if (deleted.changes) publishJournalDataChange('entries', 'metadata', 'media');
  return images.map((image) => image.uri);
}

export async function getJournalStats(db: SQLiteDatabase): Promise<JournalStats> {
  const row = await db.getFirstAsync<JournalStats>(`
    SELECT
      (SELECT COUNT(*) FROM entries WHERE deleted_at IS NULL) AS entries,
      (SELECT COUNT(*) FROM follow_ups WHERE deleted_at IS NULL) AS followUps,
      ((SELECT COUNT(*) FROM entry_images i JOIN entries e ON e.id = i.entry_id WHERE e.deleted_at IS NULL)
       + (SELECT COUNT(*) FROM follow_up_images i
          JOIN follow_ups f ON f.id = i.follow_up_id
          JOIN entries e ON e.id = f.entry_id
          WHERE e.deleted_at IS NULL AND f.deleted_at IS NULL)) AS images,
      (SELECT COUNT(*) FROM entries WHERE deleted_at IS NOT NULL) AS deleted
  `);
  return row ?? { entries: 0, followUps: 0, images: 0, deleted: 0 };
}

export async function createJournalExport(db: SQLiteDatabase, includeDrafts = false): Promise<JournalBackup> {
  const drafts = includeDrafts ? await listDrafts(db) : undefined;
  const sleepRecords = await db.getAllAsync<{ id: string; night_date: string; occurred_at: string; created_at: string; updated_at: string }>(
    'SELECT id, night_date, occurred_at, created_at, updated_at FROM sleep_records ORDER BY night_date ASC',
  );
  const sleepRecordDeletions = await db.getAllAsync<{ id: string; deleted_at: string }>(
    'SELECT id, deleted_at FROM sleep_record_deletions ORDER BY deleted_at ASC',
  );
  const entries = await db.getAllAsync<{
    id: string; content: string; occurred_at: string; created_at: string; updated_at: string; mood: string | null; weather: string | null; favorited_at: string | null; location_name: string | null; latitude: number | null; longitude: number | null; deleted_at: string | null;
  }>('SELECT id, content, occurred_at, created_at, updated_at, mood, weather, favorited_at, location_name, latitude, longitude, deleted_at FROM entries ORDER BY occurred_at ASC');
  const followUps = await db.getAllAsync<{
    id: string; entry_id: string; content: string; created_at: string; updated_at: string; deleted_at: string | null;
  }>('SELECT id, entry_id, content, created_at, updated_at, deleted_at FROM follow_ups ORDER BY created_at ASC');
  const images = await db.getAllAsync<{
    id: string; entry_id: string; uri: string; width: number; height: number; sort_order: number; created_at: string; media_type: JournalMediaType; paired_video_uri: string | null; duration: number | null; thumbnail_uri: string | null;
  }>('SELECT id, entry_id, uri, width, height, sort_order, created_at, media_type, paired_video_uri, duration, thumbnail_uri FROM entry_images ORDER BY entry_id, sort_order ASC');
  const followUpImages = await db.getAllAsync<{
    id: string; follow_up_id: string; uri: string; width: number; height: number; sort_order: number; created_at: string; media_type: JournalMediaType; paired_video_uri: string | null; duration: number | null; thumbnail_uri: string | null;
  }>('SELECT id, follow_up_id, uri, width, height, sort_order, created_at, media_type, paired_video_uri, duration, thumbnail_uri FROM follow_up_images WHERE follow_up_id IN (SELECT f.id FROM follow_ups f JOIN entries e ON e.id = f.entry_id WHERE f.deleted_at IS NULL OR f.deleted_at = e.deleted_at) ORDER BY follow_up_id, sort_order ASC');
  const tags = await db.getAllAsync<{ entry_id: string; label: string; sort_order: number }>(
    'SELECT entry_id, label, sort_order FROM entry_tags ORDER BY entry_id, sort_order ASC',
  );
  const versions = await db.getAllAsync<EntryVersionRow>(
    `SELECT id, entry_id, content, occurred_at, mood, weather, location_name, latitude, longitude, tags_json, created_at
     FROM entry_versions ORDER BY entry_id, created_at ASC`,
  );
  const suppressed = await db.getAllAsync<{ entry_id: string }>('SELECT entry_id FROM memory_suppressed_entries');
  const capsules = await db.getAllAsync<{ id: string; title: string; content: string; open_at: string; opened_at: string | null; created_at: string; updated_at: string; deleted_at: string | null; notification_enabled: number }>('SELECT id, title, content, open_at, opened_at, created_at, updated_at, deleted_at, notification_enabled FROM time_capsules ORDER BY created_at ASC');
  const capsuleReplies = await db.getAllAsync<{ id: string; capsule_id: string; content: string; created_at: string; updated_at: string }>('SELECT id, capsule_id, content, created_at, updated_at FROM time_capsule_replies ORDER BY created_at ASC');
  const capsuleImages = await db.getAllAsync<{ id: string; capsule_id: string; uri: string; width: number; height: number; sort_order: number; created_at: string; media_type: JournalMediaType; paired_video_uri: string | null; duration: number | null; thumbnail_uri: string | null }>('SELECT id, capsule_id, uri, width, height, sort_order, created_at, media_type, paired_video_uri, duration, thumbnail_uri FROM time_capsule_images ORDER BY capsule_id, sort_order ASC');
  const timePixelSettings = await db.getFirstAsync<{ origin_date: string; range_mode: 'all' | 'year'; selected_year: number | null; end_year: number | null; unit_customized: number; unit: 'year' | 'month' | 'day'; color_mode: 'location' | 'stage'; updated_at: string }>('SELECT origin_date, range_mode, selected_year, end_year, unit_customized, unit, color_mode, updated_at FROM time_pixel_settings WHERE id = 1');
  const timePixelCategories = await db.getAllAsync<{ id: string; kind: 'location' | 'stage'; name: string; color_token: string; created_at: string; updated_at: string }>('SELECT id, kind, name, color_token, created_at, updated_at FROM time_pixel_categories ORDER BY kind, created_at ASC');
  const timePixelRanges = await db.getAllAsync<{ id: string; kind: 'location' | 'stage'; category_id: string; start_date: string; end_date: string; note: string | null; created_at: string; updated_at: string }>('SELECT id, kind, category_id, start_date, end_date, note, created_at, updated_at FROM time_pixel_ranges ORDER BY start_date, created_at ASC');
  const mediaMetadata = await db.getAllAsync<{ id: string; source: 'entry' | 'followUp' | 'timeCapsule'; captured_at: string | null; mime_type: string | null; original_filename: string | null }>(`
    SELECT i.id, 'entry' AS source, m.captured_at, m.mime_type, m.original_filename FROM entry_images i INNER JOIN media_metadata m ON m.uri = i.uri
    UNION ALL SELECT i.id, 'followUp' AS source, m.captured_at, m.mime_type, m.original_filename FROM follow_up_images i INNER JOIN media_metadata m ON m.uri = i.uri
      JOIN follow_ups f ON f.id = i.follow_up_id JOIN entries e ON e.id = f.entry_id
      WHERE f.deleted_at IS NULL OR f.deleted_at = e.deleted_at
    UNION ALL SELECT i.id, 'timeCapsule' AS source, m.captured_at, m.mime_type, m.original_filename FROM time_capsule_images i INNER JOIN media_metadata m ON m.uri = i.uri
  `);
  const metadataCatalog = await getMetadataCatalog(db);
  const journalTemplates = await getJournalTemplateSettings(db);
  const preferencesRow = await db.getFirstAsync<{ value: string }>("SELECT value FROM kv_store WHERE key = 'app-preferences'");
  let appPreferences: JournalBackup['appPreferences'];
  if (preferencesRow) {
    try {
      const stored = JSON.parse(preferencesRow.value) as Record<string, unknown>;
      appPreferences = {
        nickname: typeof stored.nickname === 'string' ? stored.nickname : '拾时',
        signature: typeof stored.signature === 'string' ? stored.signature : '把日子慢慢收好。',
        avatarLocalUri: typeof stored.avatarUri === 'string' ? stored.avatarUri : null,
        themeMode: stored.themeMode === 'light' || stored.themeMode === 'dark' ? stored.themeMode : 'system',
        fontSize: stored.fontSize === 'verySmall' || stored.fontSize === 'small' || stored.fontSize === 'large' || stored.fontSize === 'veryLarge' ? stored.fontSize : 'standard',
        readingTheme: stored.readingTheme === 'white' || stored.readingTheme === 'warm' || stored.readingTheme === 'green' || stored.readingTheme === 'cyan' || stored.readingTheme === 'blue' || stored.readingTheme === 'pink' || stored.readingTheme === 'red' || stored.readingTheme === 'lavender' || stored.readingTheme === 'gray' || stored.readingTheme === 'night' ? stored.readingTheme : 'cream',
        readingFont: stored.readingFont === 'sans' || stored.readingFont === 'light' || stored.readingFont === 'mono' || stored.readingFont === 'system' ? stored.readingFont : 'serif',
        readingComfort: stored.readingComfort === 'compact' || stored.readingComfort === 'spacious' ? stored.readingComfort : 'comfortable',
        appLockEnabled: stored.appLockEnabled === true,
        appLockDelaySeconds: stored.appLockDelaySeconds === 60 || stored.appLockDelaySeconds === 300 ? stored.appLockDelaySeconds : 0,
        backupReminderDays: stored.backupReminderDays === 7 || stored.backupReminderDays === 14 || stored.backupReminderDays === 30 ? stored.backupReminderDays : 0,
        locationPrivacyMode: stored.locationPrivacyMode === 'approximate' || stored.locationPrivacyMode === 'nameOnly' || stored.locationPrivacyMode === 'ask' ? stored.locationPrivacyMode : 'precise',
        exportLocationMode: stored.exportLocationMode === 'hidden' ? 'hidden' : 'include',
      };
    } catch {
      // Invalid preferences are ignored; journal data should still be exportable.
    }
  }
  return {
    format: 'shishi-journal',
    version: includeDrafts ? 17 : 16,
    drafts,
    sleepRecords: sleepRecords.map((item) => ({ id: item.id, nightDate: item.night_date, occurredAt: item.occurred_at, createdAt: item.created_at, updatedAt: item.updated_at })),
    sleepRecordDeletions: sleepRecordDeletions.map((item) => ({ id: item.id, deletedAt: item.deleted_at })),
    exportedAt: new Date().toISOString(),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    entries: entries.map((entry) => ({
      id: entry.id, content: entry.content, occurredAt: entry.occurred_at, createdAt: entry.created_at,
      updatedAt: entry.updated_at, deletedAt: entry.deleted_at, mood: entry.mood, weather: entry.weather, favoritedAt: entry.favorited_at,
      locationName: entry.location_name, latitude: entry.latitude, longitude: entry.longitude,
    })),
    followUps: followUps.map((item) => ({
      id: item.id, entryId: item.entry_id, content: item.content, createdAt: item.created_at,
      updatedAt: item.updated_at, deletedAt: item.deleted_at,
    })),
    images: images.map((image) => ({
      id: image.id, entryId: image.entry_id, localUri: image.uri, width: image.width, height: image.height,
      sortOrder: image.sort_order, createdAt: image.created_at, mediaType: image.media_type,
      pairedVideoLocalUri: image.paired_video_uri, duration: image.duration, thumbnailLocalUri: null,
    })),
    followUpImages: followUpImages.map((image) => ({
      id: image.id, followUpId: image.follow_up_id, localUri: image.uri, width: image.width, height: image.height,
      sortOrder: image.sort_order, createdAt: image.created_at, mediaType: image.media_type,
      pairedVideoLocalUri: image.paired_video_uri, duration: image.duration, thumbnailLocalUri: null,
    })),
    tags: tags.map((tag) => ({ entryId: tag.entry_id, label: tag.label, sortOrder: tag.sort_order })),
    mediaMetadata: mediaMetadata.map((item) => ({ id: item.id, source: item.source, capturedAt: item.captured_at, mimeType: item.mime_type, originalFilename: item.original_filename })),
    versions: versions.map((version) => ({ id: version.id, entryId: version.entry_id, content: version.content,
      occurredAt: version.occurred_at, mood: version.mood, weather: version.weather, locationName: version.location_name,
      latitude: version.latitude, longitude: version.longitude, tags: parseJsonArray<string>(version.tags_json), createdAt: version.created_at })),
    suppressedMemoryEntryIds: suppressed.map((item) => item.entry_id),
    timeCapsules: capsules.map((item) => ({ id: item.id, title: item.title, content: item.content, openAt: item.open_at, openedAt: item.opened_at, createdAt: item.created_at, updatedAt: item.updated_at, deletedAt: item.deleted_at, notificationEnabled: item.notification_enabled === 1 })),
    timeCapsuleReplies: capsuleReplies.map((item) => ({ id: item.id, capsuleId: item.capsule_id, content: item.content, createdAt: item.created_at, updatedAt: item.updated_at })),
    timeCapsuleImages: capsuleImages.map((item) => ({ id: item.id, capsuleId: item.capsule_id, localUri: item.uri, width: item.width, height: item.height, sortOrder: item.sort_order, createdAt: item.created_at, mediaType: item.media_type, pairedVideoLocalUri: item.paired_video_uri, duration: item.duration, thumbnailLocalUri: null })),
    timePixelSettings: timePixelSettings ? normalizeTimePixelSettings({ originDate: timePixelSettings.origin_date, rangeMode: timePixelSettings.range_mode, selectedYear: timePixelSettings.selected_year, endYear: timePixelSettings.end_year, unitCustomized: Boolean(timePixelSettings.unit_customized), unit: timePixelSettings.unit, colorMode: timePixelSettings.color_mode, updatedAt: timePixelSettings.updated_at }, localDateKey(new Date())) : undefined,
    timePixelCategories: timePixelCategories.map((item) => ({ id: item.id, kind: item.kind, name: item.name, colorToken: item.color_token, createdAt: item.created_at, updatedAt: item.updated_at })),
    timePixelRanges: timePixelRanges.map((item) => ({ id: item.id, kind: item.kind, categoryId: item.category_id, startDate: item.start_date, endDate: item.end_date, note: item.note, createdAt: item.created_at, updatedAt: item.updated_at })),
    metadataCatalog,
    journalTemplates,
    appPreferences,
  };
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

export async function importJournalBackup(db: SQLiteDatabase, backup: JournalBackup): Promise<ImportResult> {
  const result: ImportResult = { createdEntries: 0, updatedEntries: 0, createdFollowUps: 0, updatedFollowUps: 0, tags: 0 };
  if (backup.sleepRecords?.length || backup.sleepRecordDeletions?.length) {
    result.createdSleepRecords = 0;
    result.updatedSleepRecords = 0;
  }
  // Use the primary connection: Android can invalidate prepared statements when
  // reads are mixed into expo-sqlite's temporary exclusive connection.
  await db.withTransactionAsync(async () => {
    const txn = db;
    // Keep attachments and tags consistent with the winning local record.
    const newerEntries = new Set<string>();
    const newerFollowUps = new Set<string>();
    const newerCapsules = new Set<string>();
    const skippedMedia = new Set<string>();
    if (backup.drafts?.length) {
      result.createdDrafts = 0;
      result.skippedDrafts = 0;
      for (const draft of backup.drafts) {
        // Drafts are unpublished work. Never overwrite an existing local draft.
        const inserted = await txn.runAsync(
          `INSERT INTO drafts (id, content, occurred_at, mood, weather, tags_json, images_json,
            location_name, latitude, longitude, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
          draft.id, draft.content, draft.occurredAt, draft.mood, draft.weather, JSON.stringify(draft.tags),
          JSON.stringify(draft.images), draft.locationName, draft.latitude, draft.longitude, draft.createdAt, draft.updatedAt,
        );
        if (inserted.changes) result.createdDrafts++;
        else result.skippedDrafts++;
      }
    }
    for (const entry of backup.entries) {
      const existing = await txn.getFirstAsync<{ updated_at: string }>('SELECT updated_at FROM entries WHERE id = ?', entry.id);
      if (!existing) {
        await txn.runAsync(
          'INSERT INTO entries (id, content, occurred_at, created_at, updated_at, deleted_at, mood, weather, favorited_at, location_name, latitude, longitude) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          entry.id, entry.content, entry.occurredAt, entry.createdAt, entry.updatedAt, entry.deletedAt, entry.mood ?? null, entry.weather ?? null, entry.favoritedAt ?? null, entry.locationName ?? null, entry.latitude ?? null, entry.longitude ?? null,
        );
        result.createdEntries += 1;
      } else if (entry.updatedAt > existing.updated_at) {
        await txn.runAsync(
          'UPDATE entries SET content = ?, occurred_at = ?, updated_at = ?, deleted_at = ?, mood = ?, weather = ?, favorited_at = ?, location_name = ?, latitude = ?, longitude = ? WHERE id = ?',
          entry.content, entry.occurredAt, entry.updatedAt, entry.deletedAt, entry.mood ?? null, entry.weather ?? null, entry.favoritedAt ?? null, entry.locationName ?? null, entry.latitude ?? null, entry.longitude ?? null, entry.id,
        );
        result.updatedEntries += 1;
      } else if (entry.updatedAt < existing.updated_at) newerEntries.add(entry.id);
    }
    if (backup.sleepHistoryCorrection) {
      const preservedCorrectedIds = new Set<string>();
      const correctedAt = new Date().toISOString();
      for (const replacement of backup.sleepHistoryCorrection.replacements) {
        const old = await txn.getFirstAsync<{ created_at: string; updated_at: string }>(
          'SELECT created_at, updated_at FROM sleep_records WHERE id = ?', replacement.legacyId,
        );
        // A changed timestamp means this imported row was edited in the app.
        if (old && old.updated_at !== old.created_at) {
          preservedCorrectedIds.add(replacement.correctedId);
          continue;
        }
        if (old) await txn.runAsync('DELETE FROM sleep_records WHERE id = ?', replacement.legacyId);
        await txn.runAsync(
          `INSERT INTO sleep_record_deletions (id, deleted_at) VALUES (?, ?)
           ON CONFLICT(id) DO UPDATE SET deleted_at = MAX(deleted_at, excluded.deleted_at)`,
          replacement.legacyId, correctedAt,
        );
      }
      for (const record of backup.sleepRecords ?? []) {
        if (preservedCorrectedIds.has(record.id)) continue;
        const existing = await txn.getFirstAsync<{ id: string }>('SELECT id FROM sleep_records WHERE id = ?', record.id);
        if (existing) continue;
        // Keep records created or edited by the user for the same night.
        const sameNight = await txn.getFirstAsync<{ id: string }>('SELECT id FROM sleep_records WHERE night_date = ?', record.nightDate);
        if (sameNight) continue;
        await txn.runAsync('INSERT INTO sleep_records (id, night_date, occurred_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', record.id, record.nightDate, record.occurredAt, record.createdAt, record.updatedAt);
        if (result.createdSleepRecords !== undefined) result.createdSleepRecords += 1;
      }
    } else {
    for (const record of backup.sleepRecords ?? []) {
      const existing = await txn.getFirstAsync<{ updated_at: string }>('SELECT updated_at FROM sleep_records WHERE id = ?', record.id);
      if (existing && record.updatedAt <= existing.updated_at) continue;
      const deletion = await txn.getFirstAsync<{ deleted_at: string }>('SELECT deleted_at FROM sleep_record_deletions WHERE id = ?', record.id);
      if (deletion && record.updatedAt <= deletion.deleted_at) continue;
      const sameNight = await txn.getFirstAsync<{ id: string; updated_at: string }>('SELECT id, updated_at FROM sleep_records WHERE night_date = ?', record.nightDate);
      if (sameNight && sameNight.id !== record.id && sameNight.updated_at >= record.updatedAt) continue;
      if (sameNight && sameNight.id !== record.id) {
        await txn.runAsync('DELETE FROM sleep_records WHERE id = ?', sameNight.id);
        await txn.runAsync(
          `INSERT INTO sleep_record_deletions (id, deleted_at) VALUES (?, ?)
           ON CONFLICT(id) DO UPDATE SET deleted_at = MAX(deleted_at, excluded.deleted_at)`,
          sameNight.id, record.updatedAt,
        );
      }
      if (existing) {
        await txn.runAsync('UPDATE sleep_records SET night_date = ?, occurred_at = ?, updated_at = ? WHERE id = ?', record.nightDate, record.occurredAt, record.updatedAt, record.id);
        if (result.updatedSleepRecords !== undefined) result.updatedSleepRecords += 1;
      } else {
        await txn.runAsync('INSERT INTO sleep_records (id, night_date, occurred_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', record.id, record.nightDate, record.occurredAt, record.createdAt, record.updatedAt);
        if (result.createdSleepRecords !== undefined) result.createdSleepRecords += 1;
      }
      await txn.runAsync('DELETE FROM sleep_record_deletions WHERE id = ?', record.id);
    }
    for (const deletion of backup.sleepRecordDeletions ?? []) {
      const existing = await txn.getFirstAsync<{ updated_at: string }>('SELECT updated_at FROM sleep_records WHERE id = ?', deletion.id);
      if (existing && existing.updated_at > deletion.deletedAt) {
        await txn.runAsync('DELETE FROM sleep_record_deletions WHERE id = ?', deletion.id);
        continue;
      }
      if (existing) await txn.runAsync('DELETE FROM sleep_records WHERE id = ?', deletion.id);
      await txn.runAsync(
        `INSERT INTO sleep_record_deletions (id, deleted_at) VALUES (?, ?)
         ON CONFLICT(id) DO UPDATE SET deleted_at = MAX(deleted_at, excluded.deleted_at)`,
        deletion.id, deletion.deletedAt,
      );
    }
    }
    for (const item of backup.followUps) {
      const parent = await txn.getFirstAsync<{ id: string }>('SELECT id FROM entries WHERE id = ?', item.entryId);
      if (!parent) continue;
      const existing = await txn.getFirstAsync<{ updated_at: string }>('SELECT updated_at FROM follow_ups WHERE id = ?', item.id);
      if (!existing) {
        await txn.runAsync(
          'INSERT INTO follow_ups (id, entry_id, content, created_at, updated_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?)',
          item.id, item.entryId, item.content, item.createdAt, item.updatedAt, item.deletedAt,
        );
        result.createdFollowUps += 1;
      } else if (item.updatedAt > existing.updated_at) {
        await txn.runAsync(
          'UPDATE follow_ups SET content = ?, updated_at = ?, deleted_at = ? WHERE id = ?',
          item.content, item.updatedAt, item.deletedAt, item.id,
        );
        result.updatedFollowUps += 1;
      } else if (item.updatedAt < existing.updated_at) newerFollowUps.add(item.id);
    }
    for (const tag of backup.tags) {
      if (newerEntries.has(tag.entryId)) continue;
      const parent = await txn.getFirstAsync<{ id: string }>('SELECT id FROM entries WHERE id = ?', tag.entryId);
      if (!parent) continue;
      const inserted = await txn.runAsync(
        'INSERT OR IGNORE INTO entry_tags (entry_id, label, sort_order) VALUES (?, ?, ?)',
        tag.entryId, tag.label, tag.sortOrder,
      );
      result.tags += inserted.changes;
    }
    if (backup.version >= 6) for (const image of backup.images) {
      if (newerEntries.has(image.entryId)) { skippedMedia.add('entry:' + image.id); continue; }
      const parent = await txn.getFirstAsync<{ id: string }>('SELECT id FROM entries WHERE id = ?', image.entryId);
      if (!parent || !image.localUri) continue;
      await txn.runAsync(
        `INSERT INTO entry_images (id, entry_id, uri, width, height, sort_order, created_at, media_type, paired_video_uri, duration, thumbnail_uri) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET uri = excluded.uri, width = excluded.width, height = excluded.height, sort_order = excluded.sort_order, media_type = excluded.media_type, paired_video_uri = excluded.paired_video_uri, duration = excluded.duration, thumbnail_uri = excluded.thumbnail_uri`,
        image.id, image.entryId, image.localUri, image.width, image.height, image.sortOrder, image.createdAt, image.mediaType ?? 'image', image.pairedVideoLocalUri ?? null, image.duration ?? null, image.thumbnailLocalUri ?? null,
      );
    }
    if (backup.version >= 7) for (const image of backup.followUpImages ?? []) {
      if (newerFollowUps.has(image.followUpId)) { skippedMedia.add('followUp:' + image.id); continue; }
      const parent = await txn.getFirstAsync<{ id: string }>('SELECT id FROM follow_ups WHERE id = ?', image.followUpId);
      if (!parent || !image.localUri) continue;
      await txn.runAsync(
        `INSERT INTO follow_up_images (id, follow_up_id, uri, width, height, sort_order, created_at, media_type, paired_video_uri, duration, thumbnail_uri) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET uri = excluded.uri, width = excluded.width, height = excluded.height, sort_order = excluded.sort_order, media_type = excluded.media_type, paired_video_uri = excluded.paired_video_uri, duration = excluded.duration, thumbnail_uri = excluded.thumbnail_uri`,
        image.id, image.followUpId, image.localUri, image.width, image.height, image.sortOrder, image.createdAt, image.mediaType ?? 'image', image.pairedVideoLocalUri ?? null, image.duration ?? null, image.thumbnailLocalUri ?? null,
      );
    }
    for (const version of backup.versions ?? []) {
      const parent = await txn.getFirstAsync<{ id: string }>('SELECT id FROM entries WHERE id = ?', version.entryId);
      if (!parent) continue;
      await txn.runAsync(
        `INSERT OR IGNORE INTO entry_versions (id, entry_id, content, occurred_at, mood, weather, location_name, latitude, longitude, tags_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        version.id, version.entryId, version.content, version.occurredAt, version.mood, version.weather,
        version.locationName, version.latitude, version.longitude, JSON.stringify(version.tags), version.createdAt,
      );
    }
    for (const entryId of backup.suppressedMemoryEntryIds ?? []) {
      const parent = await txn.getFirstAsync<{ id: string }>('SELECT id FROM entries WHERE id = ?', entryId);
      if (parent) await txn.runAsync(
        'INSERT OR IGNORE INTO memory_suppressed_entries (entry_id, suppressed_at) VALUES (?, ?)', entryId, new Date().toISOString(),
      );
    }
    for (const capsule of backup.timeCapsules ?? []) {
      const existing = await txn.getFirstAsync<{ updated_at: string }>('SELECT updated_at FROM time_capsules WHERE id = ?', capsule.id);
      if (existing && capsule.updatedAt < existing.updated_at) newerCapsules.add(capsule.id);
      if (!existing) await txn.runAsync('INSERT INTO time_capsules (id, title, content, open_at, opened_at, created_at, updated_at, deleted_at, notification_enabled) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', capsule.id, capsule.title, capsule.content, capsule.openAt, capsule.openedAt, capsule.createdAt, capsule.updatedAt, capsule.deletedAt, capsule.notificationEnabled ? 1 : 0);
      else if (capsule.updatedAt > existing.updated_at) await txn.runAsync('UPDATE time_capsules SET title = ?, content = ?, open_at = ?, opened_at = ?, updated_at = ?, deleted_at = ?, notification_enabled = ? WHERE id = ?', capsule.title, capsule.content, capsule.openAt, capsule.openedAt, capsule.updatedAt, capsule.deletedAt, capsule.notificationEnabled ? 1 : 0, capsule.id);
    }
    for (const reply of backup.timeCapsuleReplies ?? []) {
      const parent = await txn.getFirstAsync<{ id: string }>('SELECT id FROM time_capsules WHERE id = ?', reply.capsuleId);
      if (parent) await txn.runAsync('INSERT INTO time_capsule_replies (id, capsule_id, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at WHERE excluded.updated_at > time_capsule_replies.updated_at', reply.id, reply.capsuleId, reply.content, reply.createdAt, reply.updatedAt);
    }
    for (const image of backup.timeCapsuleImages ?? []) {
      if (newerCapsules.has(image.capsuleId)) { skippedMedia.add('timeCapsule:' + image.id); continue; }
      const parent = await txn.getFirstAsync<{ id: string }>('SELECT id FROM time_capsules WHERE id = ?', image.capsuleId);
      if (!parent || !image.localUri) continue;
      await txn.runAsync(`INSERT INTO time_capsule_images (id, capsule_id, uri, width, height, sort_order, created_at, media_type, paired_video_uri, duration, thumbnail_uri) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET uri = excluded.uri, width = excluded.width, height = excluded.height, sort_order = excluded.sort_order, media_type = excluded.media_type, paired_video_uri = excluded.paired_video_uri, duration = excluded.duration, thumbnail_uri = excluded.thumbnail_uri`, image.id, image.capsuleId, image.localUri, image.width, image.height, image.sortOrder, image.createdAt, image.mediaType ?? 'image', image.pairedVideoLocalUri ?? null, image.duration ?? null, image.thumbnailLocalUri ?? null);
    }
    const restoredTimePixelCategoryIds = new Map<string, string>();
    for (const category of backup.timePixelCategories ?? []) {
      const existing = await txn.getFirstAsync<{ updated_at: string; kind: string; name: string }>('SELECT updated_at, kind, name FROM time_pixel_categories WHERE id = ?', category.id);
      if (existing) {
        if (existing.kind !== category.kind) throw new Error('invalid-time-pixel-category-kind');
        restoredTimePixelCategoryIds.set(category.id, category.id);
        if (category.updatedAt > existing.updated_at) {
          const nameConflict = await txn.getFirstAsync<{ id: string }>(
            'SELECT id FROM time_pixel_categories WHERE kind = ? AND lower(name) = lower(?) AND id != ?', category.kind, category.name, category.id,
          );
          // A conflicting rename keeps the local name so the next export remains valid.
          await txn.runAsync(
            'UPDATE time_pixel_categories SET name = ?, color_token = ?, updated_at = ? WHERE id = ?',
            nameConflict ? existing.name : category.name, category.colorToken, category.updatedAt, category.id,
          );
        }
        continue;
      }
      const sameName = await txn.getFirstAsync<{ id: string; updated_at: string }>(
        'SELECT id, updated_at FROM time_pixel_categories WHERE kind = ? AND lower(name) = lower(?)', category.kind, category.name,
      );
      if (sameName) {
        restoredTimePixelCategoryIds.set(category.id, sameName.id);
        if (category.updatedAt > sameName.updated_at) await txn.runAsync(
          'UPDATE time_pixel_categories SET name = ?, color_token = ?, updated_at = ? WHERE id = ?',
          category.name, category.colorToken, category.updatedAt, sameName.id,
        );
      } else {
        restoredTimePixelCategoryIds.set(category.id, category.id);
        await txn.runAsync(
          'INSERT INTO time_pixel_categories (id, kind, name, color_token, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
          category.id, category.kind, category.name, category.colorToken, category.createdAt, category.updatedAt,
        );
      }
    }
    const restoredTimePixelRanges: TimePixelRange[] = [];
    for (const range of backup.timePixelRanges ?? []) {
      const categoryId = restoredTimePixelCategoryIds.get(range.categoryId) ?? range.categoryId;
      const parent = await txn.getFirstAsync<{ kind: 'location' | 'stage' }>('SELECT kind FROM time_pixel_categories WHERE id = ?', categoryId);
      if (!parent || parent.kind !== range.kind) continue;
      restoredTimePixelRanges.push({ ...range, categoryId });
    }
    if (backup.timePixelRanges !== undefined) await mergeRestoredTimePixelRanges(txn, restoredTimePixelRanges);
    if (backup.timePixelSettings) {
      const restoredSettings = normalizeTimePixelSettings(backup.timePixelSettings, localDateKey(new Date()));
      const existing = await txn.getFirstAsync<{ updated_at: string }>('SELECT updated_at FROM time_pixel_settings WHERE id = 1');
      if (!existing || backup.timePixelSettings.updatedAt > existing.updated_at) await txn.runAsync(
        `INSERT INTO time_pixel_settings (id, origin_date, range_mode, selected_year, unit, color_mode, updated_at, end_year, unit_customized)
         VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET origin_date = excluded.origin_date, range_mode = excluded.range_mode, selected_year = excluded.selected_year, unit = excluded.unit, color_mode = excluded.color_mode, updated_at = excluded.updated_at, end_year = excluded.end_year, unit_customized = excluded.unit_customized`,
        `${restoredSettings.originDate.slice(0, 4)}-01-01`, restoredSettings.rangeMode, restoredSettings.selectedYear, restoredSettings.unit, restoredSettings.colorMode, restoredSettings.updatedAt, restoredSettings.endYear ?? null, Number(restoredSettings.unitCustomized ?? true),
      );
    }
    for (const metadata of backup.mediaMetadata ?? []) {
      if (skippedMedia.has(metadata.source + ':' + metadata.id)) continue;
      const table = metadata.source === 'entry' ? 'entry_images' : metadata.source === 'followUp' ? 'follow_up_images' : 'time_capsule_images';
      const row = await txn.getFirstAsync<{ uri: string }>(`SELECT uri FROM ${table} WHERE id = ?`, metadata.id);
      if (row?.uri) await txn.runAsync(
        `INSERT INTO media_metadata (uri, captured_at, mime_type, original_filename) VALUES (?, ?, ?, ?)
         ON CONFLICT(uri) DO UPDATE SET captured_at = excluded.captured_at, mime_type = excluded.mime_type, original_filename = excluded.original_filename`,
        row.uri, metadata.capturedAt, metadata.mimeType, metadata.originalFilename,
      );
    }
    if (backup.metadataCatalog) {
      const current = await getMetadataCatalog(txn);
      const restored: MetadataCatalog = {
        tags: [...new Set([...backup.metadataCatalog.tags, ...current.tags])],
        locations: [...new Set([...backup.metadataCatalog.locations, ...current.locations])],
        pinnedTags: [...new Set([...backup.metadataCatalog.pinnedTags, ...current.pinnedTags])].slice(0, 4),
        pinnedLocations: [...new Set([...backup.metadataCatalog.pinnedLocations, ...current.pinnedLocations])].slice(0, 4),
        locationDetails: { ...backup.metadataCatalog.locationDetails, ...current.locationDetails },
      };
      await saveMetadataCatalog(txn, restored);
    }
    if (backup.journalTemplates) {
      const currentTemplates = await getJournalTemplateSettings(txn);
      await saveJournalTemplateSettings(txn, mergeJournalTemplateSettings(currentTemplates, backup.journalTemplates));
    }
    const foreignKeyProblems = await txn.getAllAsync('PRAGMA foreign_key_check');
    const integrity = await txn.getAllAsync<{ quick_check: string }>('PRAGMA quick_check');
    if (foreignKeyProblems.length || integrity.some((row) => row.quick_check !== 'ok')) throw new Error('restore-integrity-check-failed');
  });
  publishJournalDataChange('entries', 'metadata', 'media', 'drafts');
  return result;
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
) {
  const id = createId(); const now = new Date().toISOString();
  await db.withTransactionAsync(async () => {
    const txn = db;
    await txn.runAsync(
      'INSERT INTO follow_ups (id, entry_id, content, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      id, entryId, content.trim(), now, now,
    );
    for (const [index, image] of images.entries()) await txn.runAsync(
      'INSERT INTO follow_up_images (id, follow_up_id, uri, width, height, sort_order, created_at, media_type, paired_video_uri, duration, thumbnail_uri) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      createId(), id, image.uri, image.width, image.height, index, now, image.mediaType ?? 'image', image.pairedVideoUri ?? null, image.duration ?? null, image.thumbnailUri ?? null,
    );
    await setPendingText(txn, 'follow-up', entryId, null);
  });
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
  images: (EntryAssetInput & { id?: string })[],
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
    await txn.runAsync(
      'UPDATE follow_ups SET content = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
      content.trim(), now, id,
    );
    await txn.runAsync('DELETE FROM follow_up_images WHERE follow_up_id = ?', id);
    for (const [index, image] of images.entries()) await txn.runAsync(
      'INSERT INTO follow_up_images (id, follow_up_id, uri, width, height, sort_order, created_at, media_type, paired_video_uri, duration, thumbnail_uri) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      image.id ?? createId(), id, image.uri, image.width, image.height, index, image.id ? existingById.get(image.id)?.created_at ?? now : now, image.mediaType ?? 'image', image.pairedVideoUri ?? null, image.duration ?? null, image.thumbnailUri ?? null,
    );
  });
  await cleanupOrphanMediaMetadata(db).catch(() => undefined);
  publishJournalDataChange('entries', 'media');
  return removedUris;
}

export async function deleteFollowUp(db: SQLiteDatabase, id: string) {
  const images = await db.getAllAsync<{ uri: string }>(
    `SELECT uri FROM follow_up_images WHERE follow_up_id = ?
     UNION ALL SELECT paired_video_uri AS uri FROM follow_up_images WHERE follow_up_id = ? AND paired_video_uri IS NOT NULL
     UNION ALL SELECT thumbnail_uri AS uri FROM follow_up_images WHERE follow_up_id = ? AND thumbnail_uri IS NOT NULL`,
    id, id, id,
  );
  const now = new Date().toISOString();
  await db.runAsync('UPDATE follow_ups SET deleted_at = ?, updated_at = ? WHERE id = ?', now, now, id);
  await deleteMediaMetadataForUris(db, images.map((image) => image.uri)).catch(() => undefined);
  publishJournalDataChange('entries', 'media');
  return images.map((image) => image.uri);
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

type DraftRow = { id: string; content: string; occurred_at: string; mood: string | null; weather: string | null; tags_json: string; images_json: string; location_name: string | null; latitude: number | null; longitude: number | null; created_at: string; updated_at: string };

function parseJsonArray<T>(value: string): T[] {
  try { const parsed = JSON.parse(value); return Array.isArray(parsed) ? parsed as T[] : []; }
  catch { return []; }
}

function mapDraft(row: DraftRow): Draft {
  return { id: row.id, content: row.content, occurredAt: row.occurred_at, mood: row.mood, weather: row.weather,
    tags: parseJsonArray<string>(row.tags_json), images: parseJsonArray<DraftImage>(row.images_json),
    locationName: row.location_name, latitude: row.latitude, longitude: row.longitude, createdAt: row.created_at, updatedAt: row.updated_at };
}

async function migrateLegacyDraft(db: SQLiteDatabase) {
  const row = await db.getFirstAsync<{ value: string }>("SELECT value FROM kv_store WHERE key = 'entry-draft'");
  if (!row) return;
  let legacy: { content?: string; occurredAt?: string; updatedAt?: string; tags?: string[]; mood?: string | null };
  try { legacy = JSON.parse(row.value); }
  catch { return; }
  if (typeof legacy?.content !== 'string' || !legacy.content.trim()) return;
  const now = legacy.updatedAt ?? new Date().toISOString();
  await db.withTransactionAsync(async () => {
    const txn = db;
    const removed = await txn.runAsync("DELETE FROM kv_store WHERE key = 'entry-draft' AND value = ?", row.value);
    if (!removed.changes) return;
    await txn.runAsync(
      'INSERT INTO drafts (id, content, occurred_at, mood, weather, tags_json, images_json, location_name, latitude, longitude, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      createId(), legacy.content!, legacy.occurredAt ?? now, legacy.mood ?? null, null, JSON.stringify(legacy.tags ?? []), '[]', null, null, null, now, now,
    );
  });
}

export function createDraftId() { return createId(); }

export async function listDrafts(db: SQLiteDatabase): Promise<Draft[]> {
  await migrateLegacyDraft(db);
  const rows = await db.getAllAsync<DraftRow>('SELECT id, content, occurred_at, mood, weather, tags_json, images_json, location_name, latitude, longitude, created_at, updated_at FROM drafts ORDER BY updated_at DESC');
  return rows.map(mapDraft);
}

export async function getDraftCount(db: SQLiteDatabase) {
  await migrateLegacyDraft(db);
  const row = await db.getFirstAsync<{ count: number }>('SELECT COUNT(*) AS count FROM drafts');
  return row?.count ?? 0;
}

export async function getDraft(db: SQLiteDatabase, id: string): Promise<Draft | null> {
  await migrateLegacyDraft(db);
  const row = await db.getFirstAsync<DraftRow>('SELECT id, content, occurred_at, mood, weather, tags_json, images_json, location_name, latitude, longitude, created_at, updated_at FROM drafts WHERE id = ?', id);
  return row ? mapDraft(row) : null;
}

export async function saveDraft(db: SQLiteDatabase, draft: Omit<Draft, 'createdAt'>) {
  await db.runAsync(
    `INSERT INTO drafts (id, content, occurred_at, mood, weather, tags_json, images_json, location_name, latitude, longitude, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET content = excluded.content, occurred_at = excluded.occurred_at,
       mood = excluded.mood, weather = excluded.weather, tags_json = excluded.tags_json, images_json = excluded.images_json,
       location_name = excluded.location_name, latitude = excluded.latitude, longitude = excluded.longitude, updated_at = excluded.updated_at`,
    draft.id, draft.content, draft.occurredAt, draft.mood, draft.weather, JSON.stringify(draft.tags), JSON.stringify(draft.images), draft.locationName?.trim() || null, draft.latitude, draft.longitude, draft.updatedAt, draft.updatedAt,
  );
  publishJournalDataChange('drafts');
}

export async function deleteDraft(db: SQLiteDatabase, id: string, keepImages = false) {
  const draft = await getDraft(db, id);
  await db.runAsync('DELETE FROM drafts WHERE id = ?', id);
  if (!keepImages) await cleanupOrphanMediaMetadata(db).catch(() => undefined);
  publishJournalDataChange('drafts');
  return keepImages ? [] : draft?.images.flatMap((image) => [image.uri, image.pairedVideoUri, image.thumbnailUri].filter((uri): uri is string => Boolean(uri))) ?? [];
}

export async function listReferencedMediaUris(db: SQLiteDatabase): Promise<string[]> {
  const referenced = new Set<string>();
  const rows = await db.getAllAsync<{ uri: string | null }>(
    `SELECT uri FROM entry_images
     UNION SELECT paired_video_uri AS uri FROM entry_images
     UNION SELECT thumbnail_uri AS uri FROM entry_images
     UNION SELECT uri FROM follow_up_images
     UNION SELECT paired_video_uri AS uri FROM follow_up_images
     UNION SELECT thumbnail_uri AS uri FROM follow_up_images
     UNION SELECT uri FROM time_capsule_images
     UNION SELECT paired_video_uri AS uri FROM time_capsule_images
     UNION SELECT thumbnail_uri AS uri FROM time_capsule_images`,
  );
  rows.forEach(({ uri }) => { if (uri) referenced.add(uri); });

  const drafts = await db.getAllAsync<{ images_json: string }>('SELECT images_json FROM drafts');
  drafts.forEach(({ images_json }) => {
    parseJsonArray<DraftImage>(images_json).forEach((image) => {
      [image.uri, image.pairedVideoUri, image.thumbnailUri].forEach((uri) => {
        if (uri) referenced.add(uri);
      });
    });
  });

  const preferences = await db.getFirstAsync<{ value: string }>("SELECT value FROM kv_store WHERE key = 'app-preferences'");
  if (preferences) {
    try {
      const avatarUri = (JSON.parse(preferences.value) as { avatarUri?: unknown }).avatarUri;
      if (typeof avatarUri === 'string') referenced.add(avatarUri);
    } catch {
      // Invalid preferences are ignored here and repaired by the preferences provider.
    }
  }
  return [...referenced];
}
