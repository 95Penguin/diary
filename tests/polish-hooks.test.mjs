import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { createTestDatabase } from './sqlite-test-adapter.mjs';
import { migrateDatabase } from '../src/database/migrate.ts';
import { createEntry } from '../src/database/journal-repository.ts';
import * as drafts from '../src/database/follow-up-draft.ts';

const settle = () => new Promise(resolve => setImmediate(resolve));

// Keep hook state between renders and explicitly advance the debounce timer.
function mount(name, db) {
  const slots = [], effects = [], popped = [];
  let index, beforeRemove, timer, background;
  function slot(initial) {
    const i = index++;
    return slots[i] ??= { current: initial };
  }
  function memoCallback(fn, deps) {
    const ref = slot();
    if (!ref.deps || !deps.every((d, i) => Object.is(d, ref.deps[i]))) {
      ref.deps = deps;
      ref.current = fn;
    }
    return ref.current;
  }
  function useEffect(fn, deps) {
    const previous = slot();
    const next = memoCallback(fn, deps);
    if (previous.current !== next) {
      previous.current = next;
      effects.push(() => { previous.cleanup?.(); previous.cleanup = next(); });
    }
  }
  const modules = {
    react: {
      useRef: slot, useEffect, useCallback: memoCallback,
      useState(initial) {
        const ref = slot(initial);
        return [ref.current, value => { ref.current = typeof value === 'function' ? value(ref.current) : value; }];
      },
    },
    'expo-router': {
      useFocusEffect: fn => useEffect(fn, [fn]),
      useNavigation: () => ({ dispatch: action => popped.push(action), isFocused: () => true }),
    },
    'expo-router/react-navigation': { usePreventRemove: (active, fn) => { beforeRemove = active && fn; } },
    'react-native': { AppState: { addEventListener: (_, fn) => { background = fn; return { remove() {} }; } } },
    'expo-sqlite': { useSQLiteContext: () => db },
    '@/database/follow-up-draft': drafts,
    '@/utils/app-error-log': { recordAppError() {} },
  };
  const source = readFileSync(new URL('../src/hooks/' + name + '.ts', import.meta.url), 'utf8');
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const api = {};
  vm.runInNewContext(code, {
    exports: api, require: id => modules[id], Error,
    setTimeout(fn) { timer = fn; return fn; },
    clearTimeout(fn) { if (timer === fn) timer = null; },
  });
  return {
    render(...args) {
      index = 0;
      const result = Object.values(api)[0](...args);
      effects.splice(0).forEach(fn => fn());
      return result;
    },
    popped,
    back() { beforeRemove({ data: { action: 'back' } }); },
    background() { background('background'); },
    async tick() { const fn = timer; timer = null; fn?.(); await settle(); },
  };
}

test('reply saves on immediate back only once, blocks busy back and recovers after a conflict', async t => {
  const db = createTestDatabase();
  t.after(() => db.close());
  await migrateDatabase(db);
  const id = await createEntry(db, { content: '日记', occurredAt: new Date().toISOString() });
  const ui = mount('use-reply-draft', db);
  const render = () => ui.render(id, false);
  render();
  await settle();
  render().change({ text: '第一版' });
  render();
  ui.back();
  ui.back();
  assert.deepEqual(ui.popped, []);
  await settle();
  assert.deepEqual(ui.popped, ['back']);
  const original = await drafts.readReplyDraft(db, id);
  assert.equal(original.text, '第一版');
  ui.render(id, true);
  ui.back();
  await settle();
  assert.deepEqual(ui.popped, ['back']);
  await drafts.saveReplyDraft(db, id, original, { text: '另一页', images: [] });
  render().change({ text: '未保存' });
  ui.background();
  await settle();
  assert.equal(render().state, 'conflict');
  assert.equal(render().draft.text, '未保存');
  render().reload();
  render();
  await settle();
  assert.equal(render().draft.text, '另一页');
  assert.equal(await render().flush(), true);
  render().change({ text: '新内容' });
  ui.background();
  await settle();
  assert.equal((await drafts.readReplyDraft(db, id)).text, '新内容');
});

test('failed next page retries once, changed data refreshes the same depth and stale results cannot win', async () => {
  const ui = mount('use-paged-list');
  let revision = 1;
  let fail = true;
  const calls = [];
  const read = async cursor => {
    calls.push(cursor);
    if (cursor && fail) throw Error('failed');
    return { items: [cursor ? 2 : revision], next: cursor ? null : 'more' };
  };
  const render = () => ui.render(read, 0, revision);
  render();
  await ui.tick();
  render().more();
  await settle();
  assert.equal(render().error, true);
  assert.deepEqual(Array.from(render().items), [1]);
  fail = false;
  const page = render();
  await Promise.all([page.retry(), page.retry()]);
  assert.deepEqual(calls, [null, 'more', 'more']);
  assert.deepEqual(Array.from(render().items), [1, 2]);
  revision = 3;
  render();
  await ui.tick();
  assert.deepEqual(Array.from(render().items), [3, 2]);
  const slow = Promise.withResolvers();
  ui.render(() => slow.promise, 0, revision);
  await ui.tick();
  const fresh = async () => ({ items: [4], next: null });
  assert.deepEqual(Array.from(ui.render(fresh, 0, revision).previousItems), [3, 2]);
  await ui.tick();
  slow.resolve({ items: [5], next: null });
  await settle();
  assert.deepEqual(Array.from(ui.render(fresh, 0, revision).items), [4]);
});

test('concurrent media taps start one task and a failure releases the guard', async () => {
  const ui = mount('use-media-task');
  const result = Promise.withResolvers();
  const { run } = ui.render();
  const active = run(() => result.promise);
  await run(() => assert.fail('concurrent task'));
  assert.equal(ui.render().busy, true);
  result.reject(Error('cancelled'));
  await assert.rejects(active, /cancelled/);
  assert.equal(ui.render().busy, false);
  await run(async () => assert.equal(ui.render().busy, true));
});
