import { Pressable, Text } from 'react-native';
import { useAppPreferences } from '@/preferences/app-preferences';

export function PageRetry({ retry, refresh }: { retry: () => void; refresh?: boolean }) {
  const { readingTheme } = useAppPreferences();
  return <Pressable accessibilityRole="button" onPress={retry}
    style={{ alignItems: 'center', justifyContent: 'center', minHeight: 44 }}>
    <Text accessibilityLiveRegion="polite" style={{ fontSize: 12, color: readingTheme.accent }}>
      {refresh ? '刷新失败，仍显示上次结果 · 重试' : '加载更多失败 · 点此重试'}
    </Text>
  </Pressable>;
}
