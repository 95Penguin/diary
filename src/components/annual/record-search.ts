import { dayRoute } from '@/utils/review-navigation';
import { router } from 'expo-router';
import { encodeEntryDateRange, localDateKey } from '@/utils/entry-time-range';

type RecordFilter = { kind: 'tag' | 'location' | 'mood'; value: string };

export function viewRecords(start: Date, end = start, filter?: RecordFilter) {
  const time = encodeEntryDateRange(localDateKey(start), localDateKey(end));
  router.push({ pathname: '/search', params: { time, ...filter } });
}

export function viewDay(key: string) {
  router.push(dayRoute(key));
}
