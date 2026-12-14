import { useEvent } from 'expo';
import { Image } from 'expo-image';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions, type StyleProp, type ViewStyle } from 'react-native';

import type { EntryImage, FollowUpImage } from '@/domain/journal';
import { ZoomableImage } from '@/components/zoomable-image';

export type JournalMedia = Pick<EntryImage | FollowUpImage, 'uri' | 'mediaType' | 'pairedVideoUri' | 'duration' | 'thumbnailUri'>
  & Partial<Pick<EntryImage | FollowUpImage, 'width' | 'height'>>;

export function MediaThumbnail({ media, style, allowRuntimeVideoPoster = false }: { media: JournalMedia; style?: StyleProp<ViewStyle>; allowRuntimeVideoPoster?: boolean }) {
  if (isVideo(media)) return <VideoThumbnail media={media} style={style} allowRuntimePoster={allowRuntimeVideoPoster} />;
  return <View style={[styles.mediaThumb, style]}><CachedThumbnail originalUri={media.uri} thumbnailUri={media.thumbnailUri} /></View>;
}

export function MediaViewer({ media, onPress }: { media: JournalMedia; onPress?: () => void }) {
  if (isVideo(media)) return <VideoPlayer uri={media.uri} />;
  return <AdaptiveImageViewer key={media.uri} media={media} onPress={onPress} />;
}

function AdaptiveImageViewer({ media, onPress }: { media: JournalMedia; onPress?: () => void }) {
  const { width: viewportWidth, height: viewportHeight } = useWindowDimensions();
  const [failed, setFailed] = useState(false);
  if (failed) return <Pressable accessibilityRole="button" onPress={() => setFailed(false)} style={styles.retry}>
    <Text style={styles.retryText}>图片加载失败，点击重试</Text>
  </Pressable>;
  const imageRatio = media.width && media.height ? media.height / media.width : 0;
  const viewportRatio = viewportHeight / viewportWidth;
  const isLongImage = imageRatio > viewportRatio * 1.05;
  if (!isLongImage) return <ZoomableImage uri={media.uri} onPress={onPress} onError={() => setFailed(true)} />;
  const displayedHeight = Math.max(viewportHeight, Math.round(viewportWidth * imageRatio));
  return <ScrollView
    bounces
    contentContainerStyle={styles.longImageContent}
    nestedScrollEnabled
    showsVerticalScrollIndicator
    style={styles.full}
  >
    <Pressable accessibilityRole="imagebutton" onPress={onPress}>
      <Image source={media.uri} onError={() => setFailed(true)} cachePolicy="memory-disk" contentFit="contain" style={{ width: viewportWidth, height: displayedHeight }} />
    </Pressable>
  </ScrollView>;
}

function isVideo(media: JournalMedia) {
  return media.mediaType === 'video'
    || Boolean(media.duration && media.duration > 0)
    || /\.(mp4|mov|m4v|webm)(?:$|\?)/i.test(media.uri);
}

function VideoThumbnail({ media, style, allowRuntimePoster }: { media: JournalMedia; style?: StyleProp<ViewStyle>; allowRuntimePoster: boolean }) {
  return <VideoThumbnailContent key={media.thumbnailUri ?? media.uri} media={media} style={style} allowRuntimePoster={allowRuntimePoster} />;
}

function VideoThumbnailContent({ media, style, allowRuntimePoster }: { media: JournalMedia; style?: StyleProp<ViewStyle>; allowRuntimePoster: boolean }) {
  const [thumbnailFailed, setThumbnailFailed] = useState(false);
  return <View style={[styles.videoThumb, style]}>
    {media.thumbnailUri && !thumbnailFailed ? <Image source={media.thumbnailUri} onError={() => setThumbnailFailed(true)} cachePolicy="memory-disk" contentFit="cover" style={StyleSheet.absoluteFill} /> : allowRuntimePoster ? <RuntimeVideoPoster uri={media.uri} /> : null}
    <VideoBadge duration={media.duration} />
  </View>;
}

function CachedThumbnail({ originalUri, thumbnailUri }: { originalUri: string; thumbnailUri: string | null }) {
  const [failedUri, setFailedUri] = useState<string | null>(null);
  const source = thumbnailUri && failedUri !== thumbnailUri ? thumbnailUri : originalUri;
  return <Image source={source} onError={() => { if (source === thumbnailUri) setFailedUri(thumbnailUri); }} cachePolicy="memory-disk" contentFit="cover" style={StyleSheet.absoluteFill} />;
}

function RuntimeVideoPoster({ uri }: { uri: string }) {
  const player = useVideoPlayer(uri, (instance) => {
    instance.muted = true;
    instance.pause();
  });
  const { status } = useEvent(player, 'statusChange', { status: player.status });
  useEffect(() => {
    if (status !== 'readyToPlay') return;
    if (player.currentTime < 0.05) player.seekBy(0.1);
    player.pause();
  }, [player, status]);
  return <VideoView player={player} nativeControls={false} contentFit="cover" surfaceType="textureView" style={StyleSheet.absoluteFill} />;
}

function VideoBadge({ duration }: { duration: number | null }) {
  return <>
    <View style={styles.playCircle}><Text style={styles.play}>▶</Text></View>
    {duration ? <Text style={styles.duration}>{formatDuration(duration)}</Text> : null}
  </>;
}

function VideoPlayer({ uri }: { uri: string }) {
  const player = useVideoPlayer(uri, (instance) => {
    instance.loop = false;
  });
  return <VideoView player={player} nativeControls contentFit="contain" style={styles.full} />;
}

function formatDuration(milliseconds: number) {
  const seconds = Math.round(milliseconds / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

const styles = StyleSheet.create({
  retry: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  retryText: { color: '#fff', fontSize: 14, padding: 16 },
  full: { width: '100%', height: '100%' },
  longImageContent: { alignItems: 'center', justifyContent: 'flex-start' },
  mediaThumb: { overflow: 'hidden' },
  videoThumb: { overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: '#25302C' },
  playCircle: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center', borderRadius: 17, backgroundColor: '#00000080' },
  play: { marginLeft: 2, color: '#FFFFFF', fontSize: 16 },
  duration: { position: 'absolute', right: 5, bottom: 4, overflow: 'hidden', paddingHorizontal: 4, paddingVertical: 1, borderRadius: 4, backgroundColor: '#00000099', color: '#FFFFFF', fontSize: 9 },
});
