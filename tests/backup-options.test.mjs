import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import * as queue from '../src/utils/backup-operation.ts';
import { createTestDatabase } from './sqlite-test-adapter.mjs';
import { migrateDatabase } from '../src/database/migrate.ts';
import { createJournalExport } from '../src/database/journal-repository.ts';

test('ZIP password stays out of exports, rotates safely and cannot silently downgrade', async (t) => {
  const db = createTestDatabase();
  t.after(() => db.close());
  await migrateDatabase(db);
  const keys = new Map();
  let locked = false;
  const store = {
    setItemAsync: async (key, value) => keys.set(key, value),
    getItemAsync: async (key) => locked ? null : keys.get(key),
    deleteItemAsync: async (key) => keys.delete(key),
  };
  const source = readFileSync(new URL('../src/utils/backup-options.ts', import.meta.url), 'utf8');
  const api = {};
  vm.runInNewContext(ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports: api, Error, require: (id) => id === 'expo-secure-store' ? store : queue });
  assert.equal((await api.getBackupOptions(db)).encrypted, false);
  assert.equal((await api.getBackupPolicy(db)).includeDrafts, false);
  await assert.rejects(api.updateBackupOptions(db, { password: 'short' }), /password-invalid/);
  const password = 'test-backup-secret';
  await Promise.all([api.updateBackupOptions(db, { password }), api.updateBackupOptions(db, { includeDrafts: true })]);
  assert.equal((await api.getBackupPolicy(db)).password, password);
  assert.equal((await api.getBackupPolicy(db)).includeDrafts, true);
  assert.ok(!JSON.stringify(await db.getAllAsync('SELECT * FROM kv_store')).includes(password));
  assert.ok(!JSON.stringify(await createJournalExport(db, true)).includes(password));
  locked = true;
  await assert.rejects(api.getBackupPolicy(db), /password-unavailable/);
  await assert.rejects(api.updateBackupOptions(db, { password: 'new-backup-secret' }), /password-unavailable/);
  locked = false;
  assert.equal(keys.size, 1);
  assert.equal((await api.getBackupPolicy(db)).password, password);
  await api.updateBackupOptions(db, { password: 'new-backup-secret' });
  assert.equal(keys.size, 1);
  assert.equal((await api.getBackupPolicy(db)).password, 'new-backup-secret');
  await api.updateBackupOptions(db, { password: null });
  assert.equal(keys.size, 0);
  assert.equal((await api.getBackupPolicy(db)).password, undefined);
  await db.runAsync("UPDATE kv_store SET value = 'bad' WHERE key = 'zip-backup-options'");
  await assert.rejects(api.getBackupPolicy(db), /options-invalid/);
});
