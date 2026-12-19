import { Directory, File, FileMode, Paths } from 'expo-file-system';
import * as LegacyFileSystem from 'expo-file-system/legacy';
import { Platform } from 'react-native';

import type { BackupDirectoryPermission, SavedDirectoryBackup } from './backup-directory';

const ZIP_MIME = 'application/zip';

export async function chooseBackupDirectory(initialUri?: string | null): Promise<BackupDirectoryPermission> {
  if (Platform.OS !== 'android') return { granted: false };
  const result = await LegacyFileSystem.StorageAccessFramework.requestDirectoryPermissionsAsync(initialUri);
  return result.granted ? { granted: true, directoryUri: result.directoryUri } : { granted: false };
}

export async function saveBackupToDirectory(
  directoryUri: string,
  bytes: Uint8Array,
  filenameBase: string,
  maxBackups = 5,
): Promise<SavedDirectoryBackup> {
  if (Platform.OS !== 'android') throw new Error('directory-backup-unavailable');

  const temporary = new File(Paths.cache, `${filenameBase}.zip`);
  if (temporary.exists) temporary.delete();
  temporary.create();
  temporary.write(bytes);

  try {
    return await saveBackupFileToDirectory(directoryUri, temporary.uri, filenameBase, maxBackups);
  } finally {
    if (temporary.exists) temporary.delete();
  }
}

// File.open() on an Android document URI can lose its descriptor between writes.
// Only the app-private ZIP needs a long-lived handle. File.write() owns and closes
// its output stream within each call, even when copying takes several minutes.
const CHUNK_BYTES = 1024 * 1024;

async function copyArchive(source: File, target: File, size: number, progress?: (written: number, size: number) => void) {
  const input = source.open(FileMode.ReadOnly);
  try {
    let copied = 0;
    let nextYield = 0;
    while (copied < size) {
      const chunk = input.readBytes(Math.min(CHUNK_BYTES, size - copied));
      if (!chunk.length) throw new Error('directory-backup-read-failed');
      target.write(chunk, { append: copied > 0 });
      copied += chunk.length;
      if (copied === size || Date.now() >= nextYield) {
        progress?.(copied, size);
        await new Promise(resolve => setTimeout(resolve, 0));
        nextYield = Date.now() + 50;
      }
    }
  } finally { input.close(); }
}

async function verifyCopy(source: File, target: File, size: number) {
  // Some providers do not expose a length or ignore append. Read back the
  // actual bytes in native code, using the checksum only to detect copy errors.
  const storedSize = target.size;
  if (storedSize && storedSize !== size) throw new Error('directory-backup-verification-failed');
  const original = await LegacyFileSystem.getInfoAsync(source.uri, { md5: true });
  const stored = await LegacyFileSystem.getInfoAsync(target.uri, { md5: true });
  if (!original.exists || original.size !== size || !original.md5 ||
      !stored.exists || stored.isDirectory || original.md5 !== stored.md5) {
    throw new Error('directory-backup-verification-failed');
  }
}

export async function saveBackupFileToDirectory(
  directoryUri: string, sourceUri: string, filenameBase: string, maxBackups = 5,
  progress?: (written: number, size: number) => void,
): Promise<SavedDirectoryBackup> {
  if (Platform.OS !== 'android') throw new Error('directory-backup-unavailable');
  const source = new File(sourceUri);
  const size = source.exists ? source.size : 0;
  if (!size) throw new Error('backup-file-missing');
  if (!directoryUri.startsWith('content://')) throw new Error('directory-backup-invalid-directory');
  const directory = new Directory(directoryUri);
  const target = directory.createFile(filenameBase + '.zip', ZIP_MIME);
  const uri = target.uri;
  if (uri === directoryUri || target.size > 0) throw new Error('directory-backup-target-exists');
  try {
    await copyArchive(source, target, size, progress);
    await verifyCopy(source, target, size);
  } catch (error) {
    // A stale tree URI may resolve to the parent. Only delete a confirmed file.
    try { if (target.exists) target.delete(); } catch { /* Preserve the original error. */ }
    throw error;
  }

  // A one-off export does not manage the user's other files.
  if (maxBackups === Infinity) return { uri, size, retained: 1 };
  // Keep the file just written even if the provider returns no modification times.
  let retained = 1;
  try {
    const older = directory.list().flatMap(file => {
      if (!(file instanceof File) || decodeURIComponent(file.uri) === decodeURIComponent(uri)) return [];
      const name = decodeURIComponent(file.uri).split('/').at(-1) ?? '';
      const match = /^拾时(?:自动)?备份-(\d{8}-\d{6})\.zip$/.exec(name);
      return match ? [{ file, stamp: match[1] }] : [];
    }).sort((a, b) => b.stamp.localeCompare(a.stamp));
    retained += older.length;
    for (const item of older.slice(Math.max(0, maxBackups - 1))) {
      if (item.file.exists) { item.file.delete(); retained--; }
    }
  } catch { /* Directory listing and retention are best effort after verification. */ }
  return { uri, size, retained };
}
