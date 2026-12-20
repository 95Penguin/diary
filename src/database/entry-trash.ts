import { includeReplyMedia } from './follow-up-draft.ts';
import type { SQLiteDatabase } from 'expo-sqlite';
import type { DeletedEntry } from '@/domain/journal';
import { cleanupOrphanMediaMetadata, removableMedia } from './media-maintenance.ts';
import { publishJournalDataChange } from '../utils/journal-data-events.ts';
import { attachFollowUps, type EntryRow } from './entry-rows.ts';

type DeletedEntryRow = EntryRow & { deleted_at: string };
export type DeletedEntrySummary = Pick<DeletedEntry, 'id' | 'content' | 'occurredAt' | 'deletedAt'>;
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

// Keep the full summary API for callers outside the paginated screen.
export async function listDeletedEntrySummaries(db: SQLiteDatabase): Promise<DeletedEntrySummary[]> {
  return db.getAllAsync<DeletedEntrySummary>(
    `SELECT id, content, occurred_at AS occurredAt, deleted_at AS deletedAt
     FROM entries WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC, id DESC`,
  );
}

export type TrashCursor = { kind: number; deletedAt: string; id: string };
export type TrashItem = DeletedEntrySummary & { kind: number };

// Keep capsules first and use an id tie-breaker when thousands are deleted together.
export async function listTrashPage(db: SQLiteDatabase, cursor: TrashCursor | null = null) {
  const rows = await db.getAllAsync<TrashItem>(
    `SELECT * FROM (
       SELECT 0 AS kind, id, substr(title, 1, 160) AS content, created_at AS occurredAt, deleted_at AS deletedAt
       FROM time_capsules WHERE deleted_at IS NOT NULL
       UNION ALL
       SELECT 1, id, substr(content, 1, 320), occurred_at, deleted_at FROM entries WHERE deleted_at IS NOT NULL
     ) ${cursor ? 'WHERE kind > ? OR (kind = ? AND (deletedAt, id) < (?, ?))' : ''}
     ORDER BY kind, deletedAt DESC, id DESC LIMIT 41`,
    cursor ? [cursor.kind, cursor.kind, cursor.deletedAt, cursor.id] : [],
  );
  const last = rows.length > 40 ? rows[39] : null;
  return { items: rows.slice(0, 40), next: last ? { kind: last.kind, deletedAt: last.deletedAt, id: last.id } : null };
}

export async function restoreEntry(db: SQLiteDatabase, id: string) {
  const row = await db.getFirstAsync<{ deleted_at: string }>('SELECT deleted_at FROM entries WHERE id = ? AND deleted_at IS NOT NULL', id);
  if (!row) return false;
  const now = new Date().toISOString();
  let restored = false;
  await db.withTransactionAsync(async () => {
    const result = await db.runAsync(
      'UPDATE entries SET deleted_at = NULL, updated_at = ? WHERE id = ? AND deleted_at = ?', now, id, row.deleted_at,
    );
    if (!result.changes) return;
    await db.runAsync('UPDATE follow_ups SET deleted_at = NULL, updated_at = ? WHERE entry_id = ? AND deleted_at = ?', now, id, row.deleted_at);
    restored = true;
  });
  if (restored) publishJournalDataChange('entries', 'metadata', 'media');
  return restored;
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
  const pending = new Set<string>();
  await includeReplyMedia(db, pending, id);
  for (const uri of pending) images.push({ uri });
  let removed = false;
  await db.withTransactionAsync(async () => {
    removed = (await db.runAsync('DELETE FROM entries WHERE id = ? AND deleted_at IS NOT NULL', id)).changes > 0;
    if (!removed) return;
    await db.runAsync('DELETE FROM kv_store WHERE key IN (?, ?, ?, ?)', 'reply-draft:' + id, 'edit:' + id, 'follow-up:' + id, 'edit-state:' + id);
    await db.runAsync("DELETE FROM kv_store WHERE key GLOB 'reply-recovery-*:*' AND substr(key, instr(key, ':') + 1) = ?", id);
  });
  if (!removed) return [];
  await cleanupOrphanMediaMetadata(db).catch(() => undefined);
  publishJournalDataChange('entries', 'metadata', 'media');
  return removableMedia(db, images);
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
    WHERE (key LIKE 'reply-draft:%' OR key GLOB 'reply-recovery-*:*' OR key LIKE 'edit-state:%' OR key LIKE 'edit:%' OR key LIKE 'follow-up:%')
    AND NOT EXISTS (SELECT 1 FROM entries WHERE id = substr(key, instr(key, ':') + 1))`);
  if (!deleted.changes) return [];
  await cleanupOrphanMediaMetadata(db).catch(() => undefined);
  publishJournalDataChange('entries', 'metadata', 'media');
  return removableMedia(db, images);
}
