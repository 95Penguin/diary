import assert from 'node:assert/strict';
import test from 'node:test';

import { findLocationDuplicates } from '../src/utils/location-duplicates.ts';

test('detects nearby and similarly named locations without suggesting distant unrelated places', () => {
  const suggestions = findLocationDuplicates([
    { name: '北邮', count: 2, latitude: 39.962, longitude: 116.358 },
    { name: '北京邮电大学', count: 4, latitude: 39.9624, longitude: 116.3583 },
    { name: '学校东门', count: 1, latitude: 39.966, longitude: 116.359 },
    { name: '上海外滩', count: 1, latitude: 31.24, longitude: 121.49 },
  ]);
  assert.equal(suggestions.length, 1);
  assert.equal(suggestions[0].first.name, '北邮');
  assert.equal(suggestions[0].second.name, '北京邮电大学');
  assert.equal(suggestions[0].reason, '距离很近');
  assert.ok(suggestions[0].distanceMeters < 120);
});

test('uses name similarity only within a conservative two-kilometer range', () => {
  const suggestions = findLocationDuplicates([
    { name: '北京邮电大学', count: 2, latitude: 39.962, longitude: 116.358 },
    { name: '北京邮电大学海淀校区', count: 1, latitude: 39.972, longitude: 116.358 },
    { name: '北京邮电大学沙河校区', count: 1, latitude: 40.16, longitude: 116.28 },
  ]);
  assert.equal(suggestions.length, 1);
  assert.equal(suggestions[0].reason, '名称相似');
  assert.equal(suggestions[0].second.name, '北京邮电大学海淀校区');
});

const point = (name, meters, longitude = 0) => ({ name, latitude: meters / 111320, longitude, count: 1 });

// Deliberately exhaustive reference: the old edit distance, all pairs, stable sort and slice.
function reference(locations) {
  function similar(a, b) {
    const clean = name => name.toLocaleLowerCase().replace(/[\s·•,，.。()（）\-_/]/g, '');
    const left = clean(a), right = clean(b);
    if (!left || !right || left === right) return false;
    if (Math.min(left.length, right.length) >= 2 && (left.includes(right) || right.includes(left))) return true;
    let previous = Array.from({ length: right.length + 1 }, (_, i) => i);
    for (let i = 1; i <= left.length; i++) {
      const row = [i];
      for (let j = 1; j <= right.length; j++) {
        row.push(Math.min(row[j - 1] + 1, previous[j] + 1, previous[j - 1] + Number(left[i - 1] !== right[j - 1])));
      }
      previous = row;
    }
    return 1 - previous.at(-1) / Math.max(left.length, right.length) >= 0.66;
  }
  const matches = [];
  for (const [i, first] of locations.entries()) {
    for (let j = i + 1; j < locations.length; j++) {
      const second = locations[j];
      const latitude = (first.latitude + second.latitude) / 2;
      const meters = Math.hypot((first.latitude - second.latitude) * 111320,
        (first.longitude - second.longitude) * 111320 * Math.cos(latitude * Math.PI / 180));
      if (meters <= 120 || (meters <= 2000 && similar(first.name, second.name))) {
        matches.push({ first, second, distanceMeters: Math.round(meters), reason: meters <= 120 ? '距离很近' : '名称相似' });
      }
    }
  }
  return matches.sort((a, b) => a.distanceMeters - b.distanceMeters).slice(0, 20);
}

test('distance thresholds are inclusive before rounding and near places need no name match', () => {
  const match = (meters, other = '甲乙北') => findLocationDuplicates([point('甲乙东', 0), point(other, meters)])[0];
  assert.equal(match(120, '南').reason, '距离很近');
  assert.equal(match(120.01, '南'), undefined);
  assert.equal(match(120.01).reason, '名称相似');
  assert.equal(match(2000).distanceMeters, 2000);
  assert.equal(match(2000.01), undefined);
  assert.equal(match(500, '甲乙·东'), undefined);
  assert.equal(match(500, '甲乙东城门公园南门').reason, '名称相似');
  assert.equal(match(500, '甲西北'), undefined);
});

test('rounded distance ties retain input order, even across the 120 meter pass boundary', () => {
  const points = [point('地铁口', 0), point('地铁口东', 120.3)];
  for (let i = 1; i <= 22; i++) {
    points.push(point('商店', 0, i), point('花园', 119.9, i));
  }
  const actual = findLocationDuplicates(points);
  assert.equal(actual.length, 20);
  assert.equal(actual[0].reason, '名称相似');
  assert.deepEqual(actual, reference(points));
  for (let i = 0; i < actual.length; i++) {
    assert.equal(actual[i].first, points[i * 2]);
    assert.equal(actual[i].second, points[i * 2 + 1]);
  }
});

test('matches exhaustive search across latitudes, adjacent cells, normalization and dense samples', () => {
  let seed = 317;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const names = ['校园', '校园·东', '校 园 北', 'A-1', 'a_1', '🚌南门', '🚌北门', '南', '东', 'a.12', '·', 'B校门'];
  for (const latitude of [-89.999, -74, -31.9, -0.001, 0, 39.962, 75.2, 89.999]) {
    for (const extent of [0.00001, 0.004, 0.1]) {
      const locations = Array.from({ length: 64 }, (_, index) => ({
        name: names[Math.floor(rand() * names.length)], count: index,
        latitude: Math.min(90, Math.max(-90, latitude + (rand() - 0.5) * extent)),
        longitude: (rand() - 0.5) * extent / Math.max(0.001, Math.cos(latitude * Math.PI / 180)),
      }));
      assert.deepEqual(findLocationDuplicates(locations), reference(locations));
    }
  }
});

test('large sparse and co-located samples require no name comparisons and keep only the first twenty pairs', () => {
  const locations = Array.from({ length: 20000 }, (_, i) => ({
    count: i, latitude: Math.floor(i / 200) / 10, longitude: i % 200 / 10,
    get name() { throw new Error('unnecessary name lookup'); },
  }));
  assert.deepEqual(findLocationDuplicates(locations), []);
  for (const point of locations) point.latitude = point.longitude = 0;
  const dense = findLocationDuplicates(locations);
  assert.equal(dense.length, 20);
  assert.ok(dense.every((pair, i) => pair.first === locations[0] && pair.second === locations[i + 1]));
});
