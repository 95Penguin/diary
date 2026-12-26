import { Image } from 'expo-image';

import { useAppPreferences } from '@/preferences/app-preferences';

// The Android symbol font maps bookmark and bookmark_border to the same outline.
export function BookmarkIcon({ filled, size = 24 }: { filled: boolean; size?: number }) {
  const { readingTheme } = useAppPreferences();
  return <Image
    accessible={false}
    source={filled ? require('../../assets/images/bookmark-filled.svg') : require('../../assets/images/bookmark-outline.svg')}
    tintColor={filled ? readingTheme.accent : readingTheme.secondary}
    style={{ width: size, height: size }}
    contentFit="contain"
  />;
}
