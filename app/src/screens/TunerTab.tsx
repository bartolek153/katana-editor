/**
 * Afinador (dentro da aba Studio): lê a guitarra seca (canal 3 da captura USB) pelo motor em C
 * (app/native/tuner), que roda na thread de escrita da captura; aqui só chegam as leituras (onTuner).
 * Sem o amp (Expo Go / amp simulado / captura desligada) mostra leituras simuladas, marcadas como tal.
 */
import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { KatanaUsb } from '../../modules/katana-usb';
import { A4_DEFAULT, A4_MAX, A4_MIN, SILENT, TunerReading, TUNINGS, fromNative, tuningById, tuningFmin } from '../tuner/notes';
import { simulateReading } from '../tuner/simulate';
import { C } from '../ui/theme';
import { Tuner } from '../ui/Tuner';

const SIM_PERIOD_MS = 32;
/** abaixo desta altura (dp) o afinador normal (~290 dp com as cordas) não cabe: usa o compacto */
const COMPACT_BELOW = 300;

export function TunerTab({ capturing, insetLeft = 0, insetRight = 0 }: { capturing: boolean; insetLeft?: number; insetRight?: number }) {
  const [tuningId, setTuningId] = useState('standard');
  const [a4, setA4] = useState(A4_DEFAULT);
  const [r, setR] = useState<TunerReading>(SILENT);
  const t0 = useRef(Date.now());
  const tuning = tuningById(tuningId);
  const live = !!KatanaUsb && capturing;
  const [boxH, setBoxH] = useState(0); // altura disponível para o afinador (decide a versão compacta)

  // motor nativo: configura com a afinação/A4 escolhidos e escuta as leituras; desliga ao sair
  useEffect(() => {
    const usb = KatanaUsb;
    if (!live || !usb) return;
    usb.setTuner(true, a4, tuning.strings, tuningFmin(tuning, a4));
    const sub = usb.addListener('onTuner', (e) => setR(fromNative(e)));
    return () => {
      sub.remove();
      usb.setTuner(false, a4, [], 0);
      setR(SILENT);
    };
  }, [live, tuning, a4]);

  // sem amp: demonstração simulada
  useEffect(() => {
    if (live) return;
    t0.current = Date.now();
    const id = setInterval(() => setR(simulateReading((Date.now() - t0.current) / 1000, tuning, a4)), SIM_PERIOD_MS);
    return () => clearInterval(id);
  }, [live, tuning, a4]);

  return (
    <View style={[styles.root, { paddingLeft: 16 + insetLeft, paddingRight: 16 + insetRight }]}>
      <View style={styles.bar}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tunings}>
          {TUNINGS.map((t) => (
            <Pressable
              key={t.id}
              onPress={() => setTuningId(t.id)}
              style={[styles.pill, t.id === tuningId && styles.pillOn]}
              accessibilityRole="button"
              accessibilityState={{ selected: t.id === tuningId }}
            >
              <Text style={[styles.pillText, t.id === tuningId && styles.pillTextOn]}>{t.name}</Text>
            </Pressable>
          ))}
        </ScrollView>
        <View style={styles.a4}>
          <Pressable style={styles.step} onPress={() => setA4((v) => Math.max(A4_MIN, v - 1))} accessibilityLabel="Diminuir A4">
            <Text style={styles.stepText}>−</Text>
          </Pressable>
          <Text style={styles.a4Text}>A4 {a4}</Text>
          <Pressable style={styles.step} onPress={() => setA4((v) => Math.min(A4_MAX, v + 1))} accessibilityLabel="Aumentar A4">
            <Text style={styles.stepText}>+</Text>
          </Pressable>
        </View>
        {!live && <Text style={styles.badge}>SIMULADO</Text>}
      </View>
      <View style={styles.tuner} onLayout={(e) => setBoxH(e.nativeEvent.layout.height)}>
        <Tuner {...r} tuning={tuning} a4={a4} compact={boxH > 0 && boxH < COMPACT_BELOW} style={styles.fill} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, paddingVertical: 8, gap: 8 },
  bar: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  tunings: { gap: 6, paddingRight: 8 },
  pill: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 14, backgroundColor: C.control },
  pillOn: { backgroundColor: C.accentFill },
  pillText: { color: C.muted, fontSize: 12, fontWeight: '600' },
  pillTextOn: { color: '#fff' },
  a4: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  step: { width: 28, height: 28, borderRadius: 14, backgroundColor: C.control, alignItems: 'center', justifyContent: 'center' },
  stepText: { color: C.text, fontSize: 16, fontWeight: '700' },
  a4Text: { color: C.text, fontSize: 12, fontWeight: '600', minWidth: 52, textAlign: 'center', fontVariant: ['tabular-nums'] },
  badge: { color: C.warn, fontSize: 10, fontWeight: '700', letterSpacing: 0.6 },
  tuner: { flex: 1 },
  fill: { flex: 1 },
});
