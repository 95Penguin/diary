import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useSQLiteContext } from 'expo-sqlite';

import { removableMedia } from '@/database/media-maintenance';
import {
  hasCapsuleContent, readCapsuleDraft, replaceCapsuleDraft, type CapsuleDraft,
} from '@/database/time-capsule-draft';
import { capsuleOpenValue } from '@/utils/date';
import { deleteJournalImage } from '@/utils/image-storage';

function emptyDraft(): CapsuleDraft {
  return { title: '', content: '', openValue: capsuleOpenValue(12), reminderEnabled: true, images: [] };
}

export function useTimeCapsuleDraft() {
  const db = useSQLiteContext();
  const [draft, setDraft] = useState<CapsuleDraft | null>(null);
  const [error, setError] = useState<'read' | 'write' | 'conflict' | null>(null);
  const [pendingChanges, setPendingChanges] = useState(false);
  const [retry, setRetry] = useState(0);
  const [saved, setSaved] = useState(false);
  const stored = useRef<CapsuleDraft | null>(null);
  const current = useRef<CapsuleDraft | null>(null);
  const writing = useRef(Promise.resolve(true));
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const closed = useRef(false);
  const removed = useRef(new Set<string>());

  useEffect(() => {
    let active = true;
    void readCapsuleDraft(db).then(value => {
      if (!active) return;
      stored.current = value;
      current.current = value ?? emptyDraft();
      setDraft(current.current);
      setSaved(Boolean(value));
      setError(null);
    }).catch(() => { if (active) setError('read'); });
    return () => { active = false; };
  }, [db, retry]);

  const flush = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const snapshot = current.current;
    if (!snapshot || closed.current) return writing.current;
    const next = hasCapsuleContent(snapshot) ? snapshot : null;
    const candidates = [...removed.current];
    writing.current = writing.current.then(async () => {
      try {
        if (stored.current !== next) await replaceCapsuleDraft(db, stored.current, next);
        stored.current = next;
        if (snapshot === current.current) {
          setSaved(Boolean(next));
          setPendingChanges(false);
          setError(null);
        }
      } catch (cause) {
        if (snapshot === current.current) setError(isConflict(cause) ? 'conflict' : 'write');
        return false;
      }
      // Never delete the last copy of an attachment before the draft write commits.
      if (candidates.length) {
        const unused = await removableMedia(db, candidates.map(uri => ({ uri })));
        unused.forEach(deleteJournalImage);
        candidates.forEach(uri => removed.current.delete(uri));
      }
      return true;
    });
    return writing.current;
  }, [db]);

  useEffect(() => {
    const listener = AppState.addEventListener('change', state => { if (state !== 'active') void flush(); });
    return () => { listener.remove(); void flush(); };
  }, [flush]);

  function change(patch: Partial<CapsuleDraft>) {
    if (!current.current || closed.current) return;
    if (patch.images) {
      for (const image of current.current.images) {
        if (!patch.images.includes(image)) {
          for (const uri of [image.uri, image.pairedVideoUri, image.thumbnailUri]) if (uri) removed.current.add(uri);
        }
      }
    }
    current.current = { ...current.current, ...patch };
    setDraft(current.current);
    setSaved(false);
    setPendingChanges(true);
    if (timer.current) clearTimeout(timer.current);
    if (patch.images) void flush();
    else timer.current = setTimeout(flush, 400);
  }

  // Wait for all in-flight writes, then block background and unmount flushes.
  async function finish(discard = false) {
    if (timer.current) clearTimeout(timer.current);
    const pending = discard ? writing.current : flush();
    closed.current = true;
    const success = await pending;
    if (discard) {
      try {
        // If a different editor has replaced or sealed this draft, discard
        // only our local changes. The other editor's data must survive.
        await replaceCapsuleDraft(db, stored.current, null).catch(cause => {
          if (!isConflict(cause)) throw cause;
        });
        stored.current = null;
        for (const image of current.current?.images ?? []) {
          for (const uri of [image.uri, image.pairedVideoUri, image.thumbnailUri]) if (uri) removed.current.add(uri);
        }
        const unused = await removableMedia(db, [...removed.current].map(uri => ({ uri })));
        unused.forEach(deleteJournalImage);
        return true;
      } catch {
        setError('write');
      }
    } else if (success) return true;
    closed.current = false;
    return false;
  }

  return {
    draft, error, saved, pendingChanges, change, finish,
    resume: (cause: unknown) => {
      closed.current = false;
      if (isConflict(cause)) setError('conflict');
    },
    retry: () => { if (error === 'read') setRetry(n => n + 1); else void flush(); },
  };
}

function isConflict(cause: unknown) {
  return cause instanceof Error && cause.message === 'capsule-draft-changed';
}
