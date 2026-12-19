import assert from 'node:assert/strict';
import test from 'node:test';

import { migrateDatabase, DATABASE_VERSION } from '../src/database/migrate.ts';
import { countEntryLinks, listRelatedEntries, setEntryLink } from '../src/database/entry-links.ts';
import { deleteEntry, permanentlyDeleteEntry, restoreEntry } from '../src/database/entry-trash.ts';
import { subscribeToJournalDataChanges } from '../src/utils/journal-data-events.ts';
import { createTestDatabase } from './sqlite-test-adapter.mjs';

async function setup(t) {
  const db = createTestDatabase();
  t.after(() => db.close());
  await migrateDatabase(db);
  return db;
}

const when = (year, month = 12, day = 31, hour = 23, minute = 59) =>
  new Date(year, month - 1, day, hour, minute).toISOString();

async function add(db, id, at = when(2026), location = null, tags = []) {
  await db.runAsync(`INSERT INTO entries(id, content, occurred_at, created_at, updated_at, location_name)
    VALUES(?, '示例', ?, ?, ?, ?)`, id, at, at, at, location);
  for (const tag of tags) await db.runAsync('INSERT INTO entry_tags(entry_id, label) VALUES(?, ?)', id, tag);
}

test('v22 upgrade preserves entries and sleep data, rolls back partial schema, and can be retried', async t => {
  const db = await setup(t);
  await add(db, 'kept');
  await db.execAsync(`
    DROP TABLE entry_links;
    INSERT INTO sleep_records VALUES('s', '2026-01-01', '2026-01-01T16:11:00Z', '2026', '2026');
    PRAGMA user_version = 22;
    CREATE INDEX idx_entry_links_right ON entries(updated_at);
  `);
  await assert.rejects(migrateDatabase(db), /idx_entry_links_right/);
  assert.equal((await db.getFirstAsync('PRAGMA user_version')).user_version, 22);
  assert.equal((await db.getAllAsync('PRAGMA table_info(entry_links)')).length, 0);
  await db.execAsync('DROP INDEX idx_entry_links_right');
  await migrateDatabase(db);
  await migrateDatabase(db);
  assert.equal((await db.getFirstAsync('PRAGMA user_version')).user_version, DATABASE_VERSION);
  assert.equal((await db.getFirstAsync('SELECT id FROM entries')).id, 'kept');
  assert.equal((await db.getFirstAsync('SELECT id FROM sleep_records')).id, 's');
  assert.equal(await countEntryLinks(db, 'kept'), 0);
  assert.deepEqual(await db.getAllAsync('PRAGMA foreign_key_check'), []);
});

test('manual links are undirected, idempotent and monotonic, with no notifications on a failed write', async t => {
  const db = await setup(t);
  const changes = [];
  t.after(subscribeToJournalDataChanges(domains => changes.push([...domains])));
  const a = '🪶';
  const b = '\uE000';
  await add(db, a);
  await add(db, b, when(2026, 5));
  await assert.rejects(setEntryLink(db, a, a, true), /invalid-entry-link/);
  await assert.rejects(setEntryLink(db, a, 'unknown', true), /entry-not-found/);
  await assert.rejects(db.runAsync('INSERT INTO entry_links VALUES (?, ?, ?, 0)', b, b, when(2026)), /CHECK/);
  await setEntryLink(db, a, b, false);
  assert.equal((await db.getAllAsync('SELECT * FROM entry_links')).length, 0);
  await setEntryLink(db, a, b, true);
  await setEntryLink(db, b, a, true);
  assert.deepEqual(changes, [['links']]);
  assert.equal(await countEntryLinks(db, a), 1);
  assert.equal(await countEntryLinks(db, b), 1);
  const links = await db.getAllAsync('SELECT * FROM entry_links');
  assert.equal(links.length, 1);
  assert.equal(links[0].left_id, b);
  assert.equal(links[0].right_id, a);
  assert.equal((await listRelatedEntries(db, b, 'manual')).entries[0].id, a);
  await db.execAsync(`CREATE TRIGGER broken_link BEFORE UPDATE ON entry_links
    BEGIN SELECT RAISE(ABORT, 'failed-link'); END;`);
  await assert.rejects(setEntryLink(db, b, a, false), /failed-link/);
  assert.deepEqual(changes, [['links']]);
  assert.equal(await countEntryLinks(db, a), 1);
  await db.execAsync("DROP TRIGGER broken_link; UPDATE entry_links SET updated_at = '2099-12-31T23:59:59.999Z'");
  await setEntryLink(db, b, a, false);
  await setEntryLink(db, a, b, false);
  assert.equal(await countEntryLinks(db, b), 0);
  assert.equal((await db.getFirstAsync('SELECT updated_at FROM entry_links')).updated_at, '2100-01-01T00:00:00.000Z');
  await setEntryLink(db, a, b, true);
  assert.equal((await db.getFirstAsync('SELECT updated_at FROM entry_links')).updated_at, '2100-01-01T00:00:00.001Z');
  assert.deepEqual(changes, [['links'], ['links'], ['links']]);
});

test('trash hides links on both sides, restore exposes them and permanent deletion cascades', async t => {
  const db = await setup(t);
  for (const id of ['a', 'b', 'c']) await add(db, id);
  await setEntryLink(db, 'b', 'a', true);
  await setEntryLink(db, 'b', 'c', true);
  assert.equal(await countEntryLinks(db, 'b'), 2);
  await deleteEntry(db, 'b');
  assert.equal(await countEntryLinks(db, 'a'), 0);
  assert.equal(await countEntryLinks(db, 'b'), 0);
  assert.deepEqual((await listRelatedEntries(db, 'a')).entries.map(e => e.id), ['c']);
  assert.deepEqual((await listRelatedEntries(db, 'b')).entries, []);
  await assert.rejects(setEntryLink(db, 'b', 'a', false), /entry-not-found/);
  await assert.rejects(setEntryLink(db, 'c', 'b', true), /entry-not-found/);
  await restoreEntry(db, 'b');
  assert.equal(await countEntryLinks(db, 'b'), 2);
  await deleteEntry(db, 'b');
  await permanentlyDeleteEntry(db, 'b');
  assert.deepEqual(await db.getAllAsync('SELECT * FROM entry_links'), []);
  assert.equal((await db.getFirstAsync('SELECT COUNT(*) AS n FROM entries')).n, 2);
});

test('automatic matches combine reasons and suppress hidden memories without destroying deliberate links', async t => {
  const db = await setup(t);
  const tags = ['花', '风'];
  await add(db, 'source', when(2026), '武汉', tags);
  await add(db, 'hidden', when(2026), '武汉', tags);
  await add(db, 'both', when(2026), '武汉', tags);
  await add(db, 'place', when(2026, 6, 2), '武汉');
  await add(db, 'tag', when(2026, 1, 1), '武汉大学', ['风']);
  await add(db, 'other', when(2027, 1, 1, 0, 0), '广州', ['风筝']);
  await db.execAsync("INSERT INTO memory_suppressed_entries VALUES ('hidden', '2026')");
  const results = async kind => (await listRelatedEntries(db, 'source', kind)).entries.map(e => [e.id, e.reasons]);
  assert.deepEqual(await results('all'), [['both', ['day', 'place', 'tag']], ['place', ['place']], ['tag', ['tag']]]);
  await setEntryLink(db, 'hidden', 'source', true);
  await setEntryLink(db, 'both', 'source', true);
  assert.deepEqual(await results('manual'), [['hidden', ['manual']], ['both', ['manual', 'day', 'place', 'tag']]]);
  assert.deepEqual(await results('day'), [['both', ['manual', 'day', 'place', 'tag']]]);
  assert.deepEqual((await results('place')).map(([id]) => id), ['both', 'place']);
  assert.deepEqual((await results('tag')).map(([id]) => id), ['both', 'tag']);
  await setEntryLink(db, 'source', 'hidden', false);
  await setEntryLink(db, 'source', 'both', false);
  assert.deepEqual(await results('day'), [['both', ['day', 'place', 'tag']]]);
});

test('day uses local dates, anniversaries only match earlier years and skip non-leap years', async t => {
  const db = await setup(t);
  await add(db, 'source', when(2024, 2, 29, 0, 0));
  await add(db, 'same-day', when(2024, 2, 29));
  await add(db, 'old', when(2020, 2, 29, 0, 2));
  await add(db, 'not-leap', when(2023, 3, 1));
  await add(db, 'next', when(2028, 2, 29));
  await add(db, 'other', when(2024, 3, 1, 0, 0));
  assert.deepEqual((await listRelatedEntries(db, 'source', 'day')).entries.map(e => e.id), ['same-day']);
  assert.deepEqual((await listRelatedEntries(db, 'source', 'anniversary')).entries.map(e => e.id), ['old']);
  assert.deepEqual((await listRelatedEntries(db, 'source')).entries.map(e => e.id), ['same-day', 'old']);
});

test('local day boundaries include imported offsets and respect daylight saving transitions', async t => {
  const db = await setup(t);
  for (const [month, day] of [[3, 10], [11, 3]]) {
    const source = 'source-' + month;
    await add(db, source, when(2024, month, day, 12));
    const prefix = '2024-' + String(month).padStart(2, '0') + '-' + String(day).padStart(2, '0');
    const samples = [
      when(2024, month, day - 1), when(2024, month, day, 0, 0), when(2024, month, day),
      when(2024, month, day + 1, 0, 0), prefix + 'T01:00:00+14:00', prefix + 'T23:00:00-07:00',
    ];
    for (const stamp of samples) await add(db, stamp, stamp);
    const expected = samples.filter(stamp => new Date(stamp).getDate() === day);
    const actual = (await listRelatedEntries(db, source, 'day')).entries.map(e => e.id);
    assert.deepEqual(actual.sort(), expected.sort());
  }
});

test('manual-first cursor survives date ties, page boundaries and repeated reasons with bounded previews', async t => {
  const db = await setup(t);
  await add(db, 'source', when(2026), '家');
  const ids = Array.from({ length: 123 }, (_, i) => 'a' + String(i).padStart(3, '0'));
  for (const id of ids) await add(db, id, when(2026), '家');
  await db.runAsync('UPDATE entries SET content=? WHERE id = ?', '长'.repeat(2000), ids[0]);
  await add(db, 'manual', when(2021, 1));
  await setEntryLink(db, 'source', 'manual', true);
  await setEntryLink(db, 'source', ids[0], true);
  await setEntryLink(db, 'source', ids[1], true);
  for (const kind of ['all', 'day', 'place', 'manual']) {
    let cursor = null;
    const seen = [];
    do {
      const page = await listRelatedEntries(db, 'source', kind, { cursor, limit: 3 });
      assert.ok(page.entries.length <= 3 && page.entries.every(e => e.content.length <= 500));
      seen.push(...page.entries.map(e => e.id));
      cursor = page.nextCursor;
      assert.ok(seen.length <= 124);
    } while (cursor);
    const manual = [ids[1], ids[0], 'manual'];
    const expected = kind === 'manual' ? manual : kind === 'all' ? [...manual, ...ids.slice(2).reverse()] : [...ids].reverse();
    assert.deepEqual(seen, expected);
  }
});
