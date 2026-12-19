import assert from 'node:assert/strict';
import test from 'node:test';

import { migrateDatabase } from '../src/database/migrate.ts';
import { applyCoordinatesToLocations, listFootprintEntries, listPendingFootprintEntries } from '../src/database/journal-repository.ts';
import { subscribeToJournalDataChanges } from '../src/utils/journal-data-events.ts';
import { previewLocations } from '../src/utils/pending-locations.ts';
import { createTestDatabase } from './sqlite-test-adapter.mjs';

const stamp = '2025-01-01T00:00:00.000Z';
const text = '微风🍃'.repeat(180);
const point = { latitude: 31.234567, longitude: 121.487654 };

async function setup(t) {
  const db = createTestDatabase();
  t.after(() => db.close());
  await migrateDatabase(db);
  return db;
}

async function add(db, id, name, { draft = false, located = false, date = stamp } = {}) {
  await db.runAsync(
    'INSERT INTO ' + (draft ? 'drafts' : 'entries') +
    '(id,content,occurred_at,created_at,updated_at,location_name,latitude,longitude) VALUES(?,?,?,?,?,?,?,?)',
    id, text, date, date, date, name, located ? 30 : null, located ? 120 : null,
  );
}

test('pending records paginate through tied dates, respect literal search and never read full journal text', async t => {
  const db = await setup(t);
  for (let i = 0; i < 67; i++) await add(db, 'id-' + i, i === 0 ? '50%_Cafe' : '博物馆');
  await add(db, 'newest', '博物馆', { date: '2024-12-31T23:30:00-01:00' });
  await add(db, 'blank', '   ');
  await add(db, 'placed', '博物馆', { located: true });
  const result = await listFootprintEntries(db);
  assert.equal(result.missingCoordinates, 68);
  assert.equal(result.pendingEntries.length, 30);
  assert.equal(result.pendingEntries[0].id, 'newest');
  assert.deepEqual(result.pendingGroups, [{ locationName: '博物馆', count: 67 }, { locationName: '50%_Cafe', count: 1 }]);
  const second = await listPendingFootprintEntries(db, result.pendingEntries.at(-1));
  const third = await listPendingFootprintEntries(db, second.at(-1));
  assert.equal(third.length, 8);
  const rows = [...result.pendingEntries, ...second, ...third];
  assert.equal(new Set(rows.map(item => item.id)).size, 68);
  assert.ok([...result.entries, ...rows].every(item => item.content === [...text].slice(0, 140).join('')));
  assert.deepEqual((await listPendingFootprintEntries(db, undefined, '%_ca')).map(item => item.id), ['id-0']);
});

test('only requested names and missing coordinates change, drafts are opt-in in the map', async t => {
  const db = await setup(t);
  await add(db, 'located', '广场', { located: true });
  await add(db, 'deleted', '广场');
  await db.runAsync("UPDATE entries SET deleted_at = ? WHERE id = 'deleted'", stamp);
  await add(db, 'pending', '广场');
  await add(db, 'other', '广场东');
  await add(db, 'note', '广场', { draft: true });
  await add(db, 'saved', '广场', { draft: true, located: true });
  const updates = [{ locationName: '广场', ...point }];
  const revisions = [];
  t.after(subscribeToJournalDataChanges(change => revisions.push(change)));
  const update = includeDrafts => applyCoordinatesToLocations(db, updates, { includeDrafts });
  assert.deepEqual(await update(false), { entries: 1, drafts: 0 });
  const snapshot = async table => (await db.getAllAsync('SELECT id, latitude FROM ' + table + ' ORDER BY id'))
    .map(row => [row.id, row.latitude]);
  assert.deepEqual(await snapshot('entries'), [['deleted', null], ['located', 30], ['other', null], ['pending', point.latitude]]);
  assert.deepEqual(await snapshot('drafts'), [['note', null], ['saved', 30]]);
  assert.deepEqual(await update(true), { entries: 0, drafts: 1 });
  assert.deepEqual(await snapshot('drafts'), [['note', point.latitude], ['saved', 30]]);
  assert.deepEqual(await update(true), { entries: 0, drafts: 0 });
  assert.equal(revisions.length, 2);
});

test('cancelling a batch rolls back earlier writes and emits no refresh', async t => {
  const db = await setup(t);
  await add(db, 'a', '公园');
  await add(db, 'draft', '公园', { draft: true });
  await add(db, 'b', '图书馆');
  const updates = ['公园', '图书馆'].map(locationName => ({ locationName, ...point }));
  let checks = 0;
  let revisions = 0;
  t.after(subscribeToJournalDataChanges(() => revisions++));
  await assert.rejects(applyCoordinatesToLocations(db, updates, { cancelled: () => ++checks === 2 }), /cancelled/);
  assert.equal((await listFootprintEntries(db)).missingCoordinates, 2);
  assert.equal((await db.getFirstAsync('SELECT latitude FROM drafts')).latitude, null);
  assert.equal(revisions, 0);
});

test('name-only mode and personal nicknames never reach the service, uncertain matches remain unselected', async () => {
  const groups = ['家', '学校', '南门', '未找到', '断网', '无效', '图书馆'].map(locationName => ({ locationName, count: 2 }));
  const requests = [];
  const geocoder = {
    async geocodeAsync(name) {
      requests.push(name);
      if (name === '南门') return [point, point];
      if (name === '未找到') return [];
      if (name === '断网') throw new Error('offline');
      if (name === '无效') return [{ latitude: 120, longitude: 400 }];
      return [point];
    },
    async reverseGeocodeAsync(coords) {
      requests.push(coords);
      return [{ city: '上海市', name: '图书馆' }];
    },
  };
  const progress = [];
  const read = privacy => previewLocations(groups, privacy, geocoder, () => false, n => progress.push(n));
  assert.deepEqual(await read('nameOnly'), []);
  assert.deepEqual(requests, []);
  const result = await read('approximate');
  const rounded = { latitude: 31.23, longitude: 121.49 };
  assert.deepEqual(requests, ['南门', '未找到', '断网', '无效', '图书馆', rounded]);
  assert.deepEqual(result.filter(row => row.point).map(row => row.point), [rounded]);
  assert.match(result.at(-1).detail, /图书馆/);
  assert.deepEqual(progress, [1, 2, 3, 4, 5, 6, 7]);
});

test('a cancelled geocoder response cannot launch the next request or publish a partial result', async () => {
  const groups = ['南门', '北门'].map(locationName => ({ locationName, count: 1 }));
  let cancelled = false;
  const calls = [];
  const result = await previewLocations(groups, 'precise', {
    async geocodeAsync(name) { calls.push(name); cancelled = true; return [point]; },
    async reverseGeocodeAsync() { calls.push('address'); return []; },
  }, () => cancelled, () => calls.push('progress'));
  assert.deepEqual(calls, ['南门']);
  assert.deepEqual(result, []);
});
