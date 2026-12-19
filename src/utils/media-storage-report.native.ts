import { snapshotKind } from './snapshot-retention';
import { Directory, File, Paths } from 'expo-file-system';
import type { SQLiteDatabase } from 'expo-sqlite';

type Row = { uri: string; media_type: string; thumbnail_uri: string | null; paired_video_uri: string | null };
function fileBytes(uri: string | null) {
  if (!uri) return 0;
  try { const file = new File(uri); return file.exists ? file.size ?? 0 : 0; } catch { return 0; }
}
export async function getMediaStorageReport(db: SQLiteDatabase) {
  const rows = await db.getAllAsync<Row>(`
    SELECT uri, media_type, thumbnail_uri, paired_video_uri FROM entry_images
    UNION ALL SELECT uri, media_type, thumbnail_uri, paired_video_uri FROM follow_up_images
    UNION ALL SELECT uri, media_type, thumbnail_uri, paired_video_uri FROM time_capsule_images
  `);
  const counted = new Set<string>();
  function sizeOnce(uri: string | null) {
    if (!uri || counted.has(uri)) return 0;
    counted.add(uri);
    return fileBytes(uri);
  }
  let imageBytes = 0; let videoBytes = 0; let thumbnailBytes = 0; let missing = 0;
  for (const [index, row] of rows.entries()) {
    if (index && index % 64 === 0) await new Promise(resolve => setTimeout(resolve, 0));
    const seen = counted.has(row.uri);
    const bytes = sizeOnce(row.uri);
    if (!seen && !bytes) missing += 1;
    if (row.media_type === 'video') videoBytes += bytes; else imageBytes += bytes;
    if (row.paired_video_uri && !counted.has(row.paired_video_uri)) {
      const paired = sizeOnce(row.paired_video_uri);
      if (!paired) missing++;
      videoBytes += paired;
    }
    thumbnailBytes += sizeOnce(row.thumbnail_uri);
  }
  const pages = await db.getFirstAsync<{ bytes: number }>(
    'SELECT page_count * page_size AS bytes FROM pragma_page_count(), pragma_page_size()',
  ).catch(() => null);
  let snapshotBytes: number | null = null;
  try {
    const dir = new Directory(Paths.document, 'recovery-snapshots');
    snapshotBytes = (dir.exists ? dir.list() : []).reduce((sum, file) =>
      sum + (file instanceof File && snapshotKind(file.name) ? file.size ?? 0 : 0), 0);
  } catch { /* Inaccessible snapshots should not hide the media totals. */ }
  return { databaseBytes: pages?.bytes ?? null, snapshotBytes, imageBytes, videoBytes, thumbnailBytes, totalBytes: imageBytes + videoBytes + thumbnailBytes, mediaCount: rows.length, missing };
}
