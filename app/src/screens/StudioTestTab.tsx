/**
 * Aba Studio provisória: gravação do áudio USB do amp para testar no celular (PLANO_GRAVACAO.md,
 * construção item 1). Gravar/Parar, medidor dos 4 canais, tempo, contadores da captura, CPU/bateria e a
 * lista dos WAV gravados (puxar com adb). A aba Studio do protótipo vem depois.
 */
import { useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { AudioInfo, AudioLevel, KatanaUsb, RecordingLayout, RecordingResult } from '../../modules/katana-usb';
import { Hold, bytesPerSecond, captureWarnings, formatBytes, formatClock, formatDb, meterFraction, reasonText } from '../audio/meter';
import { Recorder } from '../audio/useRecorder';
import { C } from '../ui/theme';

const hex = (n: number) => '0x' + n.toString(16).toUpperCase().padStart(2, '0');
const TYPES = ['ctrl', 'iso', 'bulk', 'int'];
const LAYOUTS: { id: RecordingLayout; label: string; hint: string }[] = [
  { id: 'stereo', label: 'Estéreo', hint: 'canais 1/2 (som do amp)' },
  { id: 'stereo+dry', label: 'Estéreo + seco', hint: '+ arquivo _seco.wav (guitarra sem efeito)' },
  { id: 'quad', label: '4 canais', hint: 'tudo cru num arquivo (diagnóstico)' },
];
const CH_LABELS = ['1 E', '2 D', '3 seco', '4 seco'];
const RED = '#F85149';

/** `r` vem da aba Studio (StudioTab), que mantém a captura ligada enquanto a aba está aberta. */
export function StudioTestTab({ r, insetLeft, insetRight }: { r: Recorder; insetLeft: number; insetRight: number }) {
  const [layout, setLayout] = useState<RecordingLayout>('stereo+dry');
  const [info, setInfo] = useState<AudioInfo | null>(null);
  const [diagErr, setDiagErr] = useState('');

  const diag = async () => {
    setDiagErr('');
    try {
      if (!KatanaUsb) throw new Error('módulo USB indisponível');
      setInfo(await KatanaUsb.audioInfo());
    } catch (e) {
      setDiagErr(String(e));
    }
  };

  if (!r.available) {
    return (
      <View style={[styles.root, { paddingLeft: 16 + insetLeft, paddingRight: 16 + insetRight }]}>
        <Text style={styles.line}>Gravação só no app instalado (o Expo Go não tem o módulo USB).</Text>
      </View>
    );
  }

  const rec = !!r.recording;
  const l = r.level;
  return (
    <ScrollView contentContainerStyle={[styles.root, { paddingLeft: 16 + insetLeft, paddingRight: 16 + insetRight }]}>
      <View style={styles.cols}>
        <View style={{ flex: 1.15, gap: 10 }}>
          <View style={styles.row}>
            <Pressable
              onPress={rec ? r.stop : () => r.record(layout)}
              disabled={r.busy || (!rec && !r.capturing)}
              accessibilityRole="button"
              accessibilityLabel={rec ? 'Parar gravação' : 'Gravar'}
              style={[styles.recBtn, rec && styles.recBtnOn, (r.busy || (!rec && !r.capturing)) && { opacity: 0.4 }]}
            >
              <View style={rec ? styles.stopIcon : styles.recIcon} />
              <Text style={styles.recText}>{rec ? 'Parar' : 'Gravar'}</Text>
            </Pressable>
            <View style={{ gap: 2 }}>
              <Text style={[styles.clock, rec && { color: RED }]}>{formatClock(l?.recSeconds ?? 0)}</Text>
              <Text style={styles.small}>{captureLine(r, l)}</Text>
            </View>
          </View>
          <View style={styles.row}>
            {LAYOUTS.map((o) => (
              <Pressable
                key={o.id}
                onPress={() => setLayout(o.id)}
                disabled={rec}
                style={[styles.chip, layout === o.id && styles.chipOn, rec && { opacity: 0.5 }]}
              >
                <Text style={styles.chipText}>{o.label}</Text>
              </Pressable>
            ))}
          </View>
          <Text style={styles.small}>
            {LAYOUTS.find((o) => o.id === layout)!.hint} · WAV float 32 bits 48 kHz ·{' '}
            {formatBytes(bytesPerSecond(layout) * 60)}/min
          </Text>
          <Meters level={l} hold={r.hold} />
          {l && <Stats l={l} />}
          {!!r.error && <Text style={styles.err}>{r.error}</Text>}
          {r.last && <LastResult res={r.last} />}
        </View>
        <View style={[styles.card, { flex: 1 }]}>
          <View style={[styles.row, { justifyContent: 'space-between' }]}>
            <Text style={styles.h}>Gravações ({r.files.length})</Text>
            <View style={styles.row}>
              <Btn label="Atualizar" onPress={r.refresh} />
              <Btn label="Diagnóstico" onPress={diag} disabled={rec} />
            </View>
          </View>
          {r.files.length === 0 && <Text style={styles.line}>Nenhuma gravação ainda.</Text>}
          {r.files.map((f) => (
            <View key={f.path} style={styles.file}>
              <View style={{ flex: 1 }}>
                <Text style={styles.fileName}>
                  {f.name}
                  {f.recording ? '  ● gravando' : ''}
                </Text>
                <Text style={styles.small}>
                  {formatClock(f.seconds)} · {f.channels === 4 ? '4 canais' : f.dryPath ? 'estéreo + seco' : `${f.channels} canais`} ·{' '}
                  {formatBytes(f.bytes)}
                  {f.repaired ? ' · cabeçalho reparado' : ''}
                  {!f.ok ? ` · ilegível: ${f.error ?? ''}` : ''}
                </Text>
              </View>
              {!f.recording && (
                <Btn
                  label="Apagar"
                  onPress={() =>
                    Alert.alert('Apagar gravação?', f.name + (f.dryPath ? ' (e o arquivo do seco)' : ''), [
                      { text: 'Cancelar', style: 'cancel' },
                      { text: 'Apagar', style: 'destructive', onPress: () => r.remove(f.path) },
                    ])
                  }
                />
              )}
            </View>
          ))}
          {!!r.dir && <Text style={styles.mono}>{r.dir}</Text>}
          {!!diagErr && <Text style={styles.err}>{diagErr}</Text>}
          {info && <Diag info={info} />}
        </View>
      </View>
    </ScrollView>
  );
}

function captureLine(r: Recorder, l: AudioLevel | null): string {
  if (!r.capturing) return 'Captura desligada (amp conectado?)';
  if (!l) return 'Captura ligando…';
  const rate = l.rate !== undefined ? `${Math.round(l.rate)} Hz` : '…';
  return `Captura ligada · ${rate} · fila ${l.bufferMs.toFixed(0)} ms`;
}

function Meters({ level, hold }: { level: AudioLevel | null; hold: Hold[] | null }) {
  return (
    <View style={[styles.card, { gap: 6 }]}>
      {CH_LABELS.map((label, i) => {
        const peak = level?.peak[i] ?? -150;
        const rms = level?.rms[i] ?? -150;
        const h = hold?.[i]?.db ?? -150;
        const clip = (level?.clips[i] ?? 0) > 0;
        return (
          <View key={label} style={styles.meterRow}>
            <Text style={styles.meterLabel}>{label}</Text>
            <View style={styles.track}>
              <View style={[styles.fillPeak, { width: `${meterFraction(peak) * 100}%` }]} />
              <View style={[styles.fillRms, { width: `${meterFraction(rms) * 100}%` }]} />
              {h > -60 && <View style={[styles.holdTick, { left: `${meterFraction(h) * 100}%`, backgroundColor: h >= -0.1 ? RED : C.text }]} />}
            </View>
            <Text style={[styles.meterDb, clip && { color: RED }]}>{formatDb(h)}</Text>
          </View>
        );
      })}
      <Text style={styles.small}>barra clara = pico, escura = RMS, traço = pico segurado (dBFS, escala −60…0)</Text>
    </View>
  );
}

function Stats({ l }: { l: AudioLevel }) {
  const warn = captureWarnings(l);
  const pct = (v?: number) => (v === undefined ? '…' : `${v.toFixed(1)}%`);
  const bat = l.battery == null ? '' : ` · bateria ${l.battery}%${l.batteryCurrentMa != null ? ` (${Math.round(l.batteryCurrentMa)} mA)` : ''}`;
  return (
    <View style={{ gap: 2 }}>
      <Text style={styles.small}>
        pacotes {l.packets} · vazios {l.emptyPackets} · com erro {l.pktErrors} · perdidos {l.lostFrames} quadros
        {l.recording ? ` · nesta gravação: perdidos ${l.recLostFrames}, erros ${l.recPktErrors}` : ''}
      </Text>
      <Text style={styles.small}>
        CPU: app {pct(l.cpuProcess)} · thread USB {pct(l.cpuUsb)} · escrita {pct(l.cpuWriter)} (% de 1 núcleo){bat}
      </Text>
      {warn.length > 0 ? (
        <Text style={[styles.small, { color: C.warn }]}>{warn.join(' · ')}</Text>
      ) : (
        <Text style={[styles.small, { color: C.ok }]}>Captura sem perdas</Text>
      )}
    </View>
  );
}

function LastResult({ res }: { res: RecordingResult }) {
  const good = res.reason === 'user' && !res.error && res.lostFrames === 0 && res.pktErrors === 0;
  return (
    <View style={styles.card}>
      <Text style={[styles.h, { color: good ? C.ok : C.warn }]}>
        Última gravação: {formatClock(res.seconds)} ({res.frames} quadros)
      </Text>
      <Text style={styles.line}>
        {reasonText(res.reason)}
        {res.error ? ` — ${res.error}` : ''} · perdidos {res.lostFrames} · pacotes com erro {res.pktErrors}
      </Text>
      {!!res.path && <Text style={styles.mono}>{res.path}</Text>}
      {!!res.dryPath && <Text style={styles.mono}>{res.dryPath}</Text>}
    </View>
  );
}

function Diag({ info }: { info: AudioInfo }) {
  return (
    <View style={{ gap: 2, marginTop: 6 }}>
      <Text style={styles.h}>Interfaces USB</Text>
      {Object.keys(info.claims).length > 0 && (
        <Text style={styles.line}>
          Tomar interface 1 (saída): {info.claims['1'] ? 'ok' : 'FALHOU'} · 2 (captura): {info.claims['2'] ? 'ok' : 'FALHOU'}
        </Text>
      )}
      {info.interfaces.map((i) => (
        <Text key={`${i.id}-${i.alt}`} style={styles.mono}>
          if {i.id} alt {i.alt} cls {hex(i.cls)}/{hex(i.sub)}
          {i.endpoints.map((e) => `  ${hex(e.address)} ${TYPES[e.type]} ${e.maxPacket}B int ${e.interval}`).join('')}
        </Text>
      ))}
    </View>
  );
}

function Btn({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      style={[styles.btn, disabled && { opacity: 0.4 }]}
    >
      <Text style={styles.btnText}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { paddingVertical: 12, gap: 10 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  cols: { flexDirection: 'row', gap: 12, alignItems: 'flex-start' },
  recBtn: {
    height: 52, paddingHorizontal: 18, borderRadius: 12, flexDirection: 'row', alignItems: 'center', gap: 10,
    backgroundColor: C.control, borderWidth: 1, borderColor: C.border,
  },
  recBtnOn: { borderColor: RED },
  recIcon: { width: 18, height: 18, borderRadius: 9, backgroundColor: RED },
  stopIcon: { width: 16, height: 16, borderRadius: 3, backgroundColor: RED },
  recText: { color: C.text, fontSize: 16, fontWeight: '700' },
  clock: { color: C.text, fontSize: 26, fontWeight: '700', fontVariant: ['tabular-nums'] },
  chip: { height: 32, paddingHorizontal: 12, borderRadius: 8, justifyContent: 'center', backgroundColor: C.control, borderWidth: 1, borderColor: C.border },
  chipOn: { backgroundColor: C.accentFill, borderColor: C.accentFill },
  chipText: { color: C.text, fontSize: 13, fontWeight: '600' },
  meterRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  meterLabel: { color: C.muted, fontSize: 12, width: 44 },
  track: { flex: 1, height: 10, borderRadius: 3, backgroundColor: C.track, overflow: 'hidden' },
  fillPeak: { position: 'absolute', left: 0, top: 0, bottom: 0, backgroundColor: C.accent, opacity: 0.45 },
  fillRms: { position: 'absolute', left: 0, top: 0, bottom: 0, backgroundColor: C.accentFill },
  holdTick: { position: 'absolute', top: 0, bottom: 0, width: 2, marginLeft: -2 },
  meterDb: { color: C.muted, fontSize: 12, width: 44, textAlign: 'right', fontVariant: ['tabular-nums'] },
  btn: { height: 34, paddingHorizontal: 12, borderRadius: 9, justifyContent: 'center', backgroundColor: C.control, borderWidth: 1, borderColor: C.border },
  btnText: { color: C.text, fontSize: 13, fontWeight: '600' },
  err: { color: '#FF7B72', fontSize: 13 },
  card: { backgroundColor: C.panel, borderRadius: 12, borderWidth: 1, borderColor: C.line, padding: 12, gap: 4 },
  h: { color: C.text, fontSize: 14, fontWeight: '700', marginBottom: 2 },
  line: { color: C.muted, fontSize: 13 },
  small: { color: C.faint, fontSize: 12 },
  mono: { color: C.faint, fontSize: 11, fontFamily: 'monospace' },
  file: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6, borderTopWidth: 1, borderTopColor: C.line },
  fileName: { color: C.text, fontSize: 13, fontWeight: '600' },
});
