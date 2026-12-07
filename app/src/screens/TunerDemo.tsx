/**
 * Demonstração do afinador com leituras simuladas (src/tuner/simulate.ts), ~31 por segundo como o
 * motor nativo. Escolha de afinação e de A4 (430–450). Ainda não está em nenhuma aba: quando a
 * captura contínua existir, troca-se simulateReading pelo evento do módulo nativo (fromNative).
 */
import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { A4_DEFAULT, A4_MAX, A4_MIN, SILENT, TunerReading, TUNINGS, tuningById } from '../tuner/notes';
import { simulateReading } from '../tuner/simulate';
import { C } from '../ui/theme';
import { Tuner } from '../ui/Tuner';

const PERIOD_MS = 32;

export function TunerDemo({ insetLeft = 0, insetRight = 0 }: { insetLeft?: number; insetRight?: number }) {
  const [tuningId, setTuningId] = useState('standard');
  const [a4, setA4] = useState(A4_DEFAULT);
  const [r, setR] = useState<TunerReading>(SILENT);
  const t0 = useRef(Date.now());
  const tuning = tuningById(tuningId);

  useEffect(() => {
    t0.current = Date.now();
    const id = setInterval(() => setR(simulateReading((Date.now() - t0.current) / 1000, tuning, a4)), PERIOD_MS);
    return () => clearInterval(id);
  }, [tuning, a4]);

  return (
    <View style={[styles.root, { paddingLeft: 16 + insetLeft, paddingRight: 16 + insetRight }]}>
      <View style={styles.bar}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.tunings}>
          {TUNINGS.map((t) => (
            <Pressable key={t.id} onPress={() => setTuningId(t.id)} style={[styles.pill, t.id === tuningId && styles.pillOn]}>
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
        <Text style={styles.badge}>SIMULADO</Text>
      </View>
      <Tuner {...r} tuning={tuning} a4={a4} style={styles.tuner} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.bg, paddingVertical: 10, gap: 10 },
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
});
