import { Text, type StyleProp, type TextStyle } from 'react-native';

import { formatListDateTime } from '@/utils/date';

export function EntryTimestamp({ iso, style }: { iso: string; style: StyleProp<TextStyle> }) {
  const [date, time] = formatListDateTime(iso).split(' ');
  return (
    <Text numberOfLines={1} style={[style, { fontVariant: ['tabular-nums'] }]}>
      {date} <Text style={{ fontWeight: '500' }}>{time}</Text>
    </Text>
  );
}
