/** Aviso de que a captura foi pausada porque o amp caiu ao ligar o áudio (ver `useRecorder`). */
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { CAPTURE_BLOCKED_MSG, type Recorder } from '../audio/useRecorder';
import { C } from './theme';

export function CaptureWarning({ r }: { r: Recorder }) {
  if (r.error !== CAPTURE_BLOCKED_MSG) return null;
  return (
    <View style={styles.box} accessibilityRole="alert">
      <Text style={styles.text}>{CAPTURE_BLOCKED_MSG}</Text>
      <Pressable onPress={r.retryCapture} style={styles.btn} accessibilityRole="button">
        <Text style={styles.btnText}>Tentar de novo</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  box: { flexDirection: 'row', alignItems: 'center', gap: 10, padding: 10, borderRadius: 10, borderWidth: 1, borderColor: C.warn, backgroundColor: 'rgba(232,181,0,0.08)' },
  text: { flex: 1, color: C.warn, fontSize: 12 },
  btn: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8, backgroundColor: C.accentFill },
  btnText: { color: '#fff', fontSize: 13, fontWeight: '600' },
});
