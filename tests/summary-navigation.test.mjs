import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import * as jsx from 'react/jsx-runtime';
import ts from 'typescript';

import * as ranges from '../src/database/statistics-range.ts';
import * as dates from '../src/utils/entry-time-range.ts';
import * as review from '../src/utils/review-navigation.ts';
import * as navigation from '../src/utils/summary-navigation.ts';
import * as period from '../src/utils/summary-period.ts';

const today = new Date(2026, 4, 7, 10);
const key = dates.localDateKey;
const { adjacentSummaryDate, summaryPeriodLabel } = navigation;

test('period navigation clamps the day in short months and never advances beyond today', () => {
  const move = (date, delta) => key(adjacentSummaryDate('month', date, delta, today));
  assert.equal(move(new Date(2024, 0, 31), 1), '2024-02-29');
  assert.equal(move(new Date(2025, 2, 31), -1), '2025-02-28');
  assert.equal(move(new Date(2026, 0, 21), -1), '2025-12-21');
  assert.equal(move(new Date(2026, 3, 30), 1), '2026-05-07');
  assert.equal(move(today, 1), '2026-05-07');
  assert.equal(key(adjacentSummaryDate('week', new Date(2026, 4, 3), 1, today)), '2026-05-07');
});

test('weeks display both years over New Year and retain the local day through DST', () => {
  assert.equal(summaryPeriodLabel('week', new Date(2025, 0, 1), today), '2024/12/30 – 2025/01/05');
  assert.equal(summaryPeriodLabel('week', new Date(2025, 0, 6), today), '2025年1月6日 – 12日');
  assert.equal(summaryPeriodLabel('week', new Date(2026, 4, 1), today), '4月27日 – 5月3日');
  assert.equal(key(adjacentSummaryDate('week', new Date(2024, 10, 3), 1, today)), '2024-11-10');
  assert.equal(key(adjacentSummaryDate('week', new Date(2024, 2, 11), -1, today)), '2024-03-04');
});

const sources = new Map(['app/summaries', 'components/summary-date-sheet'].map(file => [file, ts.transpileModule(
  readFileSync(new URL('../src/' + file + '.tsx', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } },
).outputText]));

function mount(file, props = {}, fontScale = 1.5) {
  const slots = [];
  let index = 0;
  const dependencies = {
    'react/jsx-runtime': jsx,
    react: {
      useState(initial) {
        const i = index++;
        if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
        return [slots[i], value => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; }];
      },
      useMemo: get => get(),
    },
    'react-native': { Pressable: 'Press', Text: 'Text', StyleSheet: { create: s => s },
      useWindowDimensions: () => ({ width: 320, fontScale }) },
    'expo-router': { useLocalSearchParams: () => props.params ?? { period: 'week' } },
    '@/components/annual/review': { AnnualReview: 'Annual', ExportReview: 'Export' },
    '@/components/annual/year-picker-sheet': { YearPickerSheet: 'Years' },
    '@/components/summary-date-sheet': { SummaryDateSheet: 'Sheet' },
    '@/components/number-wheel-column': { NumberWheelColumn: 'Wheel', NUMBER_WHEEL_ITEM_HEIGHT: 44 },
    '@/components/period-statistics': { PeriodStatistics: 'Stats' },
    '@/components/ui/buttons': { IconButton: 'Arrow', PrimaryButton: 'Confirm' },
    '@/components/ui/page-header': { PageHeader: 'Header' },
    '@/components/ui/period-tabs': { PeriodTabs: 'Tabs' },
    '@/database/statistics-repository': ranges,
    '@/preferences/app-preferences': { useAppPreferences: () => ({ readingTheme: {} }) },
    '@/theme/tokens': { fonts: {}, spacing: { xl: 20 }, radii: {} },
    '@/utils/review-navigation': review,
    '@/utils/summary-navigation': navigation,
    '@/utils/summary-period': period,
    '@/utils/entry-time-range': dates,
    '@/hooks/use-period-summary': { usePeriodSummary: (kind, anchor) => ({
      summary: {
        annual: kind === 'year' ? { years: [{ year: 2024 }, { year: 2025 }, { year: 2026 }] } : null,
        overview: { current: { totals: { entries: 5 }, anchor } },
      },
    }) },
  };
  class Clock extends Date {
    constructor(...values) { super(...(values.length ? values : [today.getTime()])); }
  }
  const api = {};
  vm.runInNewContext(sources.get(file), { exports: api, Date: Clock, require: name => dependencies[name] ?? {} });
  const component = api.default ?? api.SummaryDateSheet;
  return type => {
    index = 0;
    function find(node) {
      if (Array.isArray(node)) return node.flatMap(find);
      if (!node?.props) return [];
      return node.type === type ? [node.props] : find(node.props.children);
    }
    return find(component(props));
  };
}

test('selected days survive tab changes, annual export and year picker remain separate, reset clears selection', () => {
  const find = mount('app/summaries');
  const choose = kind => find('Tabs')[0].onSelect(kind);
  assert.equal(find('Arrow')[1].disabled, true);
  find('Press')[0].onPress();
  find('Sheet')[0].onSelect(new Date(2024, 11, 31));
  assert.equal(find('Stats')[0].selectedDay, '2024-12-31');
  assert.equal(key(find('Stats')[0].overview.current.anchor), '2024-12-30');
  find('Stats')[0].onSelectDay('2025-01-02');
  choose('month');
  assert.equal(key(find('Stats')[0].overview.current.anchor), '2025-01-01');
  assert.equal(find('Header')[0].action.label, '回到本月');
  choose('year');
  find('Press')[0].onPress();
  find('Years')[0].onSelect(2024);
  assert.equal(find('Header')[0].action.label, '导出');
  find('Header')[0].action.onPress();
  assert.equal(key(find('Export')[0].overview.current.anchor), '2024-01-01');
  find('Export')[0].close();
  choose('week');
  assert.equal(find('Stats')[0].selectedDay, '2025-01-02');
  find('Header')[0].action.onPress();
  assert.equal(find('Stats')[0].selectedDay, null);
  assert.equal(key(find('Stats')[0].overview.current.anchor), '2026-05-04');
  assert.equal(find('Arrow')[1].disabled, true);
  assert.equal(find('Header')[0].action, undefined);
});

test('date wheels constrain the current month and leap day, and only confirm on explicit selection', () => {
  let selected;
  const find = mount('components/summary-date-sheet', {
    period: 'week', value: new Date(2024, 0, 31), today, onSelect: date => { selected = key(date); },
  });
  find('Wheel')[1].onSelect(2);
  assert.equal(find('Wheel')[2].selected, 29);
  find('Wheel')[1].onSelect(3);
  assert.equal(find('Wheel')[2].selected, 31);
  find('Wheel')[1].onSelect(2);
  find('Wheel')[0].onSelect(2026);
  assert.equal(find('Wheel')[2].selected, 28);
  assert.equal(find('Wheel')[1].values.at(-1), 5);
  find('Wheel')[1].onSelect(5);
  assert.equal(find('Wheel')[2].values.at(-1), 7);
  assert.equal(selected, undefined);
  find('Confirm')[0].onPress();
  assert.equal(selected, '2026-05-07');
  const month = mount('components/summary-date-sheet', { period: 'month', value: today, today });
  assert.equal(month('Wheel').length, 2);
  assert.equal(month('Wheel')[0].values.at(-1), 2026);
  assert.equal(month('Wheel')[1].values.at(-1), 5);
});

test('very large fonts use flexible date rows instead of fixed-height wheel text', () => {
  let selected;
  const find = mount('components/summary-date-sheet', {
    period: 'week', value: today, today, onSelect: date => { selected = key(date); },
  }, 2.1);
  assert.equal(find('Wheel').length, 0);
  find('Confirm')[0].onPress();
  assert.equal(selected, '2026-05-07');
});

test('month navigation carries the date to the right week and rejects future jumps', () => {
  const find = mount('app/summaries');
  const choose = kind => find('Tabs')[0].onSelect(kind);
  const jump = value => {
    find('Press')[0].onPress();
    find('Sheet')[0].onSelect(value);
  };
  choose('month');
  jump(new Date(2026, 10, 1));
  assert.equal(key(find('Stats')[0].overview.current.anchor), '2026-05-01');
  jump(new Date(2026, 0, 31));
  find('Arrow')[1].onPress();
  assert.equal(key(find('Stats')[0].overview.current.anchor), '2026-02-01');
  choose('week');
  assert.equal(key(find('Stats')[0].overview.current.anchor), '2026-02-23');
  choose('month');
  find('Header')[0].action.onPress();
  assert.equal(key(find('Stats')[0].overview.current.anchor), '2026-05-01');
  assert.equal(find('Arrow')[1].disabled, true);
});

test('a date detail link opens the matching week, month or year and ignores a future date', () => {
  for (const [kind, anchor] of [['week', '2024-12-30'], ['month', '2025-01-01'], ['year', '2025-01-01']]) {
    const find = mount('app/summaries', review.summaryRoute(kind, '2025-01-02'));
    const page = find(kind === 'year' ? 'Annual' : 'Stats')[0];
    assert.equal(key(page.overview.current.anchor), anchor);
    if (kind !== 'year') assert.equal(page.selectedDay, '2025-01-02');
  }
  const find = mount('app/summaries', review.summaryRoute('week', '2026-05-08'));
  assert.equal(find('Stats')[0].selectedDay, null);
});
