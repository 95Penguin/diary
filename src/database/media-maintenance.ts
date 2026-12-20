import { includeReplyMedia } from './follow-up-draft.ts';
import type { SQLiteDatabase } from 'expo-sqlite';

import { parseJsonArray } from './row-helpers.ts';
import type { DraftImage } from '@/domain/journal';
import { includePendingMedia } from './edit-recovery.ts';
import { readCapsuleDraft } from './time-capsule-draft.ts';
import { publishJournalDataChange } from '../utils/journal-data-events.ts';

// A reply moved to trash with its entry shares its deletion time. Older builds
// kept stale image rows for replies removed individually, even after unlinking.
export const journalMediaQuery = `
  SELECT uri, media_type, thumbnail_uri, paired_video_uri FROM entry_images
  UNION ALL
  SELECT i.uri, i.media_type, i.thumbnail_uri, i.paired_video_uri
  FROM follow_up_images i JOIN follow_ups f ON f.id = i.follow_up_id JOIN entries e ON e.id = f.entry_id
  WHERE f.deleted_at IS NULL OR f.deleted_at = e.deleted_at
  UNION ALL SELECT uri, media_type, thumbnail_uri, paired_video_uri FROM time_capsule_images`;

type MediaPaths = { uri: string; paired_video_uri: string | null; thumbnail_uri: string | null };

async function referencedMedia(db: SQLiteDatabase, candidates?: string[]) {
  const referenced = new Set<string>();
  await includePendingMedia(db, referenced);
  await includeReplyMedia(db, referenced);
  const capsule = await readCapsuleDraft(db);
  for (const image of capsule?.images ?? []) {
    for (const uri of [image.uri, image.pairedVideoUri, image.thumbnailUri]) if (uri) referenced.add(uri);
  }
  // Limit ordinary edits to the candidate paths. Bulk trash cleanup can exceed
  // SQLite's bind limit, so it uses the same full read as startup maintenance.
  const paths = candidates && candidates.length <= 100 ? candidates : [];
  const slots = paths.map(() => '?').join(',');
  const rows = await db.getAllAsync<MediaPaths>(
    `SELECT uri, paired_video_uri, thumbnail_uri FROM (${journalMediaQuery})
     ${paths.length ? `WHERE uri IN (${slots}) OR paired_video_uri IN (${slots}) OR thumbnail_uri IN (${slots})` : ''}`,
    [...paths, ...paths, ...paths],
  );
  for (const row of rows) {
    for (const uri of [row.uri, row.paired_video_uri, row.thumbnail_uri]) if (uri) referenced.add(uri);
  }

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
  return referenced;
}

export async function listReferencedMediaUris(db: SQLiteDatabase): Promise<string[]> {
  return [...await referencedMedia(db)];
}

// A file from the deletion candidate list might have been restored or shared
// with another record. Never unlink it if we cannot confirm it is unreferenced.
export async function removableMedia(db: SQLiteDatabase, candidates: { uri: string }[]) {
  if (!candidates.length) return [];
  try {
    const uris = [...new Set(candidates.map(row => row.uri))];
    const retained = await referencedMedia(db, uris);
    return uris.filter(uri => !retained.has(uri));
  } catch { return []; }
}

export async function cleanupOrphanMediaMetadata(db: SQLiteDatabase) {
  const referenced = await referencedMedia(db);
  const metadata = await db.getAllAsync<{ uri: string }>('SELECT uri FROM media_metadata');
  const orphaned = metadata.filter(({ uri }) => !referenced.has(uri)).map(({ uri }) => uri);
  if (!orphaned.length) return 0;
  await db.withTransactionAsync(async () => {
    const txn = db;
    for (const uri of orphaned) await txn.runAsync('DELETE FROM media_metadata WHERE uri = ?', uri);
  });
  return orphaned.length;
}

export async function deleteMediaMetadataForUris(db: SQLiteDatabase, uris: string[]) {
  const unique = [...new Set(uris)];
  if (!unique.length) return;
  await db.withTransactionAsync(async () => {
    const txn = db;
    for (const uri of unique) await txn.runAsync('DELETE FROM media_metadata WHERE uri = ?', uri);
  });
}

export async function releaseUnusedMedia(db: SQLiteDatabase, uris: string[]) {
  const unused = await removableMedia(db, uris.map(uri => ({ uri })));
  await deleteMediaMetadataForUris(db, unused).catch(() => undefined);
  return unused;
}

export async function removeMissingLibraryMediaReference(
  db: SQLiteDatabase, source: 'entry' | 'followUp', id: string, expectedUri?: string,
) {
  const removed: string[] = [];
  await db.withTransactionAsync(async () => {
    const table = source === 'entry' ? 'entry_images' : 'follow_up_images';
    const row = await db.getFirstAsync<MediaPaths & { parent: string }>(
      `SELECT uri, paired_video_uri, thumbnail_uri, ${source === 'entry' ? 'entry_id' : 'follow_up_id'} AS parent
       FROM ${table} WHERE id = ?`, id,
    );
    if (!row) return;
    if (expectedUri !== undefined && expectedUri !== row.uri) throw new Error('media-reference-changed');
    if (source === 'followUp') {
      const reply = await db.getFirstAsync<{ content: string; other: number }>(
        `SELECT f.content, EXISTS (SELECT 1 FROM follow_up_images WHERE follow_up_id = f.id AND id <> ?) AS other
         FROM follow_ups f JOIN entries e ON e.id = f.entry_id
         WHERE f.id = ? AND f.deleted_at IS NULL AND e.deleted_at IS NULL`, id, row.parent,
      );
      if (!reply) throw new Error('follow-up-no-longer-available');
      if (!reply.content.trim() && !reply.other) throw new Error('follow-up-content-required');
      await db.runAsync('UPDATE follow_ups SET updated_at = ? WHERE id = ?', new Date().toISOString(), row.parent);
    } else {
      const updated = await db.runAsync(
        'UPDATE entries SET updated_at = ? WHERE id = ? AND deleted_at IS NULL', new Date().toISOString(), row.parent,
      );
      if (!updated.changes) throw new Error('entry-no-longer-available');
    }
    await db.runAsync(`DELETE FROM ${table} WHERE id = ?`, id);
    for (const uri of [row.uri, row.paired_video_uri, row.thumbnail_uri]) if (uri) removed.push(uri);
  });
  if (!removed.length) return [];
  publishJournalDataChange('entries', 'media');
  return releaseUnusedMedia(db, removed);
}

export async function updateLibraryMediaThumbnail(db: SQLiteDatabase, source: 'entry' | 'followUp', id: string, thumbnailUri: string | null) {
  const table = source === 'entry' ? 'entry_images' : 'follow_up_images';
  const result = await db.runAsync(`UPDATE ${table} SET thumbnail_uri = ? WHERE id = ?`, thumbnailUri, id);
  if (result.changes) publishJournalDataChange('media');
  return result.changes > 0;
}
