import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect, useNavigation } from 'expo-router';
import { usePreventRemove } from 'expo-router/react-navigation';
import { useSQLiteContext } from 'expo-sqlite';

import { loadReplyDraft, saveReplyDraft, type ReplyDraft } from '@/database/follow-up-draft';
import { recordAppError } from '@/utils/app-error-log';

const empty: ReplyDraft = { text: '', images: [] };

export function useReplyDraft(id: string, busy: boolean, entryMissing = false) {
  const db = useSQLiteContext();
  const navigation = useNavigation();
  const [draft, setDraft] = useState(empty);
  const [recovered, setRecovered] = useState(false);
  const [state, setState] = useState<'loading' | 'ready' | 'writing' | 'readError' | 'writeError' | 'conflict'>('loading');
  const saved = useRef<ReplyDraft | null>(null);
  const latest = useRef(empty);
  const dirty = useRef(false);
  const leaving = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const queue = useRef(Promise.resolve(true));
  const [attempt, setAttempt] = useState(0);

  const flush = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    if (!dirty.current) return queue.current;
    dirty.current = false;
    const next = latest.current;
    queue.current = queue.current.then(async () => {
      try {
        saved.current = await saveReplyDraft(db, id, saved.current, next);
        if (next === latest.current) setState('ready');
        return true;
      } catch (error) {
        void recordAppError('draft.persist-reply', error);
        if (next === latest.current) {
          dirty.current = true;
          setState(error instanceof Error && error.message === 'reply-draft-changed' ? 'conflict' : 'writeError');
        }
        return false;
      }
    });
    return queue.current;
  }, [db, id]);

  useFocusEffect(useCallback(() => {
    void attempt;
    let active = true;
    const original = latest.current;
    void queue.current.then(async () => {
      if (!active || dirty.current) return;
      try {
        const { draft: data, recovered } = await loadReplyDraft(db, id);
        if (!active || latest.current !== original) return;
        saved.current = data;
        latest.current = data ?? empty;
        setRecovered(recovered);
        setDraft(latest.current);
        setState('ready');
      } catch { if (active && latest.current === original) setState('readError'); }
    });
    return () => { active = false; void flush(); };
  }, [attempt, db, id, flush]));

  useEffect(() => {
    const sub = AppState.addEventListener('change', status => { if (status !== 'active') void flush(); });
    return () => sub.remove();
  }, [flush]);

  const unsaved = state === 'writing' || state === 'writeError' || state === 'conflict';
  usePreventRemove(busy || (!entryMissing && unsaved), ({ data }) => {
    if (busy || leaving.current) return;
    leaving.current = true;
    const current = latest.current;
    void flush().then(ok => {
      leaving.current = false;
      if (ok && current === latest.current && navigation.isFocused()) navigation.dispatch(data.action);
    });
  });

  function change(patch: Partial<ReplyDraft>) {
    latest.current = { ...latest.current, ...patch };
    setDraft(latest.current);
    setState('writing');
    dirty.current = true;
    if (timer.current) clearTimeout(timer.current);
    if (patch.images) void flush();
    else timer.current = setTimeout(flush, 400);
  }

  function sent(snapshot: ReplyDraft) {
    // A late input event may already be editing the next draft. Only clear
    // the saved version consumed by this send, never a refocused editor's.
    if (saved.current !== snapshot) {
      if (latest.current === saved.current && JSON.stringify(latest.current) === JSON.stringify(snapshot)) {
        // Refocusing may have read this draft just before COMMIT.
        reload();
      }
      return false;
    }
    saved.current = null;
    setRecovered(false);
    if (latest.current !== snapshot) {
      // A debounce or background flush racing the send may have compared
      // against the consumed snapshot. Retry only the pending local edit.
      const edit = latest.current;
      void queue.current.then(() => {
        if (latest.current === edit && dirty.current && !saved.current) void flush();
      });
      return false;
    }
    latest.current = empty;
    setDraft(empty);
    setState('ready');
    return true;
  }

  function reload() {
    dirty.current = false;
    queue.current = queue.current.then(() => true);
    setState('loading');
    setAttempt(n => n + 1);
  }

  return { draft, change, state, flush, sent, reload, latest, recovered };
}
