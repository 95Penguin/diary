import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import * as jsx from 'react/jsx-runtime';
import ts from 'typescript';
import * as journal from '../src/database/journal-repository.ts';
import { migrateDatabase } from '../src/database/migrate.ts';
import * as dates from '../src/utils/date.ts';
import * as ranges from '../src/utils/entry-time-range.ts';
import * as footprint from '../src/utils/footprint.ts';
import * as privacy from '../src/utils/location-privacy.ts';
import { createTestDatabase } from './sqlite-test-adapter.mjs';

// Run actual screen callbacks while replacing native UI and recording writes.
const sources = new Map(['location/[name]', 'compose'].map(name => [name, ts.transpileModule(
  readFileSync(new URL('../src/app/' + name + '.tsx', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } },
).outputText]));

async function mount(screen, mode, answers = [], { db, params = {} } = {}) {
  const writes = [];
  const publishedTimes = [];
  const hooks = [];
  const effects = [];
  let index = 0;
  const slot = initial => {
    const i = index++;
    if (!(i in hooks)) hooks[i] = typeof initial === 'function' ? initial() : initial;
    return [hooks[i], value => { hooks[i] = typeof value === 'function' ? value(hooks[i]) : value; }];
  };
  const noop = () => {};
  const entry = {
    content: '日记', occurredAt: '2026-01-01T00:00:00Z', tags: [], images: [], locationName: '家',
    latitude: 30, longitude: 120,
  };
  const modules = {
    'react/jsx-runtime': jsx,
    react: { useState: slot, useRef: current => slot({ current })[0], useMemo: fn => fn(),
      useEffect: fn => effects.push(fn), useEffectEvent: fn => fn, useCallback: fn => fn },
    'expo-router/react-navigation': { usePreventRemove: noop },
    'expo-router': { router: {
      canGoBack: () => true, back: () => writes.push('back'), replace: route => writes.push(['replace', route.params.name]),
      push: route => writes.push(['push', route.params.id]), setParams: next => Object.assign(params, next),
    }, useFocusEffect: fn => effects.push(fn), useLocalSearchParams: () => ({ name: '家', id: 'a', ...params }) },
    'react-native': { StyleSheet: { create: s => s }, Platform: {}, FlatList: 'List', Text: 'Text', TextInput: 'Input' },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ bottom: 0, top: 0 }) },
    'expo-sqlite': { useSQLiteContext: () => db ?? {} },
    '@/theme/tokens': { colors: {}, spacing: {}, fonts: {}, radii: {} },
    '@/components/app-dialog': { AppDialog: 'Dialog' },
    '@/components/app-dialog-host': { showAppDialog: async () => answers.shift() },
    '@/components/ui/page-header': { PageHeader: 'Header' },
    '@/components/ui/period-tabs': { PeriodTabs: 'Tabs' },
    '@/components/ui/settings': { SectionTitle: 'Title', SettingChoice: 'Choice' },
    '@/components/media-view': { MediaThumbnail: 'Thumbnail' },
    '@/components/location-picker-modal': { LocationPickerModal: 'Picker' },
    '@/preferences/app-preferences': { useAppPreferences: () => ({
      preferences: { locationPrivacyMode: mode }, readingTheme: {}, readingBodyStyle: {},
    }) },
    '@/database/journal-repository': db ? journal : {
      getEntry: async () => entry, getPendingText: async () => null, getSavedAddress: async () => '',
      getLocationPageDetail: async () => ({ ...entry, name: '家', entries: [entry] }),
      updateLocationPreferences: async () => { throw new Error('write failed'); },
      saveLocationDetail: async (_, name, detail) => writes.push(['address', name, detail.address]),
      clearCoordinatesForLocation: (_, name) => writes.push(['clear', name]),
      updateLocationCoordinates: (_, name, coords) => writes.push(['update', name, coords.latitude]),
      updateEntryWithDetails: (_, id, data) => { publishedTimes.push(data.occurredAt); writes.push(['publish', id, data.latitude]); return []; },
    },
    '@/database/template-repository': { listJournalTemplates: async () => [] },
    '@/database/edit-recovery': { readEditState: async () => null },
    '@/components/occurrence-picker': { OccurrencePicker: 'OccurrencePicker' },
    '@/hooks/use-media-task': { useMediaTask: () => ({ busy: false, running: { current: false } }) },
    '@/hooks/use-compose-suggestions': { useComposeSuggestions: () => ({}) },
    '@/hooks/use-compose-recovery': { useComposeRecovery: () => ({
      pause: () => writes.push('pause'), resume: () => writes.push('resume'),
    }) },
    '@/hooks/use-compose-location': { useComposeLocation: () => ({
      ...entry, latitude: 30.124, locationCoordinateChanged: true, locationAddress: '', stopLocating: noop,
      setLocationName: noop, setLatitude: noop, setLongitude: noop, setLocationAddress: noop, setLocationCoordinateChanged: noop,
    }) },
    '@/utils/image-storage': { deleteJournalImage: noop },
    '@/utils/date': dates, '@/utils/entry-time-range': ranges, '@/utils/footprint': footprint, '@/utils/location-privacy': privacy,
  };
  const api = {};
  vm.runInNewContext(sources.get(screen), { exports: api, require: id => modules[id] ?? {}, setTimeout: noop });
  function render() { index = 0; return api.default(); }
  render();
  effects.forEach(run => run());
  await new Promise(resolve => setImmediate(resolve));
  return { render, writes, publishedTimes };
}

function find(node, type) {
  if (Array.isArray(node)) return node.map(item => find(item, type)).find(Boolean);
  if (!node?.props) return;
  const matches = typeof type === 'function' ? type(node.props) : node.type === type;
  return matches ? node.props : find(node.props.children, type);
}

const button = (node, label) => find(node, props => props.accessibilityLabel === label);

async function editLocation(mode = 'ask') {
  const { render, writes } = await mount('location/[name]', mode);
  const header = find(render(), 'List').ListHeaderComponent;
  button(header, '修正地点位置').onPress();
  find(render(), 'Picker').onApply({ address: '测试地址', latitude: 30.124, longitude: 120.25 });
  const dialog = () => find(render(), 'Dialog');
  const press = label => dialog().actions.find(a => a.label === label).onPress();
  return { writes, dialog, press };
}

test('dismissing location privacy or cancelling the subsequent update never changes records', async () => {
  for (const choice of [null, '只存名称', '约 1 公里', '精确坐标']) {
    const flow = await editLocation();
    if (choice) flow.press(choice);
    flow.dialog().onClose();
    assert.equal(flow.dialog(), undefined);
    assert.deepEqual(flow.writes, []);
  }
});

test('clearing requires explicit destructive confirmation for both ask and name-only modes', async () => {
  for (const mode of ['ask', 'nameOnly']) {
    const flow = await editLocation(mode);
    if (mode === 'ask') flow.press('只存名称');
    assert.match(flow.dialog().message, /记录.*草稿/);
    assert.deepEqual(flow.writes, []);
    await flow.press('清除坐标');
    assert.deepEqual(flow.writes, [['clear', '家'], 'back']);
  }
  const approx = await editLocation();
  approx.press('约 1 公里');
  await approx.press('确认更新');
  assert.deepEqual(approx.writes, [['update', '家', 30.12]]);
});

test('cancelling a changed location in compose keeps autosave enabled and allows a later save', async () => {
  const { render, writes } = await mount('compose', 'ask', [null, 'cancel', 'approximate']);
  async function save() {
    const { action } = find(render(), 'Header');
    assert.equal(action.disabled, false);
    action.onPress();
    await new Promise(resolve => setImmediate(resolve));
  }
  await save();
  await save();
  assert.deepEqual(writes, []);
  await save();
  assert.deepEqual(writes, ['pause', ['publish', 'a', 30.12], ['address', '家', '家'], 'back']);
});

test('the occurrence sheet blocks saving until confirmed and dismissal keeps the original timestamp', async () => {
  const { render, writes, publishedTimes } = await mount('compose', 'ask', ['approximate']);
  const open = () => find(render(), props => props.accessibilityLabel?.startsWith('修改发生时间')).onPress();
  open();
  const save = find(render(), 'Header').action;
  assert.equal(save.disabled, true);
  save.onPress();
  assert.deepEqual(writes, []);
  const picker = find(render(), 'OccurrencePicker');
  picker.onClose();
  open();
  assert.equal(find(render(), 'OccurrencePicker').iso, picker.iso);
  const newTime = new Date(2026, 0, 1, 14, 35).toISOString();
  find(render(), 'OccurrencePicker').onSelect(newTime);
  find(render(), 'Header').action.onPress();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(publishedTimes, [newTime]);
});

async function mountPlace(t, overrides = {}) {
  const db = createTestDatabase();
  t.after(() => db.close());
  await migrateDatabase(db);
  const start = new Date(2026, 0, 1).getTime();
  const end = new Date(2026, 0, 3).getTime();
  const rows = [
    ['first', start, 30.0001], ['last', end - 1, 30.0004],
    ['previous', start - 1, 30], ['later', end, 30],
    ['elsewhere', start + 1000, 31], ['missing', start + 2000, null],
  ];
  for (const [id, time, latitude] of rows) {
    const stamp = new Date(time + 8 * 3600000).toISOString().replace('Z', '+08:00');
    await db.runAsync(`INSERT INTO entries (id, content, occurred_at, created_at, updated_at, location_name, latitude, longitude)
      VALUES (?, ?, ?, ?, ?, '家', ?, ?)`, id, id, stamp, stamp, stamp, latitude, latitude == null ? null : 120);
    await db.runAsync('INSERT INTO entry_images (id, entry_id, uri, created_at) VALUES (?, ?, ?, ?)', id, id, id, stamp);
  }
  const params = { point: '30.000,120.000', time: 'range:2026-01-01:2026-01-02', ...overrides };
  const { render, writes } = await mount('location/[name]', 'approximate', [], { db, params });
  const list = () => find(render(), 'List');
  const header = () => list().ListHeaderComponent;
  return { db, params, render, writes, list, header };
}

test('the selected point and local dates scope the timeline, visit counts, gallery and map picker', async t => {
  const { header, list, render, writes } = await mountPlace(t);
  const ids = () => Array.from(list().data, entry => entry.id);
  assert.deepEqual(ids(), ['last', 'first']);
  assert.ok(find(header(), props => props.children === '这里的影像 · 2 个'));
  assert.ok(find(header(), props => props.children?.[0] === '到访 ' && props.children[1] === 2));
  assert.ok(find(header(), props => props.children?.[0] === '共 ' && props.children[1] === 2));
  assert.equal(find(header(), 'Thumbnail').media.id, 'last');
  button(header(), '查看第 2 个媒体的原记录').onPress();
  assert.deepEqual(writes, [['push', 'first']]);
  button(header(), '修正地点位置').onPress();
  assert.equal(find(render(), 'Picker').latitude, 30.0004);
  find(render(), 'Picker').onClose();
  find(header(), 'Tabs').onSelect('all');
  assert.deepEqual(ids(), ['later', 'last', 'missing', 'elsewhere', 'first', 'previous']);
  assert.ok(find(header(), props => props.children === '这里的影像 · 6 个'));
  assert.ok(find(header(), props => props.children?.[0] === '共 ' && props.children[1] === 6));
  assert.ok(find(header(), props => props.children?.[0] === '到访 ' && props.children[1] === 4));
  find(header(), 'Tabs').onSelect('map');
  assert.deepEqual(ids(), ['last', 'first']);
});

test('a stale point does not show unrelated entries until all same-name records are requested', async t => {
  const { header, list } = await mountPlace(t, { point: '32.000,120.000' });
  assert.equal(list().data.length, 0);
  assert.equal(find(header(), 'Thumbnail'), undefined);
  find(header(), 'Tabs').onSelect('all');
  assert.equal(list().data.length, 6);
});

test('category and favorite persist independently, failed writes keep the old state', async t => {
  const { db, header, render } = await mountPlace(t);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  button(header(), '收藏地点').onPress();
  await settle();
  assert.ok(button(header(), '取消收藏地点'));
  for (const value of ['旅行', '']) {
    button(header(), '设置地点分类').onPress();
    const choice = find(render(), 'Choice');
    assert.ok(choice.options.some(option => option[0] === value));
    choice.onChange(value);
    await settle();
    assert.deepEqual((await journal.listLocationMapPreferences(db))['家'], { category: value || null, favorite: true });
  }
  button(header(), '取消收藏地点').onPress();
  await settle();
  assert.equal((await journal.listLocationMapPreferences(db))['家'].favorite, false);

  const failed = await mount('location/[name]', 'ask');
  const failedHeader = () => find(failed.render(), 'List').ListHeaderComponent;
  button(failedHeader(), '收藏地点').onPress();
  await settle();
  assert.ok(button(failedHeader(), '收藏地点'));
  assert.ok(find(failedHeader(), props => props.accessibilityRole === 'alert'));
});

test('location edits explicitly cover all same-name records even from a point and date filter', async t => {
  const { db, params, header, list, render, writes } = await mountPlace(t);
  assert.equal(list().data.length, 2);
  button(header(), '修正地点位置').onPress();
  find(render(), 'Picker').onApply({ address: '新地址', latitude: 32.123, longitude: 120.25 });
  const confirmation = find(render(), 'Dialog');
  assert.match(confirmation.message, /全部 6 条同名记录.*草稿/);
  await confirmation.actions.find(action => action.label === '确认更新').onPress();
  assert.equal(params.point, '32.120,120.250');
  assert.equal(list().data.length, 4);
  const { total } = await db.getFirstAsync('SELECT COUNT(*) AS total FROM entries WHERE latitude = 32.12');
  assert.equal(total, 6);
  assert.equal(await journal.getSavedAddress(db, '家'), '家');

  find(render(), 'Header').action.onPress();
  find(render(), 'Input').onChangeText('学校');
  find(render(), 'Input').onSubmitEditing();
  const dialog = find(render(), 'Dialog');
  assert.match(dialog.message, /所有同名记录和草稿.*合并/);
  assert.equal((await journal.getLocationPageDetail(db, '家')).entries.length, 6);
  await dialog.actions.find(action => action.label === '确认改名').onPress();
  assert.equal((await journal.getLocationPageDetail(db, '学校')).entries.length, 6);
  assert.deepEqual(writes, [['replace', '学校']]);
});

test('a failed metadata update rolls back coordinate removal and a successful retry removes the address', async t => {
  const { db } = await mountPlace(t);
  await journal.saveLocationDetail(db, '家', { address: '旧地址', latitude: 30, longitude: 120, favorite: true });
  await db.runAsync("CREATE TRIGGER deny_metadata BEFORE UPDATE ON kv_store WHEN NEW.key = 'metadata-catalog' BEGIN SELECT RAISE(ABORT, 'denied'); END");
  await assert.rejects(journal.clearCoordinatesForLocation(db, '家'), /denied/);
  assert.equal((await journal.listFootprintEntries(db)).entries.length, 5);
  assert.equal(await journal.getSavedAddress(db, '家'), '旧地址');
  await db.runAsync('DROP TRIGGER deny_metadata');
  await journal.clearCoordinatesForLocation(db, '家');
  assert.equal((await journal.listFootprintEntries(db)).entries.length, 0);
  assert.equal(await journal.getSavedAddress(db, '家'), '家');
  assert.equal((await journal.listLocationMapPreferences(db)).家.favorite, true);
});
