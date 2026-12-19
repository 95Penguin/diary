import type { EntryListFilters } from '@/database/journal-repository';
import { formatEntryDateRange, parseEntryDateRange } from './entry-time-range.ts';

export const slotOptions = ['凌晨', '上午', '下午', '晚上'].map((label, i) => ({ value: String(i), label }));
export const timeOptions = [
  { value: 'today', label: '今天' }, { value: '7days', label: '近 7 天' },
  { value: '30days', label: '近 30 天' }, { value: 'year', label: '今年' },
];
export const mediaOptions = [
  { value: 'any', label: '有媒体' }, { value: 'image', label: '有图片' },
  { value: 'video', label: '有视频' }, { value: 'none', label: '无媒体' },
];

export function activeEntryFilters(filters: EntryListFilters) {
  const range = parseEntryDateRange(filters.time);
  const time = range && range.start === range.end ? range.start.replace(/-/g, '.')
    : formatEntryDateRange(filters.time) ?? timeOptions.find((item) => item.value === filters.time)?.label;
  const labels = {
    time, slot: slotOptions.find(item => item.value === filters.slot)?.label, tag: filters.tag && '#' + filters.tag, location: filters.location, mood: filters.mood, weather: filters.weather,
    media: mediaOptions.find((item) => item.value === filters.media)?.label,
    favorite: filters.favorite && '已收藏', followUp: filters.followUp && (filters.followUp === 'no' ? '无后续' : '有后续'),
  };
  return (Object.keys(labels) as (keyof EntryListFilters)[]).flatMap((kind) => {
    const label = labels[kind];
    return label ? [{ kind, label }] : [];
  });
}
