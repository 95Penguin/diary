import type { SQLiteDatabase } from 'expo-sqlite';
import { File } from 'expo-file-system';

import { recordVerifiedBackup } from '@/database/journal-repository';
import { saveBackupFileToDirectory } from '@/utils/backup-directory';
import { verifiedBackup } from '@/utils/verified-backup';
import { withBackupOperation } from '@/utils/backup-operation';

export const AUTOMATIC_BACKUP_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const AUTOMATIC_BACKUP_RETENTION = 5;

export async function runAutomaticBackup(db: SQLiteDatabase, directoryUri: string) {
  return withBackupOperation(async () => {
    const archive = await verifiedBackup(db);
    try {
      const now = new Date().toISOString();
      const stamp = now.replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
      const saved = await saveBackupFileToDirectory(directoryUri, archive.uri, `拾时自动备份-${stamp}`, archive.missingMedia ? Infinity : AUTOMATIC_BACKUP_RETENTION);
      await recordVerifiedBackup(db, now, archive.missingMedia);
      return { now, missingMedia: archive.missingMedia, retained: saved.retained };
    } finally {
      const temporary = new File(archive.uri);
      if (temporary.exists) temporary.delete();
    }
  });
}
