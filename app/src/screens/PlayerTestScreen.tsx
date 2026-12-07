/**
 * Tela de TESTE do motor de backing track (provisória; a aba Studio de verdade vem depois).
 * Importar (arquivo ou Compartilhar), lista, tocar/pausar, posição, A–B, velocidade, tom, volume,
 * clique e a saída de áudio com o atraso estimado.
 *
 * Não está pendurada nas abas. Para testar, no App.tsx trocar `<PedalsScreen k={k} />` por
 * `<PlayerTestScreen />` (import de './src/screens/PlayerTestScreen'), ou pôr no lugar da aba Studio.
 */
import { useEffect, useMemo, useState } from 'react';
import { Alert, FlatList, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { KatanaPlayer, OutputInfo, PLAYER_RATE } from '../../modules/katana-player';
import { framesToMs } from '../player/clock';
import { Song, formatBytes, formatTime, searchSongs } from '../player/library';
import { MusicStore } from '../player/musicStore';
import { Player, usePlayerPosition } from '../player/usePlayer';
import { HSlider } from '../ui/HSlider';
import { C } from '../ui/theme';

const OUTPUT_NAME: Record<OutputInfo['type'], string> = {
  bluetooth: 'Fone Bluetooth', speaker: 'Alto-falante do celular', wired: 'Fone com fio', usb: 'USB', other: 'Outra saída',
};

/** `p` e `music` vêm da aba Studio (o player continua tocando ao trocar de sub-tela, para gravar junto). */
export function PlayerTestScreen({
  p, music, insetLeft = 0, insetRight = 0,
}: { p: Player; music: MusicStore; insetLeft?: number; insetRight?: number }) {
  const [dragMs, setDragMs] = useState<number | null>(null);
  const pos = usePlayerPosition();
  const songs = useMemo(() => searchSongs(music.lib, ''), [music.lib]);

  // música recebida pelo Compartilhar: já carrega
  useEffect(() => {
    if (music.shared.length) {
      p.load(music.shared[0]).catch(() => {});
      music.clearShared();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [music.shared]);

  const st = p.state;
  const durMs = st ? framesToMs(st.durationFrames) : 0;
  const posMs = dragMs ?? pos?.positionMs ?? 0;
  const loop = st?.loop;
  const loaded = !!st?.loaded;
  const speedPct = Math.round((st?.speed ?? 1) * 100);
  const pitch = st?.pitch ?? 0;
  const curFrame = pos?.frame ?? 0;

  const setA = () => {
    const b = loop && loop.b > curFrame ? loop.b : Math.min(st?.durationFrames ?? 0, curFrame + 8 * PLAYER_RATE);
    p.setLoop(loop?.enabled ?? false, curFrame, b);
    if (p.song) music.update(p.song.id, { loop: { a: curFrame, b } });
  };
  const setB = () => {
    const a = loop && loop.a < curFrame ? loop.a : 0;
    p.setLoop(true, a, curFrame);
    if (p.song) music.update(p.song.id, { loop: { a, b: curFrame } });
  };

  const confirmDelete = (s: Song) =>
    Alert.alert('Apagar música?', `${s.title}\n(o arquivo copiado para o app também é apagado)`, [
      { text: 'Cancelar', style: 'cancel' },
      { text: 'Apagar', style: 'destructive', onPress: () => music.remove(s.id) },
    ]);

  const out = p.output;
  const latency = out?.measuredLatencyMs ?? out?.reportedLatencyMs;

  if (!p.available) {
    return (
      <View style={styles.center}>
        <Text style={styles.title}>Player indisponível</Text>
        <Text style={styles.muted}>O módulo nativo katana-player só existe no app compilado (não no Expo Go).</Text>
      </View>
    );
  }

  return (
    <View style={[styles.root, { paddingLeft: 12 + insetLeft, paddingRight: 12 + insetRight }]}>
      {/* ---------------- lista ---------------- */}
      <View style={styles.left}>
        <View style={styles.row}>
          <Text style={styles.h}>Músicas</Text>
          <View style={{ flex: 1 }} />
          <Btn label="Importar" primary onPress={() => music.pick().catch((e) => p.setError(String(e)))} disabled={!!music.importing} />
        </View>
        {music.importing && (
          <Text style={styles.small} numberOfLines={1}>
            Importando {music.importing.done + 1}/{music.importing.total}: {music.importing.current}
          </Text>
        )}
        {music.errors.map((e, i) => (
          <Text key={i} style={styles.err} numberOfLines={2} onPress={music.clearErrors}>
            {e}
          </Text>
        ))}
        <FlatList
          data={songs}
          keyExtractor={(s) => s.id}
          ListEmptyComponent={<Text style={styles.muted}>Nenhuma música. Importe um arquivo ou compartilhe de outro app.</Text>}
          renderItem={({ item }) => {
            const sel = p.song?.id === item.id;
            return (
              <Pressable
                style={[styles.item, sel && styles.itemSel]}
                onPress={() => p.load(item).catch(() => {})}
                onLongPress={() => confirmDelete(item)}
              >
                <Text style={styles.itemTitle} numberOfLines={1}>{item.title}</Text>
                <Text style={styles.small} numberOfLines={1}>
                  {[item.artist, formatTime(item.durationMs), formatBytes(item.bytes)].filter(Boolean).join(' · ')}
                  {KatanaPlayer?.isDecoded(item.file) ? '' : ' · não decodificada'}
                </Text>
              </Pressable>
            );
          }}
        />
      </View>

      {/* ---------------- controles ---------------- */}
      <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.right}>
        <Text style={styles.title} numberOfLines={1}>{p.song ? p.song.title : 'Escolha uma música'}</Text>
        {p.decoding && (
          <View style={styles.row}>
            <Text style={styles.small}>Decodificando para 48 kHz… {Math.round(p.decoding.progress * 100)}%</Text>
            <View style={styles.progress}>
              <View style={[styles.progressFill, { width: `${p.decoding.progress * 100}%` }]} />
            </View>
            <Btn label="Cancelar" onPress={p.cancelDecode} />
          </View>
        )}
        {p.lastDecode?.decoded && !p.decoding && (
          <Text style={styles.small}>
            Decodificada em {((p.lastDecode.decodeMs ?? 0) / 1000).toFixed(1)} s ({p.lastDecode.sourceRate} Hz,{' '}
            {p.lastDecode.sourceChannels} canais{p.lastDecode.clipped ? `, ${p.lastDecode.clipped} amostras cortadas` : ''})
          </Text>
        )}
        {p.error && <Text style={styles.err} onPress={() => p.setError(null)}>{p.error}</Text>}

        {/* posição */}
        <View style={styles.row}>
          <Text style={styles.time}>{formatTime(posMs)}</Text>
          <View style={{ flex: 1 }}>
            <HSlider
              value={posMs}
              min={0}
              max={Math.max(1, durMs)}
              disabled={!loaded}
              onChange={setDragMs}
              onCommit={(ms) => {
                p.seekMs(ms);
                setDragMs(null);
              }}
              marks={loop && loop.b > loop.a ? [{ from: framesToMs(loop.a), to: framesToMs(loop.b), color: loop.enabled ? C.accentFill : C.border2 }] : []}
              accessibilityLabel="Posição"
            />
          </View>
          <Text style={styles.time}>{formatTime(durMs)}</Text>
        </View>

        {/* transporte + A–B */}
        <View style={styles.row}>
          <Btn label="⏮" onPress={() => p.seekMs(loop?.enabled ? framesToMs(loop.a) : 0)} disabled={!loaded} />
          <Btn label="−5 s" onPress={() => p.seekMs(posMs - 5000)} disabled={!loaded} />
          <Btn label={st?.playing ? 'Pausar' : 'Tocar'} primary onPress={p.toggle} disabled={!loaded} wide />
          <Btn label="+5 s" onPress={() => p.seekMs(posMs + 5000)} disabled={!loaded} />
          <View style={styles.sep} />
          <Btn label="A" onPress={setA} disabled={!loaded} />
          <Btn label="B" onPress={setB} disabled={!loaded} />
          <Btn
            label={loop?.enabled ? 'Loop ligado' : 'Loop'}
            primary={loop?.enabled}
            onPress={() => loop && p.setLoop(!loop.enabled, loop.a, loop.b)}
            disabled={!loaded || !loop || loop.b - loop.a < PLAYER_RATE / 10}
          />
          {loop && loop.b > loop.a && (
            <Text style={styles.small}>
              {formatTime(framesToMs(loop.a))}–{formatTime(framesToMs(loop.b))}
            </Text>
          )}
        </View>

        {/* velocidade e volume */}
        <View style={styles.row}>
          <Text style={styles.label}>Velocidade</Text>
          <Btn label="−" onPress={() => p.setSpeed(Math.max(50, speedPct - 5))} />
          <View style={{ flex: 1 }}>
            <HSlider value={speedPct} min={50} max={150} step={1} center={100} onCommit={p.setSpeed} accessibilityLabel="Velocidade" />
          </View>
          <Btn label="+" onPress={() => p.setSpeed(Math.min(150, speedPct + 5))} />
          <Text style={styles.value} onPress={() => p.setSpeed(100)}>{speedPct}%</Text>
        </View>
        <View style={styles.row}>
          <Text style={styles.label}>Tom</Text>
          <Btn label="−" onPress={() => p.setPitch(Math.max(-6, pitch - 1))} />
          <Text style={[styles.value, pitch !== 0 && { color: C.accent }]} onPress={() => p.setPitch(0)}>
            {pitch > 0 ? '+' : ''}{pitch} st
          </Text>
          <Btn label="+" onPress={() => p.setPitch(Math.min(6, pitch + 1))} />
          <View style={styles.sep} />
          <Text style={styles.label}>Volume</Text>
          <View style={{ flex: 1 }}>
            <HSlider value={st?.volume ?? 1} min={0} max={1} onChange={p.setVolume} accessibilityLabel="Volume" />
          </View>
        </View>

        {/* clique */}
        <View style={styles.row}>
          <Btn label={p.click.enabled ? 'Clique ligado' : 'Clique'} primary={p.click.enabled} onPress={() => p.setClick({ enabled: !p.click.enabled })} />
          <Btn label="−" onPress={() => p.setClick({ bpm: Math.max(20, p.click.bpm - 1) })} />
          <Text style={styles.value}>{p.click.bpm} BPM</Text>
          <Btn label="+" onPress={() => p.setClick({ bpm: Math.min(300, p.click.bpm + 1) })} />
          <Btn
            label="Marcar 1 aqui"
            onPress={() => {
              p.setClick({ beatFrame: curFrame });
              if (p.song) music.update(p.song.id, { beatFrame: curFrame, bpm: p.click.bpm });
            }}
            disabled={!loaded}
          />
          <Text style={styles.small}>{p.click.beatsPerBar}/4 · segue a velocidade da música</Text>
        </View>

        {/* saída */}
        <View style={styles.box}>
          <Text style={styles.label}>
            Saída: {out ? OUTPUT_NAME[out.type] : '?'}
            {out?.name ? ` (${out.name})` : ''}
            {out?.guessed ? ' — palpite, ainda não tocou' : ''}
          </Text>
          <Text style={styles.small}>
            Atraso estimado: {latency != null ? `${Math.round(latency)} ms` : '—'}
            {out?.measuredLatencyMs != null ? ` (medido pelos timestamps; informado ${out.reportedLatencyMs != null ? Math.round(out.reportedLatencyMs) + ' ms' : '—'})` : ' (informado pelo Android)'}
            {' · '}buffer {out ? Math.round(out.bufferMs) : '—'} ms
          </Text>
          {out?.bluetooth && out.measuredLatencyMs != null && out.measuredLatencyMs < 80 && (
            <Text style={styles.warn}>Bluetooth com atraso medido baixo: o aparelho talvez não informe o atraso do fone — a calibração vai corrigir.</Text>
          )}
          <Text style={styles.small}>
            Relógio: quadro {Math.round(curFrame)} em {pos ? (pos.ns / 1e9).toFixed(3) : '—'} s (CLOCK_MONOTONIC)
            {pos ? (pos.precise ? ' · timestamp' : ' · estimado') : ''}
          </Text>
        </View>
      </ScrollView>
    </View>
  );
}

function Btn({ label, onPress, primary, disabled, wide }: { label: string; onPress: () => void; primary?: boolean; disabled?: boolean; wide?: boolean }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      style={[styles.btn, primary && styles.btnPrimary, wide && { minWidth: 92 }, disabled && { opacity: 0.4 }]}
    >
      <Text style={[styles.btnText, primary && { color: '#fff' }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, flexDirection: 'row', gap: 12, paddingVertical: 10, backgroundColor: C.bg },
  left: { width: 270, gap: 6 },
  right: { gap: 10, paddingBottom: 16 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: C.bg },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  h: { fontSize: 15, fontWeight: '700', color: C.text },
  title: { fontSize: 16, fontWeight: '700', color: C.text },
  label: { fontSize: 12, fontWeight: '600', color: C.muted },
  value: { fontSize: 13, fontWeight: '700', color: C.text, minWidth: 54, textAlign: 'center' },
  time: { fontSize: 12, color: C.muted, width: 44, textAlign: 'center', fontVariant: ['tabular-nums'] },
  small: { fontSize: 11, color: C.faint },
  muted: { fontSize: 12, color: C.muted, padding: 8 },
  err: { fontSize: 12, color: '#F85149' },
  warn: { fontSize: 11, color: C.warn },
  sep: { width: 1, height: 24, backgroundColor: C.line2, marginHorizontal: 4 },
  item: { paddingVertical: 8, paddingHorizontal: 10, borderRadius: 8, backgroundColor: C.card, marginBottom: 6 },
  itemSel: { backgroundColor: C.control, borderWidth: 1, borderColor: C.accentFill },
  itemTitle: { fontSize: 13, fontWeight: '600', color: C.text },
  box: { gap: 3, padding: 10, borderRadius: 10, backgroundColor: C.panel },
  progress: { flex: 1, minWidth: 80, height: 4, borderRadius: 2, backgroundColor: C.track },
  progressFill: { height: 4, borderRadius: 2, backgroundColor: C.accent },
  btn: { height: 34, minWidth: 34, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1, borderColor: C.border2, alignItems: 'center', justifyContent: 'center' },
  btnPrimary: { backgroundColor: C.accentFill, borderColor: C.accentFill },
  btnText: { fontSize: 13, fontWeight: '600', color: C.text },
});
