import { File } from 'expo-file-system';
import type { SQLiteDatabase } from 'expo-sqlite';

import { createJournalExport } from '@/database/journal-repository';
import { getBackupPolicy } from './backup-options';
import { createZipBackupFile, inspectZipBackupFile, type ZipBackupProgress } from './backup-zip';
import { draftMediaCount } from './backup-drafts';

export function deleteGeneratedArchive(archive: { uri: string } | null) {
  if (!archive) return;
  if (archive.uri.startsWith('blob:')) { URL.revokeObjectURL(archive.uri); return; }
  if (!archive.uri.startsWith('file://')) return;
  try { const file = new File(archive.uri); if (file.exists) file.delete(); } catch { /* Cache cleanup is best-effort. */ }
}

// Caller holds the backup queue, including while resolving the current policy.
export async function verifiedBackup(db: SQLiteDatabase, onProgress?: ZipBackupProgress, policy?: Awaited<ReturnType<typeof getBackupPolicy>>) {
  const { includeDrafts, password } = policy ?? await getBackupPolicy(db);
  const source = await createJournalExport(db, includeDrafts);
  const archive = await createZipBackupFile(source, onProgress, password);
  try {
    const inspected = await inspectZipBackupFile(archive.uri, password);
    const fields = ['entries', 'followUps', 'images', 'followUpImages', 'timeCapsules', 'timeCapsuleImages',
      'timeCapsuleReplies', 'sleepRecords', 'sleepRecordDeletions', 'versions', 'tags', 'drafts', 'mediaMetadata',
      'timePixelRanges', 'timePixelCategories', 'suppressedMemoryEntryIds', 'entryLinks'] as const;
    if (source.version !== inspected.version || inspected.exportedAt !== source.exportedAt ||
      fields.some((field) => (source[field]?.length ?? 0) !== (inspected[field]?.length ?? 0)) ||
      source.entryLinks?.some((link, index) => {
        const copy = inspected.entryLinks?.[index];
        return copy?.leftId !== link.leftId || copy.rightId !== link.rightId ||
          copy.updatedAt !== link.updatedAt || copy.deleted !== link.deleted;
      }) ||
      draftMediaCount(source) !== draftMediaCount(inspected)) throw new Error('backup-verification-failed');
    return { ...archive, encrypted: Boolean(password), draftCount: source.drafts?.length ?? 0 };
  } catch (error) {
    deleteGeneratedArchive(archive);
    throw error;
  }
}
