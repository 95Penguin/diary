import type { SQLiteDatabase } from 'expo-sqlite';

import type { Entry } from '@/domain/journal';
import { publishJournalDataChange } from '../utils/journal-data-events.ts';
import { CARD_COLUMNS } from './entry-browse.ts';
import { appendCursor, type EntryPageCursor } from './entry-filters.ts';
import { attachTimelineSummaries, type EntryRow } from './entry-rows.ts';

const reasons = ['manual', 'day', 'place', 'tag', 'anniversary'] as const;
type Reason = typeof reasons[number];
export type RelatedKind = 'all' | Reason;
export type RelatedEntry = Entry & { reasons: Reason[] };
export type RelatedCursor = EntryPageCursor & { manual?: boolean };

// Each pair has only one row. Both branches seek by the leading key of an index.
const linkedIds = `
  SELECT right_id AS id FROM entry_links WHERE left_id = ? AND deleted = 0
  UNION ALL
  SELECT left_id AS id FROM entry_links WHERE right_id = ? AND deleted = 0`;

export function appendLinkCandidateFilter(where: string[], params: (string | number)[], entryId: string) {
  where.push('EXISTS (SELECT 1 FROM entries source WHERE source.id = ? AND source.deleted_at IS NULL)',
    'e.id <> ?', `e.id NOT IN (${linkedIds})`);
  params.push(entryId, entryId, entryId, entryId);
}

export async function countEntryLinks(db: SQLiteDatabase, entryId: string) {
  const row = await db.getFirstAsync<{ total: number }>(`
    SELECT COUNT(*) AS total FROM (${linkedIds}) linked
    JOIN entries e ON e.id = linked.id AND e.deleted_at IS NULL
    WHERE EXISTS (SELECT 1 FROM entries source WHERE source.id = ? AND source.deleted_at IS NULL)
  `, entryId, entryId, entryId);
  return row?.total ?? 0;
}

export async function setEntryLink(db: SQLiteDatabase, entryId: string, otherId: string, linked: boolean) {
  if (!entryId || !otherId || entryId === otherId) throw new Error('invalid-entry-link');
  // Let SQLite choose the pair order, including non-ASCII IDs. Preserve removals
  // for backup merging; rapid changes must advance the timestamp even in one ms.
  const result = await db.runAsync(`
    INSERT INTO entry_links(left_id, right_id, updated_at, deleted)
    SELECT min(a.id, b.id), max(a.id, b.id), ?, ?
    FROM entries a JOIN entries b ON b.id = ?
    WHERE a.id = ? AND a.deleted_at IS NULL AND b.deleted_at IS NULL
      AND (? = 1 OR EXISTS (
        SELECT 1 FROM entry_links WHERE left_id = min(a.id, b.id) AND right_id = max(a.id, b.id)
      ))
    ON CONFLICT(left_id, right_id) DO UPDATE SET
      deleted = excluded.deleted,
      updated_at = max(excluded.updated_at, strftime('%Y-%m-%dT%H:%M:%fZ', entry_links.updated_at, '+0.001 seconds'))
    WHERE entry_links.deleted <> excluded.deleted
  `, new Date().toISOString(), linked ? 0 : 1, otherId, entryId, linked ? 1 : 0);
  if (result.changes) {
    publishJournalDataChange('links');
    return;
  }
  // A repeated request is harmless. An entry moved to the trash is not.
  const pair = await db.getFirstAsync<{ total: number }>(
    'SELECT COUNT(*) AS total FROM entries WHERE id IN (?, ?) AND deleted_at IS NULL', entryId, otherId,
  );
  if (pair?.total !== 2) throw new Error('entry-not-found');
}

type RelatedRow = EntryRow & Record<Reason, number> & { suppressed: number };

export async function listRelatedEntries(
  db: SQLiteDatabase, entryId: string, kind: RelatedKind = 'all',
  options: { cursor?: RelatedCursor | null; limit?: number } = {},
): Promise<{ entries: RelatedEntry[]; nextCursor: RelatedCursor | null }> {
  const limit = Math.max(1, Math.min(options.limit ?? 30, 100));
  const where = ['e.deleted_at IS NULL', 'e.id <> source.id'];
  const params: (string | number)[] = [entryId, entryId, entryId, entryId];
  const cursor = options.cursor;
  // Only the combined list gives manual links priority. Its cursor includes
  // that key so an older manual link never skips a newer automatic match.
  if (kind === 'all') {
    where.push('(manual OR (NOT suppressed AND (day OR place OR tag OR anniversary)))');
    if (cursor) {
      where.push('(manual, e.occurred_at, e.created_at, e.id) < (?, ?, ?, ?)');
      params.push(cursor.manual ? 1 : 0, cursor.occurredAt, cursor.createdAt, cursor.id);
    }
  } else {
    if (!reasons.includes(kind)) throw new Error('invalid-related-kind');
    where.push(kind);
    if (kind !== 'manual') where.push('NOT suppressed');
    if (cursor) appendCursor(where, params, cursor, 'older');
  }

  // Resolve both local midnights once per year (DST). Imported timestamps can
  // have offsets, so seek by padded ISO dates, then compare exact instants.
  // Preserve the original month/day string: Feb 29 never rolls into March.
  const rows = await db.getAllAsync<RelatedRow>(`
    WITH RECURSIVE linked AS (${linkedIds}),
    source AS MATERIALIZED (
      SELECT id, date(occurred_at, 'localtime') AS local_day, location_name
      FROM entries WHERE id = ? AND deleted_at IS NULL
    ),
    dates(day_key, same_day) AS (
      SELECT local_day, 1 FROM source
      UNION ALL
      SELECT printf('%04d', CAST(substr(day_key, 1, 4) AS INTEGER) - 1) || substr(day_key, 5), 0
      FROM dates
      WHERE substr(day_key, 1, 4) > (
        SELECT printf('%04d', CAST(substr(min(occurred_at), 1, 4) AS INTEGER) - 1)
        FROM entries WHERE deleted_at IS NULL
      )
    ),
    windows AS MATERIALIZED (
      SELECT same_day, date(day_key, '-2 days') AS low, date(day_key, '+3 days') AS high,
        julianday(day_key, 'utc') AS start, julianday(day_key, '+1 day', 'utc') AS end
      FROM dates WHERE date(day_key, '+0 days') = day_key
    ),
    date_matches AS MATERIALIZED (
      SELECT d.id, windows.same_day FROM windows CROSS JOIN entries d
      WHERE d.deleted_at IS NULL
        AND d.occurred_at >= windows.low AND d.occurred_at < windows.high
        AND julianday(d.occurred_at) >= windows.start AND julianday(d.occurred_at) < windows.end
    )
    SELECT ${CARD_COLUMNS},
      e.id IN (SELECT id FROM linked) AS manual,
      e.id IN (SELECT entry_id FROM memory_suppressed_entries) AS suppressed,
      e.id IN (SELECT id FROM date_matches WHERE same_day = 1) AS day,
      e.location_name = source.location_name AND trim(source.location_name) <> '' AS place,
      e.id IN (SELECT entry_id FROM entry_tags WHERE label IN (
        SELECT label FROM entry_tags WHERE entry_id = ? AND trim(label) <> ''
      )) AS tag,
      e.id IN (SELECT id FROM date_matches WHERE same_day = 0) AS anniversary
    FROM source CROSS JOIN entries e
    WHERE ${where.join(' AND ')}
    ORDER BY ${kind === 'all' ? 'manual DESC,' : ''} e.occurred_at DESC, e.created_at DESC, e.id DESC
    LIMIT ?
  `, [...params, limit + 1]);
  const page = rows.slice(0, limit);
  const cards = await attachTimelineSummaries(db, page);
  const last = rows.length > limit ? page.at(-1) : null;
  return {
    entries: cards.map((card, i) => ({
      ...card,
      reasons: reasons.filter(key => page[i][key] && (key === 'manual' || !page[i].suppressed)),
    })),
    nextCursor: last ? {
      occurredAt: last.occurred_at, createdAt: last.created_at, id: last.id, manual: Boolean(last.manual),
    } : null,
  };
}
