import type { SQLiteDatabase } from 'expo-sqlite';
import type { Entry } from '@/domain/journal';
import { localDateKey } from '../utils/entry-time-range.ts';
import { appendCursor, appendDateRange, appendEntryFilter, appendFilters, type EntryListFilter, type EntryListFilters, type EntryPageCursor } from './entry-filters.ts';
import { attachFollowUps, attachTimelineSummaries, type EntryRow } from './entry-rows.ts';

export type EntryPage = { entries: Entry[]; nextCursor: EntryPageCursor | null };
export type EntryMonthIndexItem = { key: string; count: number };

export const CARD_COLUMNS = `e.id, SUBSTR(e.content, 1, 500) AS content, e.occurred_at, e.created_at, e.updated_at,
  e.mood, e.weather, e.favorited_at, e.location_name, e.latitude, e.longitude`;

// Existing repository callers get complete entries unless they explicitly request previews.
const fullEntry = { columns: 'e.*', attach: attachFollowUps };
const cardPreview = { columns: CARD_COLUMNS, attach: attachTimelineSummaries };

type PageOptions = { limit?: number; cursor?: EntryPageCursor | null; filter?: EntryListFilter; filters?: EntryListFilters };

export const TIMELINE_PAGE_SIZE = 30;
export const TIMELINE_MEMORY_WINDOW = TIMELINE_PAGE_SIZE * 6;

export function listEntryPage(db: SQLiteDatabase, options: PageOptions = {}) {
  return timelinePage(db, options, 'older');
}

export function listNewerEntryPage(db: SQLiteDatabase, options: PageOptions & { cursor: EntryPageCursor }) {
  return timelinePage(db, options, 'newer');
}

// A detail can lead to edits on other entries. Re-read the loaded range, including
// its original first row, even if that row has since been deleted or moved.
export async function refreshTimelineWindow(db: SQLiteDatabase, options: {
  first: EntryPageCursor | null; size: number; filters?: EntryListFilters;
}) {
  const { first, size, filters } = options;
  const optionsForWindow = { cursor: first, limit: Math.max(TIMELINE_PAGE_SIZE, size), filters };
  const page = await timelinePage(db, optionsForWindow, 'older', 'window');
  if (!first || page.entries.length) return { ...page, hasNewer: Boolean(first) };

  // The very last matching rows disappeared. Stay next to the old window.
  const newer = await timelinePage(db, optionsForWindow, 'newer', 'window');
  return { entries: newer.entries, nextCursor: null, hasNewer: Boolean(newer.nextCursor) };
}

async function timelinePage(db: SQLiteDatabase, options: PageOptions, direction: 'older' | 'newer', mode: 'page' | 'window' = 'page'): Promise<EntryPage> {
  const maximum = mode === 'window' ? TIMELINE_MEMORY_WINDOW : 100;
  const limit = Math.max(1, Math.min(options.limit ?? TIMELINE_PAGE_SIZE, maximum));
  const where = ['e.deleted_at IS NULL'];
  const params: (string | number)[] = [];
  appendEntryFilter(where, params, options.filter);
  appendFilters(where, params, options.filters);
  if (options.cursor) {
    if (mode === 'window' && direction === 'older') {
      where.push('(e.occurred_at, e.created_at, e.id) <= (?, ?, ?)');
      params.push(options.cursor.occurredAt, options.cursor.createdAt, options.cursor.id);
    } else appendCursor(where, params, options.cursor, direction);
  }
  const order = direction === 'older' ? 'DESC' : 'ASC';
  const rows = await db.getAllAsync<EntryRow>(
    `SELECT ${CARD_COLUMNS} FROM entries e WHERE ${where.join(' AND ')}
     ORDER BY e.occurred_at ${order}, e.created_at ${order}, e.id ${order} LIMIT ?`, [...params, limit + 1],
  );
  const last = rows.length > limit ? rows[limit - 1] : null;
  const page = rows.slice(0, limit);
  if (direction === 'newer') page.reverse();
  return {
    entries: await attachTimelineSummaries(db, page),
    nextCursor: last ? { occurredAt: last.occurred_at, createdAt: last.created_at, id: last.id } : null,
  };
}

export async function listEntryMonthIndex(db: SQLiteDatabase, filters: EntryListFilters = {}): Promise<EntryMonthIndexItem[]> {
  const where = ['e.deleted_at IS NULL'];
  const params: (string | number)[] = [];
  appendFilters(where, params, filters);
  // Interior days cannot cross a month boundary even with two different
  // UTC offsets. Only edge dates need the device's historical time zone.
  const rows = await db.getAllAsync<{ bucket: string; total: number }>(
    `SELECT CASE WHEN substr(e.occurred_at, 9, 2) BETWEEN '03' AND '26'
            THEN substr(e.occurred_at, 1, 7) ELSE e.occurred_at END AS bucket,
            COUNT(*) AS total
     FROM entries e WHERE ${where.join(' AND ')} GROUP BY bucket`, params,
  );
  const counts = new Map<string, number>();
  for (const { bucket, total } of rows) {
    const key = bucket.length === 7 ? bucket : localDateKey(new Date(bucket)).slice(0, 7);
    counts.set(key, (counts.get(key) ?? 0) + total);
  }
  return [...counts.keys()].sort().reverse().map((key) => ({ key, count: counts.get(key)! }));
}

export async function countEntriesForLocalDate(db: SQLiteDatabase, year: number, month: number, day: number, filters: EntryListFilters = {}) {
  const start = new Date(year, month - 1, day);
  const end = new Date(year, month - 1, day + 1);
  const where = ['e.deleted_at IS NULL'];
  const params: (string | number)[] = [];
  appendDateRange(where, params, start.toISOString(), end.toISOString());
  appendFilters(where, params, filters);
  const row = await db.getFirstAsync<{ count: number }>(
    `SELECT COUNT(*) AS count FROM entries e WHERE ${where.join(' AND ')}`,
    params,
  );
  return row?.count ?? 0;
}

export async function findTimelineJumpTarget(db: SQLiteDatabase, before: string, filters: EntryListFilters = {}) {
  const where = ['e.deleted_at IS NULL', 'e.occurred_at < ?'];
  const params: (string | number)[] = [before];
  appendFilters(where, params, filters);
  const previous = await db.getFirstAsync<{ occurred_at: string }>(
    `SELECT e.occurred_at FROM entries e WHERE ${where.join(' AND ')} ORDER BY e.occurred_at DESC, e.created_at DESC, e.id DESC LIMIT 1`, params,
  );
  if (previous) return { occurredAt: previous.occurred_at, exact: sameLocalDay(previous.occurred_at, new Date(new Date(before).getFullYear(), new Date(before).getMonth(), new Date(before).getDate() - 1).toISOString()) };
  const fallbackWhere = ['e.deleted_at IS NULL'];
  const fallbackParams: (string | number)[] = [];
  appendFilters(fallbackWhere, fallbackParams, filters);
  const earliest = await db.getFirstAsync<{ occurred_at: string }>(
    `SELECT e.occurred_at FROM entries e WHERE ${fallbackWhere.join(' AND ')} ORDER BY e.occurred_at ASC, e.created_at ASC, e.id ASC LIMIT 1`, fallbackParams,
  );
  return earliest ? { occurredAt: earliest.occurred_at, exact: false } : null;
}

function sameLocalDay(left: string, right: string) {
  const a = new Date(left); const b = new Date(right);
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

export async function listCalendarMonthCounts(
  db: SQLiteDatabase,
  start: string,
  end: string,
): Promise<Record<string, number>> {
  const where = ['e.deleted_at IS NULL'];
  const params: (string | number)[] = [];
  appendDateRange(where, params, start, end);
  const rows = await db.getAllAsync<{ occurred_at: string }>(
    `SELECT e.occurred_at FROM entries e WHERE ${where.join(' AND ')}`, params,
  );
  const counts: Record<string, number> = {};
  for (const row of rows) {
    const key = localDateKey(new Date(row.occurred_at));
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

export async function listEntriesForDate(db: SQLiteDatabase, date: string, mode: 'full' | 'card' = 'full'): Promise<Entry[]> {
  const selection = mode === 'card' ? cardPreview : fullEntry;
  const start = new Date(`${date}T00:00:00`);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  const where = ['e.deleted_at IS NULL'];
  const params: (string | number)[] = [];
  appendDateRange(where, params, start.toISOString(), end.toISOString());
  const rows = await db.getAllAsync<EntryRow>(
    `SELECT ${selection.columns} FROM entries e WHERE ${where.join(' AND ')}
     ORDER BY e.occurred_at, e.created_at, e.id`, params,
  );
  return selection.attach(db, rows);
}

export async function getEntryCard(db: SQLiteDatabase, id: string, filters?: EntryListFilters) {
  const where = ['e.id = ?', 'e.deleted_at IS NULL'];
  const params: (string | number)[] = [id];
  appendFilters(where, params, filters);
  const rows = await db.getAllAsync<EntryRow>(
    `SELECT ${CARD_COLUMNS} FROM entries e WHERE ${where.join(' AND ')}`, params,
  );
  return (await attachTimelineSummaries(db, rows))[0] ?? null;
}

export async function getEntry(db: SQLiteDatabase, id: string, filters?: EntryListFilters): Promise<Entry | null> {
  const where = ['e.id = ?', 'e.deleted_at IS NULL'];
  const params: (string | number)[] = [id];
  appendFilters(where, params, filters);
  const row = await db.getFirstAsync<EntryRow>(
    `SELECT id, content, occurred_at, created_at, updated_at, mood, weather, favorited_at, location_name, latitude, longitude FROM entries e WHERE ${where.join(' AND ')}`, ...params,
  );
  if (!row) return null;
  return (await attachFollowUps(db, [row]))[0];
}

export async function listFavoriteEntries(db: SQLiteDatabase): Promise<Entry[]> {
  const rows = await db.getAllAsync<EntryRow>(
    `SELECT id, content, occurred_at, created_at, updated_at, mood, weather, favorited_at, location_name, latitude, longitude FROM entries
     WHERE deleted_at IS NULL AND favorited_at IS NOT NULL ORDER BY favorited_at DESC`,
  );
  return attachFollowUps(db, rows);
}

export async function listFavoriteEntryPage(
  db: SQLiteDatabase,
  options: { mode?: 'full' | 'card'; limit?: number; cursor?: { favoritedAt: string; id: string } | null } = {},
): Promise<{ entries: Entry[]; nextCursor: { favoritedAt: string; id: string } | null }> {
  const limit = Math.max(1, Math.min(options.limit ?? 30, 100));
  const params: (string | number)[] = [];
  const selection = options.mode === 'card' ? cardPreview : fullEntry;
  const before = options.cursor ? 'AND (favorited_at, id) < (?, ?)' : '';
  if (options.cursor) params.push(options.cursor.favoritedAt, options.cursor.id);
  params.push(limit + 1);
  const rows = await db.getAllAsync<EntryRow>(
    `SELECT ${selection.columns} FROM entries e
     WHERE deleted_at IS NULL AND favorited_at IS NOT NULL ${before}
     ORDER BY favorited_at DESC, id DESC LIMIT ?`,
    params,
  );
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  return {
    entries: await selection.attach(db, pageRows),
    nextCursor: hasMore && pageRows.at(-1)?.favorited_at
      ? { favoritedAt: pageRows.at(-1)!.favorited_at!, id: pageRows.at(-1)!.id }
      : null,
  };
}

export async function listEntries(db: SQLiteDatabase, query = ''): Promise<Entry[]> {
  const keyword = query.trim();
  const params: (string | number)[] = [];
  let where = 'e.deleted_at IS NULL';
  if (keyword) {
    where += ` AND (e.content LIKE ? ESCAPE '\\' OR EXISTS (
      SELECT 1 FROM follow_ups f WHERE f.entry_id = e.id AND f.deleted_at IS NULL
      AND f.content LIKE ? ESCAPE '\\') OR EXISTS (
      SELECT 1 FROM entry_tags t WHERE t.entry_id = e.id AND t.label LIKE ? ESCAPE '\\'))`;
    const escaped = keyword.replace(/[\\%_]/g, '\\$&');
    params.push(`%${escaped}%`, `%${escaped}%`, `%${escaped}%`);
  }
  const rows = await db.getAllAsync<EntryRow>(
    `SELECT e.id, e.content, e.occurred_at, e.created_at, e.updated_at, e.mood, e.weather, e.favorited_at, e.location_name, e.latitude, e.longitude FROM entries e
     WHERE ${where} ORDER BY e.occurred_at DESC, e.created_at DESC`, params,
  );
  return attachFollowUps(db, rows);
}
