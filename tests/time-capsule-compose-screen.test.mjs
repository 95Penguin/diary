import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import * as jsx from 'react/jsx-runtime';
import ts from 'typescript';

import * as media from '../src/database/media-maintenance.ts';
import { migrateDatabase } from '../src/database/migrate.ts';
import * as sealing from '../src/database/seal-time-capsule.ts';
import * as drafts from '../src/database/time-capsule-draft.ts';
import * as capsules from '../src/database/time-capsule-repository.ts';
import * as dates from '../src/utils/date.ts';
import { createTestDatabase } from './sqlite-test-adapter.mjs';

function compile(file) {
  return ts.transpileModule(readFileSync(new URL('../src/' + file, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
}
const hook = compile('hooks/use-time-capsule-draft.ts');
const screen = compile('app/time-capsule-compose.tsx');
const settle = () => new Promise(resolve => setImmediate(resolve));

async function setup(t) {
  const db = createTestDatabase();
  t.after(() => db.close());
  await migrateDatabase(db);
  return db;
}

function find(node, type, match = () => true) {
  if (Array.isArray(node)) {
    for (const child of node) {
      const result = find(child, type, match);
      if (result) return result;
    }
  } else if (node?.props) {
    if (node.type === type && match(node.props)) return node.props;
    return find(node.props.children, type, match);
  }
}

// Render the real composer and draft hook against SQLite. Keep callback identities
// and effect cleanups across renders so re-rendering never forces an extra save.
async function mount(db, { answers = [], notify = async () => true, exists = true, bytes = 1024 } = {}) {
  let index, tree, prevent, background, timer;
  const slots = [], effects = [], dialogs = [], routes = [], removed = [];
  function slot(initial) {
    const i = index++;
    return slots[i] ??= { current: initial };
  }
  function changed(ref, deps) {
    if (ref.deps && deps.every((value, i) => Object.is(value, ref.deps[i]))) return false;
    ref.deps = deps;
    return true;
  }
  const modules = {
    'react/jsx-runtime': jsx,
    react: {
      useRef: slot,
      useState(initial) {
        const state = slot(initial);
        return [state.current, value => { state.current = typeof value === 'function' ? value(state.current) : value; }];
      },
      useCallback(fn, deps) {
        const ref = slot();
        if (changed(ref, deps)) ref.current = fn;
        return ref.current;
      },
      useEffect(fn, deps) {
        const ref = slot();
        if (changed(ref, deps)) effects.push(() => { ref.cleanup?.(); ref.cleanup = fn(); });
      },
    },
    'react-native': {
      Platform: { OS: 'android' }, StyleSheet: { create: value => value },
      TextInput: 'Input', Pressable: 'Button', Text: 'Text', View: 'View', ScrollView: 'Scroll', KeyboardAvoidingView: 'Keyboard',
      AppState: { addEventListener: (_, fn) => { background = fn; return { remove() { background = null; } }; } },
    },
    'react-native-safe-area-context': { SafeAreaView: 'SafeArea' },
    '@react-native-community/datetimepicker': { __esModule: true, default: 'DatePicker' },
    'expo-sqlite': { useSQLiteContext: () => db },
    'expo-router': { router: { canGoBack: () => true, back: () => routes.push('back'), replace: route => routes.push(route) } },
    'expo-router/react-navigation': { usePreventRemove: (enabled, fn) => { prevent = enabled ? fn : null; } },
    '@/components/ui/page-header': { PageHeader: 'Header' },
    '@/components/empty-state': { PageLoading: 'Loading', LoadError: 'Error' },
    '@/components/media-view': { MediaThumbnail: 'Image' },
    '@/components/app-dialog-host': { showAppDialog: async dialog => {
      dialogs.push(dialog.title);
      if (!dialog.actions) return;
      const answer = answers.shift();
      assert.ok(dialog.actions.some(action => action.value === answer), dialog.title);
      return answer;
    } },
    '@/preferences/app-preferences': { useAppPreferences: () => ({
      preferences: {}, fontScale: 1, readingTheme: {}, readingBodyStyle: { lineHeightMultiplier: 1 },
    }) },
    '@/theme/tokens': { colors: {}, radii: {}, spacing: {} },
    '@/utils/date': dates,
    '@/utils/app-error-log': { recordAppError: async () => {} },
    '@/utils/image-storage': { deleteJournalImage: uri => removed.push(uri) },
    '@/utils/media-metadata': { inspectMediaFile: async () => ({ exists, bytes }) },
    '@/utils/time-capsule-notifications': { scheduleTimeCapsuleNotification: notify },
    '@/database/media-maintenance': media,
    '@/database/seal-time-capsule': sealing,
    '@/database/time-capsule-draft': drafts,
    '@/database/time-capsule-repository': capsules,
  };
  function load(code) {
    const exports = {};
    vm.runInNewContext(code, {
      exports, require: id => modules[id] ?? {}, Error,
      setTimeout: fn => { timer = fn; return 1; }, clearTimeout: () => { timer = null; },
    });
    return exports;
  }
  modules['@/hooks/use-time-capsule-draft'] = load(hook);
  const compose = load(screen).default;
  function render() {
    index = 0;
    tree = compose();
    effects.splice(0).forEach(run => run());
  }
  async function update() { await settle(); render(); }
  render();
  await update();
  const input = multiline => find(tree, 'Input', props => Boolean(props.multiline) === multiline);
  return {
    dialogs, routes, removed, update, input, header: () => find(tree, 'Header'),
    chooseDate: () => find(tree, 'Button', props => props.accessibilityLabel === '选择胶囊开启时间').onPress(),
    picker: () => find(tree, 'DatePicker'),
    write(content = '写给以后的我') {
      input(false).onChangeText('标题');
      input(true).onChangeText(content);
      render();
    },
    protected: () => Boolean(prevent), systemBack: () => prevent(),
    background: () => background('background'), pending: () => Boolean(timer),
    async leave() { slots.forEach(ref => ref.cleanup?.()); await settle(); },
  };
}

test('double taps and back during a failing notification never seal twice or recreate the draft', async t => {
  const db = await setup(t);
  let reject, attempts = 0;
  const ui = await mount(db, {
    answers: ['save'],
    notify: () => { attempts++; return new Promise((_, fail) => { reject = fail; }); },
  });
  assert.equal(ui.header().action.disabled, true);
  ui.write();
  const { action } = ui.header();
  assert.equal(action.disabled, false);
  action.onPress();
  action.onPress();
  await ui.update();
  assert.equal(ui.header().action.disabled, true);
  assert.equal(ui.protected(), true);
  ui.systemBack();
  ui.background();
  action.onPress();
  assert.equal(attempts, 1);
  assert.equal(await drafts.hasCapsuleDraft(db), false);
  reject(new Error('notification unavailable'));
  await ui.update();
  assert.deepEqual(ui.dialogs, ['确定封存这枚胶囊？', '胶囊已封存，提醒未开启']);
  assert.equal(ui.protected(), false);
  const saved = await capsules.listTimeCapsules(db);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].notificationEnabled, false);
  assert.equal(ui.routes.length, 1);
  assert.equal(ui.routes[0].pathname, '/time-capsule/[id]');
  assert.equal(ui.routes[0].params.id, saved[0].id);
  await ui.leave();
  assert.equal(await drafts.hasCapsuleDraft(db), false);
});

test('background flushes typing and both back actions protect the latest text until keep is confirmed', async t => {
  const db = await setup(t);
  const ui = await mount(db, { answers: ['stay', 'keep'] });
  assert.equal(ui.protected(), false);
  ui.write('第一段');
  assert.equal(ui.protected(), true);
  assert.equal(ui.pending(), true);
  assert.equal(await drafts.hasCapsuleDraft(db), false);
  ui.background();
  await ui.update();
  assert.equal(ui.pending(), false);
  assert.equal((await drafts.readCapsuleDraft(db)).content, '第一段');
  ui.systemBack();
  await ui.update();
  assert.deepEqual(ui.routes, []);
  assert.equal(ui.input(true).editable, true);
  ui.write('第一段和第二段');
  ui.header().onBack();
  ui.systemBack();
  await ui.update();
  assert.deepEqual(ui.dialogs, ['离开前保留草稿？', '离开前保留草稿？']);
  assert.deepEqual(ui.routes, ['back']);
  assert.equal(ui.protected(), false);
  await ui.leave();
  const reopened = await mount(db);
  assert.equal(reopened.input(true).value, '第一段和第二段');
  assert.equal(reopened.protected(), true);
  await reopened.leave();
});

for (const file of [{ exists: false }, { bytes: 0 }]) {
  test('unusable media blocks sealing and discarding cleans up attachments ' + JSON.stringify(file), async t => {
    const db = await setup(t);
    await drafts.replaceCapsuleDraft(db, null, {
      title: '标题', content: '内容', openValue: dates.capsuleOpenValue(1), reminderEnabled: false,
      images: [{ uri: 'file:///photo', width: 10, height: 10, mediaType: 'image', metadata: {} }],
    });
    const ui = await mount(db, { answers: ['save', 'discard'], ...file });
    ui.header().action.onPress();
    await ui.update();
    assert.equal(ui.dialogs.at(-1), '草稿中的媒体已丢失');
    assert.equal(await drafts.hasCapsuleDraft(db), true);
    assert.equal((await capsules.listTimeCapsules(db)).length, 0);
    ui.write('尚未暂存的更新');
    ui.systemBack();
    await ui.update();
    assert.deepEqual(ui.routes, ['back']);
    assert.deepEqual(ui.removed, ['file:///photo']);
    assert.equal(ui.pending(), false);
    await ui.leave();
    assert.equal(await drafts.hasCapsuleDraft(db), false);
  });
}

test('Android waits for both date and time and preserves the original value on dismissal', async t => {
  const db = await setup(t);
  const ui = await mount(db);
  ui.write();
  ui.background();
  await ui.update();
  const original = (await drafts.readCapsuleDraft(db)).openValue;
  const year = new Date().getFullYear() + 2;
  const date = new Date(year, 3, 28, 11, 5);
  for (const dismissed of [true, false]) {
    ui.chooseDate();
    await ui.update();
    assert.equal(ui.picker().mode, 'date');
    ui.picker().onChange({ type: 'set' }, date);
    await ui.update();
    assert.equal(ui.picker().mode, 'time');
    assert.equal(ui.picker().value.getTime(), date.getTime());
    ui.picker().onChange({ type: dismissed ? 'dismissed' : 'set' }, new Date(year, 0, 2, 19, 42));
    ui.background();
    await ui.update();
    assert.equal(ui.picker(), undefined);
    assert.equal((await drafts.readCapsuleDraft(db)).openValue, dismissed ? original : year + '-04-28 19:42');
  }
  await ui.leave();
});

test('back waits for a cleared draft to be removed before navigating', async t => {
  const db = await setup(t);
  const ui = await mount(db);
  ui.write();
  ui.background();
  await ui.update();
  assert.equal(await drafts.hasCapsuleDraft(db), true);
  ui.input(true).onChangeText('');
  ui.input(false).onChangeText('');
  await ui.update();
  assert.equal(ui.protected(), true);
  ui.systemBack();
  await ui.update();
  assert.deepEqual(ui.dialogs, []);
  assert.equal(await drafts.hasCapsuleDraft(db), false);
  assert.deepEqual(ui.routes, ['back']);
  await ui.leave();
});

test('a stale editor can leave without discarding a newer draft or overwriting it on unmount', async t => {
  const db = await setup(t);
  const first = await mount(db);
  first.write('第一版');
  first.background();
  await first.update();
  const stale = await mount(db, { answers: ['stay', 'discard'] });
  first.write('已保存的新版');
  await first.leave();
  stale.write('另一个窗口的改动');
  stale.background();
  await stale.update();
  assert.equal(stale.header().action.disabled, true);
  stale.systemBack();
  await stale.update();
  assert.equal(stale.dialogs.at(-1), '本机草稿已变更');
  assert.deepEqual(stale.routes, []);
  assert.equal(stale.input(true).value, '另一个窗口的改动');
  stale.systemBack();
  await stale.update();
  assert.deepEqual(stale.routes, ['back']);
  await stale.leave();
  assert.equal((await drafts.readCapsuleDraft(db)).content, '已保存的新版');
});

test('a failed keep stays editable and unmount flushes the subsequent changes', async t => {
  const db = await setup(t);
  const ui = await mount(db, { answers: ['keep'] });
  ui.write();
  await db.execAsync("CREATE TRIGGER no_draft BEFORE INSERT ON kv_store BEGIN SELECT RAISE(ABORT,'busy'); END;");
  ui.systemBack();
  await ui.update();
  assert.equal(ui.dialogs.at(-1), '草稿未能更新');
  assert.equal(ui.input(true).editable, true);
  assert.equal(ui.protected(), true);
  assert.deepEqual(ui.routes, []);
  await db.execAsync('DROP TRIGGER no_draft');
  ui.write('保存失败后又写了几句');
  await ui.leave();
  assert.equal((await drafts.readCapsuleDraft(db)).content, '保存失败后又写了几句');
});

test('cancel and a failed seal both leave editing enabled, and retry survives a denied reminder', async t => {
  const db = await setup(t);
  const ui = await mount(db, { answers: ['cancel', 'save', 'save'], notify: async () => false });
  ui.write('仍需检查');
  ui.header().action.onPress();
  await ui.update();
  assert.equal(ui.input(true).editable, true);
  assert.equal((await capsules.listTimeCapsules(db)).length, 0);
  await db.execAsync("CREATE TRIGGER fail_seal BEFORE INSERT ON time_capsules BEGIN SELECT RAISE(ABORT,'busy'); END;");
  ui.header().action.onPress();
  await ui.update();
  assert.equal(ui.dialogs.at(-1), '没有封存');
  assert.equal((await drafts.readCapsuleDraft(db)).content, '仍需检查');
  assert.deepEqual(ui.routes, []);
  await db.execAsync('DROP TRIGGER fail_seal');
  ui.write('修改后重新封存');
  ui.header().action.onPress();
  await ui.update();
  assert.equal(ui.dialogs.at(-1), '胶囊已封存，提醒未开启');
  const rows = await db.getAllAsync('SELECT content, notification_enabled FROM time_capsules');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].content, '修改后重新封存');
  assert.equal(rows[0].notification_enabled, 0);
  assert.equal(ui.routes.length, 1);
  await ui.leave();
  assert.equal(await drafts.hasCapsuleDraft(db), false);
});
