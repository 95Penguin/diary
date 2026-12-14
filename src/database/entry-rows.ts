import type { SQLiteDatabase } from 'expo-sqlite';

import type { Entry, EntryImage, FollowUp, FollowUpImage, JournalMediaType } from '@/domain/journal';

export type EntryRow = { id: string; content: string; occurred_at: string; created_at: string; updated_at: string; mood: string | null; weather: string | null; favorited_at: string | null; location_name: string | null; latitude: number | null; longitude: number | null };
type FollowUpRow = { id: string; entry_id: string; content: string; created_at: string; updated_at: string };
type ImageRow = { id: string; entry_id: string; uri: string; width: number; height: number; sort_order: number; media_type: JournalMediaType; paired_video_uri: string | null; duration: number | null; thumbnail_uri: string | null };
export type TagRow = { entry_id: string; label: string };

function mapFollowUp(row: FollowUpRow, images: FollowUpImage[] = []): FollowUp {
  return { id: row.id, entryId: row.entry_id, content: row.content, createdAt: row.created_at, updatedAt: row.updated_at, images };
}

// Limit bind parameters when reading large days, exports and legacy archives.
async function inBatches(db: SQLiteDatabase, rows: EntryRow[], load: (db: SQLiteDatabase, batch: EntryRow[]) => Promise<Entry[]>) {
  const batchSize = 500;
  if (!rows.length) return [];
  if (rows.length <= batchSize) return load(db, rows);
  const result: Entry[] = [];
  for (let i = 0; i < rows.length; i += batchSize) {
    result.push(...await load(db, rows.slice(i, i + batchSize)));
  }
  return result;
}

export function attachFollowUps(db: SQLiteDatabase, rows: EntryRow[]) {
  return inBatches(db, rows, attachFollowUpsBatch);
}

async function attachFollowUpsBatch(db: SQLiteDatabase, rows: EntryRow[]): Promise<Entry[]> {
  const placeholders = rows.map(() => '?').join(', ');
  const followUpRows = await db.getAllAsync<FollowUpRow>(
    `SELECT id, entry_id, content, created_at, updated_at FROM follow_ups
     WHERE deleted_at IS NULL AND entry_id IN (${placeholders}) ORDER BY created_at ASC`,
    rows.map((row) => row.id),
  );
  const followUpImageRows = followUpRows.length ? await db.getAllAsync<{ id: string; follow_up_id: string; uri: string; width: number; height: number; sort_order: number; media_type: JournalMediaType; paired_video_uri: string | null; duration: number | null; thumbnail_uri: string | null }>(
    `SELECT i.id, i.follow_up_id, i.uri, i.width, i.height, i.sort_order, i.media_type, i.paired_video_uri, i.duration, i.thumbnail_uri
     FROM follow_ups f JOIN follow_up_images i ON i.follow_up_id = f.id
     WHERE f.deleted_at IS NULL AND f.entry_id IN (${placeholders}) ORDER BY i.sort_order ASC`,
    rows.map((row) => row.id),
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
export function attachTimelineSummaries(db: SQLiteDatabase, rows: EntryRow[]) {
  return inBatches(db, rows, attachTimelineSummariesBatch);
}

async function attachTimelineSummariesBatch(db: SQLiteDatabase, rows: EntryRow[]): Promise<Entry[]> {
  const ids = rows.map((row) => row.id);
  const placeholders = ids.map(() => '?').join(', ');
  // One indexed lookup per parent instead of sorting every attachment or
  // running the latest-reply subquery once per reply.
  const followUpRows = await db.getAllAsync<FollowUpRow & { follow_up_count: number }>(
    `SELECT f.id, f.entry_id, SUBSTR(f.content, 1, 500) AS content, f.created_at, f.updated_at,
      (SELECT COUNT(*) FROM follow_ups counted
       WHERE counted.entry_id = e.id AND counted.deleted_at IS NULL) AS follow_up_count
     FROM entries e JOIN follow_ups f ON f.rowid = (
       SELECT latest.rowid FROM follow_ups latest
       WHERE latest.entry_id = e.id AND latest.deleted_at IS NULL
       ORDER BY latest.created_at DESC, latest.id DESC LIMIT 1)
     WHERE e.id IN (${placeholders})`, ids,
  );
  const imageRows = await db.getAllAsync<ImageRow>(
    `SELECT i.id, i.entry_id, i.uri, i.width, i.height, i.sort_order, i.media_type, i.paired_video_uri, i.duration, i.thumbnail_uri
     FROM entries e JOIN entry_images i ON i.rowid = (
       SELECT first.rowid FROM entry_images first WHERE first.entry_id = e.id
       ORDER BY first.sort_order, first.id LIMIT 1)
     WHERE e.id IN (${placeholders})`, ids,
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

export type EntryVersionRow = { id: string; entry_id: string; content: string; occurred_at: string; mood: string | null; weather: string | null; location_name: string | null; latitude: number | null; longitude: number | null; tags_json: string; created_at: string };
