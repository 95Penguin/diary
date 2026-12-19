import { Directory, File, Paths } from 'expo-file-system';
import type { SQLiteDatabase } from 'expo-sqlite';
import type { JournalBackup } from '@/domain/journal';
import { readSleepBackup } from '@/database/sleep-repository';
import { parseJournalBackup } from './backup-import';
import { getBackupPolicy } from './backup-options';
import { verifiedBackup, deleteGeneratedArchive } from './verified-backup';
import { storeRecoverySnapshotFile } from './backup-zip';
import { backupProgress } from './backup-operation';

export function isSleepOnlyBackup(backup: JournalBackup) {
  const catalog = backup.metadataCatalog;
  const hasCatalogData = Boolean(catalog && (
    catalog.tags.length || catalog.locations.length || catalog.pinnedTags.length
    || catalog.pinnedLocations.length || Object.keys(catalog.locationDetails).length
  ));
  const hasOtherData = backup.drafts?.length || backup.entries.length || backup.followUps.length || backup.tags.length
    || backup.images.length || backup.followUpImages?.length || backup.timeCapsules?.length
    || backup.timeCapsuleReplies?.length || backup.timeCapsuleImages?.length || backup.versions?.length
    || backup.suppressedMemoryEntryIds?.length || backup.entryLinks?.length || backup.timePixelCategories?.length
    || backup.timePixelRanges?.length || backup.mediaMetadata?.length || backup.timePixelSettings
    || backup.journalTemplates || backup.appPreferences || hasCatalogData;
  return !hasOtherData && Boolean(backup.sleepRecords?.length || backup.sleepRecordDeletions?.length);
}

async function storeSleepCorrectionSnapshot(data: Awaited<ReturnType<typeof readSleepBackup>>) {
  const snapshot: JournalBackup = {
    format: 'shishi-journal', version: 16, exportedAt: new Date().toISOString(), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    entries: [], followUps: [], images: [], tags: [],
    ...data,
  };
  const directory = new Directory(Paths.document, 'recovery-snapshots');
  directory.create({ idempotent: true, intermediates: true });
  const file = new File(directory, `sleep-before-correction-${Date.now()}.json`);
  file.create({ intermediates: true });
  try {
    file.write(JSON.stringify(snapshot));
    const verified = parseJournalBackup(await file.text());
    if (verified.sleepRecords?.length !== snapshot.sleepRecords?.length || verified.sleepRecordDeletions?.length !== snapshot.sleepRecordDeletions?.length) throw new Error('recovery-snapshot-verification-failed');
    return { uri: file.uri, size: file.size, retained: 1 };
  } catch (error) {
    if (file.exists) file.delete();
    throw error;
  }
}

export async function prepareRecoverySnapshot(
  db: SQLiteDatabase, backup: JournalBackup, sourceUri: string | null,
  report: (progress: { label: string; value: number }) => void,
) {
  if (isSleepOnlyBackup(backup)) {
    if (!backup.sleepHistoryCorrection) return false;
    report({ label: '正在保存睡眠记录快照', value: 0.12 });
    await storeSleepCorrectionSnapshot(await readSleepBackup(db));
    return true;
  }
  report({ label: '正在创建恢复前安全快照', value: 0.04 });
  const policy = await getBackupPolicy(db);
  const archive = await verifiedBackup(db, backupProgress(report, '正在备份当前数据', '正在备份当前数据', 0.04, 0.32), policy);
  try {
    if (archive.missingMedia) throw new Error('recovery-snapshot-incomplete');
    await storeRecoverySnapshotFile(archive.uri, 3, sourceUri, policy.password);
    return true;
  } finally {
    // The verified snapshot is independent. Release the temporary archive
    // before extracting another potentially large ZIP.
    deleteGeneratedArchive(archive);
  }
}
