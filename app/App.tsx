import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useState } from 'react';
import { AccessibilityInfo, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { KatanaUsb } from './modules/katana-usb';
import { useKatana } from './src/amp/state';
import { PedalsScreen } from './src/screens/PedalsScreen';
import { MockTransport } from './src/transport/mock';
import { UsbTransport, usbAttached } from './src/transport/usb';
import { C } from './src/ui/theme';
import { MotionPrefs } from './src/ui/motion';

type Mode = 'usb' | 'mock';

export default function App() {
  // USB quando o módulo nativo existe (app de desenvolvimento) e o amp está ligado; senão, simulado.
  const [mode, setMode] = useState<Mode>(() => (usbAttached() ? 'usb' : 'mock'));
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!KatanaUsb) return;
    const sub = KatanaUsb.addListener('onStatus', ({ attached, open }) => {
      // "open" chega quando nós mesmos abrimos: não precisa reconectar
      if (attached && open) return;
      setMode(attached ? 'usb' : 'mock');
      setAttempt((n) => n + 1);
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    // As transições seguem a opção do sistema "remover animações" (escala de animação 0 conta).
    AccessibilityInfo.isReduceMotionEnabled().then((on) =>
      console.log(`[motion] reduzir movimento no sistema: ${on ? 'LIGADO (transições desligadas)' : 'desligado'}`),
    );
  }, []);

  // muda de objeto (e o useKatana reconecta) quando o modo muda ou o usuário tenta de novo
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const makeTransport = useCallback(() => (mode === 'usb' ? new UsbTransport() : new MockTransport()), [mode, attempt]);
  const k = useKatana(makeTransport);

  const retry = () => {
    setMode(usbAttached() ? 'usb' : 'mock');
    setAttempt((n) => n + 1);
  };

  return (
    <SafeAreaProvider>
      {/* Tela inteira (inclusive ao lado da câmera); cada faixa da tela cuida das próprias margens. */}
      <View style={{ flex: 1, backgroundColor: C.bg }}>
        {k.status === 'error' ? (
          <View style={styles.errBox}>
            <Text style={styles.errTitle}>{mode === 'usb' ? 'Não consegui falar com o Katana' : 'Erro'}</Text>
            <Text style={styles.errText}>{k.error}</Text>
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <Pressable style={[styles.btn, styles.btnPrimary]} onPress={retry}>
                <Text style={styles.btnTextPrimary}>Tentar de novo</Text>
              </Pressable>
              {mode === 'usb' && (
                <Pressable style={styles.btn} onPress={() => setMode('mock')}>
                  <Text style={styles.btnText}>Usar amp simulado</Text>
                </Pressable>
              )}
            </View>
          </View>
        ) : (
          <PedalsScreen k={k} />
        )}
        <StatusBar hidden />
        <MotionPrefs />
      </View>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  errBox: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 },
  errTitle: { fontSize: 18, fontWeight: '700', color: C.text },
  errText: { fontSize: 13, color: C.muted, textAlign: 'center', maxWidth: 480 },
  btn: { height: 44, paddingHorizontal: 18, borderRadius: 10, borderWidth: 1, borderColor: C.border2, justifyContent: 'center' },
  btnPrimary: { backgroundColor: C.accentFill, borderColor: C.accentFill },
  btnText: { fontSize: 14, fontWeight: '600', color: C.text },
  btnTextPrimary: { fontSize: 14, fontWeight: '700', color: '#FFFFFF' },
});
