import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { jsx, jsxs, Fragment } from 'react/jsx-runtime';
import ts from 'typescript';

const theme = { text: 'text', secondary: 'muted', accent: 'accent', danger: 'danger', surface: 'card' };

function loadComponent(name, { router, width = 390, fontScale = 1 } = {}) {
  const source = readFileSync(new URL('../src/components/ui/' + name + '.tsx', import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const mocks = {
    'react/jsx-runtime': { jsx, jsxs, Fragment },
    'expo-router': { router },
    'react-native': {
      Pressable: 'Pressable', View: 'View', Text: 'Text',
      StyleSheet: { create: (styles) => styles },
      useWindowDimensions: () => ({ width, fontScale }),
    },
    '@/preferences/app-preferences': { useAppPreferences: () => ({ readingTheme: theme }) },
    '@/theme/tokens': { colors: {}, fonts: {}, radii: {}, spacing: {} },
    './buttons': { buttonMetrics: { minimumTouchTarget: 44 } },
  };
  const exports = {};
  vm.runInNewContext(compiled, { exports, require: (id) => mocks[id] });
  return exports;
}

test('header returns through the router, falls back to home, and honors custom cancel', () => {
  const calls = [];
  let hasHistory = true;
  const { PageHeader } = loadComponent('page-header', {
    router: { canGoBack: () => hasHistory, back: () => calls.push('back'), replace: (path) => calls.push(path) },
  });
  const back = PageHeader({ title: '收藏' }).props.children[0].props.children;
  back.props.onPress();
  hasHistory = false;
  back.props.onPress();
  const [left, title, save] = PageHeader({
    title: '编辑', cancelLabel: '取消编辑', onBack: () => calls.push('cancel'),
    action: { label: '保存', disabled: true, onPress: () => calls.push('save') },
  }).props.children;
  left.props.children.props.onPress();
  assert.equal(title.props.accessibilityRole, 'header');
  assert.equal(save.props.disabled, true);
  assert.equal(save.props.accessibilityState.disabled, true);
  assert.deepEqual(calls, ['back', '/', 'cancel']);
});

test('a switch set to false stays a switch and does not navigate', () => {
  const calls = [];
  const { SettingRow } = loadComponent('settings', { router: { push: (path) => calls.push(path) } });
  const toggle = SettingRow({ title: '应用锁', checked: false, onPress: () => calls.push('toggle') });
  assert.equal(toggle.props.accessibilityRole, 'switch');
  assert.equal(toggle.props.accessibilityState.checked, false);
  toggle.props.onPress();
  const link = SettingRow({ title: '备份', route: '/backup' });
  assert.equal(link.props.accessibilityRole, 'button');
  link.props.onPress();
  assert.deepEqual(calls, ['toggle', '/backup']);
});

test('choice preserves numeric zero and stacks on narrow screens or with large fonts', () => {
  for (const [width, fontScale, direction] of [[390, 1, 'row'], [320, 1, 'column'], [390, 1.5, 'column']]) {
    const { SettingChoice } = loadComponent('settings', { width, fontScale });
    const values = [];
    const view = SettingChoice({
      title: '备份提醒', value: 0, options: [[0, '关闭'], [7, '7 天'], [14, '14 天'], [30, '30 天']],
      onChange: (value) => values.push(value),
    });
    assert.equal(Object.assign({}, ...view.props.style).flexDirection, direction);
    const [off, weekly] = view.props.children[1].props.children;
    assert.equal(off.props.accessibilityState.checked, true);
    assert.equal(weekly.props.accessibilityState.checked, false);
    weekly.props.onPress();
    off.props.onPress();
    assert.deepEqual(values, [7, 0]);
  }
});
