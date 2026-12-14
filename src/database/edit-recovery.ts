import type { SQLiteDatabase } from 'expo-sqlite';
import type { DraftImage } from '@/domain/journal';

export type EditorImage = DraftImage & {
  id?: string; draftOwned?: boolean; fileName?: string | null; pairedVideoFileName?: string | null;
};
export type EditState = {
  content: string; occurredAt: string; tags: string[]; mood: string | null; weather: string | null;
  images: EditorImage[]; locationName: string; latitude: number | null; longitude: number | null;
  locationAddress: string; locationCoordinateChanged: boolean;
};

function parseState(value: string): EditState {
  const state: EditState = JSON.parse(value);
  if (!state || typeof state.content !== 'string' || !Number.isFinite(Date.parse(state.occurredAt)) ||
      !Array.isArray(state.tags) || !state.tags.every((tag) => typeof tag === 'string') ||
      !Array.isArray(state.images) || !state.images.every((image) => typeof image?.uri === 'string') ||
      typeof state.locationName !== 'string' || typeof state.locationAddress !== 'string') {
    throw new Error('invalid-edit-state');
  }
  return state;
}

export async function readEditState(db: SQLiteDatabase, id: string) {
  const row = await db.getFirstAsync<{ value: string }>('SELECT value FROM kv_store WHERE key = ?', 'edit-state:' + id);
  return row ? parseState(row.value) : null;
}

// Legacy text-only edits remain readable. Clear both keys in one statement.
export async function writeEditState(db: SQLiteDatabase, id: string, state: EditState | null) {
  if (!state) {
    await db.runAsync('DELETE FROM kv_store WHERE key IN (?, ?)', 'edit-state:' + id, 'edit:' + id);
    return;
  }
  const result = await db.runAsync(
    'INSERT OR REPLACE INTO kv_store (key, value) SELECT ?, ? WHERE EXISTS (SELECT 1 FROM entries WHERE id = ? AND deleted_at IS NULL)',
    'edit-state:' + id, JSON.stringify(state), id,
  );
  if (!result.changes) throw new Error('entry-no-longer-available');
}

export async function includePendingMedia(db: SQLiteDatabase, referenced: Set<string>) {
  const rows = await db.getAllAsync<{ value: string }>("SELECT value FROM kv_store WHERE key GLOB 'edit-state:*'");
  for (const row of rows) {
    for (const image of parseState(row.value).images) {
      for (const uri of [image.uri, image.pairedVideoUri, image.thumbnailUri]) if (uri) referenced.add(uri);
    }
  }
}
