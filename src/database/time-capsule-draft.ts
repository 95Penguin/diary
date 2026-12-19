import type { SQLiteDatabase } from 'expo-sqlite';
import type { TimeCapsuleImage } from './time-capsule-repository';

export type CapsuleDraftMedia = Omit<TimeCapsuleImage, 'id' | 'capsuleId' | 'sortOrder'> & {
  metadata: { capturedAt: string | null; mimeType: string | null; originalFilename: string | null };
};
export type CapsuleDraft = {
  title: string;
  content: string;
  openValue: string;
  reminderEnabled: boolean;
  images: CapsuleDraftMedia[];
};

// One local draft, separate from the journal's draft list and export formats.
const KEY = 'time-capsule-compose';

export function hasCapsuleContent(draft: CapsuleDraft) {
  return Boolean(draft.title.trim() || draft.content.trim() || draft.images.length);
}

export async function hasCapsuleDraft(db: SQLiteDatabase) {
  return Boolean(await db.getFirstAsync('SELECT 1 FROM kv_store WHERE key = ?', KEY));
}

export async function readCapsuleDraft(db: SQLiteDatabase): Promise<CapsuleDraft | null> {
  const row = await db.getFirstAsync<{ value: string }>('SELECT value FROM kv_store WHERE key = ?', KEY);
  if (!row) return null;
  const draft: CapsuleDraft = JSON.parse(row.value);
  if (typeof draft?.title !== 'string' || typeof draft.content !== 'string' ||
      typeof draft.openValue !== 'string' || typeof draft.reminderEnabled !== 'boolean' ||
      !Array.isArray(draft.images) || draft.images.length > 5 ||
      !draft.images.every(item => typeof item?.uri === 'string' && item.uri && item.metadata &&
        Number.isFinite(item.width) && Number.isFinite(item.height) && ['video', 'image'].includes(item.mediaType))) {
    throw new Error('invalid-capsule-draft');
  }
  return draft;
}

// A late autosave must never overwrite another editor or resurrect a sealed draft.
export async function replaceCapsuleDraft(db: SQLiteDatabase, previous: CapsuleDraft | null, next: CapsuleDraft | null) {
  if (!previous && !next) return;
  const result = !next
    ? await db.runAsync('DELETE FROM kv_store WHERE key = ? AND value = ?', KEY, JSON.stringify(previous))
    : previous
      ? await db.runAsync('UPDATE kv_store SET value = ? WHERE key = ? AND value = ?', JSON.stringify(next), KEY, JSON.stringify(previous))
      : await db.runAsync('INSERT OR IGNORE INTO kv_store (key, value) VALUES (?, ?)', KEY, JSON.stringify(next));
  if (!result.changes) throw new Error('capsule-draft-changed');
}
