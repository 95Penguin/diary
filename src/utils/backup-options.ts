import * as SecureStore from 'expo-secure-store';
import type { SQLiteDatabase } from 'expo-sqlite';
import { withBackupOperation } from './backup-operation';

export type BackupOptions = { includeDrafts: boolean; encrypted: boolean };
type StoredOptions = { includeDrafts: boolean; slot: 0 | 1 | null };
const key = 'zip-backup-options';
const passwordKey = (slot: number) => 'shishi-zip-password-' + slot;

async function readSettings(db: SQLiteDatabase): Promise<StoredOptions> {
  const row = await db.getFirstAsync<{ value: string }>('SELECT value FROM kv_store WHERE key = ?', key);
  if (!row) return { includeDrafts: false, slot: null };
  let options: StoredOptions;
  try { options = JSON.parse(row.value) as StoredOptions; }
  catch { throw new Error('backup-options-invalid'); }
  if (typeof options?.includeDrafts !== 'boolean' || ![0, 1, null].includes(options.slot)) {
    throw new Error('backup-options-invalid');
  }
  return options;
}

export async function getBackupOptions(db: SQLiteDatabase): Promise<BackupOptions> {
  const options = await readSettings(db);
  return { includeDrafts: options.includeDrafts, encrypted: options.slot !== null };
}

export async function getBackupPolicy(db: SQLiteDatabase) {
  const { includeDrafts, slot } = await readSettings(db);
  if (slot === null) return { includeDrafts, password: undefined };
  const password = await SecureStore.getItemAsync(passwordKey(slot)).catch(() => null);
  if (!password) throw new Error('backup-password-unavailable');
  return { includeDrafts, password };
}

export function updateBackupOptions(db: SQLiteDatabase, patch: { includeDrafts: boolean } | { password: string | null }) {
  return withBackupOperation(async () => {
    const previous = await readSettings(db);
    const next = { ...previous };
    if ('includeDrafts' in patch) next.includeDrafts = patch.includeDrafts;
    else if (patch.password === null) next.slot = null;
    else {
      if (patch.password.trim().length < 12 || patch.password.length > 128 || patch.password.includes('\0')) {
        throw new Error('backup-password-invalid');
      }
      // Rotate between two slots so a failed write cannot lose the working password.
      next.slot = previous.slot === 0 ? 1 : 0;
    }
    try {
      if ('password' in patch && patch.password !== null && next.slot !== null) {
        const name = passwordKey(next.slot);
        await SecureStore.setItemAsync(name, patch.password, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
        if (await SecureStore.getItemAsync(name) !== patch.password) throw new Error('backup-password-unavailable');
      }
      await db.runAsync('INSERT OR REPLACE INTO kv_store (key, value) VALUES (?, ?)', key, JSON.stringify(next));
    } catch (error) {
      if (next.slot !== null && next.slot !== previous.slot) await SecureStore.deleteItemAsync(passwordKey(next.slot)).catch(() => undefined);
      throw error;
    }
    if (previous.slot !== null && previous.slot !== next.slot) await SecureStore.deleteItemAsync(passwordKey(previous.slot)).catch(() => undefined);
    return { includeDrafts: next.includeDrafts, encrypted: next.slot !== null };
  });
}

export function backupIssue(error: unknown) {
  if (!(error instanceof Error)) return null;
  const space = /^backup-space-insufficient:(\d+)$/.exec(error.message);
  if (space) return '手机空间不足，这一步预计至少需要 ' + space[1] + ' MiB 可用空间。请清理空间后重试。';
  if (/ENOSPC|no space left|disk full|backup-disk-full/i.test(error.message)) return '手机空间不足，请清理空间后重试。';
  if (/bad file descriptor|EBADF|unable to write to a file handle/i.test(error.message)) {
    return '目录写入失败。请换一个手机本地文件夹，或用「分享 ZIP」另存。';
  }
  switch (error.message) {
    case 'directory-backup-target-exists': return '目录备份失败，目标文件已存在。已保留原文件，请重新选择文件夹。';
    case 'directory-backup-read-failed': return '临时 ZIP 读取失败，请重新备份。';
    case 'directory-backup-verification-failed': return '目录备份校验失败，写入内容与原 ZIP 不一致。请换一个手机本地文件夹。';
    case 'backup-manifest-too-large': return '备份清单超过 128 MiB，已停止操作。请保留原始数据和备份文件。';
    case 'invalid-backup': return '备份文件格式不正确或内容不完整，请检查原文件。';
    case 'backup-password-invalid': return '请使用 12 至 128 个字符的密码。';
    case 'backup-verification-failed': return '备份清单与原数据不一致，已停止备份。';
    case 'backup-password-unavailable': return '无法读取备份密码，已停止备份。请解锁设备或重新设置 ZIP 密码。';
    case 'restore-copy-failed': return '媒体写入不完整，未导入数据。请检查可用空间后重试。';
    case 'backup-encryption-failed': return '加密校验未通过，已停止备份。';
    case 'backup-options-invalid': return '无法读取备份选项，已停止备份。';
    case 'missing-draft-media': return '草稿媒体缺失，已停止备份。请检查草稿箱或关闭包含草稿箱。';
    case 'missing-backup-media': return '备份中缺少媒体文件。';
    case 'backup-password-or-damage': return '密码不正确或文件损坏，请检查后重试。';
    case 'unsupported-backup': return '暂不支持这个备份版本。';
    default: return null;
  }
}
