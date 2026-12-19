import { useCallback, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';

type Page<Item, Cursor> = { items: Item[]; next: Cursor | null };

// Supply a revision to retain the loaded pages on an unchanged round trip.
export function usePagedList<Item, Cursor>(
  read: (cursor: Cursor | null) => Promise<Page<Item, Cursor>>,
  delay = 0,
  revision?: number,
) {
  const [page, setPage] = useState<(Page<Item, Cursor> & { read: typeof read }) | null>(null);
  const [failure, setFailure] = useState<{ read: typeof read; cursor: Cursor | null } | null>(null);
  const error = failure?.read === read;
  const generation = useRef(0);
  const loading = useRef(false);
  const lastCursor = useRef<Cursor | null>(null);
  const loaded = useRef<{ read: typeof read; revision: number; depth: number } | null>(null);
  const load = useCallback(async (cursor: Cursor | null = null) => {
    if (cursor && (loading.current || cursor === lastCursor.current)) return;
    lastCursor.current = cursor;
    const id = ++generation.current;
    loading.current = true;
    setFailure(null);
    try {
      const previousDepth = loaded.current?.read === read ? loaded.current.depth : 0;
      const result = await read(cursor);
      if (id !== generation.current) return;
      let depth = cursor ? previousDepth + 1 : 1;
      // Rebuild a changed window before replacing it, so a deep list does not jump to page one.
      while (depth < previousDepth && result.next) {
        if (id !== generation.current) return;
        const following = await read(result.next);
        if (id !== generation.current) return;
        result.items.push(...following.items);
        result.next = following.next;
        depth++;
      }
      loaded.current = { read, revision: revision ?? 0, depth };
      setPage((current) => ({
        read, next: result.next,
        items: cursor && current?.read === read ? [...current.items, ...result.items] : result.items,
      }));
    } catch {
      if (id === generation.current) setFailure({ read, cursor });
    } finally {
      if (id === generation.current) loading.current = false;
    }
  }, [read, revision]);
  useFocusEffect(useCallback(() => {
    const reuse = revision !== undefined && loaded.current?.read === read && loaded.current.revision === revision;
    const timer = reuse ? undefined : setTimeout(() => void load(), delay);
    return () => {
      clearTimeout(timer);
      generation.current++;
      lastCursor.current = null;
      loading.current = false;
    };
  }, [delay, load, read, revision]));
  const current = page?.read === read ? page : null;
  return {
    items: current?.items ?? null, error,
    previousItems: !current && !error ? page?.items : undefined,
    hasMore: !!current?.next,
    refreshFailed: error && !failure.cursor,
    retry: () => {
      if (loading.current) return;
      lastCursor.current = null;
      return load(error ? failure.cursor : null);
    },
    reload: () => load(),
    more: () => {
      if (revision !== undefined && loaded.current?.revision !== revision) return;
      if (!error && current?.next) void load(current.next);
    },
  };
}
