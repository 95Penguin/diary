import { useCallback } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';

// The list and detail share one clock. Never open a capsule here. Re-read its
// status at the deadline, and again after returning from the background.
export function useTimeCapsuleRefresh(openAt: string | undefined, load: () => Promise<void>) {
  useFocusEffect(useCallback(() => { void load(); }, [load]));
  useFocusEffect(useCallback(() => {
    const deadline = openAt ? Date.parse(openAt) : NaN;
    let timer: ReturnType<typeof setTimeout>;
    function arm() {
      if (!Number.isFinite(deadline)) return;
      // Wake when the remaining-day label changes, at most a day at a time.
      // Long native timers overflow after ~25 days.
      const remaining = deadline - Date.now();
      const delay = remaining > 0 ? ((remaining - 1) % 86_400_000) + 1 : 0;
      timer = setTimeout(() => {
        if (Date.now() < deadline) arm();
        void load();
      }, delay);
    }
    arm();
    const listener = AppState.addEventListener('change', state => {
      clearTimeout(timer);
      if (state === 'active') {
        if (deadline > Date.now()) arm();
        void load();
      }
    });
    return () => { clearTimeout(timer); listener.remove(); };
  }, [load, openAt]));
}
