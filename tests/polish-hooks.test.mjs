import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import * as jsx from 'react/jsx-runtime';
import ts from 'typescript';
import { createTestDatabase } from './sqlite-test-adapter.mjs';
import { migrateDatabase } from '../src/database/migrate.ts';
import * as journal from '../src/database/journal-repository.ts';
import * as drafts from '../src/database/follow-up-draft.ts';
import * as dates from '../src/utils/date.ts';
import * as text from '../src/utils/text.ts';

const settle = () => new Promise(resolve => setImmediate(resolve));

// Keep hook state between renders and explicitly advance the debounce timer.
function mount(target, db) {
  const slots = [], effects = [], popped = [];
  let focused = true;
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
      useFocusEffect(fn) {
        const active = focused;
        useEffect(() => { if (active) return fn(); }, [fn, active]);
      },
      useNavigation: () => ({ dispatch: action => popped.push(action), isFocused: () => focused }),
    },
    'expo-router/react-navigation': { usePreventRemove: (active, fn) => { beforeRemove = active && fn; } },
    'react-native': { AppState: { addEventListener: (_, fn) => { background = fn; return { remove() {} }; } } },
    'expo-sqlite': { useSQLiteContext: () => db },
    '@/database/follow-up-draft': drafts,
    '@/utils/app-error-log': { recordAppError() {} },
  };
  function load(file) {
    const source = readFileSync(new URL('../src/' + file, import.meta.url), 'utf8');
    const code = ts.transpileModule(source, {
      fileName: file,
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText;
    const api = {};
    vm.runInNewContext(code, {
      exports: api, require: id => modules[id] ?? {}, Error,
      setTimeout(fn) { timer = fn; return fn; },
      clearTimeout(fn) { if (timer === fn) timer = null; },
    });
    return api;
  }
  const run = typeof target === 'string' ? Object.values(load('hooks/' + target + '.ts'))[0] : target(load, modules);
  function render(...args) {
    index = 0;
    const result = run(...args);
    effects.splice(0).forEach(fn => fn());
    return result;
  }
  return {
    render,
    focus(value) { focused = value; render(); },
    prevented: () => Boolean(beforeRemove),
    popped,
    back() { beforeRemove({ data: { action: 'back' } }); },
    background() { background('background'); },
    async tick() { const fn = timer; timer = null; fn?.(); await settle(); },
  };
}

test('Android passes a stable option to let SQLite close its own FTS5 statements', () => {
  const ui = mount((load, modules) => {
    Object.assign(modules.react, { Component: class {}, Suspense: 'Suspense' });
    Object.assign(modules['react-native'], { Platform: { OS: 'android' }, StyleSheet: { create: value => value } });
    modules['expo-sqlite'].SQLiteProvider = 'SQLiteProvider';
    Object.assign(modules, {
      'react/jsx-runtime': jsx,
      'expo-notifications': { setNotificationHandler() {} },
      'expo-splash-screen': { preventAutoHideAsync() {} },
      '@/hooks/use-app-fonts': { useAppFonts: () => true },
      '@/theme/tokens': { colors: {}, fonts: {}, radii: {}, spacing: {} },
      '@/database/database-recovery': { subscribeToDatabaseRecovery() {} },
    });
    let node = load('app/_layout.tsx').default();
    while (node.props.children) node = node.props.children;
    return node.type;
  });
  const provider = ui.render().props.children[1];
  assert.equal(provider.type, 'SQLiteProvider');
  assert.equal(provider.props.options.finalizeUnusedStatementsBeforeClosing, false);
  assert.equal(ui.render().props.children[1].props.options, provider.props.options);
});

test('reply saves on immediate back only once, blocks busy back and recovers after a conflict', async t => {
  const db = createTestDatabase();
  t.after(() => db.close());
  await migrateDatabase(db);
  const id = await journal.createEntry(db, { content: '日记', occurredAt: new Date().toISOString() });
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

function visibleProps(node) {
  if (Array.isArray(node)) return node.flatMap(visibleProps);
  if (!node?.props || node.props.visible === false) return [];
  return [node.props, ...visibleProps(node.props.right), ...visibleProps(node.props.children)];
}

async function mountEntry(t) {
  const db = createTestDatabase();
  t.after(() => db.close());
  await migrateDatabase(db);
  const id = await journal.createEntry(db, { content: '日记', occurredAt: new Date().toISOString() });
  const dialogs = [], dismiss = t.mock.fn();
  const repo = { ...journal, createFollowUpWithImages: t.mock.fn(journal.createFollowUpWithImages) };
  const ui = mount((load, modules) => {
    Object.assign(modules['react-native'], {
      Platform: { OS: 'android' }, StyleSheet: { create: value => value }, Keyboard: { dismiss },
    });
    modules['expo-router'].useLocalSearchParams = () => ({ id });
    Object.assign(modules, {
      'react/jsx-runtime': jsx,
      '@/database/journal-repository': repo,
      '@/hooks/use-reply-draft': load('hooks/use-reply-draft.ts'),
      '@/hooks/use-media-task': load('hooks/use-media-task.ts'),
      '@/utils/image-storage': { deleteJournalImage() {} },
      '@/components/app-dialog-host': { showAppDialog: async dialog => { dialogs.push(dialog.title); } },
      '@/preferences/app-preferences': { useAppPreferences: () => ({
        preferences: {}, fontScale: 1, readingTheme: {}, readingBodyStyle: { lineHeightMultiplier: 1 },
      }) },
      '@/theme/tokens': { colors: {}, fonts: {}, radii: {}, spacing: {} },
      '@/utils/date': dates, '@/utils/text': text,
    });
    // The route wraps the detail component in a key for each entry.
    return load('app/entry/[id].tsx').default().type;
  }, db);
  ui.render();
  await settle();
  function render() {
    const props = visibleProps(ui.render());
    return {
      props,
      input: props.find(p => p.onChangeText),
      send: props.find(p => p.accessibilityLabel === '发送后续'),
      texts: props.map(p => p.text).filter(Boolean),
    };
  }
  render().input.onChangeText('123');
  const { send } = render();
  assert.equal(send.disabled, false);
  return { db, id, repo, dialogs, dismiss, render, press: send.onPress, focus: ui.focus, tick: ui.tick, prevented: ui.prevented };
}

test('a delayed send callback cannot clear a newly loaded draft or its saved version', async t => {
  const ui = await mountEntry(t);
  const close = Promise.withResolvers();
  ui.repo.createFollowUpWithImages = async (...args) => {
    await journal.createFollowUpWithImages(...args);
    await close.promise;
  };
  ui.press();
  await settle();
  ui.focus(false);
  await drafts.saveReplyDraft(ui.db, ui.id, null, { text: '另一页', images: [] });
  ui.focus(true);
  await settle();
  assert.equal(ui.render().input.value, '另一页');
  close.resolve();
  await settle();
  assert.equal(ui.render().input.value, '另一页');
  assert.equal(ui.dismiss.mock.callCount(), 0);
  ui.render().input.onChangeText('继续编辑');
  await ui.tick();
  assert.equal((await drafts.readReplyDraft(ui.db, ui.id)).text, '继续编辑');
});

test('input delivered while a send finishes remains available as a new draft', async t => {
  const ui = await mountEntry(t);
  const close = Promise.withResolvers();
  const input = ui.render().input;
  ui.repo.createFollowUpWithImages = async (...args) => {
    await journal.createFollowUpWithImages(...args);
    await close.promise;
  };
  ui.press();
  await settle();
  input.onChangeText('1234');
  await ui.tick();
  close.resolve();
  await settle();
  await ui.tick();
  assert.equal(ui.render().input.value, '1234');
  assert.equal((await drafts.readReplyDraft(ui.db, ui.id)).text, '1234');
  assert.deepEqual(ui.render().texts, ['日记', '123']);
});

test('an unsaved draft does not trap the user on a deleted entry', async t => {
  const ui = await mountEntry(t);
  await ui.db.execAsync("CREATE TRIGGER offline BEFORE INSERT ON kv_store BEGIN SELECT RAISE(ABORT, 'offline'); END");
  ui.focus(false);
  await settle();
  ui.render();
  assert.equal(ui.prevented(), true);
  await ui.db.execAsync('DROP TRIGGER offline');
  await journal.deleteEntry(ui.db, ui.id);
  ui.focus(true);
  await settle();
  assert.equal(ui.render().props.find(p => p.selectable)?.children, '123');
  assert.equal(ui.prevented(), false);
  assert.equal(await drafts.readReplyDraft(ui.db, ui.id), null);
});

test('opening a damaged reply restores editable text and allows a fresh send', async t => {
  const ui = await mountEntry(t);
  await ui.tick();
  ui.focus(false);
  await ui.db.runAsync('UPDATE kv_store SET value=? WHERE key=?', '{"text":"可恢复","images":[null]}', 'reply-draft:' + ui.id);
  ui.focus(true);
  await settle();
  const { input, props } = ui.render();
  assert.equal(input.value, '可恢复');
  assert.equal(input.editable, true);
  const notice = p => typeof p.children === 'string' && p.children.includes('已保留原始数据');
  assert.ok(props.some(notice));
  input.onChangeText('可恢复，继续写');
  ui.render().send.onPress();
  await settle();
  assert.deepEqual(ui.render().texts, ['日记', '可恢复，继续写']);
  assert.ok(!ui.render().props.some(notice));
  assert.deepEqual(ui.dialogs, []);
});

test('sending before the debounce and tapping twice posts once and refreshes the entry', async t => {
  const ui = await mountEntry(t);
  ui.press();
  ui.press();
  assert.equal(ui.render().input.editable, false);
  await settle();
  assert.equal(ui.repo.createFollowUpWithImages.mock.callCount(), 1);
  assert.equal(await drafts.readReplyDraft(ui.db, ui.id), null);
  const { input, texts } = ui.render();
  assert.deepEqual(texts, ['日记', '123']);
  assert.equal(input.value, '');
  assert.equal(input.editable, true);
  assert.equal(ui.dismiss.mock.callCount(), 1);
  assert.deepEqual(ui.dialogs, []);
});

test('a refresh error after posting reports a saved reply and clears the input', async t => {
  const ui = await mountEntry(t);
  ui.repo.getEntry = async () => { throw Error('refresh failed'); };
  ui.press();
  await settle();
  assert.deepEqual(ui.dialogs, ['已保存']);
  assert.equal((await journal.getEntry(ui.db, ui.id)).followUps[0].content, '123');
  const { input } = ui.render();
  assert.equal(input.value, '');
  assert.equal(input.editable, true);
});

test('a late refresh cannot replace a newer entry after returning to the screen', async t => {
  const ui = await mountEntry(t);
  const stale = await journal.getEntry(ui.db, ui.id);
  const refresh = Promise.withResolvers();
  ui.repo.getEntry = () => refresh.promise;
  ui.press();
  await settle();
  ui.focus(false);
  ui.repo.getEntry = journal.getEntry;
  ui.focus(true);
  await settle();
  assert.deepEqual(ui.render().texts, ['日记', '123']);
  refresh.resolve(stale);
  await settle();
  assert.deepEqual(ui.render().texts, ['日记', '123']);
  assert.equal(ui.render().input.editable, true);
  assert.deepEqual(ui.dialogs, []);
});

for (const succeeds of [true, false]) {
  test(`an unfocused entry leaves the next screen alone when sending ${succeeds ? 'succeeds' : 'fails'}`, async t => {
    const ui = await mountEntry(t);
    const gate = Promise.withResolvers();
    ui.repo.createFollowUpWithImages = async (...args) => {
      await gate.promise;
      return journal.createFollowUpWithImages(...args);
    };
    ui.press();
    await settle();
    ui.focus(false);
    if (succeeds) gate.resolve();
    else gate.reject(Error('send failed'));
    await settle();
    assert.equal(ui.dismiss.mock.callCount(), 0);
    assert.deepEqual(ui.dialogs, []);
    ui.focus(true);
    await settle();
    const { input, texts } = ui.render();
    assert.deepEqual(texts, succeeds ? ['日记', '123'] : ['日记']);
    assert.equal(input.value, succeeds ? '' : '123');
    assert.equal(input.editable, true);
  });
}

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

async function openReplyMenu(t) {
  const ui = await mountEntry(t);
  ui.press();
  await settle();
  const byLabel = label => ui.render().props.find(p => p.accessibilityLabel === label);
  byLabel('后续操作').onPress();
  const choose = label => ui.render().props.find(p => p.actions)?.actions.find(a => a.label === label).onPress();
  return { ...ui, choose, byLabel };
}

test('a double save submits one edit and a failed edit leaves the text available to retry', async t => {
  const ui = await openReplyMenu(t);
  ui.choose('编辑');
  const editor = () => ui.render().props.find(p => p.autoFocus);
  const save = () => ui.render().props.find(p => ['保存', '保存中'].includes(p.children?.props?.children));
  editor().onChangeText('修改后的内容');
  ui.repo.updateFollowUpWithImages = async () => { throw Error('write failed'); };
  save().onPress();
  await settle();
  assert.deepEqual(ui.dialogs, ['保存失败']);
  assert.equal(editor().value, '修改后的内容');
  assert.equal(save().disabled, false);
  ui.repo.updateFollowUpWithImages = t.mock.fn(journal.updateFollowUpWithImages);
  const submit = save().onPress;
  submit();
  submit();
  assert.equal(save().disabled, true);
  assert.equal(editor().editable, false);
  await settle();
  assert.equal(ui.repo.updateFollowUpWithImages.mock.callCount(), 1);
  assert.deepEqual(ui.render().texts, ['日记', '修改后的内容']);
  assert.deepEqual(ui.dialogs, ['保存失败']);
});

test('deleting the last reply clears its jump button even when the next read fails', async t => {
  const ui = await openReplyMenu(t);
  const layout = { nativeEvent: { layout: { height: 400, y: 800 } } };
  for (const props of ui.render().props) props.onLayout?.(layout);
  assert.ok(ui.byLabel('跳到后续，共 1 条'));
  ui.choose('删除');
  ui.repo.getEntry = async () => { throw Error('read failed'); };
  await ui.choose('删除');
  await settle();
  assert.deepEqual((await journal.getEntry(ui.db, ui.id)).followUps, []);
  assert.deepEqual(ui.render().texts, ['日记']);
  assert.equal(ui.byLabel('跳到后续，共 0 条'), undefined);
  assert.ok(!ui.dialogs.includes('删除失败'));
});
