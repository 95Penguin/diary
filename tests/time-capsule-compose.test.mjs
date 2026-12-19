import assert from 'node:assert/strict';
import test from 'node:test';

import { createJournalExport } from '../src/database/backup-repository.ts';
import { listReferencedMediaUris } from '../src/database/media-maintenance.ts';
import { migrateDatabase } from '../src/database/migrate.ts';
import { sealTimeCapsule } from '../src/database/seal-time-capsule.ts';
import { hasCapsuleDraft, readCapsuleDraft, replaceCapsuleDraft } from '../src/database/time-capsule-draft.ts';
import { getTimeCapsule, listTimeCapsules, openTimeCapsule } from '../src/database/time-capsule-repository.ts';
import { capsuleOpenValue } from '../src/utils/date.ts';
import { createTestDatabase } from './sqlite-test-adapter.mjs';

const now = new Date(2026, 0, 31, 8, 5);
const photo = {
  uri: 'file:///capsule.jpg', width: 800, height: 400, mediaType: 'image', duration: null,
  pairedVideoUri: 'file:///capsule.mov', thumbnailUri: 'file:///thumb.jpg',
  metadata: { capturedAt: now.toISOString(), mimeType: 'image/jpeg', originalFilename: 'letter.jpg' },
};
const draft = {
  title: '未来的信', content: '只留在草稿里的文字', openValue: '2026-02-28 08:05',
  reminderEnabled: true, images: [photo],
};

async function setup(t) {
  const db = createTestDatabase();
  t.after(() => db.close());
  await migrateDatabase(db);
  await replaceCapsuleDraft(db, null, draft);
  return db;
}

test('capsule shortcuts keep the local time and clamp month ends', () => {
  assert.equal(capsuleOpenValue(1, now), '2026-02-28 08:05');
  assert.equal(capsuleOpenValue(1, new Date(2024, 0, 31, 23, 45)), '2024-02-29 23:45');
  assert.equal(capsuleOpenValue(12, new Date(2024, 1, 29, 23, 45)), '2025-02-28 23:45');
  assert.equal(capsuleOpenValue(6, new Date(2026, 7, 31, 20, 0)), '2027-02-28 20:00');
});

test('unsealed draft keeps all local media and stays out of journal exports including drafts', async t => {
  const db = await setup(t);
  assert.equal(await hasCapsuleDraft(db), true);
  assert.deepEqual(await readCapsuleDraft(db), draft);
  assert.deepEqual(new Set(await listReferencedMediaUris(db)), new Set([photo.uri, photo.pairedVideoUri, photo.thumbnailUri]));
  const backup = JSON.stringify(await createJournalExport(db, true));
  for (const value of [draft.title, draft.content, photo.uri, photo.pairedVideoUri, photo.thumbnailUri]) {
    assert.equal(backup.includes(value), false);
  }
  await replaceCapsuleDraft(db, draft, null);
  assert.equal(await hasCapsuleDraft(db), false);
  assert.deepEqual(await listReferencedMediaUris(db), []);
});

test('failed attachment or metadata write rolls back the entire seal and allows one retry', async t => {
  const db = await setup(t);
  for (const table of ['time_capsule_images', 'media_metadata']) {
    await db.execAsync(`CREATE TRIGGER fail_write BEFORE INSERT ON ${table}
      BEGIN SELECT RAISE(ABORT, 'test-write-failed'); END;`);
    await assert.rejects(sealTimeCapsule(db, draft, now), /test-write-failed/);
    assert.deepEqual(await readCapsuleDraft(db), draft);
    assert.deepEqual(await listTimeCapsules(db, now), []);
    assert.deepEqual(await db.getAllAsync('SELECT id FROM time_capsule_images'), []);
    await db.execAsync('DROP TRIGGER fail_write');
  }
  const { id, openAt } = await sealTimeCapsule(db, draft, now);
  assert.equal(openAt, new Date(2026, 1, 28, 8, 5).toISOString());
  assert.equal(await readCapsuleDraft(db), null);
  await assert.rejects(sealTimeCapsule(db, draft, now), /capsule-draft-changed/);
  await assert.rejects(replaceCapsuleDraft(db, draft, draft), /capsule-draft-changed/);
  const backup = await createJournalExport(db, true);
  assert.equal(backup.timeCapsules.length, 1);
  assert.equal(backup.timeCapsules[0].id, id);
  assert.equal(backup.timeCapsuleImages.length, 1);
  assert.equal(backup.timeCapsuleImages[0].pairedVideoLocalUri, photo.pairedVideoUri);
  assert.deepEqual(backup.mediaMetadata, [{ id: backup.timeCapsuleImages[0].id, source: 'timeCapsule', ...photo.metadata }]);
  assert.equal((await getTimeCapsule(db, id, now)).content, '');
  assert.equal(await openTimeCapsule(db, id, new Date(openAt)), true);
  const opened = await getTimeCapsule(db, id, new Date(openAt));
  assert.equal(opened.content, draft.content);
  assert.equal(opened.images[0].uri, photo.uri);
});

test('expired date or a stale editor cannot consume or overwrite a newer draft', async t => {
  const db = await setup(t);
  await assert.rejects(sealTimeCapsule(db, draft, new Date(2026, 1, 28, 8, 5)), /open-time-must-be-future/);
  const newer = { ...draft, title: '修改后的信' };
  await replaceCapsuleDraft(db, draft, newer);
  await assert.rejects(sealTimeCapsule(db, draft, now), /capsule-draft-changed/);
  await assert.rejects(replaceCapsuleDraft(db, draft, null), /capsule-draft-changed/);
  await assert.rejects(replaceCapsuleDraft(db, null, draft), /capsule-draft-changed/);
  assert.deepEqual(await readCapsuleDraft(db), newer);
  assert.deepEqual(await listTimeCapsules(db, now), []);
});
