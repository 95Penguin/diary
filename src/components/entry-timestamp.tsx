import { Text, type StyleProp, type TextStyle } from 'react-native';

import { formatListDateTime } from '@/utils/date';

export function EntryTimestamp({ iso, style }: { iso: string; style: StyleProp<TextStyle> }) {
  return (
    <Text numberOfLines={1} style={[style, { fontVariant: ['tabular-nums'] }]}>
      {formatListDateTime(iso)}
    </Text>
  );
}
