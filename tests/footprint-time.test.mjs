import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import * as jsx from 'react/jsx-runtime';
import ts from 'typescript';

import * as dates from '../src/utils/entry-time-range.ts';
import * as footprint from '../src/utils/footprint.ts';
import * as time from '../src/utils/footprint-time.ts';
import * as navigation from '../src/utils/summary-navigation.ts';

const today = new Date(2026, 2, 8, 0, 10);
const { footprintTimeLabel, footprintTimeRange } = time;

test('time filters cover complete local calendar months and years with inclusive endpoints', () => {
  assert.equal(footprintTimeRange({ kind: 'all' }), null);
  assert.deepEqual(footprintTimeRange({ kind: 'year', year: 2024 }), { start: '2024-01-01', end: '2024-12-31' });
  for (const [month, day] of [['2024-02', 29], ['2025-02', 28], ['2026-03', 31], ['2025-11', 30], ['2025-12', 31]]) {
    assert.deepEqual(footprintTimeRange({ kind: 'month', month }), { start: month + '-01', end: month + '-' + day });
  }
  const range = { start: '2025-12-31', end: '2026-01-01' };
  assert.deepEqual(footprintTimeRange({ kind: 'range', ...range }), range);
});

test('relative labels use the local day and keep years for historical months and cross-year ranges', () => {
  const localNewYear = new Date(2026, 0, 1, 0, 15);
  const label = value => footprintTimeLabel(value, localNewYear);
  assert.equal(label({ kind: 'all' }), '全部时间');
  assert.equal(label({ kind: 'year', year: 2026 }), '今年');
  assert.equal(label({ kind: 'year', year: 2025 }), '2025 年');
  assert.equal(label({ kind: 'month', month: '2026-01' }), '本月');
  assert.equal(label({ kind: 'month', month: '2025-01' }), '2025 年 1 月');
  assert.equal(label({ kind: 'range', start: '2025-12-31', end: '2026-01-01' }), '2025.12.31—2026.01.01');
  assert.equal(label({ kind: 'range', start: '2026-01-01', end: '2026-01-01' }), '2026.01.01');
});

const source = ts.transpileModule(readFileSync(new URL('../src/components/footprint/time-sheet.tsx', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
}).outputText;

function mount(value, fontScale = 1) {
  const events = [];
  const slots = [];
  let index;
  const modules = {
    react: {
      useMemo: fn => fn(),
      useState(initial) {
        const i = index++;
        if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
        return [slots[i], next => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }];
      },
    },
    'react/jsx-runtime': jsx,
    'react-native': {
      useWindowDimensions: () => ({ width: 320, fontScale }),
      Pressable: 'Press', Text: 'Text', StyleSheet: { create: s => s },
    },
    '@/components/number-wheel-column': { NUMBER_WHEEL_ITEM_HEIGHT: 44, NumberWheelColumn: 'Wheel' },
    '@/components/summary-date-sheet': { DateStep: 'Step' },
    '@/components/ui/buttons': { PrimaryButton: 'Submit', SecondaryButton: 'Quick' },
    '@/components/ui/bottom-sheet': { BottomSheet: 'Sheet' },
    '@/components/ui/period-tabs': { PeriodTabs: 'Tabs' },
    '@/preferences/app-preferences': { useAppPreferences: () => ({ readingTheme: {} }) },
    '@/theme/tokens': { fonts: {}, radii: {}, spacing: { xl: 20 } },
    '@/utils/entry-time-range': dates, '@/utils/footprint-time': time,
    '@/utils/footprint': footprint, '@/utils/summary-navigation': navigation,
  };
  const api = {};
  vm.runInNewContext(source, { exports: api, require: id => modules[id] });
  function render(type) {
    index = 0;
    function find(node) {
      if (Array.isArray(node)) return node.flatMap(find);
      if (!node?.props) return [];
      return node.type === type ? [node.props] : find(node.props.children);
    }
    return find(api.FootprintTimeSheet({
      today, value, onClose: () => events.push('cancel'), onSelect: next => events.push({ ...next }),
    }));
  }
  return { render, events, choose: mode => render('Tabs')[0].onSelect(mode), submit: () => render('Submit')[0].onPress() };
}

test('time sheet applies current or historical filters only after confirmation', () => {
  for (const [index, expected] of [[0, { kind: 'year', year: 2026 }], [1, { kind: 'month', month: '2026-03' }]]) {
    const { events, render, submit } = mount({ kind: 'all' });
    render('Quick')[index].onPress();
    assert.deepEqual(events, []);
    assert.equal(render('Wheel')[0].values.at(-1), 2026);
    submit();
    assert.deepEqual(events, [expected]);
  }
  const { events, render, choose, submit } = mount({ kind: 'all' });
  choose('month');
  assert.equal(render('Wheel')[1].values.at(-1), 3);
  render('Wheel')[0].onSelect(2024);
  assert.equal(render('Wheel')[1].values.at(-1), 12);
  render('Wheel')[1].onSelect(12);
  choose('year');
  render('Wheel')[0].onSelect(2023);
  choose('month');
  submit();
  assert.deepEqual(events, [{ kind: 'month', month: '2024-12' }]);
});

test('editing a range is reversible, rejects reversed endpoints and respects leap days and today', () => {
  const initial = Object.freeze({ kind: 'range', start: '2024-01-31', end: '2026-03-08' });
  const { events, render, submit } = mount(initial);
  render('Wheel')[1].onSelect(2);
  assert.equal(render('Wheel')[2].selected, 29);
  render('Press').find(p => p.accessibilityLabel?.startsWith('结束日期')).onPress();
  assert.equal(render('Wheel')[2].values.at(-1), 8);
  render('Wheel')[0].onSelect(2023);
  assert.equal(render('Submit')[0].disabled, true);
  submit();
  assert.deepEqual(events, []);
  render('Wheel')[0].onSelect(2025);
  assert.equal(render('Submit')[0].disabled, false);
  submit();
  assert.deepEqual(events, [{ kind: 'range', start: '2024-02-29', end: '2025-03-08' }]);

  const cancel = mount(initial);
  cancel.render('Wheel')[0].onSelect(2025);
  cancel.render('Sheet')[0].onClose();
  assert.deepEqual(cancel.events, ['cancel']);
  assert.equal(initial.start, '2024-01-31');
});

test('large type provides flexible year, month, day controls with identical limits', () => {
  const { events, render, choose, submit } = mount({ kind: 'year', year: 2024 }, 2);
  assert.equal(render('Wheel').length, 0);
  render('Step')[0].onSelect(2023);
  submit();
  assert.deepEqual(events, [{ kind: 'year', year: 2023 }]);
  choose('range');
  assert.deepEqual(Array.from(render('Step'), item => item.maximum), [2026, 12, 31]);
});
