import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import * as jsx from 'react/jsx-runtime';
import ts from 'typescript';

import * as preview from '../src/utils/pending-locations.ts';

const source = readFileSync(new URL('../src/components/footprint/pending.tsx', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const flush = () => new Promise(resolve => setImmediate(resolve));

// Run the sheet's real callbacks with a mocked native location service and write boundary.
function mount(privacy, location) {
  const slots = [];
  const calls = [];
  const busy = [];
  let index = 0;
  let background;
  function slot(initial) {
    const i = index++;
    if (!(i in slots)) slots[i] = initial;
    return [slots[i], change => { slots[i] = typeof change === 'function' ? change(slots[i]) : change; }];
  }
  const modules = {
    'react/jsx-runtime': jsx,
    react: { useState: slot, useRef: current => slot({ current })[0], useCallback: fn => fn },
    'react-native': {
      AppState: { currentState: 'active', addEventListener: (_, fn) => { background = fn; return { remove() {} }; } },
      StyleSheet: { create: styles => styles }, Platform: { OS: 'android' }, FlatList: 'list', TextInput: 'input',
    },
    'expo-location': location,
    'expo-router': { useFocusEffect: run => run() },
    'expo-sqlite': { useSQLiteContext: () => ({}) },
    '@/components/ui/settings': { SettingChoice: 'privacy', SettingRow: 'row' },
    '@/components/ui/period-tabs': { PeriodTabs: 'tabs' },
    '@/components/ui/bottom-sheet': { BottomSheet: 'sheet' },
    '@/components/ui/buttons': { PrimaryButton: 'action', SecondaryButton: 'cancel' },
    '@/components/app-dialog-host': { showAppDialog: () => {} },
    '@/utils/pending-locations': preview,
    '@/database/journal-repository': {
      applyCoordinatesToLocations: async (_, updates, options) => {
        calls.push([updates.map(item => [item.locationName, item.latitude]), options.includeDrafts]);
        return { entries: 2, drafts: 0 };
      },
    },
    '@/preferences/app-preferences': { useAppPreferences: () => ({
      preferences: { locationPrivacyMode: privacy }, readingTheme: {},
    }) },
    '@/theme/tokens': { spacing: {}, radii: {}, fonts: {} },
  };
  const api = {};
  vm.runInNewContext(compiled, { exports: api, require: id => modules[id] ?? {}, Set });
  const render = () => {
    index = 0;
    const root = api.PendingLocations({
      count: 3, entries: [], onBusyChange: value => busy.push(value),
      groups: [{ locationName: '南广场', count: 2 }, { locationName: '北广场', count: 1 }],
    });
    const [opener, sheet] = root.props.children;
    return sheet ? sheet.type(sheet.props) : opener;
  };
  function find(type) {
    function visit(node) {
      if (Array.isArray(node)) return node.map(visit).find(Boolean);
      if (node?.props) return node.type === type ? node.props : visit(node.props.children);
    }
    return visit(render());
  }
  find('row').onPress();
  find('tabs').onSelect('batch');
  const result = index => {
    const list = find('list');
    return list.renderItem({ item: list.data[index] }).props;
  };
  return { find, result, busy, calls, background: () => background('background') };
}

test('permission denial retains the selected group and requires a second explicit confirmation after lookup', async () => {
  let granted = false;
  const names = [];
  const { find, result, calls } = mount('ask', {
    getForegroundPermissionsAsync: async () => ({ granted }),
    geocodeAsync: async name => { names.push(name); return [{ latitude: 30.125, longitude: 120 }]; },
    reverseGeocodeAsync: async () => [],
  });
  assert.equal(find('action').disabled, true);
  find('input').onChangeText('南');
  assert.equal(find('list').data.length, 1);
  result(0).onPress();
  find('action').onPress();
  assert.equal(find('action'), undefined);
  find('privacy').onChange('approximate');
  assert.deepEqual(names, []);
  find('action').onPress();
  await flush();
  assert.deepEqual(names, []);
  granted = true;
  find('action').onPress();
  await flush();
  assert.deepEqual(names, ['南广场']);
  assert.deepEqual(calls, []);
  assert.equal(find('action').disabled, true);
  result(0).onPress();
  find('action').onPress();
  await flush();
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [[[['南广场', 30.13]], false]]);
});

test('name-only privacy blocks queries before asking for a native permission', () => {
  let called = false;
  const { find, result } = mount('nameOnly', { getForegroundPermissionsAsync: () => { called = true; } });
  result(0).onPress();
  find('action').onPress();
  assert.equal(find('action'), undefined);
  find('cancel').onPress();
  assert.equal(called, false);
});

for (const action of ['background', 'back']) {
  test(action + ' invalidates a late lookup without fetching the next selected name', async () => {
    let resolve;
    const names = [];
    const { find, result, background, busy, calls } = mount('precise', {
      getForegroundPermissionsAsync: async () => ({ granted: true }),
      geocodeAsync: name => { names.push(name); return new Promise(done => { resolve = done; }); },
    });
    result(0).onPress();
    result(1).onPress();
    find('action').onPress();
    find('action').onPress();
    await flush();
    if (action === 'background') background();
    else find('sheet').onClose();
    assert.deepEqual(busy, [true, false]);
    resolve([]);
    await flush();
    assert.deepEqual(names, ['南广场']);
    assert.deepEqual(calls, []);
    assert.equal(find('list'), undefined);
  });
}
