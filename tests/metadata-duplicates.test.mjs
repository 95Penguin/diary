import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import * as jsx from 'react/jsx-runtime';
import ts from 'typescript';

const compiled = ts.transpileModule(readFileSync(new URL('../src/app/metadata.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;

function mount(duplicates) {
  const log = [], state = [];
  let index, focus;
  function slot(value) {
    const i = index++;
    if (!(i in state)) state[i] = value;
    return [state[i], next => { state[i] = next; }];
  }
  const mocks = {
    react: { useState: slot, useRef: current => slot({ current })[0], useCallback: fn => fn },
    'react/jsx-runtime': jsx,
    'react-native': { Pressable: 'Pressable', StyleSheet: { create: styles => styles } },
    'expo-router': { useLocalSearchParams: () => ({ duplicates }), useFocusEffect: fn => { focus = fn; } },
    'expo-sqlite': { useSQLiteContext: () => ({}) },
    '@/components/app-dialog': { AppDialog: 'Dialog' },
    '@/components/ui/page-header': { PageHeader: 'Header' },
    '@/components/ui/buttons': { CompactPillButton: 'Check' },
    '@/database/journal-repository': {
      listMetadataUsage: async () => { log.push('catalog'); return { tags: [], locations: [] }; },
      listLocationDuplicateSuggestions: async () => {
        log.push('check');
        return log.includes('南门→校门') ? [] : [{
          first: { name: '南门', count: 1 }, second: { name: '校门', count: 2 }, distanceMeters: 50, reason: '距离很近',
        }];
      },
      renameLocationEverywhere: async (_, remove, keep) => { log.push(remove + '→' + keep); },
    },
    '@/preferences/app-preferences': { useAppPreferences: () => ({ readingTheme: {} }) },
    '@/theme/tokens': { fonts: {}, colors: {}, spacing: {}, radii: {} },
  };
  const api = {};
  vm.runInNewContext(compiled, { exports: api, require: name => mocks[name] ?? {} });
  function find(type) {
    index = 0;
    function visit(node) {
      if (Array.isArray(node)) return node.flatMap(visit);
      if (!node?.props) return [];
      if (node.type === type || node.type?.name === type) return [node.props];
      return visit(node.props.children);
    }
    return visit(api.default());
  }
  find('Header');
  return { find, log, focus: async () => {
    focus();
    await new Promise(resolve => setImmediate(resolve));
  } };
}

test('map shortcut checks once without mounting the catalog and only merges after explicit confirmation', async () => {
  const { find, log, focus } = mount('1');
  await focus();
  assert.equal(find('Header')[0].title, '重复地点检查');
  assert.equal(find('MetadataSection').length, 0);
  await focus();
  assert.deepEqual(log, ['check']);
  const keep = () => find('Pressable').filter(item => item.accessibilityRole === 'button');
  const confirmation = () => find('Dialog').find(item => item.visible);
  keep()[1].onPress();
  assert.equal(confirmation().title, '合并这两个地点？');
  confirmation().onClose();
  assert.equal(confirmation(), undefined);
  assert.deepEqual(log, ['check']);
  keep()[1].onPress();
  await confirmation().actions.find(item => item.label === '确认合并').onPress();
  assert.deepEqual(log, ['check', '南门→校门', 'check']);
  assert.equal(keep().length, 0);
});

test('standard metadata entry keeps both sections and manual checks only', async () => {
  const { find, log, focus } = mount();
  await focus();
  assert.equal(find('Header')[0].title, '标签与地点');
  assert.equal(find('MetadataSection').length, 2);
  assert.deepEqual(log, ['catalog']);
  const button = find('Check')[0];
  button.onPress();
  button.onPress();
  await Promise.resolve();
  assert.deepEqual(log, ['catalog', 'check']);
});
