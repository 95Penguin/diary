import { useCallback, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { AppState } from 'react-native';

import { SLEEP_DAY_START_HOUR, sleepNightDate } from '@/database/sleep-repository';

export function useSleepNight() {
  const [night, setNight] = useState(() => sleepNightDate(new Date()));
  useFocusEffect(useCallback(() => {
    let timer: ReturnType<typeof setTimeout>;
    function refresh() {
      clearTimeout(timer);
      const now = new Date();
      setNight(sleepNightDate(now));
      const next = new Date(now);
      next.setHours(SLEEP_DAY_START_HOUR, 0, 0, 0);
      if (next <= now) next.setDate(next.getDate() + 1);
      timer = setTimeout(refresh, next.getTime() - now.getTime() + 100);
    }
    refresh();
    const listener = AppState.addEventListener('change', state => { if (state === 'active') refresh(); });
    return () => { clearTimeout(timer); listener.remove(); };
  }, []));
  return night;
}
