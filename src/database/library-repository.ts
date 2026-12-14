import type { SQLiteDatabase } from 'expo-sqlite';
import type { LibraryMedia, JournalMediaType } from '@/domain/journal';

export async function listJournalMedia(db: SQLiteDatabase, mode: 'full' | 'grid' = 'full'): Promise<LibraryMedia[]> {
  // Keep a lightweight index for instant month jumps and swiping between months.
  // Never repeat the same caption for every photo in a grid.
  const grid = mode === 'grid';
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
      e.occurred_at, i.created_at AS attached_at, ${grid ? "''" : 'SUBSTR(e.content, 1, 500)'} AS entry_content, ${grid ? "''" : 'SUBSTR(e.content, 1, 500)'} AS source_content,
      ${grid ? 'NULL AS captured_at, NULL AS mime_type, NULL AS original_filename' : 'm.captured_at, m.mime_type, m.original_filename'}
    FROM entry_images i
    INNER JOIN entries e ON e.id = i.entry_id
    ${grid ? '' : 'LEFT JOIN media_metadata m ON m.uri = i.uri'}
    WHERE e.deleted_at IS NULL
    UNION ALL
    SELECT i.id, f.entry_id, 'followUp' AS source, i.follow_up_id AS source_id,
      i.uri, i.width, i.height, i.sort_order, i.media_type, i.paired_video_uri, i.duration, i.thumbnail_uri,
      e.occurred_at, i.created_at AS attached_at, ${grid ? "''" : 'SUBSTR(e.content, 1, 500)'} AS entry_content, ${grid ? "''" : 'SUBSTR(f.content, 1, 500)'} AS source_content,
      ${grid ? 'NULL AS captured_at, NULL AS mime_type, NULL AS original_filename' : 'm.captured_at, m.mime_type, m.original_filename'}
    FROM follow_up_images i
    INNER JOIN follow_ups f ON f.id = i.follow_up_id
    INNER JOIN entries e ON e.id = f.entry_id
    ${grid ? '' : 'LEFT JOIN media_metadata m ON m.uri = i.uri'}
    WHERE f.deleted_at IS NULL AND e.deleted_at IS NULL
    )
    ORDER BY occurred_at DESC,
      CASE source WHEN 'entry' THEN 0 ELSE 1 END ASC,
      CASE source WHEN 'entry' THEN sort_order END ASC,
      CASE source WHEN 'followUp' THEN attached_at END ASC,
      sort_order ASC, id ASC
  `);
  return rows.map((row) => ({
    id: row.id, entryId: row.entry_id, source: row.source, sourceId: row.source_id,
    uri: row.uri, width: row.width, height: row.height, sortOrder: row.sort_order, mediaType: row.media_type,
    pairedVideoUri: row.paired_video_uri, duration: row.duration, thumbnailUri: row.thumbnail_uri,
    occurredAt: row.occurred_at, attachedAt: row.attached_at, entryContent: row.entry_content, sourceContent: row.source_content,
    capturedAt: row.captured_at, mimeType: row.mime_type, originalFilename: row.original_filename,
  }));
}

export async function getLibraryPreview(db: SQLiteDatabase, item: Pick<LibraryMedia, 'source' | 'sourceId' | 'uri'>) {
  const table = item.source === 'entry' ? 'entries' : 'follow_ups';
  const row = await db.getFirstAsync<{ sourceContent: string; capturedAt: string | null; mimeType: string | null; originalFilename: string | null }>(
    `SELECT substr(s.content, 1, 500) AS sourceContent, m.captured_at AS capturedAt,
       m.mime_type AS mimeType, m.original_filename AS originalFilename
     FROM ${table} s LEFT JOIN media_metadata m ON m.uri = ?
     WHERE s.id = ? AND s.deleted_at IS NULL`, item.uri, item.sourceId,
  );
  return row ?? null;
}
