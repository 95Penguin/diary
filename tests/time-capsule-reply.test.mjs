import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

import { createJournalExport, importJournalBackup } from '../src/database/backup-repository.ts';
import { migrateDatabase } from '../src/database/migrate.ts';
import { readCapsuleDraft, replaceCapsuleDraft } from '../src/database/time-capsule-draft.ts';
import * as repository from '../src/database/time-capsule-repository.ts';
import { createTestDatabase } from './sqlite-test-adapter.mjs';

const earlier = new Date('2024-01-01T00:00:00.000Z');
const later = new Date('2024-02-01T00:00:00.000Z');
const key = id => 'time-capsule-reply:' + id;

async function setup(t, path) {
  const db = createTestDatabase(path);
  t.after(() => db.close());
  await migrateDatabase(db);
  async function create(opened = true) {
    const id = await repository.createTimeCapsule(db, {
      title: '留给自己', content: '封存正文', openAt: later.toISOString(),
    }, earlier);
    if (opened) await repository.openTimeCapsule(db, id, later);
    return id;
  }
  const stored = async id => (await db.getFirstAsync('SELECT value FROM kv_store WHERE key = ?', key(id)))?.value;
  return { db, create, stored };
}

test('only opened capsules can read or save drafts, and trash never exposes a sealed letter', async t => {
  const { db, create, stored } = await setup(t);
  const id = await create(false);
  await repository.saveTimeCapsuleReplyDraft(db, id, '不会写入');
  assert.equal(await stored(id), undefined);
  await db.runAsync('INSERT INTO kv_store VALUES (?, ?)', key(id), '旧回应');
  assert.equal(await repository.readTimeCapsuleReplyDraft(db, id), null);
  await db.withTransactionAsync(() => repository.cleanupTimeCapsuleReplyDrafts(db));
  assert.equal(await stored(id), undefined);
  await repository.deleteTimeCapsule(db, id, earlier);
  for (const [now, status] of [[earlier, 'locked'], [later, 'ready']]) {
    const [deleted] = await repository.listDeletedTimeCapsules(db, now);
    assert.equal(deleted.status, status);
    assert.equal(deleted.content, '');
  }
});

test('drafts stay local and independent, and sending only clears the exact submitted draft atomically', async t => {
  const { db, create, stored } = await setup(t);
  const first = await create(), second = await create();
  const draft = '  新的回应\n还没写完  ';
  await repository.saveTimeCapsuleReplyDraft(db, first, draft);
  await repository.saveTimeCapsuleReplyDraft(db, second, '另一枚');
  assert.equal(await repository.readTimeCapsuleReplyDraft(db, first), draft);
  const backup = await createJournalExport(db, true);
  assert.equal(backup.drafts.length, 0);
  assert.equal(backup.timeCapsuleReplies.length, 0);
  assert.doesNotMatch(JSON.stringify(backup), /新的回应|另一枚/);
  await repository.createTimeCapsuleReply(db, first, '较早的文字');
  assert.equal(await stored(first), draft);
  await db.execAsync("CREATE TRIGGER fail_clear BEFORE DELETE ON kv_store BEGIN SELECT RAISE(ABORT, 'failed'); END;");
  await assert.rejects(repository.createTimeCapsuleReply(db, first, draft), /failed/);
  assert.equal(await stored(first), draft);
  assert.equal((await repository.getTimeCapsule(db, first)).replies.length, 1);
  await db.execAsync('DROP TRIGGER fail_clear');
  await repository.createTimeCapsuleReply(db, first, draft);
  assert.equal(await stored(first), undefined);
  assert.equal((await repository.getTimeCapsule(db, first)).replies.length, 2);
  assert.equal(await stored(second), '另一枚');
  await repository.saveTimeCapsuleReplyDraft(db, second, '  \n');
  assert.equal(await stored(second), undefined);
});

test('capsule replies distinguish a close error after commit from rollback of an identical reply', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'shishi-capsule-reply-'));
  const path = join(dir, 'test.db');
  const { db, create, stored } = await setup(t, path);
  t.after(() => rmSync(dir, { recursive: true }));
  const capsule = await create();
  const draft = '给自己的回应';
  let rollback = false;
  db.withExclusiveTransactionAsync = async task => {
    const writer = createTestDatabase(path);
    try {
      await writer.withExclusiveTransactionAsync(async txn => {
        await task(txn);
        if (rollback) throw new Error('commit failed');
      });
    } finally { writer.close(); }
    throw new Error('closeAsync failed');
  };
  await repository.saveTimeCapsuleReplyDraft(db, capsule, draft);
  const reply = await repository.createTimeCapsuleReply(db, capsule, draft);
  assert.equal(await stored(capsule), undefined);
  rollback = true;
  await repository.saveTimeCapsuleReplyDraft(db, capsule, draft);
  await assert.rejects(repository.createTimeCapsuleReply(db, capsule, draft), /commit failed/);
  assert.equal(await stored(capsule), draft);
  assert.deepEqual((await repository.getTimeCapsule(db, capsule)).replies.map(item => item.id), [reply]);
});

test('deletion, late writes, restore, permanent removal and expiry leave no reply drafts', async t => {
  const { db, create, stored } = await setup(t);
  const first = await create(), second = await create(), keep = await create();
  const draft = { title: '在写的信', content: '', openValue: '2030-01-01 12:00', reminderEnabled: false, images: [] };
  await replaceCapsuleDraft(db, null, draft);
  for (const id of [first, second, keep]) await repository.saveTimeCapsuleReplyDraft(db, id, '回应');
  await repository.deleteTimeCapsule(db, first, earlier);
  assert.equal((await repository.listDeletedTimeCapsules(db))[0].content, '封存正文');
  await repository.saveTimeCapsuleReplyDraft(db, first, '延迟写入');
  assert.equal(await stored(first), undefined);
  await assert.rejects(repository.createTimeCapsuleReply(db, first, '晚到的发送'), /not-opened/);
  await repository.restoreTimeCapsule(db, first);
  assert.equal(await repository.readTimeCapsuleReplyDraft(db, first), null);
  await db.runAsync('UPDATE time_capsules SET deleted_at = ? WHERE id IN (?, ?)', earlier.toISOString(), first, second);
  await repository.permanentlyDeleteTimeCapsule(db, second);
  assert.equal(await stored(second), undefined);
  await db.runAsync('INSERT INTO kv_store VALUES (?, ?)', key(first), '遗留草稿');
  await repository.cleanupExpiredTimeCapsules(db);
  assert.equal(await stored(first), undefined);
  assert.equal(await stored(keep), '回应');
  assert.deepEqual(await readCapsuleDraft(db), draft);
});

test('merging a backup clears only replies now sealed or deleted', async t => {
  const { db, create, stored } = await setup(t);
  const sealed = await create(), removed = await create(), keep = await create();
  for (const id of [sealed, removed, keep]) await repository.saveTimeCapsuleReplyDraft(db, id, '在写');
  const backup = await createJournalExport(db);
  const updatedAt = '2024-03-01T00:00:00.000Z';
  for (const capsule of backup.timeCapsules) {
    capsule.updatedAt = updatedAt;
    if (capsule.id === sealed) capsule.openedAt = null;
    if (capsule.id === removed) capsule.deletedAt = updatedAt;
  }
  await importJournalBackup(db, backup);
  assert.equal(await stored(sealed), undefined);
  assert.equal(await stored(removed), undefined);
  assert.equal(await stored(keep), '在写');
});

// Drive the actual hook with delayed reads, background events and rapid presses.
const source = readFileSync(new URL('../src/hooks/use-time-capsule-reply.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

function mount(db, id, submit, overrides = {}) {
  const state = [];
  let background, timer, blur, dispose;
  const mocks = {
    react: {
      useRef: current => ({ current }), useCallback: callback => callback,
      useEffect: effect => { dispose = effect(); },
      useState: initial => {
        const index = state.push(initial) - 1;
        return [initial, next => { state[index] = next; }];
      },
    },
    'react-native': { AppState: { addEventListener: (_, callback) => { background = callback; return { remove() {} }; } } },
    'expo-router': { useFocusEffect: effect => { blur = effect(); } },
    'expo-sqlite': { useSQLiteContext: () => db },
    '@/database/time-capsule-repository': { ...repository, ...overrides },
  };
  const api = {};
  vm.runInNewContext(compiled, {
    exports: api, require: name => mocks[name],
    setTimeout: callback => { timer = callback; return 1; }, clearTimeout: () => { timer = null; },
  });
  return {
    ...api.useTimeCapsuleReply(id, submit), text: () => state[0], save: () => timer?.(),
    background: () => background('background'), leave() { blur(); dispose(); },
  };
}

const tick = () => new Promise(resolve => setImmediate(resolve));

test('background and exit save without typing over a delayed restore, and remount recovers the draft', async t => {
  const { db, create, stored } = await setup(t);
  const id = await create();
  let resolveRead;
  const hook = mount(db, id, async () => false, {
    readTimeCapsuleReplyDraft: () => new Promise(resolve => { resolveRead = resolve; }),
  });
  hook.changeReply('现在写的');
  resolveRead('迟到的草稿');
  hook.background();
  await tick();
  assert.equal(hook.text(), '现在写的');
  assert.equal(await stored(id), '现在写的');
  hook.changeReply('离开前');
  hook.leave();
  await tick();
  const next = mount(db, id, async () => false);
  await tick();
  assert.equal(next.text(), '离开前');
  await next.sendReply();
  assert.equal(next.text(), '离开前');
  assert.equal(await stored(id), '离开前');
  next.leave();
});

test('double taps submit once, newer typing survives, and no timer resurrects a sent draft', async t => {
  const { db, create, stored } = await setup(t);
  const id = await create();
  const calls = [];
  let complete;
  const hook = mount(db, id, async content => {
    calls.push(content);
    if (calls.length === 1) await new Promise(resolve => { complete = resolve; });
    await repository.createTimeCapsuleReply(db, id, content);
    return true;
  });
  hook.changeReply('第一条');
  const sending = hook.sendReply();
  await hook.sendReply();
  await tick();
  assert.deepEqual(calls, ['第一条']);
  hook.changeReply('第二条');
  await hook.save();
  complete();
  await sending;
  assert.equal(hook.text(), '第二条');
  assert.equal(await stored(id), '第二条');
  await hook.sendReply();
  hook.leave();
  await tick();
  assert.deepEqual(calls, ['第一条', '第二条']);
  assert.equal(hook.text(), '');
  assert.equal(await stored(id), undefined);
});

test('a failed autosave keeps the text for retry and does not publish an ambiguous response', async t => {
  const { db, create, stored } = await setup(t);
  const id = await create();
  let attempts = 0;
  const calls = [];
  const hook = mount(db, id, async content => { calls.push(content); return false; }, {
    saveTimeCapsuleReplyDraft: async (...args) => {
      if (++attempts === 1) throw new Error('busy');
      return repository.saveTimeCapsuleReplyDraft(...args);
    },
  });
  hook.changeReply('保留并重试');
  await hook.sendReply();
  assert.deepEqual(calls, []);
  assert.equal(hook.text(), '保留并重试');
  hook.retry();
  await tick();
  assert.equal(await stored(id), '保留并重试');
  hook.leave();
});
