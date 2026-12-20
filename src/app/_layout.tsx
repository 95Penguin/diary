import { router, Stack } from 'expo-router';
import * as Notifications from 'expo-notifications';
import * as SplashScreen from 'expo-splash-screen';
import { SQLiteProvider, type SQLiteDatabase, type SQLiteOpenOptions } from 'expo-sqlite';
import { StatusBar } from 'expo-status-bar';
import { Component, type ErrorInfo, type ReactNode, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, InteractionManager, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';

import { BackupTasks } from '@/components/backup-tasks';
import { AppLockGate } from '@/components/app-lock-gate';
import { AppDialogHost } from '@/components/app-dialog-host';
import { migrateDatabase } from '@/database/migrate';
import { installDatabaseRecovery, releaseDatabaseRecovery, subscribeToDatabaseRecovery } from '@/database/database-recovery';
import { cleanupOrphanMediaMetadata } from '@/database/media-maintenance';
import { useAppFonts } from '@/hooks/use-app-fonts';
import { AppPreferencesProvider, useAppPreferences } from '@/preferences/app-preferences';
import { colors } from '@/theme/tokens';
import { backfillVideoThumbnails } from '@/utils/video-thumbnail-cache';
import { backfillImageThumbnails } from '@/utils/image-thumbnail-cache';
import { recordAppError } from '@/utils/app-error-log';
import { finishStartupMetric, startupTimer } from '@/utils/startup-performance';
import { syncTimeCapsuleNotifications } from '@/utils/time-capsule-notifications';

Notifications.setNotificationHandler({ handleNotification: async () => ({ shouldPlaySound: false, shouldSetBadge: false, shouldShowBanner: true, shouldShowList: true }) });

void SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const fontsReady = useAppFonts();

  if (!fontsReady) return null;

  return (
    <GestureHandlerRootView style={styles.root}>
      <DatabaseErrorBoundary>
        <Suspense fallback={<LoadingFallback />}>
          <RecoveringDatabaseProvider />
        </Suspense>
      </DatabaseErrorBoundary>
    </GestureHandlerRootView>
  );
}

// Each native provider owns its connection. Let SQLite close its own FTS5
// statements, including on the connections inherited by exclusive transactions.
const databaseOptions: SQLiteOpenOptions | undefined = Platform.OS === 'web'
  ? undefined
  : { useNewConnection: true, finalizeUnusedStatementsBeforeClosing: false };

function RecoveringDatabaseProvider() {
  const [generation, setGeneration] = useState(0);
  const [readyGeneration, setReadyGeneration] = useState<number | null>(null);
  const session = useRef<{ generation: number; db?: SQLiteDatabase } | null>(null);
  useEffect(() => subscribeToDatabaseRecovery((error) => {
    void recordAppError('database.auto-recover', error);
    setGeneration((value) => value + 1);
  }), []);
  useEffect(() => {
    session.current = { generation };
    return () => {
      if (session.current?.db) releaseDatabaseRecovery(session.current.db);
      session.current = null;
    };
  }, [generation]);
  const initialize = useCallback(async (db: SQLiteDatabase) => {
    const owner = session.current;
    const startedAt = startupTimer();
    try {
      if (!owner || owner.generation !== generation) throw new Error('database-initialization-cancelled');
      await migrateDatabase(db);
      if (session.current !== owner) throw new Error('database-initialization-cancelled');
      owner.db = db;
      installDatabaseRecovery(db);
    } catch (error) {
      // SDK 57 only takes ownership of the connection once onInit resolves.
      try { await db.closeAsync(); }
      catch (closeError) { void recordAppError('database.close-after-init', closeError); }
      throw error;
    }
    finishStartupMetric('database', startedAt);
    startDatabaseTasks(db, () => session.current === owner);
    setReadyGeneration(generation);
  }, [generation]);

  // SDK 57's Suspense provider caches even rejected opens across remounts.
  // The effect-based provider opens on mount and closes on unmount.
  return <>
    {readyGeneration !== generation && <LoadingFallback />}
    <SQLiteProvider key={generation} databaseName="shishi.db" options={databaseOptions} onInit={initialize}>
      <AppPreferencesProvider><BackupTasks /><AppLockGate><AppStack /><AppDialogHost /></AppLockGate></AppPreferencesProvider>
    </SQLiteProvider>
  </>;
}

function startDatabaseTasks(db: SQLiteDatabase, isCurrent: () => boolean) {
  InteractionManager.runAfterInteractions(() => {
    void (async () => {
      if (!isCurrent()) return;
      try { await cleanupOrphanMediaMetadata(db); }
      catch (error) { void recordAppError('media-metadata-cleanup', error); }
      if (!isCurrent()) return;
      try { await backfillImageThumbnails(db); }
      catch (error) { void recordAppError('image-thumbnail-backfill', error); console.warn('Image thumbnail backfill failed', error); }
      if (!isCurrent()) return;
      try { await backfillVideoThumbnails(db); }
      catch (error) { void recordAppError('video-thumbnail-backfill', error); console.warn('Video thumbnail backfill failed', error); }
    })();
  });
  void syncTimeCapsuleNotifications(db).catch((error) => void recordAppError('time-capsule.notification-sync', error));
}

function AppStack() {
  const { preferences } = useAppPreferences();
  useEffect(() => {
    const openBackup = (response: Notifications.NotificationResponse | null) => {
      const route = response?.notification.request.content.data?.route;
      if (route === '/backup') router.push('/backup');
      else if (route === '/time-capsule') {
        const capsuleId = response?.notification.request.content.data?.capsuleId;
        if (typeof capsuleId === 'string') router.push(`/time-capsule/${encodeURIComponent(capsuleId)}` as never);
      }
    };
    const task = InteractionManager.runAfterInteractions(() => {
      void Notifications.getLastNotificationResponseAsync().then((response) => {
        openBackup(response);
        if (response) void Notifications.clearLastNotificationResponseAsync();
      });
    });
    const subscription = Notifications.addNotificationResponseReceivedListener((response) => {
      openBackup(response);
      void Notifications.clearLastNotificationResponseAsync();
    });
    return () => { task.cancel(); subscription.remove(); };
  }, []);

  return <>
          <StatusBar animated style={preferences.readingTheme === 'night' ? 'light' : 'dark'} />
          <Stack screenOptions={{ headerShown: false, contentStyle: styles.content }}>
            <Stack.Screen name="index" />
            <Stack.Screen name="compose" options={{ presentation: 'modal', animation: 'slide_from_bottom', gestureEnabled: false }} />
            <Stack.Screen name="entry/[id]" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="related/[id]" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="history/[id]" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="memories" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="time-capsules" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="time-capsule-compose" options={{ presentation: 'modal', animation: 'slide_from_bottom' }} />
            <Stack.Screen name="time-capsule/[id]" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="summaries" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="search" options={{ animation: 'fade_from_bottom' }} />
            <Stack.Screen name="favorites" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="media-library" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="share-card" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="drafts" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="webdav-backup" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="settings" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="my-content" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="appearance" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="trash" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="backup" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="data-health" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="about" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="metadata" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="content-management" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="templates" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="batch-manage" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="readable-export" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="location-health" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="footprint-map" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="day" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="time-pixels" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="sleep-log" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="sleep-log/history" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="sleep-log/stats" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="sleep-log/missing" options={{ animation: 'slide_from_right' }} />
            <Stack.Screen name="location/[name]" options={{ animation: 'slide_from_right' }} />
          </Stack>
        </>;
}

class DatabaseErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) { return { error }; }
  componentDidCatch(error: Error, info: ErrorInfo) {
    void SplashScreen.hideAsync();
    void recordAppError('app-render-or-database', error);
    console.error('Database initialization failed', error, info);
  }

  reload = () => {
    if (Platform.OS === 'web') window.location.reload();
    else this.setState({ error: null });
  };

  render() {
    if (!this.state.error) return this.props.children;
    const locked = this.state.error.message.includes('createSyncAccessHandle');
    const databaseRelated = /database|sqlite|migration|createSyncAccessHandle/i.test(this.state.error.message);
    return <View style={styles.errorPage}>
      <Text style={styles.errorTitle}>{locked ? '数据库正在被其他页面使用' : databaseRelated ? '暂时无法打开拾时' : '当前页面暂时无法显示'}</Text>
      <Text style={styles.errorDescription}>{locked ? '请关闭其他打开拾时的浏览器标签页，然后重新加载。手机 App 不受这个 Web 限制影响。' : databaseRelated ? '数据库初始化失败，请重新加载后再试。' : '页面组件运行时遇到问题，错误信息已保存到本地诊断。请重新加载后再试。'}</Text>
      <Pressable onPress={this.reload} style={styles.retryButton}><Text style={styles.retryText}>重新加载</Text></Pressable>
    </View>;
  }
}

export function unstable_settings() { return { initialRouteName: 'index' }; }

export function LoadingFallback() {
  return <View style={styles.loading}><ActivityIndicator color={colors.primary} /></View>;
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { backgroundColor: colors.background },
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.background },
  errorPage: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, backgroundColor: colors.background },
  errorTitle: { color: colors.text, fontSize: 18, fontWeight: '600', textAlign: 'center' }, errorDescription: { maxWidth: 360, marginTop: 12, color: colors.textSecondary, fontSize: 13, lineHeight: 21, textAlign: 'center' },
  retryButton: { marginTop: 24, paddingHorizontal: 20, paddingVertical: 10, borderRadius: 999, backgroundColor: colors.primary }, retryText: { color: '#FFFFFF', fontSize: 13, fontWeight: '600' },
});
