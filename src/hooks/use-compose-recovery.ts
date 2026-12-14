import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useSQLiteContext } from 'expo-sqlite';

import { createDraftId, deleteDraft, saveDraft } from '@/database/draft-repository';
import { writeEditState, type EditState } from '@/database/edit-recovery';
import { recordAppError } from '@/utils/app-error-log';
import type { LocationPrivacyMode } from '@/preferences/app-preferences';
import { applyLocationPrivacy } from '@/utils/location-privacy';

type Status = 'idle' | 'saving' | 'saved' | 'error';

export function useComposeRecovery(
  id: string | undefined, requestedDraftId: string | undefined, loaded: boolean,
  state: EditState, changed: boolean, privacy: LocationPrivacyMode,
) {
  const db = useSQLiteContext();
  const [status, setStatus] = useState<Status>('idle');
  const draftId = useRef(requestedDraftId ?? null);
  const pending = useRef<(() => Promise<void>) | null>(null);
  const writing = useRef(Promise.resolve());
  const inFlight = useRef(Promise.resolve());
  const paused = useRef(false);
  const version = useRef(0);
  const touched = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flush = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const write = pending.current;
    if (paused.current) return writing.current;
    if (!write) return inFlight.current;
    pending.current = null;
    const current = version.current;
    setStatus('saving');
    const result = writing.current.then(write);
    inFlight.current = result;
    writing.current = result.catch((error) => {
      void recordAppError('compose.recovery', error);
      if (version.current === current && !paused.current) {
        pending.current = write;
        setStatus('error');
      }
    });
    return result;
  }, []);

  const schedule = useCallback(() => {
    if (!loaded || paused.current) return;
    // Opening an existing entry must not enqueue a deletion of recovery data.
    if (id && !changed && !touched.current) return;
    touched.current = true;
    const current = ++version.current;
    const hasDraft = Boolean(state.content.trim() || state.images.length || state.tags.length ||
      state.mood || state.weather || state.locationName.trim());
    if (!id && hasDraft && !draftId.current) draftId.current = createDraftId();
    if (!id && !hasDraft && !draftId.current) return;
    pending.current = async () => {
      // Don't persist a precise new location before the user answers the privacy prompt.
      const limitLocation = (!id || state.locationCoordinateChanged) && privacy !== 'precise';
      const coordinates = limitLocation
        ? applyLocationPrivacy(state.latitude, state.longitude, privacy, 'nameOnly')
        : { latitude: state.latitude, longitude: state.longitude };
      const locationName = limitLocation && /^-?[\d.]+,\s*-?[\d.]+$/.test(state.locationName)
        ? '' : state.locationName.trim();
      if (id) {
        await writeEditState(db, id, changed ? { ...state, ...coordinates, locationName,
          locationAddress: limitLocation ? '' : state.locationAddress } : null);
      } else if (hasDraft) {
        const key = draftId.current ?? createDraftId();
        draftId.current = key;
        await saveDraft(db, {
          id: key, updatedAt: new Date().toISOString(), content: state.content, occurredAt: state.occurredAt,
          tags: state.tags, mood: state.mood, weather: state.weather, locationName: locationName || null,
          ...coordinates, images: state.images.map(({ uri, width, height, mediaType, pairedVideoUri, duration, thumbnailUri }) =>
            ({ uri, width, height, mediaType, pairedVideoUri, duration, thumbnailUri })),
        });
      } else if (draftId.current) {
        await deleteDraft(db, draftId.current, true);
        draftId.current = null;
      }
      if (version.current === current) setStatus((id ? changed : hasDraft) ? 'saved' : 'idle');
    };
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush().catch(() => undefined), 500);
  }, [changed, db, flush, id, loaded, privacy, state]);

  useEffect(() => { schedule(); }, [schedule]);
  useEffect(() => {
    const save = () => { void flush().catch(() => undefined); };
    const subscription = AppState.addEventListener('change', (next) => { if (next !== 'active') save(); });
    return () => { subscription.remove(); save(); };
  }, [flush]);

  // No delayed autosave may recreate a draft after the entry commits.
  async function pause() {
    paused.current = true;
    if (timer.current) clearTimeout(timer.current);
    pending.current = null;
    await writing.current;
    return draftId.current;
  }
  function resume() { paused.current = false; schedule(); }

  return { status, flush, pause, resume };
}
