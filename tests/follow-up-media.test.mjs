import assert from 'node:assert/strict';
import test from 'node:test';

import { runDataHealthCheck } from '../src/database/data-health.ts';
import {
  createEntry, createFollowUpWithImages, createJournalExport, deleteEntry, deleteFollowUp,
  getEntry, getJournalStats, importJournalBackup, listReferencedMediaUris, restoreEntry,
  saveMediaMetadata, updateFollowUpWithImages,
} from '../src/database/journal-repository.ts';
import { journalMediaQuery, removeMissingLibraryMediaReference } from '../src/database/media-maintenance.ts';
import { migrateDatabase } from '../src/database/migrate.ts';
import { createTestDatabase } from './sqlite-test-adapter.mjs';

const image = {
  uri: 'file:///a.jpg', width: 80, height: 80, mediaType: 'image',
  pairedVideoUri: 'file:///a.mov', thumbnailUri: 'file:///a-small.jpg',
};
const paths = [image.uri, image.pairedVideoUri, image.thumbnailUri];
const other = { uri: 'file:///b.jpg', width: 80, height: 80, mediaType: 'image' };

async function setup(t) {
  const db = createTestDatabase();
  t.after(() => db.close());
  await migrateDatabase(db);
  const id = await createEntry(db, { content: '日记', occurredAt: '2026-01-02T03:04:05.000Z' });
  return { db, id };
}

test('a deleted reply releases its files atomically without reporting missing media', async t => {
  const { db, id } = await setup(t);
  const reply = await createFollowUpWithImages(db, id, '后续', [image]);
  await db.execAsync("CREATE TRIGGER interrupt BEFORE DELETE ON follow_up_images BEGIN SELECT RAISE(ABORT,'interrupted'); END");
  await assert.rejects(deleteFollowUp(db, reply), /interrupted/);
  assert.equal((await getEntry(db, id)).followUps[0].images[0].uri, image.uri);
  await db.execAsync('DROP TRIGGER interrupt');
  assert.deepEqual(new Set(await deleteFollowUp(db, reply)), new Set(paths));
  assert.deepEqual(await deleteFollowUp(db, reply), []);
  assert.equal((await db.getFirstAsync('SELECT COUNT(*) AS n FROM follow_up_images')).n, 0);
  assert.equal((await runDataHealthCheck(db, () => false)).missingMediaFiles, 0);
  assert.equal((await createJournalExport(db)).followUps[0].id, reply);
});

test('storage and health ignore historical deleted reply files but retain restorable media', async t => {
  const { db, id } = await setup(t);
  const gone = await createFollowUpWithImages(db, id, '已删除', [other]);
  await db.runAsync("UPDATE follow_ups SET deleted_at = '2025-01-01' WHERE id = ?", gone);
  const keep = await createFollowUpWithImages(db, id, '可恢复', [image]);
  const attachmentId = (await getEntry(db, id)).followUps[0].images[0].id;
  await deleteEntry(db, id);
  assert.deepEqual(await deleteFollowUp(db, keep), []);
  await assert.rejects(updateFollowUpWithImages(db, keep, '过期修改', []), /no-longer-available/);
  await assert.rejects(removeMissingLibraryMediaReference(db, 'followUp', attachmentId), /no-longer-available/);
  assert.deepEqual(new Set(await listReferencedMediaUris(db)), new Set(paths));
  assert.deepEqual((await db.getAllAsync(journalMediaQuery)).map(row => row.uri), [image.uri]);
  const report = await runDataHealthCheck(db, uri => uri === image.uri);
  assert.equal(report.referencedMediaFiles, 2);
  assert.equal(report.missingMediaFiles, 1);
  await restoreEntry(db, id);
  assert.equal((await getEntry(db, id)).followUps[0].images[0].pairedVideoUri, image.pairedVideoUri);
});

test('a stale media preview cannot unlink files after the parent entry was trashed', async t => {
  const { db, id } = await setup(t);
  await db.runAsync('INSERT INTO entry_images (id, entry_id, uri, created_at) VALUES (?, ?, ?, ?)',
    'preview', id, image.uri, new Date().toISOString());
  await deleteEntry(db, id);
  await assert.rejects(removeMissingLibraryMediaReference(db, 'entry', 'preview', image.uri), /no-longer-available/);
  await restoreEntry(db, id);
  assert.equal((await getEntry(db, id)).images[0].uri, image.uri);
});

test('removing or editing one reply never unlinks shared media or its metadata', async t => {
  const { db, id } = await setup(t);
  const first = await createFollowUpWithImages(db, id, '甲', [image]);
  const second = await createFollowUpWithImages(db, id, '乙', [image]);
  const last = await createFollowUpWithImages(db, id, '丙', [image]);
  await saveMediaMetadata(db, image.uri, { capturedAt: null, mimeType: 'image/jpeg', originalFilename: 'a.jpg' });
  assert.deepEqual(await updateFollowUpWithImages(db, first, '改', []), []);
  assert.deepEqual(await deleteFollowUp(db, second), []);
  assert.equal((await db.getFirstAsync('SELECT COUNT(*) AS n FROM media_metadata')).n, 1);
  assert.deepEqual(new Set(await deleteFollowUp(db, last)), new Set(paths));
  assert.equal((await db.getFirstAsync('SELECT COUNT(*) AS n FROM media_metadata')).n, 0);
});

test('a missing attachment can be detached only if the reply still has content', async t => {
  const { db, id } = await setup(t);
  const reply = await createFollowUpWithImages(db, id, '', [image, other]);
  const [a, b] = (await getEntry(db, id)).followUps[0].images;
  const remove = (media, uri = media.uri) => removeMissingLibraryMediaReference(db, 'followUp', media.id, uri);
  await assert.rejects(remove(b, 'file:///old.jpg'), /media-reference-changed/);
  assert.deepEqual(await remove(b), [other.uri]);
  await assert.rejects(remove(a), /follow-up-content-required/);
  assert.equal((await getEntry(db, id)).followUps[0].images.length, 1);
  await updateFollowUpWithImages(db, reply, '原图已失效', [a]);
  assert.deepEqual(new Set(await remove(a)), new Set(paths));
  const saved = (await getEntry(db, id)).followUps[0];
  assert.equal(saved.content, '原图已失效');
  assert.deepEqual(saved.images, []);
});

test('an imported reply on a trashed diary counts only after the diary is restored', async t => {
  const { db, id } = await setup(t);
  const backup = await createJournalExport(db);
  const stamp = backup.entries[0].createdAt;
  backup.followUps.push({ id: 'reply', entryId: id, content: '更新', createdAt: stamp, updatedAt: stamp, deletedAt: null });
  await deleteEntry(db, id);
  await importJournalBackup(db, backup);
  assert.equal((await getJournalStats(db)).followUps, 0);
  await restoreEntry(db, id);
  assert.equal((await getJournalStats(db)).followUps, 1);
});
