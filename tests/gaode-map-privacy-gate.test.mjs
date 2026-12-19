import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import * as jsx from 'react/jsx-runtime';
import ts from 'typescript';
import * as privacy from '../src/utils/gaode-privacy.ts';

const source = readFileSync(new URL('../src/components/gaode-map-privacy-gate.tsx', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const flush = () => new Promise(resolve => setImmediate(resolve));

function mount({ stored = '', fail, read } = {}) {
  const actions = [];
  const slots = [];
  let index = 0;
  let cleanup;
  function step(name) {
    actions.push(name);
    if (fail === name) { fail = null; throw new Error(name); }
  }
  function slot(value) {
    const i = index++;
    if (!(i in slots)) slots[i] = value;
    return [slots[i], change => { slots[i] = change; }];
  }
  const db = {
    async getFirstAsync() { step('read'); return read ? read() : { value: stored }; },
    async runAsync(_, key, value) { step('write'); stored = value; },
  };
  const mocks = {
    '@/utils/gaode-privacy': privacy,
    react: { useState: slot, useRef: current => slot({ current })[0], useCallback: fn => fn,
      useEffect: fn => { cleanup ??= fn(); } },
    'react/jsx-runtime': jsx,
    'react-native': { StyleSheet: { create: styles => styles } },
    'expo-sqlite': { useSQLiteContext: () => db },
    'expo-gaode-map': { ExpoGaodeMapModule: { setPrivacyConfig: () => step('configure') } },
    '@/components/ui/buttons': { PrimaryButton: 'confirm', SecondaryButton: 'decline' },
    '@/preferences/app-preferences': { useAppPreferences: () => ({ readingTheme: {} }) },
    '@/theme/tokens': { spacing: {} },
  };
  const api = {};
  vm.runInNewContext(compiled, { exports: api, require: name => mocks[name] });
  const render = () => {
    index = 0;
    return api.GaodeMapPrivacyGate({ children: 'native-map', onDecline: () => step('decline') });
  };
  const find = (type, tree = render()) => {
    function visit(node) {
      if (Array.isArray(node)) return node.map(visit).find(Boolean);
      if (node?.props) return node.type === type ? node.props : visit(node.props.children);
    }
    return visit(tree);
  };
  render();
  return { actions, find, render, dispose: () => cleanup() };
}

test('a failed read, stale consent and declining never configure or mount the map', async () => {
  const gate = mount({ fail: 'read', stored: 'old' });
  await flush();
  assert.equal(gate.find('confirm').children.props.children, '重试');
  gate.find('confirm').onPress();
  await flush();
  assert.equal(gate.find('confirm').children.props.children, '同意并使用');
  gate.find('decline').onPress();
  assert.deepEqual(gate.actions, ['read', 'read', 'decline']);
  assert.notEqual(gate.render(), 'native-map');
});

test('a double tap only attempts one write and a failed write must be retried before configuring the SDK', async () => {
  const gate = mount({ fail: 'write' });
  await flush();
  const confirm = gate.find('confirm').onPress;
  confirm();
  confirm();
  await flush();
  assert.deepEqual(gate.actions, ['read', 'write']);
  gate.find('confirm').onPress();
  await flush();
  assert.deepEqual(gate.actions, ['read', 'write', 'write', 'configure']);
  assert.equal(gate.render(), 'native-map');
});

test('configuration errors can be retried from existing consent without another write', async () => {
  const gate = mount({ fail: 'configure', stored: '2026-07-30' });
  await flush();
  assert.notEqual(gate.render(), 'native-map');
  gate.find('confirm').onPress();
  await flush();
  assert.deepEqual(gate.actions, ['read', 'configure', 'read', 'configure']);
  assert.equal(gate.render(), 'native-map');
});

test('leaving while reading consent discards the late result', async () => {
  let finish;
  const gate = mount({ read: () => new Promise(resolve => { finish = resolve; }) });
  await flush();
  gate.dispose();
  finish({ value: '2026-07-30' });
  await flush();
  assert.deepEqual(gate.actions, ['read']);
});

test('current location falls back to the system unless consent is current and configured', async () => {
  const hook = ts.transpileModule(readFileSync(new URL('../src/hooks/use-compose-location.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  for (const state of ['none', 'stale', 'error', 'current', 'cancel']) {
    const calls = [];
    const api = {};
    const db = { getFirstAsync: async () => {
      if (state === 'cancel') controller.stopLocating();
      return state === 'none' ? null : { value: state === 'stale' ? 'old' : '2026-07-30' };
    } };
    const noop = () => {};
    const mocks = {
      react: { useState: x => [x, noop], useRef: current => ({ current }), useEffect: noop },
      'react-native': { Platform: { OS: 'android' } },
      'expo-sqlite': { useSQLiteContext: () => db },
      'expo-location': {
        Accuracy: {}, getProviderStatusAsync: async () => ({ locationServicesEnabled: true }),
        getForegroundPermissionsAsync: async () => ({ granted: true }),
        getLastKnownPositionAsync: async () => null,
        getCurrentPositionAsync: async () => ({ coords: { latitude: 30, longitude: 120 } }),
        reverseGeocodeAsync: async () => { calls.push('system'); return []; },
      },
      'expo-gaode-map': {
        ExpoGaodeMapModule: { setPrivacyConfig() {
          calls.push('configure');
          if (state === 'error') throw new Error('SDK');
        } },
        reGeocode: async () => { calls.push('gaode'); return null; },
      },
      '@/utils/gaode-privacy': privacy,
      '@/utils/china-coordinates': { wgs84ToGcj02: point => point },
      '@/utils/location-name': { formatLocationName: noop },
    };
    vm.runInNewContext(hook, { exports: api, require: name => mocks[name], setTimeout: noop });
    const controller = api.useComposeLocation();
    await controller.fillCurrentLocation();
    await flush();
    assert.deepEqual(calls, state === 'current' ? ['system', 'configure', 'gaode'] :
      state === 'error' ? ['system', 'configure'] : ['system'], state);
  }
});
