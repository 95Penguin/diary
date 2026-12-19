import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { ExpoGaodeMapModule } from 'expo-gaode-map';
import { useSQLiteContext } from 'expo-sqlite';

import { ButtonLabel, PrimaryButton, SecondaryButton } from '@/components/ui/buttons';
import { useAppPreferences } from '@/preferences/app-preferences';
import { spacing } from '@/theme/tokens';
import { configureGaode, hasGaodeConsent, saveGaodeConsent } from '@/utils/gaode-privacy';

type Props = { children: ReactNode; onDecline?: () => void; declineLabel?: string };
type Status = 'checking' | 'ask' | 'saving' | 'ready' | 'readError' | 'writeError' | 'configError';
const errors = {
  readError: '暂时无法读取地图隐私设置，请重试。',
  writeError: '未能保存你的选择，请重试。',
  configError: '暂时无法应用地图隐私设置，请重试。',
};

export function GaodeMapPrivacyGate({ children, onDecline, declineLabel = '暂不使用' }: Props) {
  const db = useSQLiteContext();
  const { readingTheme: theme } = useAppPreferences();
  const [status, setStatus] = useState<Status>('checking');
  const running = useRef<symbol | null>(null);

  const check = useCallback(async (accept: boolean) => {
    if (running.current) return;
    const request = Symbol();
    running.current = request;
    let error: Status = accept ? 'writeError' : 'readError';
    try {
      if (accept) {
        await saveGaodeConsent(db);
      } else {
        const accepted = await hasGaodeConsent(db);
        if (request !== running.current) return;
        if (!accepted) {
          setStatus('ask');
          return;
        }
      }
      if (request !== running.current) return;
      error = 'configError';
      await configureGaode(ExpoGaodeMapModule);
      if (request === running.current) setStatus('ready');
    } catch {
      if (request === running.current) setStatus(error);
    } finally {
      if (request === running.current) running.current = null;
    }
  }, [db]);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => { if (active) return check(false); });
    return () => { active = false; running.current = null; };
  }, [check]);

  function proceed() {
    if (running.current) return;
    const accept = status === 'ask' || status === 'writeError';
    setStatus(accept ? 'saving' : 'checking');
    void check(accept);
  }

  if (status === 'ready') return children;
  const pending = status === 'checking' || status === 'saving';
  const error = status === 'readError' || status === 'configError' || status === 'writeError' ? errors[status] : '';
  return <ScrollView style={[styles.panel, { backgroundColor: theme.background }]} nestedScrollEnabled
    keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
    {pending ? <ActivityIndicator accessibilityLabel={status === 'saving' ? '正在保存选择' : '正在检查地图隐私设置'}
      color={theme.accent} /> : <>
      <Text accessibilityRole="header" style={[styles.title, { color: theme.text }]}>使用地图前请确认</Text>
      <Text style={[styles.message, { color: theme.secondary }]}>
        地图、地点搜索和地址解析由高德地图提供。使用这些功能时，高德地图 SDK 会处理设备信息、网络信息和你主动使用的位置信息；拾时不会在后台持续定位。
      </Text>
      {!!error && <Text accessibilityRole="alert" style={[styles.message, { color: theme.danger }]}>{error}</Text>}
      <View style={styles.actions}>
        {onDecline && <SecondaryButton style={styles.button} onPress={onDecline}>
          <ButtonLabel tone="secondary">{declineLabel}</ButtonLabel>
        </SecondaryButton>}
        <PrimaryButton style={styles.button} onPress={proceed}>
          <ButtonLabel>{status === 'ask' ? '同意并使用' : '重试'}</ButtonLabel>
        </PrimaryButton>
      </View>
    </>}
  </ScrollView>;
}

const styles = StyleSheet.create({
  panel: { flex: 1, zIndex: 20, elevation: 20 },
  content: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.lg },
  title: { fontSize: 17, fontWeight: '700', textAlign: 'center' },
  message: { maxWidth: 330, marginTop: spacing.sm, fontSize: 12, lineHeight: 19, textAlign: 'center' },
  actions: { width: '100%', maxWidth: 320, flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.lg },
  button: { flexGrow: 1, flexBasis: 140, flexShrink: 1, paddingVertical: spacing.sm },
});
