import type { JournalBackup } from '@/domain/journal';
import { draftMediaPaths } from './backup-drafts.ts';
import { strFromU8, unzipSync } from 'fflate';

type ArchiveFiles = Record<string, Uint8Array | undefined>;
type BackupMedia = JournalBackup['images'][number] | NonNullable<JournalBackup['followUpImages']>[number] | NonNullable<JournalBackup['timeCapsuleImages']>[number];

// The limit applies to the uncompressed UTF-8 manifest, not to media in the ZIP.
export const MAX_MANIFEST_BYTES = 128 * 1024 * 1024;
export function checkManifestSize(bytes: number) {
  if (!Number.isSafeInteger(bytes) || bytes <= 0) throw new Error('invalid-backup');
  if (bytes > MAX_MANIFEST_BYTES) throw new Error('backup-manifest-too-large');
}

export function checkBackupSpace(available: number, bytes: number) {
  if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Error('invalid-backup');
  if (Number.isFinite(available) && available >= 0 && available < bytes) {
    throw new Error('backup-space-insufficient:' + Math.ceil(bytes / 1048576));
  }
}

function assertItemFiles(item: BackupMedia, files: ArchiveFiles) {
  for (const path of [item.localUri, item.pairedVideoLocalUri, item.thumbnailLocalUri]) {
    if (path && (!files[path] || files[path].byteLength === 0)) {
      throw new Error('missing-backup-media');
    }
  }
}

export function validateArchiveMediaReferences(backup: JournalBackup, files: ArchiveFiles) {
  backup.images.forEach((item) => assertItemFiles(item, files));
  (backup.followUpImages ?? []).forEach((item) => assertItemFiles(item, files));
  (backup.timeCapsuleImages ?? []).forEach((item) => assertItemFiles(item, files));
  for (const path of draftMediaPaths(backup)) {
    if (!files[path]?.byteLength) throw new Error('missing-backup-media');
  }
  const avatarPath = backup.appPreferences?.avatarLocalUri;
  if (avatarPath && (!files[avatarPath] || files[avatarPath].byteLength === 0)) {
    throw new Error('missing-backup-media');
  }
}

export function readBackupArchive(
  bytes: Uint8Array,
  parseBackup: (contents: string) => JournalBackup,
) {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, { filter: (entry) => {
      if (entry.name === 'backup.json') checkManifestSize(entry.originalSize);
      return true;
    } });
  } catch (error) {
    if (error instanceof Error && error.message === 'backup-manifest-too-large') throw error;
    throw new Error('invalid-backup');
  }
  const manifest = files['backup.json'];
  if (!manifest?.byteLength) throw new Error('invalid-backup');
  checkManifestSize(manifest.byteLength);
  const backup = parseBackup(strFromU8(manifest));
  validateArchiveMediaReferences(backup, files);
  return { files, backup };
}
