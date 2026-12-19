import { includeReplyMedia } from './follow-up-draft.ts';
import type { SQLiteDatabase } from 'expo-sqlite';

import { parseJsonArray } from './row-helpers.ts';
import type { DraftImage } from '@/domain/journal';
import { includePendingMedia } from './edit-recovery.ts';
import { readCapsuleDraft } from './time-capsule-draft.ts';
import { publishJournalDataChange } from '../utils/journal-data-events.ts';

export async function listReferencedMediaUris(db: SQLiteDatabase): Promise<string[]> {
  const referenced = new Set<string>();
  await includePendingMedia(db, referenced);
  await includeReplyMedia(db, referenced);
  const capsule = await readCapsuleDraft(db);
  for (const image of capsule?.images ?? []) {
    for (const uri of [image.uri, image.pairedVideoUri, image.thumbnailUri]) if (uri) referenced.add(uri);
  }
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

// A file from the deletion candidate list might have been restored or shared
// with another record. Never unlink it if we cannot confirm it is unreferenced.
export async function removableMedia(db: SQLiteDatabase, candidates: { uri: string }[]) {
  if (!candidates.length) return [];
  try {
    const retained = new Set(await listReferencedMediaUris(db));
    return [...new Set(candidates.map((row) => row.uri).filter((uri) => !retained.has(uri)))];
  } catch { return []; }
}

export async function cleanupOrphanMediaMetadata(db: SQLiteDatabase) {
  const referenced = new Set(await listReferencedMediaUris(db));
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

export async function removeMissingLibraryMediaReference(db: SQLiteDatabase, source: 'entry' | 'followUp', id: string) {
  const table = source === 'entry' ? 'entry_images' : 'follow_up_images';
  const row = await db.getFirstAsync<{ uri: string; paired_video_uri: string | null; thumbnail_uri: string | null }>(
    `SELECT uri, paired_video_uri, thumbnail_uri FROM ${table} WHERE id = ?`, id,
  );
  if (!row) return [];
  await db.runAsync(`DELETE FROM ${table} WHERE id = ?`, id);
  await cleanupOrphanMediaMetadata(db).catch(() => undefined);
  publishJournalDataChange('entries', 'media');
  return [row.uri, row.paired_video_uri, row.thumbnail_uri].filter((uri): uri is string => Boolean(uri));
}

export async function updateLibraryMediaThumbnail(db: SQLiteDatabase, source: 'entry' | 'followUp', id: string, thumbnailUri: string | null) {
  const table = source === 'entry' ? 'entry_images' : 'follow_up_images';
  const result = await db.runAsync(`UPDATE ${table} SET thumbnail_uri = ? WHERE id = ?`, thumbnailUri, id);
  if (result.changes) publishJournalDataChange('media');
  return result.changes > 0;
}
