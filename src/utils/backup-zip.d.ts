import type { JournalBackup } from '@/domain/journal';

export type ZipBackupProgress = (completed: number, total: number) => void;
export function createZipBackup(backup: JournalBackup, onProgress?: ZipBackupProgress): Promise<{ bytes: Uint8Array; missingMedia: number }>;
export function createZipBackupFile(backup: JournalBackup, onProgress?: ZipBackupProgress, password?: string): Promise<{ uri: string; size: number; missingMedia: number }>;
export function inspectZipBackup(bytes: Uint8Array): JournalBackup;
export function materializeZipBackup(bytes: Uint8Array, onProgress?: ZipBackupProgress): Promise<{ backup: JournalBackup; createdUris: string[] }>;
export function inspectZipBackupFile(uri: string, password?: string, deep?: boolean): Promise<JournalBackup>;
export function storeRecoverySnapshotFile(uri: string, maxSnapshots?: number, restoringUri?: string | null, password?: string): Promise<{ uri: string; size: number; retained: number }>;
export function materializeZipBackupFile(uri: string, onProgress?: ZipBackupProgress, password?: string): Promise<{ backup: JournalBackup; createdUris: string[] }>;
