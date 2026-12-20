import type { SQLiteDatabase } from 'expo-sqlite';
import type { PendingMedia } from '@/domain/journal';
import { createId } from './row-helpers.ts';
import { withWriteTransaction } from './write-transaction.ts';

export type ReplyDraft = { text: string; images: PendingMedia[] };
const prefix = 'reply-draft:';

function validImage(item: PendingMedia) {
  return typeof item?.uri === 'string' && item.uri && item.metadata && typeof item.metadata === 'object' &&
    Number.isFinite(item.width) && Number.isFinite(item.height) && ['image', 'video'].includes(item.mediaType) &&
    (item.duration == null || Number.isFinite(item.duration)) &&
    [item.pairedVideoUri, item.thumbnailUri, item.metadata.capturedAt, item.metadata.mimeType, item.metadata.originalFilename]
      .every(value => value == null || typeof value === 'string');
}

async function readStoredDraft(db: SQLiteDatabase, id: string): Promise<{ draft: ReplyDraft | null; damaged?: string }> {
  const row = await db.getFirstAsync<{ key: string; value: string }>(
    'SELECT key, value FROM kv_store WHERE key IN (?, ?) ORDER BY key DESC LIMIT 1', prefix + id, 'follow-up:' + id);
  if (!row) return { draft: null };
  if (!row.key.startsWith(prefix)) return { draft: { text: row.value, images: [] } };
  let data: ReplyDraft;
  try { data = JSON.parse(row.value); }
  catch { return { draft: null, damaged: row.value }; }
  const text = typeof data?.text === 'string' ? data.text : '';
  const images = Array.isArray(data?.images) ? data.images.filter(validImage).slice(0, 5) : [];
  if (text === data?.text && Array.isArray(data.images) && images.length === data.images.length) return { draft: data };
  return { draft: text || images.length ? { text, images } : null, damaged: row.value };
}

export async function readReplyDraft(db: SQLiteDatabase, id: string) {
  const { draft, damaged } = await readStoredDraft(db, id);
  if (damaged !== undefined) throw new Error('invalid-reply-draft');
  return draft;
}

// Only the editor repairs drafts. Keep the original on device, and never
// replace a newer editor's changes or restore a draft after deletion.
export async function loadReplyDraft(db: SQLiteDatabase, id: string) {
  const { draft, damaged } = await readStoredDraft(db, id);
  if (damaged === undefined) return { draft, recovered: false };
  let recovered = false;
  await withWriteTransaction(db, async txn => {
    const moved = await txn.runAsync(
      `UPDATE kv_store SET key = ? WHERE key = ? AND value = ?
       AND EXISTS (SELECT 1 FROM entries WHERE id = ? AND deleted_at IS NULL)`,
      'reply-recovery-' + createId() + ':' + id, prefix + id, damaged, id);
    if (!moved.changes) return;
    if (draft) await txn.runAsync('INSERT INTO kv_store (key,value) VALUES (?,?)', prefix + id, JSON.stringify(draft));
    recovered = true;
  });
  return { draft: await readReplyDraft(db, id), recovered };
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
    if (next) {
      const result = await txn.runAsync(
        'INSERT INTO kv_store (key, value) SELECT ?, ? WHERE EXISTS (SELECT 1 FROM entries WHERE id=? AND deleted_at IS NULL)',
        prefix + id, JSON.stringify(next), id);
      if (!result.changes) throw new Error('entry-no-longer-available');
    }
  }, async () => JSON.stringify(await readReplyDraft(db, id)) === JSON.stringify(next));
  return next;
}

export async function includeReplyMedia(db: SQLiteDatabase, retained: Set<string>, id?: string) {
  const rows = await db.getAllAsync<{ value: string }>(
    `SELECT value FROM kv_store WHERE (key GLOB 'reply-draft:*' OR key GLOB 'reply-recovery-*:*')
     ${id === undefined ? '' : "AND substr(key, instr(key, ':') + 1) = ?"}`, id === undefined ? [] : [id]);
  for (const row of rows) {
    let data: ReplyDraft | null;
    try { data = JSON.parse(row.value); }
    catch { data = null; }
    if (Array.isArray(data?.images)) {
      for (const image of data.images) {
        for (const uri of [image?.uri, image?.pairedVideoUri, image?.thumbnailUri]) {
          if (typeof uri === 'string' && uri) retained.add(uri);
        }
      }
      continue;
    }
    // Even an incomplete JSON document may contain intact attachment paths.
    const path = /"(?:uri|pairedVideoUri|thumbnailUri)"\s*:\s*"((?:[^"\\]|\\.)*)(?:"|$)/g;
    for (let match = path.exec(row.value); match; match = path.exec(row.value)) {
      try { retained.add(JSON.parse('"' + match[1] + '"')); }
      catch { retained.add(match[1]); }
    }
  }
}
