/**
 * Aba Studio provisória: gravação do áudio USB do amp para testar no celular (docs/planos/PLANO_GRAVACAO.md,
 * construção item 1). Gravar/Parar, medidor dos 4 canais, tempo, contadores da captura, CPU/bateria e a
 * lista dos WAV gravados (puxar com adb). A aba Studio do protótipo vem depois.
 */
import { useEffect, useState } from 'react';
import { Alert, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { AudioInfo, AudioLevel, KatanaUsb, RecordingLayout, RecordingResult } from '../../modules/katana-usb';
import { Hold, bytesPerSecond, captureWarnings, formatBytes, formatClock, formatDb, meterFraction, reasonText } from '../audio/meter';
import { Recorder } from '../audio/useRecorder';
import { formatTime } from '../player/library';
import { PlayAlong } from '../player/usePlayAlong';
import { Player, usePlayerPosition } from '../player/usePlayer';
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

/**
 * `r`, `p` e `pa` vêm da aba Studio (StudioTab), que mantém a captura ligada e o player vivo enquanto a aba
 * está aberta. Com uma música carregada (sub-tela Música), Gravar solta a música junto (tocar junto).
 */
export function StudioTestTab({
  r, p, pa, insetLeft, insetRight,
}: { r: Recorder; p: Player; pa: PlayAlong; insetLeft: number; insetRight: number }) {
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
              onPress={rec ? r.stop : () => pa.record(layout)}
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
          <PlayAlongCard p={p} pa={pa} rec={rec} />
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
              <Text style={styles.fileName} numberOfLines={1}>
                {f.name.replace(/\.wav$/, '')}
                {f.recording ? '  ● gravando' : ''}
              </Text>
              <Text style={styles.small}>
                {formatClock(f.seconds)} · {f.channels === 4 ? '4 canais' : f.dryPath ? 'estéreo + seco' : `${f.channels} canais`} ·{' '}
                {formatBytes(f.bytes)}
                {f.repaired ? ' · cabeçalho reparado' : ''}
                {!f.ok ? ` · ilegível: ${f.error ?? ''}` : ''}
              </Text>
              {(f.syncPath || f.mixPath) && (
                <Text style={styles.sync}>
                  {[f.syncPath && '♪ alinhada com a música', f.mixPath && 'mix pronto'].filter(Boolean).join(' · ')}
                </Text>
              )}
              {!f.recording && (
                <View style={styles.fileActions}>
                  {f.mixPath && (
                    <Btn label={pa.listening === f.mixPath ? '■ Parar' : '▶ Ouvir mix'} onPress={() => pa.listen(f)} disabled={rec} />
                  )}
                  {f.syncPath && (
                    <Btn label={pa.mixing === f.path ? 'Mixando…' : f.mixPath ? 'Refazer mix' : 'Mixar'} onPress={() => pa.mix(f)} disabled={!!pa.mixing} />
                  )}
                  <View style={{ flex: 1 }} />
                  <Btn
                    label="Apagar"
                    danger
                    onPress={() =>
                      Alert.alert('Apagar gravação?', f.name + (f.dryPath ? ' (e o arquivo do seco)' : '') + (f.mixPath ? ' e o mix' : ''), [
                        { text: 'Cancelar', style: 'cancel' },
                        { text: 'Apagar', style: 'destructive', onPress: () => r.remove(f.path) },
                      ])
                    }
                  />
                </View>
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

/** Música para tocar junto (carregada na sub-tela Música) e o atraso calibrado da saída atual. */
function PlayAlongCard({ p, pa, rec }: { p: Player; pa: PlayAlong; rec: boolean }) {
  const st = p.state;
  return (
    <View style={styles.card}>
      <View style={styles.row}>
        <Text style={[styles.h, { flex: 1 }]} numberOfLines={1}>
          {pa.listening
            ? `▶ Ouvindo ${pa.listening.split('/').pop()}`
            : p.song ? `♪ ${p.song.title}` : '♪ Sem música (escolha em Música para tocar junto)'}
        </Text>
        {pa.listening && <PosText />}
        {pa.listening && <Btn label="■ Parar" onPress={pa.stopListening} />}
        {pa.loaded && !pa.listening && (
          <>
            <PosText />
            <Btn label={st?.playing ? 'Pausar' : 'Tocar'} onPress={p.toggle} />
          </>
        )}
      </View>
      {pa.loaded && !pa.listening && (
        <>
          <View style={styles.row}>
            <Pressable
              onPress={() => pa.setWithMusic(!pa.withMusic)}
              disabled={rec}
              style={[styles.chip, pa.withMusic && styles.chipOn, rec && { opacity: 0.5 }]}
              accessibilityRole="switch"
              accessibilityState={{ checked: pa.withMusic }}
            >
              <Text style={styles.chipText}>Tocar a música ao gravar</Text>
            </Pressable>
            <Btn label="Calibrar: fone no captador" onPress={() => pa.calibrate('captador')} disabled={!pa.canCalibrate} />
            <Btn label="Calibrar tocando" onPress={() => pa.calibrate('tocar')} disabled={!pa.canCalibrate} />
          </View>
          <Text style={[styles.small, !pa.delay && { color: C.warn }]}>
            {pa.outputLabel}:{' '}
            {pa.delay
              ? `atraso ${Math.round(pa.delay.delayMs)} ms (±${Math.round(pa.delay.spreadMs)} ms, calibrado ${pa.delay.mode === 'tocar' ? 'tocando' : pa.delay.mode === 'captador' ? 'no captador' : ''})`
              : 'sem calibração — calibre com o fone que vai usar'}
            {st && (st.speed !== 1 || st.pitch !== 0) ? ' · velocidade/tom mudados: o mix passa a música pelo mesmo processamento' : ''}
          </Text>
        </>
      )}
      {!!pa.note && (
        <Text style={styles.line} onPress={() => pa.setNote(null)}>
          {pa.note}
        </Text>
      )}
      <CalibrationModal pa={pa} />
    </View>
  );
}

function PosText() {
  const pos = usePlayerPosition();
  return <Text style={styles.small}>{formatTime(pos?.positionMs ?? 0)}</Text>;
}

export function CalibrationModal({ pa }: { pa: PlayAlong }) {
  const c = pa.calib;
  const [, tick] = useState(0);
  const running = c.phase === 'running';
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => tick((x) => x + 1), 50);
    return () => clearInterval(id);
  }, [running]);
  if (c.phase === 'idle') return null;
  let title = '';
  let body = '';
  let beat: number | null = null;
  if (c.phase === 'running') {
    const t = Date.now() - c.startedAt - c.preMs;
    beat = Math.floor(t / c.beatMs);
    const warm = t < 0 ? `Aquecendo o fone… ${Math.ceil(-t / 1000)}` : null;
    if (c.mode === 'captador') {
      title = warm ?? (beat < c.beats ? `Clique ${beat + 1} de ${c.beats}` : 'Pronto…');
      body =
        'Encoste o lado do fone que toca no captador da guitarra (o do braço ou o do meio), volume do celular alto, ' +
        'e abafe as cordas com a mão. Não toque: o captador ouve o clique pelo ímã do fone.';
    } else {
      title = warm ?? (beat < c.countIn ? `Contagem: ${beat + 1}` : beat < c.countIn + c.beats ? `Toque! ${beat - c.countIn + 1} de ${c.beats}` : 'Pronto…');
      body = warm
        ? 'Ouça o clique e entre no tempo, ainda sem tocar. Os primeiros segundos de um fone Bluetooth têm atraso instável e não contam.'
        : `Depois de ${c.countIn} de contagem, toque uma nota curta e abafada (palm mute, palheta firme) junto com cada clique, ${c.beats} vezes.`;
    }
  } else if (c.phase === 'analyzing') {
    title = 'Analisando…';
  } else if (c.phase === 'done') {
    const r = c.result;
    title = r.ok ? `Atraso: ${Math.round(r.delayMs!)} ms` : 'Não deu para medir';
    body = r.ok
      ? `${c.output}: ${r.used.length} de ${r.clicks} notas usadas, variação ±${Math.round(r.spreadMs ?? 0)} ms. Guardado para esta saída.` +
        ((r.spreadMs ?? 0) > 15
          ? c.mode === 'tocar'
            ? ' Variação alta: é normal tocando (o tempo da mão varia 10–30 ms). Para medir só os aparelhos, use "fone no captador".'
            : ' Variação alta: vale repetir.'
          : '')
      : c.mode === 'captador'
        ? `${r.notes} cliques captados de ${r.clicks} (sinal ${Math.round(r.peakDb)} dBFS, ruído ${Math.round(r.floorDb)}). Aumente o volume do celular e encoste o fone bem no captador.`
        : `${r.notes} notas encontradas, ${r.used.length} perto dos cliques (precisa de metade). Toque mais forte e curto, junto com o clique.`;
  } else {
    title = 'Erro na calibração';
    body = c.message;
  }
  const busy = c.phase === 'running' || c.phase === 'analyzing';
  return (
    <Modal transparent animationType="fade" visible onRequestClose={busy ? pa.cancelCalibration : pa.closeCalibration}>
      <View style={styles.modalBg}>
        <View style={styles.modal}>
          <Text style={styles.modalTitle}>{title}</Text>
          {beat != null && c.phase === 'running' && beat >= 0 && c.countIn + c.beats <= 16 && (
            <View style={[styles.row, { justifyContent: 'center' }]}>
              {Array.from({ length: c.countIn + c.beats }, (_, i) => (
                <View
                  key={i}
                  style={[
                    styles.dot,
                    i < c.countIn && styles.dotCount,
                    i === beat && styles.dotOn,
                  ]}
                />
              ))}
            </View>
          )}
          {!!body && <Text style={styles.line}>{body}</Text>}
          <View style={[styles.row, { justifyContent: 'flex-end' }]}>
            {busy ? <Btn label="Cancelar" onPress={pa.cancelCalibration} /> : <Btn label="Fechar" onPress={pa.closeCalibration} />}
          </View>
        </View>
      </View>
    </Modal>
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

function Btn({ label, onPress, disabled, danger }: { label: string; onPress: () => void; disabled?: boolean; danger?: boolean }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      style={[styles.btn, disabled && { opacity: 0.4 }]}
    >
      <Text style={[styles.btnText, danger && { color: RED }]}>{label}</Text>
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
  sync: { color: C.accent, fontSize: 12 },
  modalBg: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', alignItems: 'center', justifyContent: 'center' },
  modal: { width: 460, maxWidth: '90%', backgroundColor: C.panel, borderRadius: 14, padding: 18, gap: 12, borderWidth: 1, borderColor: C.line },
  modalTitle: { color: C.text, fontSize: 22, fontWeight: '700', textAlign: 'center' },
  dot: { width: 16, height: 16, borderRadius: 8, backgroundColor: C.control },
  dotCount: { backgroundColor: C.border2 },
  dotOn: { backgroundColor: C.accent, transform: [{ scale: 1.25 }] },
  mono: { color: C.faint, fontSize: 11, fontFamily: 'monospace' },
  file: { gap: 2, paddingVertical: 8, borderTopWidth: 1, borderTopColor: C.line },
  fileActions: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 6 },
  fileName: { color: C.text, fontSize: 13, fontWeight: '600' },
});
