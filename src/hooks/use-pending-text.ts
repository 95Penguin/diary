import { useCallback, useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { useSQLiteContext } from 'expo-sqlite';

import { setPendingText } from '@/database/journal-repository';
import { recordAppError } from '@/utils/app-error-log';

// Only user edits enter the queue. Loading an entry must never erase a saved draft.
export function usePendingText(id: string | undefined, kind: 'edit' | 'follow-up') {
  const db = useSQLiteContext();
  const pending = useRef<string | null | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const writing = useRef(Promise.resolve());

  const flush = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const text = pending.current;
    if (id && text !== undefined) {
      pending.current = undefined;
      writing.current = writing.current.then(() => setPendingText(db, kind, id, text))
        .catch((error) => { void recordAppError('draft.persist-text', error); });
    }
    return writing.current;
  }, [db, id, kind]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') void flush();
    });
    return () => { subscription.remove(); void flush(); };
  }, [flush]);

  const schedule = useCallback((text: string | null) => {
    if (!id) return;
    pending.current = text;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(flush, 400);
  }, [flush, id]);

  return { schedule, flush };
}
