import { parseEntryDateRange, parseLocalDateKey } from '../utils/entry-time-range.ts';

export type EntryFilterKind = 'none' | 'slot' | 'time' | 'location' | 'tag' | 'mood' | 'weather' | 'media' | 'favorite' | 'followUp';
export type EntryListFilter = { kind: EntryFilterKind; value: string | null };
export type EntryListFilters = Partial<Record<Exclude<EntryFilterKind, 'none'>, string | null>>;
export type EntryPageCursor = { occurredAt: string; createdAt: string; id: string };

type Params = (string | number)[];

export function appendFilters(where: string[], params: Params, filters: EntryListFilters = {}) {
  for (const kind of Object.keys(filters) as (keyof EntryListFilters)[]) {
    appendEntryFilter(where, params, { kind, value: filters[kind] ?? null });
  }
}

export function appendCursor(where: string[], params: Params, cursor: EntryPageCursor, direction: 'older' | 'newer') {
  const operator = direction === 'older' ? '<' : '>';
  where.push(`(e.occurred_at, e.created_at, e.id) ${operator} (?, ?, ?)`);
  params.push(cursor.occurredAt, cursor.createdAt, cursor.id);
}

// A bare timestamp column lets SQLite seek into idx_entries_occurred_at.
// Pad UTC bounds for offsets in older imports, then check exact instants.
// Local midnight can move by an hour across a daylight-saving transition.
export function appendDateRange(
  where: string[], params: Params, start: string, end: string,
  column: 'e.occurred_at' | 'f.created_at' = 'e.occurred_at',
) {
  const from = Date.parse(start);
  const to = Date.parse(end);
  if (Number.isFinite(from) && Number.isFinite(to) && /^\d{4}-/.test(start) && /^\d{4}-/.test(end)) {
    const dayMs = 86_400_000;
    const low = new Date(from - dayMs).toISOString();
    const high = new Date(to + 2 * dayMs).toISOString();
    if (low.length === 24 && high.length === 24) {
      where.push(`${column} >= ? AND ${column} < ?`);
      params.push(low.slice(0, 10), high.slice(0, 10));
    }
  }
  where.push(`julianday(${column}) >= julianday(?) AND julianday(${column}) < julianday(?)`);
  params.push(start, end);
}

function startOfLocalDay(date: Date) {
  const result = new Date(date);
  result.setHours(0, 0, 0, 0);
  return result;
}

export function appendEntryFilter(where: string[], params: (string | number)[], filter?: EntryListFilter) {
  if (!filter?.value || filter.kind === 'none') return;
  if (filter.kind === 'slot') {
    if (!/^[0-3]$/.test(filter.value)) { where.push('0'); return; }
    where.push("CAST(strftime('%H', e.occurred_at, 'localtime') AS INTEGER) BETWEEN ? AND ?");
    const hour = Number(filter.value) * 6;
    params.push(hour, hour + 5);
  } else if (filter.kind === 'favorite') {
    where.push('e.favorited_at IS NOT NULL');
  } else if (filter.kind === 'followUp') {
    const exists = 'EXISTS (SELECT 1 FROM follow_ups f WHERE f.entry_id = e.id AND f.deleted_at IS NULL)';
    where.push(filter.value === 'no' ? 'NOT ' + exists : exists);
  } else if (filter.kind === 'media') {
    const mediaType = filter.value === 'video' ? " AND i.media_type = 'video'"
      : filter.value === 'image' ? " AND i.media_type IN ('image', 'livePhoto')" : '';
    const hasMedia = `(EXISTS (SELECT 1 FROM entry_images i WHERE i.entry_id = e.id${mediaType})
      OR EXISTS (SELECT 1 FROM follow_ups f JOIN follow_up_images i ON i.follow_up_id = f.id
        WHERE f.entry_id = e.id AND f.deleted_at IS NULL${mediaType}))`;
    where.push(filter.value === 'none' ? 'NOT ' + hasMedia : hasMedia);
  } else if (filter.kind === 'location') {
    where.push('e.location_name = ?');
    params.push(filter.value);
  } else if (filter.kind === 'tag') {
    where.push('EXISTS (SELECT 1 FROM entry_tags t WHERE t.entry_id = e.id AND t.label = ?)');
    params.push(filter.value);
  } else if (filter.kind === 'mood') {
    where.push('e.mood = ?');
    params.push(filter.value);
  } else if (filter.kind === 'weather') {
    where.push('e.weather = ?');
    params.push(filter.value);
  } else if (filter.kind === 'time') {
    const now = new Date();
    let start: Date | null = null;
    let end: Date | null = null;
    const customRange = parseEntryDateRange(filter.value);
    if (customRange) {
      start = parseLocalDateKey(customRange.start);
      end = parseLocalDateKey(customRange.end);
      if (end) end.setDate(end.getDate() + 1);
    } else if (filter.value === 'today') {
      start = startOfLocalDay(now);
      end = new Date(start);
      end.setDate(end.getDate() + 1);
    } else if (filter.value === '7days' || filter.value === '30days') {
      start = startOfLocalDay(now);
      end = new Date(start);
      end.setDate(end.getDate() + 1);
      start.setDate(start.getDate() - (filter.value === '7days' ? 6 : 29));
    } else if (filter.value === 'year') {
      start = new Date(now.getFullYear(), 0, 1);
      end = new Date(now.getFullYear() + 1, 0, 1);
    }
    if (start && end) appendDateRange(where, params, start.toISOString(), end.toISOString());
  }
}
