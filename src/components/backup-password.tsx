import { useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { Modal } from '@/components/ui/modal';
import { useAppPreferences } from '@/preferences/app-preferences';
import { colors, fonts, radii, spacing } from '@/theme/tokens';
import { backupIssue } from '@/utils/backup-options';

export function BackupPassword({ setup, onSubmit, onClose }: {
  setup: boolean;
  onSubmit: (password: string) => Promise<void>;
  onClose: () => void;
}) {
  const { readingTheme: theme } = useAppPreferences();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  async function submit() {
    if (running.current) return;
    if (!password || (setup && password.trim().length < 12)) {
      setError(setup ? '请设置至少 12 个字符的密码' : '请输入备份密码');
      return;
    }
    if (setup && password !== confirm) { setError('两次输入的密码不一致'); return; }
    running.current = true;
    setBusy(true);
    setError('');
    try { await onSubmit(password); }
    catch (reason) {
      setError(backupIssue(reason) ?? (setup ? '保存失败，请检查系统安全存储后重试。' : '检查失败，请确认密码、文件和可用空间。'));
    } finally { setBusy(false); running.current = false; }
  }
  const inputProps = {
    secureTextEntry: true, autoCorrect: false, autoCapitalize: 'none' as const, editable: !busy,
    placeholderTextColor: theme.secondary, style: [styles.input, { color: theme.text, backgroundColor: theme.surface }],
  };
  return <Modal visible transparent animationType="fade" onRequestClose={() => { if (!busy) onClose(); }}>
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.overlay}>
      <View style={[styles.card, { backgroundColor: theme.background }]}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
          <Text style={[styles.title, { color: theme.text }]}>{setup ? '设置 ZIP 密码' : '打开加密备份'}</Text>
          <Text style={[styles.description, { color: theme.secondary }]}>{setup
            ? '新建的分享、目录、云备份和完整恢复快照均使用此密码。文件名仍可见。密码保存在本机系统安全存储中。请另存一份，忘记后无法找回。旧文件仍用原密码。'
            : '请输入创建这份 ZIP 时的密码。本次输入仅用于读取这份文件。'}</Text>
          <TextInput {...inputProps} autoFocus maxLength={setup ? 128 : undefined} accessibilityLabel="ZIP 密码"
            placeholder={setup ? '至少 12 个字符' : '备份密码'} value={password} onChangeText={setPassword}
            onSubmitEditing={setup ? undefined : () => void submit()} />
          {setup && <TextInput {...inputProps} maxLength={128} accessibilityLabel="确认 ZIP 密码" placeholder="再次输入密码"
            value={confirm} onChangeText={setConfirm} onSubmitEditing={() => void submit()} />}
          {error ? <Text accessibilityLiveRegion="polite" style={[styles.description, { color: theme.danger }]}>{error}</Text> : null}
          <View style={styles.actions}>
            <Pressable accessibilityRole="button" disabled={busy} style={[styles.button, { backgroundColor: theme.surface }]} onPress={onClose}>
              <Text style={{ color: theme.text }}>取消</Text>
            </Pressable>
            <Pressable accessibilityRole="button" disabled={busy} style={[styles.button, { backgroundColor: colors.primary }]} onPress={() => void submit()}>
              {busy ? <ActivityIndicator color="#FFFFFF" /> : <Text style={{ color: '#FFFFFF' }}>{setup ? '保存密码' : '打开'}</Text>}
            </Pressable>
          </View>
        </ScrollView>
      </View>
    </KeyboardAvoidingView>
  </Modal>;
}

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: colors.overlay, alignItems: 'center', justifyContent: 'center', padding: spacing.xl },
  card: { width: '100%', maxWidth: 352, maxHeight: '95%', borderRadius: radii.lg },
  content: { padding: spacing.xl, gap: spacing.md },
  title: { textAlign: 'center', fontSize: 17, fontFamily: fonts.serif, fontWeight: '600' },
  description: { fontSize: 12, lineHeight: 19 },
  input: { borderRadius: radii.md, paddingHorizontal: spacing.md, height: 44, fontSize: 14 },
  actions: { flexDirection: 'row', gap: spacing.md },
  button: { flex: 1, minHeight: 44, justifyContent: 'center', alignItems: 'center', borderRadius: radii.md },
});
