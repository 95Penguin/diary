import { File, FileMode, Paths } from 'expo-file-system';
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

export async function saveBackupFileToDirectory(directoryUri: string, sourceUri: string, filenameBase: string, maxBackups = 5): Promise<SavedDirectoryBackup> {
  if (Platform.OS !== 'android') throw new Error('directory-backup-unavailable');
  const source = new File(sourceUri);
  if (!source.exists || !source.size) throw new Error('backup-file-missing');
  const uri = await LegacyFileSystem.StorageAccessFramework.createFileAsync(directoryUri, filenameBase, ZIP_MIME);
  const size = source.size;
  try {
    // SAF already created the document. File.copy rejects existing destinations,
    // and overwriting would delete the provider's document handle.
    const input = source.open(FileMode.ReadOnly);
    try {
      const output = new File(uri).open(FileMode.WriteOnly);
      try {
        let copied = 0;
        while (copied < size) {
          const chunk = input.readBytes(Math.min(1024 * 1024, size - copied));
          if (!chunk.length) throw new Error('directory-backup-read-failed');
          output.writeBytes(chunk);
          copied += chunk.length;
          if (copied % (8 * 1024 * 1024) === 0) await new Promise((resolve) => setTimeout(resolve, 0));
        }
      } finally { output.close(); }
    } finally { input.close(); }
    // Document providers expose the stored length via metadata. The legacy
    // implementation uses InputStream.available(), which may only be a buffer.
    const storedSize = new File(uri).size;
    if (storedSize !== size) {
      if (storedSize) throw new Error('directory-backup-verification-failed');
      const info = await LegacyFileSystem.getInfoAsync(uri);
      if (!info.exists || info.size !== size) throw new Error('directory-backup-verification-failed');
    }
  } catch (error) {
    await LegacyFileSystem.StorageAccessFramework.deleteAsync(uri, { idempotent: true }).catch(() => undefined);
    throw error;
  }

  // Keep the file just written even if the provider returns no modification times.
  let retained = 1;
  try {
    const files = await LegacyFileSystem.StorageAccessFramework.readDirectoryAsync(directoryUri);
    const older = files.flatMap((other) => {
      if (other === uri) return [];
      const name = decodeURIComponent(other).split('/').at(-1) ?? '';
      const match = /^拾时(?:自动)?备份-(\d{8}-\d{6})\.zip$/.exec(name);
      return match ? [{ uri: other, stamp: match[1] }] : [];
    }).sort((a, b) => b.stamp.localeCompare(a.stamp));
    retained += older.length;
    for (const item of older.slice(Math.max(0, maxBackups - 1))) {
      await LegacyFileSystem.StorageAccessFramework.deleteAsync(item.uri, { idempotent: true });
      retained--;
    }
  } catch { /* Directory listing and retention are best effort after verification. */ }
  return { uri, size, retained };
}
