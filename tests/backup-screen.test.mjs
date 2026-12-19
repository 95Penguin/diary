import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import * as jsx from 'react/jsx-runtime';
import ts from 'typescript';
import * as operations from '../src/utils/backup-operation.ts';

const screen = ts.transpileModule(readFileSync(new URL('../src/app/backup.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;

function mount({ cancelled = false, fail = false, missingMedia = 0 } = {}) {
  const calls = [];
  const modules = {
    'react/jsx-runtime': jsx,
    react: { useState: initial => [initial, () => {}], useRef: current => ({ current }), useCallback: fn => fn, useEffect() {} },
    'expo-router': { useLocalSearchParams: () => ({}), useFocusEffect() {} },
    'react-native': { StyleSheet: { create: s => s }, Platform: { OS: 'android' }, Pressable: 'Pressable', Text: 'Text' },
    'expo-sqlite': { useSQLiteContext: () => ({}) },
    '@/theme/tokens': { colors: {}, fonts: {}, spacing: {}, radii: {} },
    '@/components/ui/settings': { settingsLayout: {} },
    '@/preferences/app-preferences': { useAppPreferences: () => ({
      preferences: { backupDirectoryUri: 'content://fixed', automaticBackupEnabled: true }, readingTheme: {},
      updatePreferences: async patch => {
        assert.ok(!('backupDirectoryUri' in patch));
        calls.push(patch.lastBackupHealth);
      },
    }) },
    '@/utils/backup-operation': operations,
    '@/utils/backup-directory': {
      chooseBackupDirectory: async initial => {
        calls.push(['pick', initial]);
        return { granted: !cancelled, directoryUri: 'content://chosen' };
      },
      saveBackupFileToDirectory: async (uri, source, name, retention, progress) => {
        calls.push(['write', uri, retention, name.split('-')[0]]);
        progress(5, 5);
        if (fail) throw Error('directory-backup-verification-failed');
        return { size: 5 };
      },
    },
    '@/utils/verified-backup': {
      verifiedBackup: async () => { calls.push('pack'); return { uri: 'file:///tmp/test.zip', missingMedia }; },
      deleteGeneratedArchive: () => calls.push('cleanup'),
    },
    '@/utils/automatic-backup': { AUTOMATIC_BACKUP_RETENTION: 5 },
    '@/utils/backup-options': { backupIssue: () => null },
    '@/utils/app-error-log': { recordAppError: context => calls.push(context) },
    '@/database/journal-repository': { recordVerifiedBackup: async (_, time, count) => calls.push(['record', count]) },
  };
  const api = {};
  vm.runInNewContext(screen, { exports: api, require: name => modules[name] ?? {} });
  const buttons = new Map();
  function walk(node) {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node?.props) return;
    const { children, onPress } = node.props;
    if (node.type === 'Pressable' && children?.type === 'Text') buttons.set(children.props.children, onPress);
    walk(children);
  }
  walk(api.default());
  return { calls, press: label => buttons.get(label)() };
}

const settle = () => new Promise(resolve => setImmediate(resolve));

test('manual backup asks every time, ignores double taps and leaves the fixed directory unchanged', async () => {
  const { calls, press } = mount();
  press('选择文件夹并备份');
  press('选择文件夹并备份');
  await settle();
  const cycle = [['pick', 'content://fixed'], 'pack', ['write', 'content://chosen', Infinity, '拾时手动备份'], ['record', 0], 'healthy', 'cleanup'];
  assert.deepEqual(calls, cycle);
  press('选择文件夹并备份');
  await settle();
  assert.deepEqual(calls, [...cycle, ...cycle]);
});

test('cancelling the folder picker never exports, changes preferences or records a failure', async () => {
  const { calls, press } = mount({ cancelled: true });
  press('选择文件夹并备份');
  await settle();
  assert.deepEqual(calls, [['pick', 'content://fixed']]);
});

test('fixed backup skips the picker, retains old archives on missing media and reports warnings', async () => {
  const { calls, press } = mount({ missingMedia: 1 });
  press('备份到固定目录');
  await settle();
  assert.deepEqual(calls, ['pack', ['write', 'content://fixed', Infinity, '拾时备份'], ['record', 1], 'warning', 'cleanup']);
});

test('a failed verification cannot advance the last successful backup time', async () => {
  const { calls, press } = mount({ fail: true });
  press('备份到固定目录');
  await settle();
  assert.deepEqual(calls, ['pack', ['write', 'content://fixed', 5, '拾时备份'], 'cleanup', 'backup.directory.verify', 'failed']);
});
