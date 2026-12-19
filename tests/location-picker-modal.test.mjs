import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import * as jsx from 'react/jsx-runtime';
import ts from 'typescript';

import * as coordinates from '../src/utils/china-coordinates.ts';
import * as poi from '../src/utils/location-poi.ts';

const compiled = ts.transpileModule(
  readFileSync(new URL('../src/components/location-picker-modal.tsx', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } },
).outputText;
const flush = () => new Promise(resolve => setImmediate(resolve));

function picker() {
  const calls = [];
  const slots = [];
  const callbacks = [];
  let consent = false;
  let index = 0;
  function slot(initial) {
    const i = index++;
    if (!(i in slots)) slots[i] = initial;
    return [slots[i], next => { slots[i] = next; }];
  }
  const service = name => () => new Promise(resolve => {
    calls.push(name);
    callbacks.push(resolve);
  });
  const mocks = {
    react: { useState: slot, useRef: current => slot({ current })[0], useEffect: fn => fn() },
    'react/jsx-runtime': jsx,
    'react-native': { Platform: { OS: 'android' }, StyleSheet: { create: styles => styles },
      Text: 'text', TextInput: 'input', Pressable: 'press' },
    'expo-gaode-map': { MapView: 'map', MapType: {}, searchPOI: service('search'), reGeocode: service('reverse') },
    '@/components/ui/modal': { Modal: 'modal' },
    '@/components/gaode-map-privacy-gate': { GaodeMapPrivacyGate: 'gate' },
    '@/preferences/app-preferences': { useAppPreferences: () => ({ readingTheme: {} }) },
    '@/theme/tokens': { radii: {}, fonts: {}, spacing: {}, colors: {} },
    '@/utils/location-poi': poi, '@/utils/china-coordinates': coordinates,
  };
  const api = {};
  vm.runInNewContext(compiled, { exports: api, require: id => mocks[id], setTimeout: (_, ms) => calls.push(ms) });
  const props = { name: '原地点', latitude: null, longitude: null, accuracy: null, visible: true,
    onClose: () => calls.push('cancel'), onApply: value => calls.push(value) };
  assert.equal(api.LocationPickerModal({ ...props, visible: false }), null);
  const element = api.LocationPickerModal(props);
  const find = type => {
    index = 0;
    function visit(node) {
      if (Array.isArray(node)) return node.flatMap(visit);
      if (!node?.props) return [];
      if (node.type === type) return [node.props];
      if (node.type === 'gate' && !consent) return [];
      if (typeof node.type === 'function') return visit(node.type(node.props));
      return visit(node.props.children);
    }
    return visit(element.type(props));
  };
  const button = name => find('press').find(item => item.children?.props.children === name);
  const input = placeholder => find('input').find(item => item.placeholder === placeholder);
  return { calls, callbacks, find, button, input, agree: () => { consent = true; } };
}

test('no search, nearby lookup, native map or timeout before consent, while local manual coordinates can still be applied', () => {
  const { calls, find, button, input } = picker();
  assert.equal(button('搜索'), undefined);
  assert.equal(button('识别附近地点'), undefined);
  assert.equal(find('map').length, 0);
  button('使用此位置').onPress();
  assert.deepEqual(calls, []);
  find('gate')[0].onDecline();
  input('纬度').onChangeText('45.1');
  input('经度').onChangeText('-90.25');
  button('使用此位置').onPress();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].latitude, 45.1);
  assert.equal(calls[0].longitude, -90.25);
});

test('picker can exit without accepting, and times out only while the approved map is loading', () => {
  const a = picker();
  a.find('modal')[0].onRequestClose();
  assert.deepEqual(a.calls, ['cancel']);
  const b = picker();
  b.agree();
  assert.ok(b.button('识别附近地点'));
  assert.deepEqual(b.calls, [8000]);
});

test('late search and nearby responses cannot overwrite a newer long-press selection', async () => {
  const { agree, calls, callbacks, find, button, input } = picker();
  agree();
  const map = find('map')[0];
  map.onLoad();
  button('搜索').onPress();
  map.onMapPress({ nativeEvent: { latitude: 40, longitude: -90 } });
  map.onMapLongPress({ nativeEvent: { latitude: 41, longitude: -91 } });
  callbacks[2]({ pois: [], formattedAddress: '新地址' });
  callbacks[1]({ pois: [], formattedAddress: '旧地址' });
  callbacks[0]({ pois: [{ name: '过时搜索', location: { latitude: 42, longitude: -92 } }] });
  await flush();
  assert.equal(input('纬度').value, '41.000000');
  assert.equal(input('显示名称，例如：学校').value, '新地址');
  button('使用此位置').onPress();
  assert.equal(calls.at(-1).address, '新地址');
});

test('typing coordinates cancels a pending lookup and resists late camera events', async () => {
  const { agree, callbacks, find, button, input } = picker();
  agree();
  const map = find('map')[0];
  map.onLoad();
  button('识别附近地点').onPress();
  input('纬度').onChangeText('45.6');
  map.onCameraIdle({ nativeEvent: { cameraPosition: { target: { latitude: 5, longitude: -20 } } } });
  callbacks[0]({ pois: [], formattedAddress: '过时地址' });
  await flush();
  assert.equal(input('纬度').value, '45.6');
  assert.equal(input('显示名称，例如：学校').value, '原地点');
});
