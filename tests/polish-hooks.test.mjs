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
import * as events from '../src/utils/journal-data-events.ts';
import * as text from '../src/utils/text.ts';

const settle = () => new Promise(resolve => setImmediate(resolve));

// Advance one timer at a time so list reloads and transient notices can coexist.
function mount(target, db) {
  const slots = [], effects = [], popped = [];
  let focused = true;
  let index, beforeRemove, background;
  const timers = new Set();
  let now = Date.now();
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
      Date: class extends Date { static now() { return now; } },
      setTimeout(fn, ms = 0) { const timer = { fn, at: now + ms }; timers.add(timer); return timer; },
      clearTimeout(timer) { timers.delete(timer); },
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
    unmount() { slots.forEach(slot => slot.cleanup?.()); },
    focus(value) { focused = value; render(); },
    prevented: () => Boolean(beforeRemove),
    popped,
    back() { beforeRemove({ data: { action: 'back' } }); },
    background() { background('background'); },
    async tick() {
      const next = [...timers].sort((a, b) => a.at - b.at)[0];
      if (next) { timers.delete(next); now = next.at; next.fn(); }
      await settle();
    },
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

function mockJournalScreen(modules, repo, dialogs) {
  Object.assign(modules['react-native'], {
    Platform: { OS: 'android' }, StyleSheet: { create: value => value },
  });
  Object.assign(modules, {
    'react/jsx-runtime': jsx,
    '@/database/journal-repository': repo,
    '@/components/bookmark-icon': { BookmarkIcon: 'BookmarkIcon' },
    '@/components/app-dialog-host': { showAppDialog: async dialog => { dialogs.push(dialog.title); } },
    '@/preferences/app-preferences': { useAppPreferences: () => ({
      preferences: {}, fontScale: 1, readingTheme: {}, readingBodyStyle: { lineHeightMultiplier: 1 },
    }) },
    '@/theme/tokens': { colors: {}, fonts: {}, radii: {}, spacing: {} },
    '@/utils/date': dates, '@/utils/text': text,
  });
}

async function mountEntry(t) {
  const db = createTestDatabase();
  t.after(() => db.close());
  await migrateDatabase(db);
  const id = await journal.createEntry(db, { content: '日记', occurredAt: new Date().toISOString() });
  const dialogs = [], dismiss = t.mock.fn();
  const deleted = [], pick = t.mock.fn(async () => null);
  const repo = { ...journal, createFollowUpWithImages: t.mock.fn(journal.createFollowUpWithImages) };
  const ui = mount((load, modules) => {
    mockJournalScreen(modules, repo, dialogs);
    modules['react-native'].Keyboard = { dismiss };
    modules['expo-router'].useLocalSearchParams = () => ({ id });
    Object.assign(modules, {
      '@/hooks/use-reply-draft': load('hooks/use-reply-draft.ts'),
      '@/hooks/use-media-task': load('hooks/use-media-task.ts'),
      '@/utils/image-storage': { deleteJournalImage: uri => deleted.push(uri) },
      '@/database/row-helpers': load('database/row-helpers.ts'),
      '@/utils/draft-media': { pickDraftMedia: pick },
      '@/utils/media-metadata': { inspectMediaFile: async () => ({ exists: true, bytes: 10 }) },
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
  return { db, id, repo, dialogs, deleted, pick, unmount: ui.unmount, dismiss, render, press: send.onPress, focus: ui.focus, tick: ui.tick, prevented: ui.prevented };
}

test('bookmark ignores a second tap during a write and confirms only committed changes', async t => {
  const ui = await mountEntry(t);
  await ui.tick();
  const gate = Promise.withResolvers();
  ui.repo.setEntryFavorite = t.mock.fn(async (...args) => {
    await gate.promise;
    return journal.setEntryFavorite(...args);
  });
  const button = label => ui.render().props.find(p => p.accessibilityLabel === label);
  const notice = value => ui.render().props.some(p => p.children === value);
  const mark = button('收藏');
  assert.equal(mark.children.props.variant, 'detail');
  assert.equal(mark.children.props.active, false);
  mark.onPress();
  mark.onPress();
  assert.equal(button('收藏').children.props.active, false);
  assert.equal(notice('已收藏'), false);
  gate.resolve();
  await settle();
  assert.equal(ui.repo.setEntryFavorite.mock.callCount(), 1);
  assert.ok((await journal.getEntry(ui.db, ui.id)).favoritedAt);
  assert.equal(button('取消收藏').children.props.active, true);
  assert.ok(notice('已收藏'));
  button('取消收藏').onPress();
  await settle();
  assert.equal(ui.repo.setEntryFavorite.mock.callCount(), 1);
  await ui.tick();
  assert.equal(notice('已收藏'), false);
  button('取消收藏').onPress();
  await settle();
  assert.ok(notice('已取消收藏'));
  assert.equal(button('收藏').children.props.active, false);
  assert.equal((await journal.getEntry(ui.db, ui.id)).favoritedAt, null);
});

test('failed bookmark write leaves the entry unmarked without a success message', async t => {
  const ui = await mountEntry(t);
  ui.repo.setEntryFavorite = async () => { throw Error('write failed'); };
  const button = () => ui.render().props.find(p => p.accessibilityLabel === '收藏');
  button().onPress();
  await settle();
  assert.equal(button().children.props.active, false);
  assert.equal(ui.render().props.some(p => p.children === '已收藏'), false);
  assert.deepEqual(ui.dialogs, ['操作失败']);
});

test('a pending reply refresh keeps a newer bookmark and the new reply', async t => {
  const ui = await mountEntry(t);
  const refresh = Promise.withResolvers();
  ui.repo.getEntry = () => refresh.promise;
  ui.press();
  await settle();
  const beforeBookmark = await journal.getEntry(ui.db, ui.id);
  ui.render().props.find(p => p.accessibilityLabel === '收藏').onPress();
  await settle();
  refresh.resolve(beforeBookmark);
  await settle();
  assert.ok(ui.render().props.find(p => p.accessibilityLabel === '取消收藏').children.props.active);
  assert.deepEqual(ui.render().texts, ['日记', '123']);
});

async function mountFavorites(t) {
  const db = createTestDatabase();
  t.after(() => db.close());
  await migrateDatabase(db);
  const dialogs = [], opened = [];
  const write = t.mock.fn(journal.setEntryFavorite);
  const ui = mount((load, modules) => {
    mockJournalScreen(modules, { ...journal, setEntryFavorite: write }, dialogs);
    modules.react.memo = fn => fn;
    modules['expo-router'].router = { push: route => opened.push(route.params.id) };
    modules['@/utils/journal-data-events'] = events;
    modules['@/hooks/use-journal-data-revision'] = load('hooks/use-journal-data-revision.ts');
    modules['@/hooks/use-paged-list'] = load('hooks/use-paged-list.ts');
    modules['@/components/entry-card'] = load('components/entry-card.tsx');
    return load('app/favorites.tsx').default;
  }, db);
  t.after(ui.unmount);
  const render = () => visibleProps(ui.render());
  const list = () => render().find(p => p.renderItem);
  const row = () => {
    const { data, renderItem } = list();
    return renderItem({ item: data[0] });
  };
  const card = () => {
    const { type, props } = row();
    return visibleProps(type(props));
  };
  const removeButton = () => card().find(p => p.accessibilityLabel === '取消收藏');
  async function refresh() {
    await settle();
    render();
    await ui.tick();
  }
  return { db, dialogs, opened, write, render, list, row, card, removeButton, refresh, tick: ui.tick };
}

test('favorites bookmark removes only its row, refreshes both sort modes and can undo the last removal', async t => {
  const ui = await mountFavorites(t);
  const early = '2026-01-01T00:00:00.000Z', late = '2026-02-01T00:00:00.000Z';
  const first = await journal.createEntry(ui.db, { content: '日记一', occurredAt: early });
  const second = await journal.createEntry(ui.db, { content: '日记二', occurredAt: late });
  await ui.db.runAsync('UPDATE entries SET favorited_at = CASE WHEN id = ? THEN ? ELSE ? END', first, late, early);
  await ui.refresh();
  const row = ui.row();
  const regularCard = row.type({ entry: row.props.entry, onPress: row.props.onPress });
  assert.equal(visibleProps(regularCard).filter(p => p.onPress).length, 1);
  assert.ok(visibleProps(regularCard).some(p => p.variant === 'list'));
  const open = ui.card().find(p => p.onPress && !p.accessibilityLabel);
  assert.ok(!visibleProps(open.children).some(p => p.accessibilityLabel === '取消收藏'));
  open.onPress();
  assert.deepEqual(ui.opened, [first]);
  const remove = ui.removeButton();
  assert.equal(remove.children.props.variant, 'list');
  remove.onPress();
  remove.onPress();
  await ui.refresh();
  assert.equal(ui.write.mock.callCount(), 1);
  assert.deepEqual(ui.opened, [first]);
  assert.deepEqual(ui.list().data.map(entry => entry.id), [second]);
  assert.equal((await journal.getEntry(ui.db, first)).content, '日记一');
  // An immediate second tap can hit the row that just moved into first place.
  ui.removeButton().onPress();
  await settle();
  assert.equal(ui.write.mock.callCount(), 1);
  await ui.tick();
  assert.ok(!ui.render().some(p => p.accessibilityLabel === '撤销'));
  ui.render().find(p => p.accessibilityHint === '切换排序').onPress();
  await ui.refresh();
  ui.removeButton().onPress();
  await ui.refresh();
  assert.ok(ui.render().some(p => p.title === '还没有收藏'));
  assert.equal((await journal.getEntry(ui.db, second)).favoritedAt, null);
  ui.render().find(p => p.accessibilityLabel === '撤销').onPress();
  await ui.refresh();
  assert.equal(ui.list().data[0].favoritedAt, early);
  assert.deepEqual(ui.dialogs, []);
});

test('a failed removal keeps its favorite card and lets the user retry', async t => {
  const ui = await mountFavorites(t);
  const id = await journal.createEntry(ui.db, { content: '保留', occurredAt: new Date().toISOString() });
  await journal.setEntryFavorite(ui.db, id, true);
  await ui.db.execAsync("CREATE TRIGGER offline BEFORE UPDATE OF favorited_at ON entries BEGIN SELECT RAISE(ABORT, 'offline'); END");
  await ui.refresh();
  ui.removeButton().onPress();
  await settle();
  assert.equal(ui.dialogs.length, 1);
  assert.equal(ui.list().data[0].id, id);
  assert.ok((await journal.getEntry(ui.db, id)).favoritedAt);
  await ui.db.execAsync('DROP TRIGGER offline');
  ui.removeButton().onPress();
  await ui.refresh();
  assert.ok(ui.render().some(p => p.title === '还没有收藏'));
});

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

function pickedImage(name) {
  return {
    uri: 'file:///' + name, width: 80, height: 60, mediaType: 'image', thumbnailUri: 'file:///thumb-' + name,
    duration: null, pairedVideoUri: null, metadata: { originalFilename: name, capturedAt: null, mimeType: 'image/jpeg' },
  };
}

async function pickEditImages(ui, images) {
  ui.byLabel('编辑时添加图片或视频').onPress();
  const picker = ui.render().props.find(p => p.onSelect && p.limit);
  ui.pick.mock.mockImplementationOnce(async () => ({ images }));
  picker.onClose();
  await picker.onSelect('album');
  return picker.limit;
}

test('reply editor adds, previews, moves and removes photos without changing the unsent draft', async t => {
  const ui = await openReplyMenu(t);
  const original = (await journal.getEntry(ui.db, ui.id)).followUps[0];
  ui.render().input.onChangeText('草稿保留');
  ui.choose('编辑');
  const editor = () => ui.render().props.find(p => p.autoFocus);
  const save = () => ui.render().props.find(p => p.children?.props?.children === '保存');
  editor().onChangeText('');
  assert.equal(save().disabled, true);
  const images = ['a','b','c','d','e'].map(pickedImage);
  assert.equal(await pickEditImages(ui, images), 5);
  assert.equal(ui.byLabel('编辑时添加图片或视频'), undefined);
  ui.byLabel('预览第 5 个后续媒体').onPress();
  ui.byLabel('关闭图片').onPress();
  ui.byLabel('预览第 5 个后续媒体').onMove(4, 0);
  ui.byLabel('删除第 2 个后续媒体').onPress();
  assert.equal(await pickEditImages(ui, [pickedImage('f')]), 1);
  ui.repo.updateFollowUpWithImages = async () => { throw Error('write failed'); };
  save().onPress();
  await settle();
  assert.deepEqual(ui.deleted, []);
  assert.equal(editor().value, '');
  ui.repo.updateFollowUpWithImages = journal.updateFollowUpWithImages;
  save().onPress();
  await settle();
  const saved = (await journal.getEntry(ui.db, ui.id)).followUps[0];
  assert.equal(saved.createdAt, original.createdAt);
  assert.equal(saved.content, '');
  assert.deepEqual(saved.images.map(m => m.uri), ['e','b','c','d','f'].map(n => pickedImage(n).uri));
  assert.deepEqual(ui.deleted, ['file:///a','file:///thumb-a']);
  assert.equal(ui.render().input.value, '草稿保留');
  assert.equal((await ui.db.getFirstAsync('SELECT original_filename FROM media_metadata WHERE uri = ?', images[4].uri)).original_filename, 'e');
  ui.byLabel('后续操作').onPress();
  ui.choose('编辑');
  ui.byLabel('删除第 1 个后续媒体').onPress();
  await pickEditImages(ui, [pickedImage('g')]);
  ui.render().props.find(p => p.children?.props?.children === '取消').onPress();
  assert.equal((await journal.getEntry(ui.db, ui.id)).followUps[0].images[0].uri, images[4].uri);
  assert.deepEqual(ui.deleted.slice(2), ['file:///g', 'file:///thumb-g']);
});

test('leaving during a reply edit releases only the newly picked files', async t => {
  const ui = await openReplyMenu(t);
  ui.choose('编辑');
  await pickEditImages(ui, [pickedImage('unused')]);
  ui.unmount();
  assert.deepEqual(ui.deleted, ['file:///unused', 'file:///thumb-unused']);
  assert.equal((await journal.getEntry(ui.db, ui.id)).followUps[0].content, '123');
});

test('selection returning after leaving the reply editor releases copied originals and thumbnails', async t => {
  const ui = await openReplyMenu(t);
  ui.choose('编辑');
  ui.byLabel('编辑时添加图片或视频').onPress();
  const picker = ui.render().props.find(p => p.onSelect && p.limit);
  ui.pick.mock.mockImplementationOnce(async () => ({ images: [pickedImage('late')] }));
  picker.onClose();
  const selecting = picker.onSelect('album');
  ui.unmount();
  await selecting;
  assert.deepEqual(ui.deleted, ['file:///late', 'file:///thumb-late']);
});

test('a pending reply previews and saves its dragged order', async t => {
  const ui = await mountEntry(t);
  const byLabel = label => ui.render().props.find(p => p.accessibilityLabel === label);
  byLabel('添加后续图片或视频').onPress();
  const picker = ui.render().props.find(p => p.onSelect && p.limit);
  ui.pick.mock.mockImplementationOnce(async () => ({ images: [pickedImage('a'), pickedImage('b')], message: '已添加' }));
  picker.onClose();
  await picker.onSelect('album');
  byLabel('第 1 个后续媒体').onPress();
  byLabel('关闭图片').onPress();
  byLabel('第 1 个后续媒体').onMove(0, 1);
  ui.render().send.onPress();
  await settle();
  const saved = (await journal.getEntry(ui.db, ui.id)).followUps[0];
  assert.deepEqual(saved.images.map(m => m.uri), ['file:///b', 'file:///a']);
});
