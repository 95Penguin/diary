import type { SQLiteDatabase } from 'expo-sqlite';
import type { PendingMedia } from '@/domain/journal';
import { withWriteTransaction } from './write-transaction.ts';

export type ReplyDraft = { text: string; images: PendingMedia[] };
const prefix = 'reply-draft:';

function parse(value: string): ReplyDraft {
  const draft: ReplyDraft = JSON.parse(value);
  if (typeof draft?.text !== 'string' || !Array.isArray(draft.images) || draft.images.length > 5 ||
    !draft.images.every(item => typeof item?.uri === 'string' && item.uri && item.metadata &&
      Number.isFinite(item.width) && Number.isFinite(item.height) && ['image', 'video'].includes(item.mediaType))) {
    throw new Error('invalid-reply-draft');
  }
  return draft;
}

export async function readReplyDraft(db: SQLiteDatabase, id: string) {
  const row = await db.getFirstAsync<{ key: string; value: string }>(
    'SELECT key, value FROM kv_store WHERE key IN (?, ?) ORDER BY key DESC LIMIT 1', prefix + id, 'follow-up:' + id);
  if (!row) return null;
  return row.key.startsWith(prefix) ? parse(row.value) : { text: row.value, images: [] };
}

export async function clearReplyDraft(db: SQLiteDatabase, id: string) {
  await db.runAsync('DELETE FROM kv_store WHERE key IN (?, ?)', prefix + id, 'follow-up:' + id);
}

// Different navigation stacks may open the same journal entry.
export async function checkReplyDraft(db: SQLiteDatabase, id: string, previous: ReplyDraft | null) {
  if (JSON.stringify(await readReplyDraft(db, id)) !== JSON.stringify(previous)) throw new Error('reply-draft-changed');
}

export async function saveReplyDraft(db: SQLiteDatabase, id: string, previous: ReplyDraft | null, draft: ReplyDraft) {
  const next = draft.text || draft.images.length ? draft : null;
  await withWriteTransaction(db, async txn => {
    await checkReplyDraft(txn, id, previous);
    await clearReplyDraft(txn, id);
    if (!next) return;
    const result = await txn.runAsync(
      'INSERT INTO kv_store (key, value) SELECT ?, ? WHERE EXISTS (SELECT 1 FROM entries WHERE id=? AND deleted_at IS NULL)',
      prefix + id, JSON.stringify(next), id);
    if (!result.changes) throw new Error('entry-no-longer-available');
  });
  return next;
}

export async function includeReplyMedia(db: SQLiteDatabase, retained: Set<string>) {
  const rows = await db.getAllAsync<{ value: string }>("SELECT value FROM kv_store WHERE key GLOB 'reply-draft:*'");
  for (const row of rows) {
    for (const image of parse(row.value).images) {
      for (const uri of [image.uri, image.pairedVideoUri, image.thumbnailUri]) if (uri) retained.add(uri);
    }
  }
}
