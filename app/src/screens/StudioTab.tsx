/**
 * Aba Studio (provisória, até a do protótipo): Gravar | Afinador | Música.
 * A captura do áudio USB fica ligada enquanto a aba está aberta (useRecorder aqui em cima), então o
 * afinador e o medidor usam a mesma captura e trocar de sub-tela não reinicia o USB. O player da música
 * também fica aqui: a música continua tocando ao ir para Gravar (tocar junto, usePlayAlong).
 */
import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useRecorder } from '../audio/useRecorder';
import { useMusicLibrary } from '../player/musicStore';
import { usePlayAlong } from '../player/usePlayAlong';
import { usePlayer } from '../player/usePlayer';
import { C } from '../ui/theme';
import { PlayerTestScreen } from './PlayerTestScreen';
import { StudioTestTab } from './StudioTestTab';
import { TunerTab } from './TunerTab';

type Mode = 'gravar' | 'afinador' | 'musica';
const MODES: { id: Mode; label: string }[] = [
  { id: 'gravar', label: 'Gravar' },
  { id: 'afinador', label: 'Afinador' },
  { id: 'musica', label: 'Música' },
];

export function StudioTab({ insetLeft, insetRight }: { insetLeft: number; insetRight: number }) {
  const r = useRecorder();
  const p = usePlayer();
  const music = useMusicLibrary();
  const pa = usePlayAlong(r, p);
  const [mode, setMode] = useState<Mode>('gravar');

  return (
    <View style={styles.root}>
      <View style={[styles.switch, { marginLeft: 16 + insetLeft }]} accessibilityRole="tablist">
        {MODES.map((m) => (
          <Pressable
            key={m.id}
            onPress={() => setMode(m.id)}
            style={[styles.seg, mode === m.id && styles.segOn]}
            accessibilityRole="tab"
            accessibilityState={{ selected: mode === m.id }}
          >
            <Text style={[styles.segText, mode === m.id && styles.segTextOn]}>{m.label}</Text>
          </Pressable>
        ))}
        {r.recording && mode !== 'gravar' && <Text style={styles.rec}>● gravando</Text>}
      </View>
      <View style={styles.body}>
        {mode === 'gravar' ? (
          <StudioTestTab r={r} p={p} pa={pa} insetLeft={insetLeft} insetRight={insetRight} />
        ) : mode === 'afinador' ? (
          <TunerTab capturing={r.capturing} insetLeft={insetLeft} insetRight={insetRight} />
        ) : (
          <PlayerTestScreen p={p} music={music} insetLeft={insetLeft} insetRight={insetRight} />
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  switch: { flexDirection: 'row', alignItems: 'center', gap: 2, marginTop: 8, alignSelf: 'flex-start' },
  seg: { height: 30, paddingHorizontal: 14, borderRadius: 8, justifyContent: 'center', backgroundColor: C.control },
  segOn: { backgroundColor: C.accentFill },
  segText: { color: C.muted, fontSize: 13, fontWeight: '600' },
  segTextOn: { color: '#FFFFFF' },
  rec: { color: '#FF7B72', fontSize: 12, fontWeight: '700', marginLeft: 10 },
  body: { flex: 1 },
});
