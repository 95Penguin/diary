import type { SQLiteDatabase } from 'expo-sqlite';
import type { SearchResult, SearchResultSummary } from '@/domain/journal';
import { appendCursor, appendDateRange, appendFilters, type EntryListFilters, type EntryPageCursor } from './entry-filters.ts';
import { appendLinkCandidateFilter } from './entry-links.ts';
import { attachFollowUps, type EntryRow } from './entry-rows.ts';

export async function countEntriesMatchingFilters(db: SQLiteDatabase, filters: EntryListFilters = {}, query = '', linkTo?: string) {
  const { where, params } = searchConditions(query.trim(), filters, undefined, linkTo);
  const row = await db.getFirstAsync<{ count: number }>(
    `SELECT COUNT(*) AS count FROM entries e WHERE ${where.join(' AND ')}`,
    params,
  );
  return row?.count ?? 0;
}

function searchConditions(keyword: string, filters: EntryListFilters = {}, range?: { start: string; end: string }, linkTo?: string) {
  const where = ['e.deleted_at IS NULL'];
  const params: (string | number)[] = [];
  appendFilters(where, params, filters);
  if (linkTo) {
    appendLinkCandidateFilter(where, params, linkTo);
    // A suppressed entry can still be found deliberately, never suggested by default.
    if (!keyword && !Object.values(filters).some(Boolean)) {
      where.push('NOT EXISTS (SELECT 1 FROM memory_suppressed_entries s WHERE s.entry_id = e.id)');
    }
  }
  if (range) appendDateRange(where, params, range.start, range.end);
  const like = `%${keyword.replace(/[\\%_]/g, '\\$&')}%`;
  if (keyword) {
    // The trigram index covers the body, follow-ups and tags. Locations live on entries.
    const indexed = /[\p{L}\p{N}]{3}/u.test(keyword);
    if (indexed) params.push(`"${keyword.replace(/"/g, '""')}"`);
    where.push(`((${indexed ? 'e.rowid IN (SELECT rowid FROM entry_search WHERE entry_search MATCH ?) AND ' : ''}(
      e.content LIKE ? ESCAPE '\\'
      OR EXISTS (SELECT 1 FROM follow_ups f WHERE f.entry_id = e.id AND f.deleted_at IS NULL AND f.content LIKE ? ESCAPE '\\')
      OR EXISTS (SELECT 1 FROM entry_tags t WHERE t.entry_id = e.id AND t.label LIKE ? ESCAPE '\\')
    )) OR e.location_name LIKE ? ESCAPE '\\')`);
    params.push(like, like, like, like);
  }
  return { where, params, like };
}

export async function searchEntrySummaries(
  db: SQLiteDatabase,
  query: string,
  options: { linkTo?: string; filters?: EntryListFilters; range?: { start: string; end: string }; limit?: number; cursor?: EntryPageCursor | null; offset?: number } = {},
): Promise<{ results: SearchResultSummary[]; hasMore: boolean; nextCursor: EntryPageCursor | null }> {
  const keyword = query.trim();
  if (!options.linkTo && !keyword && !options.range && !Object.values(options.filters ?? {}).some(Boolean)) return { results: [], hasMore: false, nextCursor: null };
  const { where, params, like } = searchConditions(keyword, options.filters, options.range, options.linkTo);
  const limit = Math.max(1, Math.min(options.limit ?? 20, 50));
  if (options.cursor) appendCursor(where, params, options.cursor, 'older');
  const offset = options.cursor ? 0 : Math.max(0, options.offset ?? 0);
  // Browsing unfiltered candidates only needs a bounded preview. Keyword hits may occur later.
  const content = options.linkTo && !keyword ? 'SUBSTR(e.content, 1, 500)' : 'e.content';
  const matchColumns = keyword ? `
    (SELECT f.id FROM follow_ups f WHERE f.entry_id = e.id AND f.deleted_at IS NULL AND f.content LIKE ? ESCAPE '\\' ORDER BY f.created_at, f.id LIMIT 1) AS matching_follow_up_id,
    (SELECT f.content FROM follow_ups f WHERE f.entry_id = e.id AND f.deleted_at IS NULL AND f.content LIKE ? ESCAPE '\\' ORDER BY f.created_at, f.id LIMIT 1) AS matching_follow_up,
    (SELECT t.label FROM entry_tags t WHERE t.entry_id = e.id AND t.label LIKE ? ESCAPE '\\' ORDER BY t.sort_order LIMIT 1) AS matching_tag,` : '';
  if (keyword) params.unshift(like, like, like);
  const rows = await db.getAllAsync<{
    id: string; content: string; occurred_at: string; created_at: string; location_name: string | null; favorited_at: string | null; media_count: number;
    matching_follow_up_id?: string; matching_follow_up?: string; matching_tag?: string;
  }>(`
    SELECT e.id, ${content} AS content, e.occurred_at, e.created_at, e.location_name, e.favorited_at, ${matchColumns}
      (SELECT COUNT(*) FROM entry_images i WHERE i.entry_id = e.id) +
      (SELECT COUNT(*) FROM follow_ups f JOIN follow_up_images i ON f.id = i.follow_up_id
        WHERE f.entry_id = e.id AND f.deleted_at IS NULL) AS media_count
    FROM entries e WHERE ${where.join(' AND ')}
    ORDER BY e.occurred_at DESC, e.created_at DESC, e.id DESC
    LIMIT ? OFFSET ?
  `, [...params, limit + 1, offset]);
  const normalized = keyword.toLocaleLowerCase();
  const last = rows.length > limit ? rows[limit - 1] : null;
  return {
    hasMore: Boolean(last),
    nextCursor: last ? { occurredAt: last.occurred_at, createdAt: last.created_at, id: last.id } : null,
    results: rows.slice(0, limit).map((row) => {
      const sources: SearchResultSummary['sources'] = [];
      if (keyword && row.content.toLocaleLowerCase().includes(normalized)) sources.push('content');
      if (row.matching_follow_up) sources.push('followUp');
      if (row.matching_tag) sources.push('tag');
      const matchingLocation = keyword && row.location_name?.toLocaleLowerCase().includes(normalized) ? row.location_name : undefined;
      if (matchingLocation) sources.push('location');
      return {
        entry: { id: row.id, content: row.content, occurredAt: row.occurred_at }, sources,
        favorite: Boolean(row.favorited_at), mediaCount: row.media_count, matchingLocation,
        matchingFollowUp: row.matching_follow_up ?? undefined,
        matchingFollowUpId: row.matching_follow_up_id ?? undefined,
        matchingTag: row.matching_tag ?? undefined,
      };
    }),
  };
}

export async function searchEntries(
  db: SQLiteDatabase,
  query: string,
  range?: { start: string; end: string },
): Promise<SearchResult[]> {
  const keyword = query.trim();
  if (!keyword) return [];
  const { where, params } = searchConditions(keyword, {}, range);
  const rows = await db.getAllAsync<EntryRow>(
    `SELECT e.id, e.content, e.occurred_at, e.created_at, e.updated_at, e.mood, e.weather, e.favorited_at, e.location_name, e.latitude, e.longitude FROM entries e
     WHERE ${where.join(' AND ')}
     ORDER BY e.occurred_at DESC, e.created_at DESC, e.id DESC`, params,
  );
  const entries = await attachFollowUps(db, rows);
  const normalized = keyword.toLocaleLowerCase();
  return entries.map((entry) => {
    const sources: SearchResult['sources'] = [];
    if (entry.content.toLocaleLowerCase().includes(normalized)) sources.push('content');
    const followUpMatch = entry.followUps.find((item) => item.content.toLocaleLowerCase().includes(normalized));
    const matchingFollowUp = followUpMatch?.content;
    if (matchingFollowUp) sources.push('followUp');
    const matchingTag = entry.tags.find((tag) => tag.toLocaleLowerCase().includes(normalized));
    if (matchingTag) sources.push('tag');
    const matchingLocation = entry.locationName?.toLocaleLowerCase().includes(normalized) ? entry.locationName : undefined;
    if (matchingLocation) sources.push('location');
    return { entry, sources, matchingLocation, matchingFollowUp, matchingFollowUpId: followUpMatch?.id, matchingTag };
  });
}
