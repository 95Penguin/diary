import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { useSQLiteContext } from 'expo-sqlite';

import { readTimeCapsuleReplyDraft, saveTimeCapsuleReplyDraft } from '@/database/time-capsule-repository';

// Mounted only for an opened capsule, keyed by its id.
export function useTimeCapsuleReply(id: string, submit: (content: string) => Promise<boolean>) {
  const db = useSQLiteContext();
  const [reply, setReply] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<'read' | 'write' | null>(null);
  const [attempt, setAttempt] = useState(0);
  const latest = useRef('');
  const revision = useRef(0);
  const sendingNow = useRef(false);
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const writing = useRef(Promise.resolve(true));

  const flush = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (!dirty.current) return writing.current;
    dirty.current = false;
    const content = latest.current;
    const version = revision.current;
    writing.current = writing.current.then(async () => {
      try {
        await saveTimeCapsuleReplyDraft(db, id, content);
        if (version === revision.current) setError(null);
        return true;
      } catch {
        if (version === revision.current) {
          dirty.current = true;
          setError('write');
        }
        return false;
      }
    });
    return writing.current;
  }, [db, id]);

  useEffect(() => {
    let active = true;
    void readTimeCapsuleReplyDraft(db, id).then(content => {
      if (!active || revision.current) return;
      latest.current = content ?? '';
      setReply(latest.current);
      setError(null);
    }).catch(() => {
      if (active && !revision.current) setError('read');
    });
    return () => { active = false; };
  }, [db, id, attempt]);

  useFocusEffect(useCallback(() => {
    const listener = AppState.addEventListener('change', state => {
      if (state !== 'active') void flush();
    });
    return () => { listener.remove(); void flush(); };
  }, [flush]));

  function changeReply(text: string) {
    latest.current = text;
    revision.current++;
    dirty.current = true;
    setReply(text);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(flush, 400);
  }

  async function sendReply() {
    const content = latest.current;
    if (sendingNow.current || !content.trim()) return;
    sendingNow.current = true;
    setSending(true);
    const version = revision.current;
    try {
      // Settle pending autosaves before the transaction removes the matching draft.
      if (!await flush() || !await submit(content)) return;
      if (version === revision.current) {
        latest.current = '';
        setReply('');
      }
    } finally {
      sendingNow.current = false;
      setSending(false);
    }
  }

  function retry() {
    if (error === 'read' && !revision.current) setAttempt(value => value + 1);
    else void flush();
  }

  return { reply, changeReply, sendReply, sending, error, retry };
}
