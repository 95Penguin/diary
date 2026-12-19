import { useCallback, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';

import { getEntryCard } from '@/database/journal-repository';
import type { Entry } from '@/domain/journal';

// Only pass the source ID through navigation. Resolve the preview locally, including on deep links.
export function useLinkSource(id?: string) {
  const db = useSQLiteContext();
  const [source, setSource] = useState<Entry | null>();
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  useFocusEffect(useCallback(() => {
    if (!id) return;
    void retry;
    let active = true;
    setError(false);
    void getEntryCard(db, id).then(entry => {
      if (active) setSource(entry);
    }).catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [db, id, retry]));
  return { source: source && source.id !== id ? undefined : source, error, reload: () => setRetry(n => n + 1) };
}
