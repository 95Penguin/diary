import assert from 'node:assert/strict';
import test from 'node:test';

import { clusterFootprintPlaces, footprintRangeLabel, isValidFootprintRange, groupFootprintPlaces, groupFootprintRegions, initialFootprintCamera, summarizeFootprintPlace } from '../src/utils/footprint.ts';

test('footprint groups repeated visits and keeps recent entries first', () => {
  const places = groupFootprintPlaces([
    { id: '1', content: '早上', occurredAt: '2026-07-01T01:00:00.000Z', locationName: '图书馆', latitude: 30.12341, longitude: 120.12341 },
    { id: '2', content: '下午', occurredAt: '2026-07-02T01:00:00.000Z', locationName: '图书馆', latitude: 30.12344, longitude: 120.12344 },
    { id: '3', content: '回家', occurredAt: '2026-07-03T01:00:00.000Z', locationName: '家', latitude: 30.2, longitude: 120.2 },
  ]);
  assert.equal(places.length, 2);
  const library = places.find((place) => place.name === '图书馆');
  assert.deepEqual(library?.entries.map((entry) => entry.id), ['2', '1']);
});

test('footprint clusters at low zoom and separates at street zoom', () => {
  const places = groupFootprintPlaces([
    { id: '1', content: 'A', occurredAt: '2026-07-01T01:00:00.000Z', locationName: 'A', latitude: 30.1, longitude: 120.1 },
    { id: '2', content: 'B', occurredAt: '2026-07-02T01:00:00.000Z', locationName: 'B', latitude: 30.2, longitude: 120.2 },
  ]);
  assert.equal(clusterFootprintPlaces(places, 4).length, 1);
  assert.equal(clusterFootprintPlaces(places, 14).length, 2);
  assert.ok(initialFootprintCamera(places).zoom > 3);
});

test('a single footprint opens at neighborhood-level zoom', () => {
  const places = groupFootprintPlaces([
    { id: '1', content: '看书', occurredAt: '2026-07-01T01:00:00.000Z', locationName: '图书馆', latitude: 39.96, longitude: 116.36 },
  ]);
  assert.equal(initialFootprintCamera(places).zoom, 14);
});

test('footprint regions keep nearby campus buildings together at every map zoom', () => {
  const places = groupFootprintPlaces([
    { id: '1', content: '看书', occurredAt: '2026-07-01T01:00:00.000Z', locationName: '图书馆', latitude: 39.9627, longitude: 116.3607 },
    { id: '2', content: '回宿舍', occurredAt: '2026-07-02T01:00:00.000Z', locationName: '学十公寓', latitude: 39.9642, longitude: 116.3622 },
    { id: '3', content: '旅行', occurredAt: '2026-07-03T01:00:00.000Z', locationName: '颐和园', latitude: 39.9999, longitude: 116.2755 },
  ]);
  const regions = groupFootprintRegions(places);
  assert.equal(regions.length, 2);
  assert.equal(regions.find((region) => region.places.length === 2)?.places.length, 2);
});

test('footprint place summary counts visits and distinct local dates', () => {
  const [place] = groupFootprintPlaces([
    { id: '1', content: '早上', occurredAt: '2026-07-01T01:00:00.000Z', locationName: '图书馆', latitude: 30.1, longitude: 120.1 },
    { id: '2', content: '晚上', occurredAt: '2026-07-01T12:00:00.000Z', locationName: '图书馆', latitude: 30.1, longitude: 120.1 },
    { id: '3', content: '次日', occurredAt: '2026-07-02T01:00:00.000Z', locationName: '图书馆', latitude: 30.1, longitude: 120.1 },
  ]);
  assert.deepEqual(summarizeFootprintPlace(place), {
    visits: 3,
    visitDays: 2,
    firstVisitedAt: '2026-07-01T01:00:00.000Z',
    lastVisitedAt: '2026-07-02T01:00:00.000Z',
  });
});

test('footprints use local calendar days and chronological order for timestamps with different offsets', () => {
  const early = new Date(2026, 0, 1, 0, 30);
  const late = new Date(2026, 0, 1, 23, 30);
  const plus14 = new Date(early.getTime() + 14 * 3600000).toISOString().slice(0, -1) + '+14:00';
  const minus12 = new Date(late.getTime() - 12 * 3600000).toISOString().slice(0, -1) + '-12:00';
  const [place] = groupFootprintPlaces([plus14, minus12, early.toISOString(), late.toISOString()].map(occurredAt => ({
    occurredAt, locationName: '湖畔', latitude: 30, longitude: 120,
  })));
  const stats = summarizeFootprintPlace(place);
  assert.equal(stats.visitDays, 1);
  assert.equal(Date.parse(place.entries[0].occurredAt), late.getTime());
  assert.equal(Date.parse(stats.firstVisitedAt), early.getTime());
  assert.equal(Date.parse(stats.lastVisitedAt), late.getTime());
  place.entries.push({ occurredAt: new Date(2026, 0, 2, 0, 0).toISOString() });
  assert.equal(summarizeFootprintPlace(place).visitDays, 2);
});

test('footprint ranges reject impossible or reversed dates and show years across New Year', () => {
  const today = new Date(2026, 3);
  assert.equal(isValidFootprintRange('2024-02-29', '2024-02-29'), true);
  assert.equal(isValidFootprintRange('2026-02-29', '2026-03-01'), false);
  assert.equal(isValidFootprintRange('2026-03-01', '2026-04-31'), false);
  assert.equal(isValidFootprintRange('2026-01-01', '2025-12-31'), false);
  assert.equal(footprintRangeLabel({ start: '2025-12-31', end: '2026-01-01' }, today), '2025.12.31—2026.01.01');
  assert.equal(footprintRangeLabel({ start: '2025-01-01', end: '2025-06-15' }, today), '2025.01.01—06.15');
  assert.equal(footprintRangeLabel({ start: '2026-01-01', end: '2026-06-15' }, today), '01.01—06.15');
});
