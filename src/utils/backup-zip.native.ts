import { Directory, File, Paths } from 'expo-file-system';
import { strToU8, zipSync, type Zippable } from 'fflate';
import { EncryptionMethods, listContents, NO_COMPRESSION, unzip, unzipWithPassword, zip, zipWithPassword, type ZipEntry } from 'react-native-zip-archive';

import type { JournalBackup } from '@/domain/journal';
import { draftMediaCount, draftMediaPaths, mapDraftMedia } from './backup-drafts';
import { readBackupArchive, checkManifestSize, checkBackupSpace } from '@/utils/backup-archive-validation';
import { expiredSnapshots, snapshotKind } from './snapshot-retention';
import { parseJournalBackup } from '@/utils/backup-import';
import { deleteJournalImage, persistJournalImage, persistJournalImageBytes } from '@/utils/image-storage';

export type ZipBackupProgress = (completed: number, total: number) => void;
type BackupMedia = JournalBackup['images'][number] | NonNullable<JournalBackup['followUpImages']>[number] | NonNullable<JournalBackup['timeCapsuleImages']>[number];

// The native ZIP module expects a filesystem path. Expo encodes spaces and
// non-ASCII characters in file URIs, including Chinese recovery snapshot names.
function zipPath(uri: string) {
  return uri.startsWith('file://') ? decodeURIComponent(uri.slice(7)) : uri;
}

function extensionFor(uri: string | null | undefined, fallback: string) {
  return uri?.match(/\.[a-zA-Z0-9]+(?=$|[?#])/)?.[0] ?? fallback;
}

function withoutEmbeddedData<T extends BackupMedia>(item: T): T {
  const {
    dataBase64: _dataBase64,
    pairedVideoDataBase64: _pairedVideoDataBase64,
    thumbnailDataBase64: _thumbnailDataBase64,
    ...rest
  } = item;
  return rest as T;
}

async function appendFile(files: Zippable, sourceUri: string | null | undefined, archivePath: string) {
  if (!sourceUri) return false;
  try {
    const file = new File(sourceUri);
    if (!file.exists) return false;
    files[archivePath] = [await file.bytes(), { level: 0 }];
    return true;
  } catch {
    return false;
  }
}

export async function createZipBackup(backup: JournalBackup, onProgress?: ZipBackupProgress) {
  const files: Zippable = {};
  const hasAvatar = Boolean(backup.appPreferences?.avatarLocalUri);
  const total = draftMediaCount(backup) + backup.images.length + (backup.followUpImages?.length ?? 0) + (backup.timeCapsuleImages?.length ?? 0) + (hasAvatar ? 1 : 0);
  let completed = 0;
  let missingMedia = 0;

  async function archiveItem<T extends BackupMedia>(item: T, group: string): Promise<T> {
    const clean = withoutEmbeddedData(item);
    if (!safeArchivePath(item.id) || item.id.includes('/')) throw new Error('invalid-media-id');
    const base = `media/${group}/${item.id}`;
    const primaryPath = `${base}/primary${extensionFor(item.localUri, item.mediaType === 'video' ? '.mp4' : '.jpg')}`;
    const pairedPath = item.pairedVideoLocalUri ? `${base}/paired${extensionFor(item.pairedVideoLocalUri, '.mov')}` : null;
    const thumbnailPath = item.thumbnailLocalUri ? `${base}/thumbnail${extensionFor(item.thumbnailLocalUri, '.jpg')}` : null;
    const hasPrimary = await appendFile(files, item.localUri, primaryPath);
    const hasPaired = pairedPath ? await appendFile(files, item.pairedVideoLocalUri, pairedPath) : false;
    const hasThumbnail = thumbnailPath ? await appendFile(files, item.thumbnailLocalUri, thumbnailPath) : false;
    if (!hasPrimary) missingMedia += 1;
    if (pairedPath && !hasPaired) missingMedia += 1;
    if (thumbnailPath && !hasThumbnail) missingMedia += 1;
    completed += 1;
    onProgress?.(completed, total);
    return {
      ...clean,
      localUri: hasPrimary ? primaryPath : '',
      pairedVideoLocalUri: hasPaired ? pairedPath : null,
      thumbnailLocalUri: hasThumbnail ? thumbnailPath : null,
    };
  }

  const images = [] as JournalBackup['images'];
  for (const item of backup.images) images.push(await archiveItem(item, 'entries'));
  const followUpImages = [] as NonNullable<JournalBackup['followUpImages']>;
  for (const item of backup.followUpImages ?? []) followUpImages.push(await archiveItem(item, 'follow-ups'));
  const timeCapsuleImages = [] as NonNullable<JournalBackup['timeCapsuleImages']>;
  for (const item of backup.timeCapsuleImages ?? []) timeCapsuleImages.push(await archiveItem(item, 'time-capsules'));
  const drafts = await mapDraftMedia(backup.drafts, 'pack', (item) => archiveItem(item, 'drafts'));
  let appPreferences = backup.appPreferences;
  if (appPreferences?.avatarLocalUri) {
    const avatarPath = `profile/avatar${extensionFor(appPreferences.avatarLocalUri, '.jpg')}`;
    const hasProfileAvatar = await appendFile(files, appPreferences.avatarLocalUri, avatarPath);
    if (!hasProfileAvatar) missingMedia += 1;
    completed += 1;
    onProgress?.(completed, total);
    appPreferences = {
      ...appPreferences,
      avatarLocalUri: hasProfileAvatar ? avatarPath : null,
      avatarDataBase64: undefined,
      avatarMimeType: undefined,
    };
  }
  const manifest: JournalBackup = { ...backup, drafts, images, followUpImages, timeCapsuleImages, appPreferences };
  const bytes = strToU8(JSON.stringify(manifest));
  checkManifestSize(bytes.length);
  files['backup.json'] = [bytes, { level: 6 }];
  return { bytes: zipSync(files), missingMedia };
}

function checkDeviceSpace(bytes: number) {
  let available: number;
  try { available = Paths.availableDiskSpace; } catch { return; }
  checkBackupSpace(available, bytes);
}

function throwIfDiskFull(error: unknown) {
  if (!(error instanceof Error)) return;
  if (error.message.startsWith('backup-space-insufficient:')) throw error;
  if (/ENOSPC|no space left|disk full/i.test(error.message)) throw new Error('backup-disk-full');
}

export async function createZipBackupFile(backup: JournalBackup, onProgress?: ZipBackupProgress, password?: string) {
  if (password !== undefined && !password) throw new Error('backup-password-unavailable');
  const directory = new Directory(Paths.cache, `backup-create-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  const destination = new File(Paths.cache, `shishi-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.zip`);
  directory.create({ idempotent: true, intermediates: true });
  const hasAvatar = Boolean(backup.appPreferences?.avatarLocalUri);
  const total = draftMediaCount(backup) + backup.images.length + (backup.followUpImages?.length ?? 0) + (backup.timeCapsuleImages?.length ?? 0) + (hasAvatar ? 1 : 0);
  let completed = 0;
  let missingMedia = 0;
  let stagedBytes = 0;
  async function archiveItem<T extends BackupMedia>(item: T, group: string): Promise<T> {
    const clean = withoutEmbeddedData(item);
    if (!safeArchivePath(item.id) || item.id.includes('/')) throw new Error('invalid-media-id');
    const base = `media/${group}/${item.id}`;
    const primaryPath = `${base}/primary${extensionFor(item.localUri, item.mediaType === 'video' ? '.mp4' : '.jpg')}`;
    const pairedPath = item.pairedVideoLocalUri ? `${base}/paired${extensionFor(item.pairedVideoLocalUri, '.mov')}` : null;
    const thumbnailPath = item.thumbnailLocalUri ? `${base}/thumbnail${extensionFor(item.thumbnailLocalUri, '.jpg')}` : null;
    const copy = async (sourceUri: string | null | undefined, path: string | null) => {
      if (!sourceUri || !path) return false;
      try {
        const source = new File(sourceUri);
        if (!source.exists || !source.size) return false;
        const target = new File(directory, path);
        target.parentDirectory.create({ idempotent: true, intermediates: true });
        checkDeviceSpace(source.size);
        await source.copy(target);
        if (target.exists && target.size === source.size) {
          stagedBytes += target.size;
          return true;
        }
        if (target.exists) target.delete();
        return false;
      } catch (error) { throwIfDiskFull(error); return false; }
    };
    const hasPrimary = await copy(item.localUri, primaryPath);
    const hasPaired = await copy(item.pairedVideoLocalUri, pairedPath);
    const hasThumbnail = await copy(item.thumbnailLocalUri, thumbnailPath);
    if (!hasPrimary) missingMedia += 1;
    if (pairedPath && !hasPaired) missingMedia += 1;
    if (thumbnailPath && !hasThumbnail) missingMedia += 1;
    completed += 1;
    onProgress?.(completed, total);
    return { ...clean, localUri: hasPrimary ? primaryPath : '', pairedVideoLocalUri: hasPaired ? pairedPath : null, thumbnailLocalUri: hasThumbnail ? thumbnailPath : null };
  }
  try {
    const images = [] as JournalBackup['images'];
    for (const item of backup.images) images.push(await archiveItem(item, 'entries'));
    const followUpImages = [] as NonNullable<JournalBackup['followUpImages']>;
    for (const item of backup.followUpImages ?? []) followUpImages.push(await archiveItem(item, 'follow-ups'));
    const timeCapsuleImages = [] as NonNullable<JournalBackup['timeCapsuleImages']>;
    for (const item of backup.timeCapsuleImages ?? []) timeCapsuleImages.push(await archiveItem(item, 'time-capsules'));
    const drafts = await mapDraftMedia(backup.drafts, 'pack', (item) => archiveItem(item, 'drafts'));
    let appPreferences = backup.appPreferences;
    if (appPreferences?.avatarLocalUri) {
      const avatarPath = `profile/avatar${extensionFor(appPreferences.avatarLocalUri, '.jpg')}`;
      const source = new File(appPreferences.avatarLocalUri);
      const target = new File(directory, avatarPath);
      let copied = false;
      try {
        if (source.exists && source.size) {
          target.parentDirectory.create({ idempotent: true, intermediates: true });
          checkDeviceSpace(source.size);
          await source.copy(target);
          copied = target.exists && target.size === source.size;
        }
      } catch (error) { throwIfDiskFull(error); }
      if (copied) stagedBytes += target.size;
      if (!copied) missingMedia += 1;
      completed += 1;
      onProgress?.(completed, total);
      appPreferences = { ...appPreferences, avatarLocalUri: copied ? avatarPath : null, avatarDataBase64: undefined, avatarMimeType: undefined };
    }
    const manifest = new File(directory, 'backup.json');
    manifest.create({ intermediates: true });
    manifest.write(JSON.stringify({ ...backup, drafts, images, followUpImages, timeCapsuleImages, appPreferences }));
    checkManifestSize(manifest.size);
    checkDeviceSpace(stagedBytes + manifest.size);
    if (destination.exists) destination.delete();
    if (password) {
      await zipWithPassword(zipPath(directory.uri), zipPath(destination.uri), password, EncryptionMethods.AES_256, NO_COMPRESSION);
    } else {
      await zip(zipPath(directory.uri), zipPath(destination.uri), NO_COMPRESSION);
    }
    if (!destination.exists || !destination.size) throw new Error('backup-creation-failed');
    return { uri: destination.uri, size: destination.size, missingMedia };
  } catch (error) {
    if (destination.exists) destination.delete();
    throwIfDiskFull(error);
    throw error;
  } finally {
    if (directory.exists) directory.delete();
  }
}

function readZip(bytes: Uint8Array) {
  return readBackupArchive(bytes, parseJournalBackup);
}

export function inspectZipBackup(bytes: Uint8Array) {
  return readZip(bytes).backup;
}

function temporaryRestoreDirectory() {
  return new Directory(Paths.cache, `backup-restore-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
}

function safeArchivePath(path: string) {
  return Boolean(path)
    && !path.startsWith('/')
    && !path.startsWith('\\')
    && !path.includes('\\')
    && !/[:%\0]/.test(path)
    && !path.split('/').some((part) => part === '..' || part === '.');
}

function referencedArchivePaths(backup: JournalBackup) {
  const paths = draftMediaPaths(backup);
  const addItem = (item: BackupMedia) => {
    for (const path of [item.localUri, item.pairedVideoLocalUri, item.thumbnailLocalUri]) if (path) paths.push(path);
  };
  backup.images.forEach(addItem);
  (backup.followUpImages ?? []).forEach(addItem);
  (backup.timeCapsuleImages ?? []).forEach(addItem);
  if (backup.appPreferences?.avatarLocalUri) paths.push(backup.appPreferences.avatarLocalUri);
  return paths;
}

function validateDirectory(entries: ZipEntry[], password?: string) {
  const archivePaths = new Set<string>();
  const files = new Map<string, number>();
  const manifest = entries.find((entry) => entry.path === 'backup.json' && !entry.isDirectory);
  if (!manifest) throw new Error('invalid-backup');
  checkManifestSize(manifest.size);
  let expandedSize = 0;
  let compressedSize = 0;
  for (const entry of entries) {
    if (!safeArchivePath(entry.path) || archivePaths.has(entry.path)) throw new Error('invalid-backup');
    archivePaths.add(entry.path);
    if (entry.isDirectory) continue;
    if (entry.isEncrypted !== manifest.isEncrypted || !Number.isSafeInteger(entry.size) || !Number.isSafeInteger(entry.compressedSize)
      || entry.size < 0 || entry.compressedSize < 0) throw new Error('invalid-backup');
    expandedSize += entry.size;
    compressedSize += entry.compressedSize;
    files.set(entry.path, entry.size);
  }
  if (expandedSize > compressedSize * 200 + 64 * 1024 * 1024) throw new Error('invalid-backup');
  if (manifest.isEncrypted && !password) throw new Error('backup-password-required');
  if (!manifest.isEncrypted && password !== undefined) throw new Error('backup-encryption-failed');
  return files;
}

async function extract(uri: string, directory: Directory, password?: string, entries?: string[]) {
  if (password) {
    try { await unzipWithPassword(zipPath(uri), zipPath(directory.uri), password, entries); }
    catch (error) { throwIfDiskFull(error); throw new Error('backup-password-or-damage'); }
  } else {
    await unzip(zipPath(uri), zipPath(directory.uri), { entries });
  }
}

async function readManifestFromArchive(uri: string, password?: string, deep = false) {
  const files = validateDirectory(await listContents(zipPath(uri)), password);
  const directory = temporaryRestoreDirectory();
  directory.create({ idempotent: true, intermediates: true });
  try {
    checkDeviceSpace(files.get('backup.json')!);
    await extract(uri, directory, password, ['backup.json']);
    const manifest = new File(directory, 'backup.json');
    if (!manifest.exists || manifest.size !== files.get('backup.json')) throw new Error('invalid-backup');
    const backup = parseJournalBackup(await manifest.text());
    if (deep && [backup.images, backup.followUpImages, backup.timeCapsuleImages].some(
      (group) => group?.some((image) => !image.localUri),
    )) throw new Error('missing-backup-media');
    const paths = referencedArchivePaths(backup);
    for (const path of paths) {
      if (!safeArchivePath(path) || !files.get(path)) throw new Error('missing-backup-media');
    }
    // Manual checks read the contents too. A valid central directory alone does
    // not tell us if a photo or video can actually be extracted.
    if (deep && paths.length) {
      checkDeviceSpace(paths.reduce((sum, path) => sum + files.get(path)!, 0));
      await extract(uri, directory, password, paths);
      for (const path of paths) {
        const media = new File(directory, path);
        if (!media.exists || media.size !== files.get(path)) throw new Error('missing-backup-media');
      }
    }
    return { backup, files };
  } finally {
    if (directory.exists) directory.delete();
  }
}

export async function inspectZipBackupFile(uri: string, password?: string, deep = false) {
  return (await readManifestFromArchive(uri, password, deep)).backup;
}

export async function storeRecoverySnapshotFile(sourceUri: string, maxSnapshots = 3, restoringUri: string | null = null, password?: string) {
  const source = new File(sourceUri);
  if (!source.exists || !source.size) throw new Error('recovery-snapshot-missing');
  const directory = new Directory(Paths.document, 'recovery-snapshots');
  directory.create({ idempotent: true, intermediates: true });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const destination = new File(directory, `拾时恢复前快照-${stamp}-${Math.random().toString(36).slice(2, 6)}.zip`);
  try {
    checkDeviceSpace(source.size);
    await source.copy(destination);
    if (!destination.exists || destination.size !== source.size) throw new Error('recovery-snapshot-verification-failed');
    await inspectZipBackupFile(destination.uri, password);
    let retained = 1;
    try {
      const snapshots = directory.list().filter((item): item is File => item instanceof File && snapshotKind(item.name) === 'zip');
      retained = snapshots.length;
      for (const item of expiredSnapshots(snapshots, destination.uri, restoringUri, maxSnapshots)) {
        item.delete();
        retained--;
      }
    } catch { /* A cleanup failure must not delete the newly verified snapshot. */ }
    return { uri: destination.uri, size: destination.size, retained };
  } catch (error) {
    if (destination.exists) destination.delete();
    throwIfDiskFull(error);
    throw error;
  }
}

export async function materializeZipBackupFile(uri: string, onProgress?: ZipBackupProgress, password?: string) {
  const { backup, files } = await readManifestFromArchive(uri, password);
  const directory = temporaryRestoreDirectory();
  const createdUris: string[] = [];
  directory.create({ idempotent: true, intermediates: true });
  const hasAvatar = Boolean(backup.appPreferences?.avatarLocalUri);
  const total = draftMediaCount(backup) + backup.images.length + (backup.followUpImages?.length ?? 0) + (backup.timeCapsuleImages?.length ?? 0) + (hasAvatar ? 1 : 0);
  let completed = 0;
  try {
    const paths = referencedArchivePaths(backup);
    if (paths.length) {
      // Extracted files coexist with their permanent copies until commit.
      checkDeviceSpace(2 * paths.reduce((sum, path) => sum + files.get(path)!, 0));
      await extract(uri, directory, password, paths);
    }
    async function persistExtracted(path: string) {
      const source = new File(directory, path);
      const size = files.get(path);
      if (!size || !source.exists || source.size !== size) throw new Error('missing-backup-media');
      const restored = await persistJournalImage(source.uri, path);
      createdUris.push(restored);
      if (new File(restored).size !== size) throw new Error('restore-copy-failed');
      return restored;
    }
    async function restoreItem<T extends BackupMedia>(item: T): Promise<T> {
      const localUri = item.localUri ? await persistExtracted(item.localUri) : '';
      const pairedVideoLocalUri = item.pairedVideoLocalUri ? await persistExtracted(item.pairedVideoLocalUri) : null;
      const thumbnailLocalUri = item.thumbnailLocalUri ? await persistExtracted(item.thumbnailLocalUri) : null;
      completed += 1;
      onProgress?.(completed, total);
      return { ...item, localUri: localUri ?? '', pairedVideoLocalUri, thumbnailLocalUri };
    }
    const images = [] as JournalBackup['images'];
    for (const item of backup.images) images.push(await restoreItem(item));
    const followUpImages = [] as NonNullable<JournalBackup['followUpImages']>;
    for (const item of backup.followUpImages ?? []) followUpImages.push(await restoreItem(item));
    const timeCapsuleImages = [] as NonNullable<JournalBackup['timeCapsuleImages']>;
    for (const item of backup.timeCapsuleImages ?? []) timeCapsuleImages.push(await restoreItem(item));
    const drafts = await mapDraftMedia(backup.drafts, 'restore', restoreItem);
    let appPreferences = backup.appPreferences;
    if (appPreferences?.avatarLocalUri) {
      const avatarLocalUri = await persistExtracted(appPreferences.avatarLocalUri);
      completed += 1;
      onProgress?.(completed, total);
      appPreferences = { ...appPreferences, avatarLocalUri };
    }
    return { backup: { ...backup, drafts, images, followUpImages: backup.followUpImages && followUpImages, timeCapsuleImages, appPreferences }, createdUris };
  } catch (error) {
    createdUris.forEach(deleteJournalImage);
    throw error;
  } finally {
    if (directory.exists) directory.delete();
  }
}

export async function materializeZipBackup(bytes: Uint8Array, onProgress?: ZipBackupProgress) {
  const { files, backup } = readZip(bytes);
  const createdUris: string[] = [];
  const hasAvatar = Boolean(backup.appPreferences?.avatarLocalUri);
  const total = draftMediaCount(backup) + backup.images.length + (backup.followUpImages?.length ?? 0) + (backup.timeCapsuleImages?.length ?? 0) + (hasAvatar ? 1 : 0);
  let completed = 0;

  async function restoreItem<T extends BackupMedia>(item: T): Promise<T> {
    const primary = item.localUri ? files[item.localUri] : null;
    if (!primary) {
      completed += 1;
      onProgress?.(completed, total);
      return { ...item, localUri: '', pairedVideoLocalUri: null, thumbnailLocalUri: null };
    }
    const localUri = await persistJournalImageBytes(primary, extensionFor(item.localUri, '.jpg'));
    createdUris.push(localUri);
    let pairedVideoLocalUri: string | null = null;
    const pairedPath = item.pairedVideoLocalUri;
    if (pairedPath && files[pairedPath]) {
      pairedVideoLocalUri = await persistJournalImageBytes(files[pairedPath], extensionFor(pairedPath, '.mov'));
      createdUris.push(pairedVideoLocalUri);
    }
    let thumbnailLocalUri: string | null = null;
    const thumbnailPath = item.thumbnailLocalUri;
    if (thumbnailPath && files[thumbnailPath]) {
      thumbnailLocalUri = await persistJournalImageBytes(files[thumbnailPath], extensionFor(thumbnailPath, '.jpg'));
      createdUris.push(thumbnailLocalUri);
    }
    completed += 1;
    onProgress?.(completed, total);
    return { ...item, localUri, pairedVideoLocalUri, thumbnailLocalUri };
  }

  try {
    const images = [] as JournalBackup['images'];
    for (const item of backup.images) images.push(await restoreItem(item));
    const followUpImages = [] as NonNullable<JournalBackup['followUpImages']>;
    for (const item of backup.followUpImages ?? []) followUpImages.push(await restoreItem(item));
    const timeCapsuleImages = [] as NonNullable<JournalBackup['timeCapsuleImages']>;
    for (const item of backup.timeCapsuleImages ?? []) timeCapsuleImages.push(await restoreItem(item));
    const drafts = await mapDraftMedia(backup.drafts, 'restore', restoreItem);
    let appPreferences = backup.appPreferences;
    if (appPreferences?.avatarLocalUri) {
      const avatarPath = appPreferences.avatarLocalUri;
      const avatarBytes = files[avatarPath];
      if (!avatarBytes) throw new Error('missing-backup-media');
      const avatarLocalUri = await persistJournalImageBytes(avatarBytes, extensionFor(avatarPath, '.jpg'));
      createdUris.push(avatarLocalUri);
      completed += 1;
      onProgress?.(completed, total);
      appPreferences = { ...appPreferences, avatarLocalUri };
    }
    return { backup: { ...backup, drafts, images, followUpImages: backup.followUpImages && followUpImages, timeCapsuleImages, appPreferences }, createdUris };
  } catch (error) {
    createdUris.forEach(deleteJournalImage);
    throw error;
  }
}
