import type { SQLiteDatabase } from 'expo-sqlite';
import { parseLocalDateTime } from '../utils/date.ts';
import { saveMediaMetadata } from './journal-repository.ts';
import { replaceCapsuleDraft, type CapsuleDraft } from './time-capsule-draft.ts';
import { createTimeCapsule, insertTimeCapsuleImages } from './time-capsule-repository.ts';
import { withWriteTransaction } from './write-transaction.ts';

// Copying files and requesting notification permission happen outside this transaction.
// The exact draft is consumed once, or it survives with all its attachments for retry.
export async function sealTimeCapsule(db: SQLiteDatabase, draft: CapsuleDraft, now = new Date()) {
  const openAt = parseLocalDateTime(draft.openValue);
  if (!openAt || Date.parse(openAt) <= now.getTime()) throw new Error('capsule-open-time-must-be-future');
  let id = '';
  await withWriteTransaction(db, async txn => {
    await replaceCapsuleDraft(txn, draft, null);
    id = await createTimeCapsule(txn, {
      title: draft.title, content: draft.content, openAt, notificationEnabled: draft.reminderEnabled,
    }, now);
    await insertTimeCapsuleImages(txn, id, draft.images, now);
    for (const image of draft.images) await saveMediaMetadata(txn, image.uri, image.metadata);
  });
  return { id, openAt };
}
