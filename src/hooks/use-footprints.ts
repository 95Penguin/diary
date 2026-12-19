import { useFocusEffect } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';
import { useCallback, useEffect, useRef, useState } from 'react';
import { InteractionManager } from 'react-native';

import {
  getFootprintViewPreferences, listFootprintEntries, listLocationDuplicateSuggestions,
  listLocationMapPreferences, saveFootprintViewPreferences, type FootprintViewPreferences,
  type LocationMapPreference,
} from '@/database/journal-repository';
import { useJournalDataRevision } from '@/hooks/use-journal-data-revision';

type Footprints = Awaited<ReturnType<typeof listFootprintEntries>> & {
  preferences: Record<string, LocationMapPreference>;
};

export function useFootprints(fromHealth: boolean, fromReview: boolean) {
  const db = useSQLiteContext();
  const revision = useJournalDataRevision(['entries', 'metadata']);
  const [data, setData] = useState<Footprints>();
  const [view, setView] = useState<FootprintViewPreferences>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [duplicates, setDuplicates] = useState<{ revision: number; count: number }>();
  const loaded = useRef<{ revision: number; attempt: number } | null>(null);

  useFocusEffect(useCallback(() => {
    if (busy || (revision === loaded.current?.revision && attempt === loaded.current.attempt)) return;
    let active = true;
    const first = loaded.current === null;
    setFailed(false);
    void Promise.all([
      listFootprintEntries(db), listLocationMapPreferences(db), first ? getFootprintViewPreferences(db) : undefined,
    ]).then(([result, preferences, initial]) => {
      if (!active) return;
      loaded.current = { revision, attempt };
      if (initial) setView(fromHealth || fromReview
        ? { ...initial, viewMode: fromHealth ? 'list' : 'map', category: null, favoriteOnly: false, camera: null }
        : initial);
      setData({ ...result, preferences });
    }).catch(() => {
      if (active) setFailed(true);
    });
    return () => { active = false; };
  }, [db, revision, busy, attempt, fromHealth, fromReview]));

  useFocusEffect(useCallback(() => {
    if (view?.viewMode !== 'list' || busy || duplicates?.revision === revision) return;
    let active = true;
    const task = InteractionManager.runAfterInteractions(() => {
      void listLocationDuplicateSuggestions(db).then(items => {
        if (active) setDuplicates({ revision, count: items.length });
      }).catch(() => undefined);
    });
    return () => { active = false; task.cancel(); };
  }, [db, revision, busy, view?.viewMode, duplicates?.revision]));

  // Coalesce camera updates, including the last one just before leaving this screen.
  const pending = useRef<FootprintViewPreferences | null>(null);
  const flush = useCallback(() => {
    if (!pending.current) return;
    void saveFootprintViewPreferences(db, pending.current).catch(() => undefined);
    pending.current = null;
  }, [db]);
  useEffect(() => flush, [flush]);
  const update = useCallback((change: Partial<FootprintViewPreferences>) => {
    setView(previous => previous && ({ ...previous, ...change }));
  }, []);
  useEffect(() => {
    if (!view || fromHealth || fromReview) return;
    pending.current = view;
    const timer = setTimeout(flush, 300);
    return () => clearTimeout(timer);
  }, [view, flush, fromHealth, fromReview]);

  return {
    data, view, update, busy, setBusy, failed, retry: () => setAttempt(n => n + 1),
    duplicateCount: duplicates?.revision === revision ? duplicates.count : 0,
  };
}
