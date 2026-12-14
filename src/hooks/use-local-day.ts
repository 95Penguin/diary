import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

import { localDateKey } from '@/utils/entry-time-range';

export function useLocalDay() {
  const [todayKey, setTodayKey] = useState(() => localDateKey(new Date()));
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    function syncDay() {
      clearTimeout(timer);
      const now = new Date();
      setTodayKey(localDateKey(now));
      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      timer = setTimeout(syncDay, midnight.getTime() - now.getTime() + 100);
    }
    syncDay();
    const subscription = AppState.addEventListener('change', (state) => { if (state === 'active') syncDay(); });
    return () => { clearTimeout(timer); subscription.remove(); };
  }, []);
  return todayKey;
}
