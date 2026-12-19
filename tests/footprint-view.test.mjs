import assert from 'node:assert/strict';
import test from 'node:test';

import { clusterFootprintPlaces } from '../src/utils/footprint.ts';
import { footprintLocationParams, footprintStats, mappedPlaces, matchingPlaces, sortedPlaces } from '../src/utils/footprint-view.ts';

function entry(id, locationName, date, latitude = 30.1234) {
  return { id, locationName, content: '', longitude: 120.1234, latitude, occurredAt: new Date(...date).toISOString() };
}

const range = { start: '2025-12-31', end: '2026-01-01' };
const library = '书店 A & B/南门';
const entries = [
  entry('0', library, [2025, 11, 30, 23, 59]),
  entry('1', library, [2025, 11, 31, 0, 0]),
  entry('2', library, [2026, 0, 1, 10]),
  entry('3', library, [2026, 0, 1, 23, 59], 30.2234),
  entry('4', '公园', [2026, 0, 1, 11]),
  entry('5', '公园', [2026, 0, 1, 12]),
  entry('6', '公园', [2026, 0, 1, 13]),
  entry('7', '公园', [2026, 0, 2]),
];
const prefs = { [library]: { category: '旅行', favorite: true }, 公园: { category: '常去', favorite: false } };

test('map totals count distinct days across points, independent of zoom or sorting', () => {
  const places = mappedPlaces(entries, prefs, range);
  assert.deepEqual(footprintStats(places), { places: 3, days: 2, records: 6 });
  assert.equal(clusterFootprintPlaces(places, 4).length, 1);
  const street = clusterFootprintPlaces(places, 17);
  assert.equal(street.length, 2);
  assert.deepEqual(footprintStats(street.flatMap(region => region.places)), footprintStats(places));
  assert.deepEqual(sortedPlaces(places, 'visits').map(p => p.entries[0].id), ['2', '6', '3']);
  assert.deepEqual(sortedPlaces(places, 'recent').map(p => p.entries[0].id), ['3', '6', '2']);
});

test('name, favorite, category and local time filters intersect, then detail uses just that point', () => {
  const places = mappedPlaces(entries, prefs, range);
  const found = matchingPlaces(places, ' a & b ', true, '旅行');
  assert.equal(found.length, 2);
  assert.equal(matchingPlaces(places, '', true, '常去').length, 0);
  assert.equal(matchingPlaces(places, '园', false, null).length, 1);
  assert.deepEqual(found[1].entries.map(e => e.id), ['2', '1']);
  assert.deepEqual(footprintLocationParams(found[1], range), {
    name: library, point: '30.123,120.123', time: 'range:2025-12-31:2026-01-01',
  });
  assert.deepEqual(footprintLocationParams(found[0], null), { name: library, point: '30.223,120.123' });
  assert.equal(footprintStats(mappedPlaces(entries, {}, null)).records, entries.length);
  assert.deepEqual(footprintStats([]), { places: 0, records: 0, days: 0 });
});

test('different names at one coordinate remain reachable at maximum zoom, including clusters over five places', () => {
  const places = mappedPlaces(['A', 'a', 'B', 'C', 'D', 'E', 'F'].map(name => entry(name, name, [2026, 0, 2])), {}, null);
  const regions = clusterFootprintPlaces(places, 17);
  assert.equal(regions.length, 1);
  assert.equal(regions[0].places.length, 7);
  assert.equal(matchingPlaces(places, 'a', false, null).length, 2);
});

test('many entries at one point produce one row, unique dates and all matching records', () => {
  const rows = Array.from({ length: 20000 }, (_, i) => entry(String(i), '书店', [2026, 0, 1 + i % 20]));
  const places = mappedPlaces(rows, {}, { start: '2026-01-03', end: '2026-01-18' });
  assert.deepEqual(footprintStats(places), { places: 1, days: 16, records: 16000 });
});
