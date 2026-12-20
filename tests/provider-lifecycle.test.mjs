import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import * as jsx from 'react/jsx-runtime';
import ts from 'typescript';

const settle = () => new Promise(resolve => setImmediate(resolve));

// Run the app and SDK provider effects with explicit renders and unmounts.
function runtime() {
  let slots, index, effects;
  function slot(initial) {
    const i = index++;
    return slots[i] ??= { current: initial };
  }
  function changed(ref, deps) {
    if (ref.deps && deps.every((value, i) => Object.is(value, ref.deps[i]))) return false;
    ref.deps = deps;
    return true;
  }
  const react = {
    Component: class {}, Suspense: 'Suspense', memo: fn => fn, createContext: () => ({ Provider: 'Context' }),
    useRef: slot,
    useState(initial) {
      const ref = slot(initial);
      ref.set ??= value => { ref.current = typeof value === 'function' ? value(ref.current) : value; };
      return [ref.current, ref.set];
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
  };
  function mount(component) {
    const state = [];
    return {
      render(...args) {
        slots = state; index = 0; effects = [];
        const result = component(...args);
        effects.forEach(run => run());
        return result;
      },
      unmount() { state.forEach(ref => ref.cleanup?.()); },
    };
  }
  function load(file, mocks = {}) {
    const code = ts.transpileModule(readFileSync(new URL('../' + file, import.meta.url), 'utf8'), {
      fileName: file,
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
    }).outputText;
    const exports = {};
    const modules = { react, 'react/jsx-runtime': jsx, ...mocks };
    vm.runInNewContext(code, { exports, require: id => modules[id] ?? {}, Error, requestAnimationFrame: setImmediate });
    return exports;
  }
  return { mount, load };
}

function databaseApp(t, migrateDatabase) {
  const { load, mount } = runtime();
  const connections = [];
  const released = new Error('Cannot use shared object that was already released');
  const sqlite = load('node_modules/expo-sqlite/src/hooks.tsx', {
    './SQLiteDatabase': { openDatabaseAsync: async (_, options) => {
      assert.equal(options.useNewConnection, true);
      assert.equal(options.finalizeUnusedStatementsBeforeClosing, false);
      const db = { closeAsync: t.mock.fn(async () => {}), prepareAsync: async () => { throw released; } };
      connections.push(db);
      return db;
    } },
  });
  const root = load('src/app/_layout.tsx', {
    'expo-sqlite': sqlite,
    'react-native': {
      Platform: { OS: 'android' }, StyleSheet: { create: value => value },
      InteractionManager: { runAfterInteractions() {} },
    },
    'expo-notifications': { setNotificationHandler() {} },
    'expo-splash-screen': { preventAutoHideAsync() {} },
    '@/hooks/use-app-fonts': { useAppFonts: () => true },
    '@/theme/tokens': { colors: {}, fonts: {}, radii: {}, spacing: {} },
    '@/database/database-recovery': load('src/database/database-recovery.ts'),
    '@/database/migrate': { migrateDatabase },
    '@/utils/startup-performance': { startupTimer: Date.now, finishStartupMetric() {} },
    '@/utils/time-capsule-notifications': { syncTimeCapsuleNotifications: async () => {} },
    '@/utils/app-error-log': { recordAppError() {} },
  });
  const screen = root.default().props.children.props.children.props.children;
  return {
    connections, released,
    open() {
      const parent = mount(screen.type);
      let key, provider, loading;
      function render() {
        const [spinner, element] = parent.render().props.children;
        loading = Boolean(spinner);
        const child = element.type(element.props);
        if (element.key !== key) {
          key = element.key;
          provider?.unmount();
          provider = mount(child.type);
        }
        return provider.render(child.props)?.props.value;
      }
      render();
      return { render, loading: () => loading, unmount() { parent.unmount(); provider.unmount(); } };
    },
  };
}

test('a released handle is replaced once and an ordinary render keeps the live connection', async t => {
  const app = databaseApp(t, async () => {});
  const ui = app.open();
  assert.equal(ui.loading(), true);
  await settle();
  const first = ui.render();
  assert.equal(ui.loading(), false);
  assert.equal(first, app.connections[0]);
  assert.equal(ui.render(), first);
  await assert.rejects(first.prepareAsync('SELECT 1'), app.released);
  await assert.rejects(first.prepareAsync('SELECT 1'), app.released);
  ui.render();
  assert.equal(ui.loading(), true);
  await settle();
  assert.equal(ui.render(), app.connections[1]);
  assert.equal(ui.loading(), false);
  assert.equal(app.connections.length, 2);
  assert.equal(first.closeAsync.mock.callCount(), 1);
  ui.unmount();
  assert.equal(app.connections[1].closeAsync.mock.callCount(), 1);
});

test('migration failure closes its handle and retry in the same runtime opens a fresh database', async t => {
  const failure = Error('migration interrupted');
  let attempts = 0;
  const app = databaseApp(t, async () => { if (!attempts++) throw failure; });
  const ui = app.open();
  await settle();
  assert.throws(ui.render, failure);
  ui.unmount();
  assert.equal(app.connections[0].closeAsync.mock.callCount(), 1);
  const retry = app.open();
  await settle();
  assert.equal(attempts, 2);
  assert.equal(retry.render(), app.connections[1]);
  retry.unmount();
});

test('unmount during migration releases the late handle without taking over the new session', async t => {
  const gate = Promise.withResolvers();
  const app = databaseApp(t, db => db === app.connections[0] ? gate.promise : Promise.resolve());
  const old = app.open();
  await settle();
  old.unmount();
  const next = app.open();
  await settle();
  gate.resolve();
  await settle();
  assert.equal(app.connections[0].closeAsync.mock.callCount(), 1);
  await assert.rejects(app.connections[0].prepareAsync('SELECT 1'), app.released);
  assert.equal(next.render(), app.connections[1]);
  next.unmount();
});

test('replacing the dialog host cancels pending actions and ignores callbacks from old dialogs', async () => {
  const { load, mount } = runtime();
  const { AppDialogHost, showAppDialog } = load('src/components/app-dialog-host.tsx');
  const request = { title: '删除？', actions: [{ label: '删除', value: 'delete' }] };
  const first = showAppDialog(request);
  const old = mount(AppDialogHost);
  old.render();
  const stale = old.render().props;
  const queued = showAppDialog(request);
  old.unmount();
  assert.deepEqual(await Promise.all([first, queued]), [null, null]);

  const next = mount(AppDialogHost);
  next.render();
  const current = showAppDialog(request);
  const last = showAppDialog({ title: '下一条' });
  stale.actions[0].onPress();
  stale.onClose();
  const visible = next.render().props;
  assert.equal(visible.title, request.title);
  visible.actions[0].onPress();
  assert.equal(await current, 'delete');
  await settle();
  visible.onClose();
  assert.equal(next.render().props.title, '下一条');
  next.render().props.onClose();
  assert.equal(await last, null);
  next.unmount();
});
