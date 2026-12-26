import { Image } from 'expo-image';

import { useAppPreferences } from '@/preferences/app-preferences';

type BookmarkIconProps = { variant: 'list' } | { variant: 'detail'; active: boolean };

export function BookmarkIcon(props: BookmarkIconProps) {
  const { preferences } = useAppPreferences();
  const night = preferences.readingTheme === 'night';
  const gray = night ? '#96A1A8' : '#788892';
  const mutedGreen = night ? '#86B7A1' : '#597E70';
  const inList = props.variant === 'list';
  const filled = !inList && props.active;
  const filledIcon = night
    ? require('../../assets/images/bookmark-filled-night.svg')
    : require('../../assets/images/bookmark-filled.svg');
  const size = inList ? 14 : 19;
  // A tint would recolor both the border and the lighter fill of the saved bookmark.
  const tintColor = filled ? null : inList ? mutedGreen : gray;
  return <Image
    accessible={false}
    source={filled ? filledIcon : require('../../assets/images/bookmark-outline.svg')}
    tintColor={tintColor}
    style={{ width: size, height: size }}
    contentFit="contain"
  />;
}
