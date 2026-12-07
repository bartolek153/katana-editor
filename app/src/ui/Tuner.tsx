/**
 * Afinador: nota grande, escala de −50 a +50 cents com zona verde de ±3 e agulha, corda mais
 * próxima na afinação escolhida. Só desenha: recebe a leitura pronta (motor em app/native/tuner,
 * ~31 leituras/s). A agulha desliza ~0,1 s entre leituras; o Reanimated tira a animação quando o
 * sistema está com "remover animações" (ReduceMotion.System, padrão).
 */
import { useEffect, useState } from 'react';
import { LayoutChangeEvent, StyleProp, StyleSheet, Text, View, ViewStyle } from 'react-native';
import Reanimated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import {
  A4_DEFAULT,
  CHROMATIC,
  IN_TUNE_CENTS,
  nearestString,
  noteName,
  splitNote,
  stringNumber,
  TunerReading,
  tuneState,
  Tuning,
} from '../tuner/notes';
import { EASE } from './motion';
import { C } from './theme';

const RANGE = 50; // cents em cada lado da escala
const TICKS = Array.from({ length: 21 }, (_, i) => -RANGE + i * 5);
const LABELS = [-50, -25, 0, 25, 50];

export type TunerProps = TunerReading & {
  /** afinação escolhida (padrão: cromático) — destaca a corda mais próxima e mede em relação a ela */
  tuning?: Tuning;
  a4?: number;
  style?: StyleProp<ViewStyle>;
  /** pouca altura (celular deitado): nota menor, sem a linha de afinação/A4, espaçamentos menores */
  compact?: boolean;
};

const fmt = (v: number, digits = 1) => v.toFixed(digits).replace('.', ',').replace('-', '−');

export function Tuner({ hz, note, cents, confidence, active, tuning = CHROMATIC, a4 = A4_DEFAULT, style, compact }: TunerProps) {
  const k = compact ? cs : null;
  const str = active ? nearestString(hz, tuning, a4) : null;
  // no modo afinação a agulha mede em relação à corda-alvo (pode passar de ±50: fica na ponta)
  const shownCents = str ? str.cents : cents;
  const reading = { hz, note, cents, confidence, active };
  const state = tuneState(reading, shownCents);
  const ok = state === 'ok';
  const hasNote = note !== '';

  const [trackW, setTrackW] = useState(0);
  const half = useSharedValue(0);
  const onTrack = (e: LayoutChangeEvent) => {
    const w = e.nativeEvent.layout.width;
    setTrackW(w);
    half.value = w / 2;
  };

  const target = active ? Math.max(-1, Math.min(1, shownCents / RANGE)) : 0;
  const pos = useSharedValue(0);
  useEffect(() => {
    pos.value = withTiming(target, { duration: 100, easing: EASE });
  }, [target, pos]);
  const needleStyle = useAnimatedStyle(() => ({ transform: [{ translateX: pos.value * half.value }] }));

  const needleColor = !active ? C.ledOff : ok ? C.ok : C.accent;
  const noteColor = !active ? C.faint : ok ? C.ok : C.text;
  const { letter, sharp, octave } = splitNote(hasNote ? note : '–');
  const zoneW = trackW * (IN_TUNE_CENTS / RANGE); // meia largura da zona verde

  let hint = 'Toque uma corda';
  if (state === 'ok') hint = 'Afinado';
  else if (state === 'flat') hint = shownCents < -RANGE ? 'Muito grave · apertar' : 'Grave · apertar';
  else if (state === 'sharp') hint = shownCents > RANGE ? 'Muito agudo · afrouxar' : 'Agudo · afrouxar';

  const a11y = active
    ? `${note}, ${fmt(shownCents)} cents${str ? `, corda ${stringNumber(str.index, tuning)}` : ''}. ${hint}`
    : 'Afinador sem sinal';

  return (
    <View style={[styles.root, k?.root, style]} accessible accessibilityLabel={a11y}>
      {!compact && (
        <View style={styles.top}>
          <Text style={styles.small}>{tuning.name}</Text>
          <Text style={styles.small}>A4 = {a4} Hz</Text>
        </View>
      )}

      <View style={styles.noteRow}>
        <View style={styles.noteBox}>
          <Text style={[styles.note, k?.note, { color: noteColor }]}>{letter}</Text>
          <View style={[styles.noteSide, k?.noteSide]}>
            <Text style={[styles.sharp, k?.sharp, { color: noteColor, opacity: sharp ? 1 : 0 }]}>♯</Text>
            <Text style={[styles.octave, k?.octave, { color: noteColor }]}>{octave}</Text>
          </View>
        </View>
        <View style={styles.readout}>
          <Text style={[styles.cents, { color: active ? (ok ? C.ok : C.text) : C.faint }]}>
            {hasNote ? `${shownCents > 0 ? '+' : ''}${fmt(shownCents)}` : '—'}
            <Text style={styles.unit}> cents</Text>
          </Text>
          <Text style={styles.hz}>{hz > 0 ? `${fmt(hz, 2)} Hz` : ' '}</Text>
          {str && (
            <Text style={styles.target}>
              alvo {stringNumber(str.index, tuning)}ª corda · {noteName(str.midi)}
            </Text>
          )}
        </View>
      </View>

      <View style={styles.meter}>
        <View style={styles.track} onLayout={onTrack}>
          {trackW > 0 && (
            <View
              style={[
                styles.zone,
                { left: trackW / 2 - zoneW, width: zoneW * 2, backgroundColor: ok ? C.ok + '66' : C.ok + '2E' },
              ]}
            />
          )}
          {trackW > 0 &&
            TICKS.map((c) => {
              const major = c % 10 === 0;
              return (
                <View
                  key={c}
                  style={[
                    styles.tick,
                    {
                      left: ((c + RANGE) / (2 * RANGE)) * trackW - 1,
                      height: c === 0 ? 30 : major ? 18 : 10,
                      backgroundColor: c === 0 ? C.muted : major ? C.border2 : C.border,
                    },
                  ]}
                />
              );
            })}
          <Reanimated.View
            style={[styles.needle, { left: trackW / 2 - 2, backgroundColor: needleColor, opacity: active ? 0.45 + 0.55 * confidence : 0.6 }, needleStyle]}
          />
          {/* pontas acendem quando passa de ±50 */}
          <View style={[styles.end, styles.endL, { borderRightColor: state === 'flat' && shownCents < -RANGE ? C.accent : C.ledOff }]} />
          <View style={[styles.end, styles.endR, { borderLeftColor: state === 'sharp' && shownCents > RANGE ? C.accent : C.ledOff }]} />
        </View>
        <View style={styles.labels}>
          {trackW > 0 &&
            LABELS.map((c) => (
              <Text key={c} style={[styles.label, { left: ((c + RANGE) / (2 * RANGE)) * trackW - 20 }]}>
                {c > 0 ? `+${c}` : c === 0 ? '0' : `−${-c}`}
              </Text>
            ))}
        </View>
      </View>

      <Text style={[styles.hint, { color: ok ? C.ok : active ? C.muted : C.faint }]}>{hint}</Text>

      {tuning.strings.length > 0 && (
        <View style={styles.strings}>
          {tuning.strings.map((m, i) => {
            const sel = str?.index === i;
            const inTune = sel && ok;
            return (
              <View
                key={i}
                style={[
                  styles.chip,
                  k?.chip,
                  sel && { borderColor: inTune ? C.ok : C.accent, backgroundColor: inTune ? C.ok + '22' : C.accentFill + '22' },
                  inTune && { boxShadow: `0 0 12px 2px ${C.ok}80` },
                ]}
              >
                <Text style={[styles.chipNote, sel && { color: inTune ? C.ok : C.accent }]}>{noteName(m)}</Text>
                <Text style={styles.chipNum}>{stringNumber(i, tuning)}ª</Text>
              </View>
            );
          })}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { backgroundColor: C.panel, borderRadius: 14, paddingHorizontal: 22, paddingVertical: 14, gap: 8 },
  top: { flexDirection: 'row', justifyContent: 'space-between' },
  small: { color: C.faint, fontSize: 11, fontWeight: '600', letterSpacing: 0.4 },
  noteRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 28 },
  noteBox: { flexDirection: 'row', alignItems: 'flex-start', minWidth: 120, justifyContent: 'center' },
  note: { fontSize: 88, lineHeight: 96, fontWeight: '700', fontVariant: ['tabular-nums'] },
  noteSide: { justifyContent: 'space-between', height: 84, marginTop: 8, marginLeft: 2 },
  sharp: { fontSize: 32, lineHeight: 36, fontWeight: '600' },
  octave: { fontSize: 24, lineHeight: 28, fontWeight: '600' },
  readout: { minWidth: 170, gap: 2 },
  cents: { fontSize: 30, fontWeight: '700', fontVariant: ['tabular-nums'] },
  unit: { fontSize: 14, fontWeight: '600', color: C.muted },
  hz: { fontSize: 14, color: C.muted, fontVariant: ['tabular-nums'] },
  target: { fontSize: 12, color: C.faint, marginTop: 2 },
  meter: { paddingHorizontal: 20 },
  track: { height: 34, justifyContent: 'center' },
  zone: { position: 'absolute', top: 0, bottom: 0, borderRadius: 4 },
  tick: { position: 'absolute', width: 2, borderRadius: 1 },
  needle: { position: 'absolute', top: -6, bottom: -6, width: 4, borderRadius: 2 },
  end: { position: 'absolute', width: 0, height: 0, borderTopWidth: 8, borderBottomWidth: 8, borderTopColor: 'transparent', borderBottomColor: 'transparent' },
  endL: { left: -14, borderRightWidth: 10 },
  endR: { right: -14, borderLeftWidth: 10 },
  labels: { height: 16, marginTop: 4 },
  label: { position: 'absolute', width: 40, textAlign: 'center', fontSize: 10, color: C.faint, fontVariant: ['tabular-nums'] },
  hint: { textAlign: 'center', fontSize: 13, fontWeight: '600', letterSpacing: 0.3 },
  strings: { flexDirection: 'row', justifyContent: 'center', gap: 8, marginTop: 2 },
  chip: { width: 50, paddingVertical: 4, borderRadius: 8, borderWidth: 1.5, borderColor: C.border, backgroundColor: C.card, alignItems: 'center' },
  chipNote: { color: C.text, fontSize: 14, fontWeight: '700' },
  chipNum: { color: C.faint, fontSize: 9, fontWeight: '600' },
});

/** Variante compacta (sobrescreve styles): cabe em ~200 dp de altura. */
const cs = StyleSheet.create({
  root: { paddingVertical: 8, gap: 4 },
  note: { fontSize: 60, lineHeight: 66 },
  noteSide: { height: 56, marginTop: 5 },
  sharp: { fontSize: 22, lineHeight: 26 },
  octave: { fontSize: 17, lineHeight: 20 },
  chip: { paddingVertical: 2 },
});
