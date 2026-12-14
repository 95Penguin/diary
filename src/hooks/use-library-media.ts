import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { InteractionManager } from 'react-native';
import { useFocusEffect } from 'expo-router';
import type { SQLiteDatabase } from 'expo-sqlite';

import type { LibraryMedia } from '@/domain/journal';
import { getLibraryPreview, listJournalMedia } from '@/database/library-repository';
import { useJournalDataRevision } from './use-journal-data-revision';
import { recordAppError } from '@/utils/app-error-log';

export function useLibraryMedia(db: SQLiteDatabase) {
  const [media, setMedia] = useState<LibraryMedia[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const revision = useJournalDataRevision(['entries', 'media']);
  const loaded = useRef<number | null>(null);
  useFocusEffect(useCallback(() => {
    void attempt;
    if (loaded.current === revision) return;
    let active = true;
    const task = InteractionManager.runAfterInteractions(() => {
      void listJournalMedia(db, 'grid').then((items) => {
        if (!active) return;
        loaded.current = revision;
        setMedia(items);
        setLoadError(false);
        setLoading(false);
      }).catch((error) => {
        if (!active) return;
        void recordAppError('media-library.read', error);
        setLoadError(true);
        setLoading(false);
      });
    });
    return () => { active = false; task.cancel(); };
  }, [db, revision, attempt]));
  return { media, setMedia, loading, loadError, revision, retry: () => setAttempt((value) => value + 1) };
}

type Preview = Awaited<ReturnType<typeof getLibraryPreview>>;

export function useMediaPreview(db: SQLiteDatabase, item: LibraryMedia | null, revision: number) {
  const [loaded, setLoaded] = useState<{ item: LibraryMedia; details: Preview } | null>(null);
  useEffect(() => {
    if (!item) return;
    let active = true;
    void getLibraryPreview(db, item).then((details) => {
      if (active) setLoaded({ item, details });
    }).catch((error) => {
      void recordAppError('media-library.preview', error);
      if (active) setLoaded({ item, details: null });
    });
    return () => { active = false; };
  }, [db, item, revision]);
  return useMemo(() => {
    if (!item) return null;
    if (loaded?.item !== item) return { ...item, sourceContent: '…' };
    return { ...item, ...loaded.details };
  }, [item, loaded]);
}
