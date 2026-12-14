import { useCallback, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';

type Page<Item, Cursor> = { items: Item[]; next: Cursor | null };

// Changing a filter, retrying, or leaving the screen invalidates outstanding pages.
export function usePagedList<Item, Cursor>(read: (cursor: Cursor | null) => Promise<Page<Item, Cursor>>, delay = 0) {
  const [page, setPage] = useState<(Page<Item, Cursor> & { read: typeof read }) | null>(null);
  const [error, setError] = useState(false);
  const generation = useRef(0);
  const loading = useRef(false);
  const lastCursor = useRef<Cursor | null>(null);
  const load = useCallback(async (cursor: Cursor | null = null) => {
    if (cursor && (loading.current || cursor === lastCursor.current)) return;
    lastCursor.current = cursor;
    const id = ++generation.current;
    loading.current = true;
    setError(false);
    try {
      const result = await read(cursor);
      if (id !== generation.current) return;
      setPage((current) => ({
        read, next: result.next,
        items: cursor && current?.read === read ? [...current.items, ...result.items] : result.items,
      }));
    } catch {
      if (id === generation.current) setError(true);
    } finally {
      if (id === generation.current) loading.current = false;
    }
  }, [read]);
  useFocusEffect(useCallback(() => {
    const timer = setTimeout(() => void load(), delay);
    return () => {
      clearTimeout(timer);
      generation.current++;
      loading.current = false;
    };
  }, [delay, load]));
  const current = page?.read === read ? page : null;
  return {
    items: current?.items ?? null, error,
    reload: () => load(),
    more: () => { if (!error && current?.next) void load(current.next); },
  };
}
