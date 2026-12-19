import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';
import * as fflate from 'fflate';
import * as drafts from '../src/utils/backup-drafts.ts';
import * as validation from '../src/utils/backup-archive-validation.ts';
import * as retention from '../src/utils/snapshot-retention.ts';
import * as parser from '../src/utils/backup-import.ts';
import { createTestDatabase } from './sqlite-test-adapter.mjs';
import { migrateDatabase } from '../src/database/migrate.ts';
import { createJournalExport, saveDraft, listDrafts, importJournalBackup } from '../src/database/journal-repository.ts';

// Use a real AES ZIP implementation in place of the phone bridge. Only synthetic
// test credentials and files are passed to 7zz. No device or network is needed.
const has7zip = spawnSync('7zz', ['i'], { stdio: 'ignore' }).status === 0;
function bridge(root, availableDiskSpace) {
  class Item {
    constructor(parent, ...parts) {
      const value = parent.uri ?? parent;
      this.path = join(value.startsWith('file://') ? fileURLToPath(value) : value, ...parts);
      this.uri = pathToFileURL(this.path).href;
      this.name = basename(this.path);
    }
    get exists() { return existsSync(this.path); }
    delete() { rmSync(this.path, { recursive: true }); }
  }
  class Directory extends Item {
    create() { mkdirSync(this.path, { recursive: true }); }
    list() { return readdirSync(this.path).map((name) => new File(this, name)); }
  }
  class File extends Item {
    get parentDirectory() { return new Directory(dirname(this.path)); }
    get size() { return statSync(this.path).size; }
    create() { writeFileSync(this.path, ''); }
    write(text) { writeFileSync(this.path, text); }
    async text() { return readFileSync(this.path, 'utf8'); }
    async copy(target) { copyFileSync(this.path, target.path); }
  }
  const run = (args, cwd = root) => execFileSync('7zz', args, { cwd, encoding: 'utf8', stdio: 'pipe' });
  const extract = (source, target, password, entries) => run(['x', '-y', '-o' + target, '-p' + password, source, ...entries]);
  const zip = {
    EncryptionMethods: { AES_256: 'AES-256' }, NO_COMPRESSION: 0,
    zip: (source, target) => run(['a', '-tzip', '-mx=0', target, '.'], source),
    zipWithPassword: (source, target, password, method) => {
      assert.equal(method, 'AES-256');
      run(['a', '-tzip', '-mx=0', '-mem=AES256', '-p' + password, target, '.'], source);
    },
    unzip: (source, target, options) => extract(source, target, 'unused', options.entries),
    unzipWithPassword: extract,
    listContents: (source) => run(['l', '-slt', '-ba', source]).trim().split(/\r?\n\r?\n/).map((block) => {
      const row = Object.fromEntries(block.split(/\r?\n/).map((line) => line.split(' = ')));
      return { path: row.Path, isDirectory: row.Folder === '+', size: Number(row.Size),
        compressedSize: Number(row['Packed Size']), isEncrypted: row.Encrypted === '+', method: row.Method };
    }),
  };
  let copied = 0;
  const modules = {
    'expo-file-system': { File, Directory, Paths: { cache: root, document: root, availableDiskSpace } },
    fflate, 'react-native-zip-archive': zip, './backup-drafts': drafts, './snapshot-retention': retention,
    '@/utils/backup-archive-validation': validation, '@/utils/backup-import': parser,
    '@/utils/image-storage': {
      persistJournalImage: async (uri) => {
        const target = new File(root, 'saved-' + ++copied);
        await new File(uri).copy(target);
        return target.uri;
      },
      deleteJournalImage: (uri) => new File(uri).delete(),
    },
  };
  const api = {};
  const source = readFileSync(new URL('../src/utils/backup-zip.native.ts', import.meta.url), 'utf8');
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports: api, Error, require: (id) => modules[id] });
  return { api, zip, File };
}

test('plain archives and encrypted drafts survive inspection, snapshots and restore', { skip: !has7zip }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), '拾时 test-'));
  t.after(() => rmSync(root, { recursive: true }));
  const { api, zip, File } = bridge(root);
  const db = createTestDatabase();
  const target = createTestDatabase();
  t.after(() => { db.close(); target.close(); });
  await migrateDatabase(db);
  await migrateDatabase(target);
  const photo = new File(root, '旧照片.jpg');
  const video = new File(root, '配对.mov');
  photo.write('photo-test-bytes');
  video.write('paired-video-test-bytes');
  const content = '仅用于草稿迁移测试';
  await saveDraft(db, { id: 'draft', content, tags: [], weather: null, mood: null,
    latitude: null, longitude: null, locationName: null, occurredAt: '2024-07-02T04:00:00Z', updatedAt: '2024-07-02T04:00:00Z',
    images: [{ uri: photo.uri, width: 320, height: 240, mediaType: 'livePhoto', pairedVideoUri: video.uri }] });
  const plain = await api.createZipBackupFile(await createJournalExport(db));
  assert.equal((await api.inspectZipBackupFile(plain.uri)).version, 16);
  assert.equal((await api.materializeZipBackupFile(plain.uri)).backup.drafts, undefined);
  const password = 'test-password-1234';
  const source = await createJournalExport(db, true);
  await assert.rejects(api.inspectZipBackupFile(plain.uri, password), /backup-encryption-failed/);
  await assert.rejects(api.createZipBackupFile(source, undefined, ''), /password-unavailable/);
  const archive = await api.createZipBackupFile(source, undefined, password);
  assert.equal(archive.missingMedia, 0);
  const bytes = readFileSync(fileURLToPath(archive.uri));
  for (const secret of [content, password, 'photo-test-bytes', 'paired-video-test-bytes']) assert.ok(!bytes.includes(secret));
  const files = zip.listContents(fileURLToPath(archive.uri)).filter((entry) => !entry.isDirectory);
  assert.equal(files.length, 3);
  assert.ok(files.every((entry) => entry.isEncrypted && entry.method.includes('AES-256')));
  await assert.rejects(api.inspectZipBackupFile(archive.uri), /password-required/);
  await assert.rejects(api.inspectZipBackupFile(archive.uri, 'wrong'), /password-or-damage/);
  const manifest = await api.inspectZipBackupFile(archive.uri, password, true);
  assert.equal(manifest.drafts[0].images[0].uri, 'media/drafts/0-0/primary.jpg');
  assert.ok(!JSON.stringify(manifest).includes(photo.uri));
  const snapshot = await api.storeRecoverySnapshotFile(archive.uri, 3, null, password);
  const restored = await api.materializeZipBackupFile(snapshot.uri, undefined, password);
  assert.equal(restored.createdUris.length, 2);
  await importJournalBackup(target, restored.backup);
  const [draft] = await listDrafts(target);
  assert.equal(draft.content, content);
  assert.equal(await new File(draft.images[0].uri).text(), 'photo-test-bytes');
  assert.equal(await new File(draft.images[0].pairedVideoUri).text(), 'paired-video-test-bytes');
  const extract = zip.unzipWithPassword;
  zip.unzipWithPassword = (...args) => {
    extract(...args);
    if (args[3].includes('media/drafts/0-0/paired.mov')) {
      writeFileSync(join(args[1], 'media/drafts/0-0/paired.mov'), 'short');
    }
  };
  await assert.rejects(api.inspectZipBackupFile(archive.uri, password, true), /missing-backup-media/);
  await assert.rejects(api.materializeZipBackupFile(archive.uri, undefined, password), /missing-backup-media/);
  assert.equal(readdirSync(root).filter((name) => name.startsWith('saved-')).length, 2);
  zip.unzipWithPassword = extract;
  video.delete();
  await assert.rejects(api.createZipBackupFile(source, undefined, password), /missing-draft-media/);
  assert.ok(!readdirSync(root).some((name) => /^backup-(create|restore)-/.test(name)));
  const list = zip.listContents;
  zip.listContents = (path) => list(path).map((entry) => entry.path.endsWith('.mov') ? { ...entry, isEncrypted: false } : entry);
  await assert.rejects(api.inspectZipBackupFile(archive.uri, password), /invalid-backup/);
});

test('manual links and removals survive plain and encrypted ZIPs with and without drafts', { skip: !has7zip }, async t => {
  const root = mkdtempSync(join(tmpdir(), 'shishi-links-'));
  t.after(() => rmSync(root, { recursive: true }));
  const { api, File } = bridge(root);
  const db = createTestDatabase();
  t.after(() => db.close());
  await migrateDatabase(db);
  const stamp = '2026-10-15T06:20:00.000Z';
  for (const id of ['a', 'b', 'c']) {
    await db.runAsync('INSERT INTO entries(id, content, occurred_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      id, '测试 ' + id, stamp, stamp, stamp);
  }
  await db.runAsync("INSERT INTO entry_links VALUES ('a','b',?,0),('a','c',?,1)", stamp, stamp);
  await saveDraft(db, { id: 'draft', content: '未发布', tags: [], weather: null, mood: null, images: [],
    latitude: null, longitude: null, locationName: null, occurredAt: stamp, updatedAt: stamp });
  const modules = {
    'expo-file-system': { File }, './backup-zip': api, './backup-drafts': drafts,
    '@/database/journal-repository': { createJournalExport },
  };
  const helpers = {};
  const source = readFileSync(new URL('../src/utils/verified-backup.ts', import.meta.url), 'utf8');
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports: helpers, Error, require: id => modules[id] });

  for (const includeDrafts of [false, true]) {
    const target = createTestDatabase();
    t.after(() => target.close());
    await migrateDatabase(target);
    const password = includeDrafts ? 'test-links-password' : undefined;
    const archive = await helpers.verifiedBackup(db, undefined, { includeDrafts, password });
    const { backup } = await api.materializeZipBackupFile(archive.uri, undefined, password);
    assert.equal(backup.version, 18);
    assert.equal(backup.drafts?.length ?? 0, Number(includeDrafts));
    assert.equal((await importJournalBackup(target, backup)).updatedEntryLinks, 2);
    assert.deepEqual((await createJournalExport(target)).entryLinks, [
      { leftId: 'a', rightId: 'b', updatedAt: stamp, deleted: false },
      { leftId: 'a', rightId: 'c', updatedAt: stamp, deleted: true },
    ]);
  }
  const inspect = api.inspectZipBackupFile;
  api.inspectZipBackupFile = async (...args) => {
    const result = await inspect(...args);
    result.entryLinks[1].deleted = false;
    return result;
  };
  await assert.rejects(helpers.verifiedBackup(db, undefined, { includeDrafts: false }), /backup-verification-failed/);
});

test('50k entries and a >32 MiB manifest survive real ZIP export, inspection and restore staging', { skip: !has7zip }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shishi-large-'));
  t.after(() => rmSync(root, { recursive: true }));
  const db = createTestDatabase();
  t.after(() => db.close());
  await migrateDatabase(db);
  await db.runAsync(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<50000)
    INSERT INTO entries(id, content, occurred_at, created_at, updated_at)
    SELECT 'item-' || n, ?, '2026-01-01T10:00:00.000Z', '2026-01-01T10:00:00.000Z', '2026-01-01T10:00:00.000Z' FROM seq`, '记'.repeat(200));
  const { api } = bridge(root);
  const archive = await api.createZipBackupFile(await createJournalExport(db));
  assert.ok(archive.size > 32 * 1024 * 1024);
  assert.equal((await api.inspectZipBackupFile(archive.uri)).entries.length, 50000);
  await assert.rejects(bridge(root, 16).api.inspectZipBackupFile(archive.uri), /space-insufficient/);
  const result = await api.materializeZipBackupFile(archive.uri);
  assert.equal(result.backup.entries.length, 50000);
  assert.equal(result.backup.entries.at(-1).content, '记'.repeat(200));
  const restored = createTestDatabase();
  t.after(() => restored.close());
  await migrateDatabase(restored);
  const merged = await importJournalBackup(restored, result.backup);
  assert.equal(merged.createdEntries, 50000);
  const counts = await restored.getFirstAsync('SELECT COUNT(*) AS n FROM entries WHERE content = ?', '记'.repeat(200));
  assert.equal(counts.n, 50000);
  const again = await importJournalBackup(restored, result.backup);
  assert.equal(again.createdEntries + again.updatedEntries, 0);
});
