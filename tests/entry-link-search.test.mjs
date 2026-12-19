import assert from 'node:assert/strict';
import test from 'node:test';

import { migrateDatabase } from '../src/database/migrate.ts';
import {
  countEntriesMatchingFilters, createEntry, createFollowUp, deleteEntry, replaceEntryTags,
  restoreEntry, searchEntrySummaries, setEntryLink, suppressMemoryEntry,
} from '../src/database/journal-repository.ts';
import { createTestDatabase } from './sqlite-test-adapter.mjs';

async function setup(t) {
  const db = createTestDatabase();
  t.after(() => db.close());
  await migrateDatabase(db);
  const add = (content) => createEntry(db, { content, occurredAt: '2026-06-20T08:30:00.000Z' });
  const linkTo = await add('小满的旅行');
  return { db, add, linkTo };
}

test('link picker count and results agree across both directions, filters and deliberate searches', async t => {
  const { db, linkTo, add } = await setup(t);
  const linked = await add('小满的旅行');
  const removed = await add('小满的旅行');
  const hidden = await add('小满的旅行');
  const candidate = await add('老车站');
  await setEntryLink(db, linked, linkTo, true);
  await deleteEntry(db, removed);
  await suppressMemoryEntry(db, hidden);
  await createFollowUp(db, candidate, '小满的旅行，第二站');
  await replaceEntryTags(db, candidate, ['火车']);
  const check = async (query, filters, ids) => {
    const page = await searchEntrySummaries(db, query, { filters, linkTo });
    assert.deepEqual(page.results.map(r => r.entry.id).sort(), [...ids].sort());
    assert.equal(await countEntriesMatchingFilters(db, filters, query, linkTo), ids.length);
    return page;
  };
  await check('', {}, [candidate]);
  await check('小满的旅行', {}, [candidate, hidden]);
  const page = await check('小满的旅行', { tag: '火车', followUp: 'yes' }, [candidate]);
  assert.equal(page.results[0].matchingFollowUp, '小满的旅行，第二站');
  assert.equal((await searchEntrySummaries(db, '')).results.length, 0);
  assert.equal((await searchEntrySummaries(db, '小满的旅行')).results.length, 4);
  await setEntryLink(db, linkTo, linked, false);
  await check('', {}, [candidate, linked]);
  await deleteEntry(db, linkTo);
  await check('', {}, []);
  await check('小满的旅行', {}, []);
  await restoreEntry(db, linkTo);
  await check('', {}, [candidate, linked]);
});

test('picker walks tied timestamps without duplicating or leaking excluded rows', async t => {
  const { db, linkTo, add } = await setup(t);
  const expected = [];
  for (let i = 0; i < 57; i++) {
    const id = await add('旅行 ' + i);
    if (i % 6 === 0) await setEntryLink(db, linkTo, id, true);
    else expected.push(id);
  }
  await db.runAsync('UPDATE entries SET created_at = occurred_at');
  const seen = [];
  let cursor = null;
  do {
    const page = await searchEntrySummaries(db, '', { linkTo, limit: 7, cursor });
    seen.push(...page.results.map(result => result.entry.id));
    cursor = page.nextCursor;
    assert.ok(seen.length <= expected.length);
  } while (cursor);
  assert.deepEqual(seen, expected.sort().reverse());
  assert.equal(await countEntriesMatchingFilters(db, {}, '', 'unknown'), 0);
});

test('picker previews stay compact but full-text search still finds later words', async t => {
  const { db, linkTo, add } = await setup(t);
  const long = '河边'.repeat(2500) + '暑假去露营';
  await add(long);
  const recent = await searchEntrySummaries(db, '', { linkTo });
  assert.equal(recent.results[0].entry.content, long.slice(0, 500));
  const result = await searchEntrySummaries(db, '去露营', { linkTo });
  assert.deepEqual(result.results[0].sources, ['content']);
  assert.equal(result.results[0].entry.content, long);
});
