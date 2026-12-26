import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { jsx, jsxs, Fragment } from 'react/jsx-runtime';
import ts from 'typescript';
import { formatListDateTime } from '../src/utils/date.ts';
import { encodeEntryDateRange, localDateKey } from '../src/utils/entry-time-range.ts';
import { dayRoute } from '../src/utils/review-navigation.ts';
import { buildHeatmapGrid } from '../src/utils/memory-insights.ts';
import { monthDay } from '../src/utils/summary-period.ts';

const theme = { text: 'text', secondary: 'muted', accent: 'accent', danger: 'danger', surface: 'card' };

function loadComponent(name, { router, width = 390, fontScale = 1, dependencies = {} } = {}) {
  const file = name.endsWith('.ts') ? name : name + '.tsx';
  const source = readFileSync(new URL('../src/components/ui/' + file, import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const mocks = {
    'react/jsx-runtime': { jsx, jsxs, Fragment },
    'expo-router': { router },
    'react-native': {
      Pressable: 'Pressable', View: 'View', Text: 'Text', ScrollView: 'ScrollView',
      StyleSheet: { create: (styles) => styles },
      useWindowDimensions: () => ({ width, fontScale }),
    },
    '@/preferences/app-preferences': { useAppPreferences: () => ({ readingTheme: theme }) },
    '@/theme/tokens': { colors: {}, fonts: {}, radii: {}, spacing: {} },
    './buttons': { buttonMetrics: { minimumTouchTarget: 44 }, CompactPillButton: 'CompactPillButton' },
    ...dependencies,
  };
  const exports = {};
  vm.runInNewContext(compiled, { exports, Map, require: (id) => mocks[id] });
  return exports;
}

test('only saved detail bookmarks use a two-tone fill, with the same outline in both themes', () => {
  const asset = name => readFileSync(new URL('../assets/images/bookmark-' + name + '.svg', import.meta.url), 'utf8');
  const outline = asset('outline');
  const light = asset('filled');
  const dark = asset('filled-night');
  assert.match(outline, /fill="none"/);
  for (const [readingTheme, gray, green, stroke, fill] of [
    ['blue', '#788892', '#597E70', '#426C5A', '#CADFDB'],
    ['night', '#96A1A8', '#86B7A1', '#98CFB6', '#33493F'],
  ]) {
    const { BookmarkIcon } = loadComponent('../bookmark-icon', { dependencies: {
      'expo-image': { Image: 'Image' },
      '../../assets/images/bookmark-outline.svg': outline,
      '../../assets/images/bookmark-filled.svg': light,
      '../../assets/images/bookmark-filled-night.svg': dark,
      '@/preferences/app-preferences': { useAppPreferences: () => ({ preferences: { readingTheme } }) },
    } });
    const list = BookmarkIcon({ variant: 'list' }).props;
    const off = BookmarkIcon({ variant: 'detail', active: false }).props;
    const on = BookmarkIcon({ variant: 'detail', active: true }).props;
    for (const [icon, size] of [[list, 14], [off, 19], [on, 19]]) {
      assert.equal(icon.style.width, size);
      assert.equal(icon.style.height, size);
    }
    assert.equal(list.source, outline);
    assert.equal(list.tintColor, green);
    assert.equal(off.source, outline);
    assert.equal(off.tintColor, gray);
    assert.equal(on.tintColor, null);
    assert.equal(on.source, outline.replace('fill="none"', `fill="${fill}"`).replace('stroke="#000"', `stroke="${stroke}"`));
  }
});

test('Android offers video capture explicitly and keeps mixed album selection', async () => {
  const calls = [];
  const { pickDraftMedia } = loadComponent('../../utils/draft-media.ts', { dependencies: {
    'react-native': { Platform: { OS: 'android' } },
    'expo-image-picker': {
      requestCameraPermissionsAsync: async () => ({ granted: true }),
      launchImageLibraryAsync: async options => { calls.push(['album', ...options.mediaTypes, options.selectionLimit]); return { canceled: true }; },
      launchCameraAsync: async options => { calls.push(['camera', ...options.mediaTypes]); return { canceled: true }; },
    },
    '@/utils/image-quality': { journalPickerOptions: () => ({}) },
  } });
  const { DraftMediaDialog } = loadComponent('../draft-media-dialog', { dependencies: {
    'react-native': { Platform: { OS: 'android' } },
    '@/components/app-dialog': { AppDialog: 'Dialog' },
  } });
  const { actions } = DraftMediaDialog({
    visible: true, limit: 5, onClose() {}, onSelect: source => pickDraftMedia(3, 'high', source),
  }).props;
  for (const label of ['相册', '拍照', '录像']) await actions.find(item => item.label === label).onPress();
  assert.deepEqual(calls, [['album', 'images', 'videos', 3], ['camera', 'images'], ['camera', 'videos']]);
});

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

test('shared filters expose selected state and preserve distinct actions on narrow screens', () => {
  const { FilterStrip } = loadComponent('filter-strip', { width: 320 });
  const calls = [];
  const strip = FilterStrip({ options: [
    { key: 'all', label: '全部', onPress: () => calls.push('all') },
    { key: 'manual', label: '手动', accessibilityLabel: '手动关联', selected: true, onPress: () => calls.push('manual') },
  ] });
  assert.equal(strip.props.horizontal, true);
  const [all, manual] = strip.props.children;
  assert.equal(manual.props.accessibilityLabel, '手动关联');
  assert.equal(manual.props.accessibilityState.selected, true);
  assert.equal(all.props.accessibilityState.selected, false);
  manual.props.onPress();
  all.props.onPress();
  assert.deepEqual(calls, ['manual', 'all']);
});

test('link confirmation previews both entries and only navigates after a successful write', async () => {
  const calls = [];
  let fail = true;
  const { EntryLinkDialog } = loadComponent('../entry-link-dialog', { dependencies: {
    'expo-sqlite': { useSQLiteContext: () => 'db' },
    '@/components/app-dialog': { AppDialog: 'AppDialog' },
    '@/utils/date': { formatListDateTime },
    '@/database/journal-repository': { setEntryLink: async (...args) => {
      if (fail) throw new Error('busy');
      calls.push(args);
    } },
  } });
  const source = { id: 'a', occurredAt: '2026-02-01T12:45:00', content: '开始一段旅行' };
  const target = { id: 'b', occurredAt: '2026-02-08T04:07:00', content: '' };
  const dialog = linked => EntryLinkDialog({
    source, target, linked, onClose: () => calls.push('close'), onSuccess: () => calls.push('success'),
  }).props;
  const { message, actions } = dialog(false);
  assert.match(message, /2026\/02\/01 12:45\n开始一段旅行/);
  assert.match(message, /2026\/02\/08 04:07\n媒体记录/);
  await assert.rejects(actions[1].onPress(), /busy/);
  assert.deepEqual(calls, []);
  fail = false;
  await actions[1].onPress();
  assert.deepEqual(calls.splice(0), [['db', 'a', 'b', true], 'close', 'success']);
  dialog(true).actions[0].onPress();
  assert.deepEqual(calls.splice(0), ['close']);
  await dialog(true).actions[1].onPress();
  assert.deepEqual(calls, [['db', 'a', 'b', false], 'close', 'success']);
});

test('annual heatmaps share leap-day selection and open a local date range with optional filters', () => {
  const routes = [];
  const dates = { encodeEntryDateRange, localDateKey };
  const search = loadComponent('../annual/record-search.ts', {
    router: { push: route => routes.push(route) }, dependencies: { '@/utils/entry-time-range': dates, '@/utils/review-navigation': { dayRoute } },
  });
  const day = new Date(2024, 1, 29);
  for (const data of [new Map([['2-29', 3]]), [{ key: '2024-02-29', count: 3 }, { key: '2024-03-01', count: 0 }]]) {
    let selected = null;
    const { YearHeatmap } = loadComponent('../annual/year-heatmap', { dependencies: {
      react: {
        memo: component => component, useRef: current => ({ current }), useEffect: () => {},
        useMemo: get => get(), useState: initial => [initial === null ? selected : initial, next => { selected = next; }],
      },
      '@/utils/entry-time-range': dates, '@/utils/memory-insights': { buildHeatmapGrid },
      '@/components/annual/record-search': search,
    } });
    const render = () => YearHeatmap({ year: 2024, today: day, data }).props.children;
    const weeks = render()[0].props.children.props.children[1].props.children;
    const buttons = weeks.flatMap(week => week.props.children).filter(cell => cell.type === 'Pressable');
    assert.equal(buttons.length, 1);
    assert.equal(buttons[0].props.accessibilityLabel, '2024年2月29日，3条记录');
    buttons[0].props.onPress();
    const [records, detail] = render()[1].props.children[0].props.children;
    detail.props.onPress();
    assert.equal(routes.at(-1), '/day?date=2024-02-29');
    records.props.onPress();
    assert.equal(routes.at(-1).pathname, '/search');
    assert.equal(routes.at(-1).params.time, 'range:2024-02-29:2024-02-29');
  }
  search.viewRecords(day, new Date(2024, 2, 3), { kind: 'tag', value: '周末' });
  assert.deepEqual({ ...routes.at(-1).params }, { kind: 'tag', value: '周末', time: 'range:2024-02-29:2024-03-03' });
});

test('year picker shows newest years first and restores the measured position of the selected year', () => {
  const selected = [];
  const { YearPickerSheet } = loadComponent('../annual/year-picker-sheet', { dependencies: {
    react: { useRef: current => ({ current }) }, '@/components/ui/bottom-sheet': { BottomSheet: 'BottomSheet' },
  } });
  const options = [{ year: 2022, count: 1 }, { year: 2023, count: 0 }, { year: 2024, count: 7 }];
  const sheet = YearPickerSheet({ year: 2022, options, visible: true, onSelect: year => selected.push(year) });
  const list = sheet.props.children[1];
  const rows = list.props.children;
  assert.deepEqual(Array.from(rows, row => row.key), ['2024', '2023', '2022']);
  assert.equal(rows[2].props.accessibilityState.selected, true);
  const offsets = [];
  list.props.ref.current = { scrollTo: ({ y }) => offsets.push(y) };
  rows[2].props.onLayout({ nativeEvent: { layout: { y: 152 } } });
  sheet.props.onShow();
  assert.equal(offsets.at(-1), 152);
  rows[1].props.onPress();
  assert.deepEqual(selected, [2023]);
});

test('monthly review aligns six weeks from Monday and keeps empty and future days distinct', () => {
  const { MonthCalendar, WeekBars } = loadComponent('../summary-days', { dependencies: {
    '@/components/ui/buttons': { buttonMetrics: { minimumTouchTarget: 44 } },
    '@/utils/summary-period': { monthDay },
  } });
  const trend = Array.from({ length: 31 }, (_, i) => ({
    key: localDateKey(new Date(2026, 2, i + 1)), entries: i === 28 ? 4 : 0, followUps: i === 29 ? 1 : 0, media: 0,
  }));
  const calls = [];
  const props = { trend, last: '2026-03-30', selected: '2026-03-30', onSelect: key => calls.push(key) };
  const [, weeks] = MonthCalendar(props).props.children;
  assert.equal(weeks.length, 6);
  const first = weeks[0].props.children;
  assert.equal(first[5].type, 'View');
  assert.equal(first[6].props.accessibilityLabel, '3月1日，0 条日记');
  first[6].props.onPress();
  const last = weeks[5].props.children;
  assert.ok(last[0].props.accessibilityState.selected);
  assert.match(last[0].props.accessibilityLabel, /1 条后续/);
  last[0].props.onPress();
  assert.ok(last[1].props.disabled);
  assert.equal(last[2].type, 'View');
  const bars = WeekBars({ ...props, trend: trend.slice(22, 29), selected: '2026-03-29' }).props.children;
  assert.equal(bars.length, 7);
  assert.equal(bars[6].props.accessibilityLabel, '3月29日，4 条日记');
  bars[6].props.onPress();
  assert.deepEqual(calls, ['2026-03-01', '2026-03-30', '2026-03-29']);
});

test('week bars show reply counts when no new entries exist and do not plot future zeros', () => {
  const { WeekBars } = loadComponent('../summary-days', { dependencies: {
    '@/components/ui/buttons': { buttonMetrics: { minimumTouchTarget: 44 } },
    '@/utils/summary-period': { monthDay },
  } });
  const trend = Array.from({ length: 7 }, (_, i) => ({
    key: localDateKey(new Date(2024, 11, 30 + i)), entries: 0, followUps: i === 2 ? 3 : 0, media: 0,
  }));
  const bars = WeekBars({ trend, last: '2025-01-01', selected: '2025-01-01' }).props.children;
  assert.equal(bars[0].props.children[0].props.children, 0);
  assert.equal(bars[2].props.children[0].props.children, 3);
  assert.ok(bars[2].props.accessibilityState.selected);
  assert.equal(bars[3].props.children[0].props.children, '');
  assert.ok(bars[3].props.disabled);
});

test('shared profile header keeps the settings layout and three separate edit actions', () => {
  const { ProfileHeader } = loadComponent('../profile-header', { dependencies: {
    'expo-image': { Image: 'Image' },
    '@/preferences/app-preferences': { useAppPreferences: () => ({
      preferences: { nickname: '拾时', signature: '签名' }, readingTheme: theme,
    }) },
    '@/theme/tokens': { colors: {}, fonts: {}, radii: {}, spacing: { xs: 4, sm: 8, md: 12 } },
  } });
  const events = [];
  const header = ProfileHeader({ onEdit: name => events.push(name) });
  const [avatar, info] = header.props.children;
  assert.equal(info.props.style.gap, 4);
  avatar.props.onPress();
  for (const item of info.props.children) {
    assert.equal(item.props.style({ pressed: false })[0].minHeight, 24);
    assert.equal(item.props.children.props.numberOfLines, 1);
    item.props.onPress();
  }
  assert.deepEqual(events, ['avatar', 'nickname', 'signature']);
});
