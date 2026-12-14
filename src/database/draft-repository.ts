import type { SQLiteDatabase } from 'expo-sqlite';
import type { Draft, DraftImage } from '@/domain/journal';
import { cleanupOrphanMediaMetadata } from './media-maintenance.ts';
import { createId, parseJsonArray } from './row-helpers.ts';
import { publishJournalDataChange } from '../utils/journal-data-events.ts';

type DraftRow = { id: string; content: string; occurred_at: string; mood: string | null; weather: string | null; tags_json: string; images_json: string; location_name: string | null; latitude: number | null; longitude: number | null; created_at: string; updated_at: string };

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


export type DraftCursor = { updatedAt: string; id: string };

export async function listDraftPage(db: SQLiteDatabase, cursor: DraftCursor | null = null) {
  if (!cursor) await migrateLegacyDraft(db);
  const rows = await db.getAllAsync<Pick<DraftRow, 'id' | 'content' | 'updated_at' | 'images_json' | 'location_name' | 'mood' | 'weather'>>(
    `SELECT id, substr(content, 1, 320) AS content, updated_at, images_json, location_name, mood, weather
     FROM drafts ${cursor ? 'WHERE (updated_at, id) < (?, ?)' : ''}
     ORDER BY updated_at DESC, id DESC LIMIT 41`, cursor ? [cursor.updatedAt, cursor.id] : [],
  );
  const last = rows.length > 40 ? rows[39] : null;
  return {
    items: rows.slice(0, 40).map((row) => {
      const images = parseJsonArray<DraftImage>(row.images_json);
      return { id: row.id, content: row.content, updatedAt: row.updated_at, locationName: row.location_name,
        mood: row.mood, weather: row.weather, images: images.slice(0, 1), mediaCount: images.length };
    }),
    next: last ? { updatedAt: last.updated_at, id: last.id } : null,
  };
}
