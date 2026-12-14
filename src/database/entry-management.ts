import type { SQLiteDatabase } from 'expo-sqlite';
import type { Entry } from '@/domain/journal';
import type { TagRow } from './entry-rows.ts';
import { appendCursor, type EntryPageCursor } from './entry-filters.ts';
import { publishJournalDataChange } from '../utils/journal-data-events.ts';

export type EntryManagementSummary = Pick<Entry, 'id' | 'content' | 'occurredAt' | 'locationName' | 'tags'>;
// The selection and the paged list must match even when the hit is past the preview.
function managementFilter(query: string) {
  const keyword = query.trim();
  const where = ['e.deleted_at IS NULL'];
  const params: (string | number)[] = [];
  if (keyword) {
    const pattern = '%' + keyword.replace(/[!%_]/g, '!$&') + '%';
    where.push(`(e.content LIKE ? ESCAPE '!' OR e.location_name LIKE ? ESCAPE '!' OR EXISTS
      (SELECT 1 FROM entry_tags t WHERE t.entry_id = e.id AND t.label LIKE ? ESCAPE '!'))`);
    params.push(pattern, pattern, pattern);
  }
  return { where, params };
}

export async function listManagementIds(db: SQLiteDatabase, query: string) {
  const { where, params } = managementFilter(query);
  const rows = await db.getAllAsync<{ id: string }>(`SELECT e.id FROM entries e WHERE ${where.join(' AND ')}`, params);
  return rows.map((row) => row.id);
}

export async function listEntryManagementSummaries(db: SQLiteDatabase): Promise<EntryManagementSummary[]> {
  const result: EntryManagementSummary[] = [];
  let cursor: EntryPageCursor | null = null;
  do {
    const page = await listManagementPage(db, '', cursor, 'full');
    result.push(...page.items);
    cursor = page.next;
  } while (cursor);
  return result;
}

export async function listManagementPage(
  db: SQLiteDatabase, query: string, cursor: EntryPageCursor | null = null, mode: 'preview' | 'full' = 'preview',
): Promise<{ items: EntryManagementSummary[]; next: EntryPageCursor | null }> {
  const { where, params } = managementFilter(query);
  if (cursor) appendCursor(where, params, cursor, 'older');
  const rows = await db.getAllAsync<{ id: string; content: string; occurred_at: string; created_at: string; location_name: string | null }>(
    `SELECT e.id, ${mode === 'full' ? 'e.content' : 'substr(e.content, 1, 320)'} AS content, e.occurred_at, e.created_at, e.location_name
     FROM entries e WHERE ${where.join(' AND ')}
     ORDER BY e.occurred_at DESC, e.created_at DESC, e.id DESC LIMIT 61`, params,
  );
  const items = rows.slice(0, 60);
  const last = rows.length > 60 ? items[59] : null;
  const tags = new Map<string, string[]>();
  if (items.length) {
    const tagRows = await db.getAllAsync<TagRow>(
      `SELECT entry_id, label FROM entry_tags WHERE entry_id IN (${items.map(() => '?').join(',')}) ORDER BY sort_order`,
      items.map((row) => row.id),
    );
    for (const row of tagRows) {
      const labels = tags.get(row.entry_id) ?? [];
      labels.push(row.label);
      tags.set(row.entry_id, labels);
    }
  }
  return {
    items: items.map((r) => ({ id: r.id, content: r.content, occurredAt: r.occurred_at, locationName: r.location_name, tags: tags.get(r.id) ?? [] })),
    next: last ? { occurredAt: last.occurred_at, createdAt: last.created_at, id: last.id } : null,
  };
}

// Keep every statement below SQLite's older 999-variable limit, but commit
// the entire selection together. Never publish a revision for a failed batch.
async function writeSelection(db: SQLiteDatabase, ids: string[], run: (chunk: string[], slots: string) => Promise<void>) {
  await db.withTransactionAsync(async () => {
    for (let i = 0; i < ids.length; i += 480) {
      const chunk = ids.slice(i, i + 480);
      await run(chunk, chunk.map(() => '?').join(','));
    }
  });
}

export async function batchSetEntryFavorite(db: SQLiteDatabase, ids: string[], favorite: boolean) {
  if (!ids.length) return;
  const now = new Date().toISOString();
  await writeSelection(db, ids, async (chunk, slots) => {
    await db.runAsync(
      `UPDATE entries SET favorited_at = ?, updated_at = ? WHERE deleted_at IS NULL AND id IN (${slots})`,
      [favorite ? now : null, now, ...chunk],
    );
  });
  publishJournalDataChange('entries');
}

export async function batchAddEntryTag(db: SQLiteDatabase, ids: string[], label: string) {
  const normalized = label.trim();
  if (!ids.length || !normalized) return;
  await writeSelection(db, ids, async (chunk, slots) => {
    await db.runAsync(
      `INSERT OR IGNORE INTO entry_tags (entry_id, label, sort_order)
       SELECT e.id, ?, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM entry_tags WHERE entry_id = e.id)
       FROM entries e WHERE e.deleted_at IS NULL AND e.id IN (${slots})`,
      [normalized, ...chunk],
    );
  });
  publishJournalDataChange('entries', 'metadata');
}

export async function batchRemoveEntryTag(db: SQLiteDatabase, ids: string[], label: string) {
  const normalized = label.trim();
  if (!ids.length || !normalized) return;
  await writeSelection(db, ids, async (chunk, slots) => {
    await db.runAsync(
      `DELETE FROM entry_tags WHERE label = ? AND entry_id IN (${slots})`,
      [normalized, ...chunk],
    );
  });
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
  const now = new Date().toISOString();
  await writeSelection(db, ids, async (chunk, slots) => {
    await db.runAsync(
      `UPDATE entries SET location_name = ?, latitude = ?, longitude = ?, updated_at = ?
       WHERE deleted_at IS NULL AND id IN (${slots})`,
      [normalized, latitude, longitude, now, ...chunk],
    );
  });
  publishJournalDataChange('entries', 'metadata');
}

export async function batchDeleteEntries(db: SQLiteDatabase, ids: string[]) {
  if (!ids.length) return;
  const now = new Date().toISOString();
  await writeSelection(db, ids, async (chunk, placeholders) => {
    await db.runAsync(`UPDATE entries SET deleted_at = ?, updated_at = ? WHERE id IN (${placeholders}) AND deleted_at IS NULL`, [now, now, ...chunk]);
    await db.runAsync(`UPDATE follow_ups SET deleted_at = ?, updated_at = ? WHERE entry_id IN (${placeholders}) AND deleted_at IS NULL`, [now, now, ...chunk]);
  });
  publishJournalDataChange('entries', 'metadata', 'media');
}
