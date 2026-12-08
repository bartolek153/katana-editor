/**
 * Aba Studio (layout do protótipo): à esquerda a faixa da música (liga/desliga, atraso do fone, loop,
 * velocidade, tom, clique), a forma de onda da música e da tomada e o transporte (gravar, ouvir, usar o
 * timbre, apagar); à direita Tomadas | Músicas. Afinador e as telas de teste antigas abrem em janelas.
 *
 * Captura USB ligada enquanto a aba está aberta (useRecorder); o player vive aqui (a música continua ao
 * trocar de janela); usePlayAlong grava junto, guarda timbre/alinhamento e faz o mix de cada tomada.
 *
 * Seletor no topo: Tomadas (o acima) | Looper (LooperView + src/looper/: o player vira um mixer de camadas).
 */
import { ComponentRef, memo, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, AppState, FlatList, GestureResponderEvent, Modal, ScrollView, Pressable, StyleSheet, Text, View } from 'react-native';
import { KatanaPlayer, PLAYER_RATE } from '../../modules/katana-player';
import { KatanaUsb, RecordingFile } from '../../modules/katana-usb';
import { formatClock, meterFraction } from '../audio/meter';
import { Recorder, useRecorder } from '../audio/useRecorder';
import { framesToMs } from '../player/clock';
import { Song, formatTime, searchSongs } from '../player/library';
import { MusicStore, useMusicLibrary } from '../player/musicStore';
import { AmpAccess, ExportOptions, PlayAlong, TakeMeta, usePlayAlong } from '../player/usePlayAlong';
import { Player, usePlayer, usePlayerPosition } from '../player/usePlayer';
import { C } from '../ui/theme';
import { PlayerTestScreen } from './PlayerTestScreen';
import { CalibrationModal, StudioTestTab } from './StudioTestTab';
import { TunerTab } from './TunerTab';
import { StudyPanel, useSpeedTrainer, useStudy } from './StudySheet';
import { VideoCorner } from '../video/VideoCorner';
import { hasVideo } from '../video/exportVideo';
import { TakeVideo, useTakeVideo } from '../video/useTakeVideo';
import { useLooper } from '../looper/useLooper';
import { LooperView } from './LooperView';

const RED = '#F85149';
const LANE_BARS = 160;
const TAKE_BARS = 160;

type Panel = null | 'tuner' | 'cal' | 'test' | 'export' | 'study';

export function StudioScreen({ amp, insetLeft, insetRight }: { amp: AmpAccess; insetLeft: number; insetRight: number }) {
  const r = useRecorder();
  const p = usePlayer();
  const music = useMusicLibrary();
  const pa = usePlayAlong(r, p, amp);
  const study = useStudy(p, music, amp, pa.setNote);
  const trainer = useSpeedTrainer(p);
  // som não continua fora do Studio: sair da tela ou o app ir para segundo plano pausa (e o mix sendo ouvido
  // devolve a música ao player)
  const paRef = useRef(pa);
  paRef.current = pa;
  useEffect(() => {
    const sub = AppState.addEventListener('change', (st) => {
      if (st !== 'active') KatanaPlayer?.pause();
    });
    return () => {
      sub.remove();
      KatanaPlayer?.pause();
      if (paRef.current.listening) paRef.current.stopListening().then(() => KatanaPlayer?.pause());
    };
  }, []);
  const video = useTakeVideo(r, pa);
  const [side, setSide] = useState<'takes' | 'songs'>('takes');
  const [sel, setSel] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [mode, setModeState] = useState<'takes' | 'looper'>('takes');
  const lp = useLooper(amp, p.output, mode === 'looper');
  const setMode = async (m: 'takes' | 'looper') => {
    if (m === mode) return;
    if (r.recording && m === 'looper') return pa.setNote('Pare a gravação antes de abrir o looper');
    if (m === 'looper') {
      if (pa.listening) await pa.stopListening();
      KatanaPlayer?.pause();
    }
    setModeState(m);
    // de volta às tomadas: a música volta ao player (o looper o usou como mixer de camadas)
    if (m === 'takes' && p.song) p.load(p.song).catch(() => {});
  };

  // tomada nova (ou a primeira da lista) fica selecionada
  const lastRec = useRef<string | null>(null);
  useEffect(() => {
    if (r.recording) lastRec.current = r.recording.path;
    else if (lastRec.current && r.files.some((f) => f.path === lastRec.current)) {
      setSel(lastRec.current);
      lastRec.current = null;
    }
  }, [r.recording, r.files]);
  const take = r.files.find((f) => f.path === sel) ?? r.files.find((f) => !f.recording) ?? null;

  // música recebida pelo Compartilhar: já carrega
  useEffect(() => {
    if (music.shared.length) {
      p.load(music.shared[0]).catch(() => {});
      music.clearShared();
      setSide('songs');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [music.shared]);

  if (!r.available) {
    return (
      <View style={styles.center}>
        <Text style={styles.muted}>O Studio só funciona no app instalado (o Expo Go não tem os módulos de áudio).</Text>
      </View>
    );
  }

  const top = <TopRow r={r} mode={mode} setMode={setMode} onTuner={() => setPanel('tuner')} onTest={() => setPanel('test')} />;
  return (
    <View style={[styles.root, { paddingLeft: 12 + insetLeft, paddingRight: 12 + insetRight }]}>
      {mode === 'looper' ? (
        <LooperView lp={lp} top={top} capturing={r.capturing} canTimbre={!!amp} onCal={() => setPanel('cal')} />
      ) : (
      <>
      <View style={styles.main}>
        {top}
        <SongStrip p={p} pa={pa} onCal={() => setPanel('cal')} onPickSong={() => setSide('songs')} onStudy={() => setPanel('study')} trainerOn={trainer.active} />
        <WavePanel r={r} p={p} pa={pa} take={take} video={video} />
        {take && !r.recording && pa.metas[take.path]?.canMix && <AlignRow pa={pa} take={take} meta={pa.metas[take.path]} />}
        <Transport r={r} pa={pa} take={take} meta={take ? pa.metas[take.path] : undefined} canTimbre={!!amp} onExport={() => setPanel('export')} video={video} />
        {!!pa.note && (
          <Text style={styles.note} numberOfLines={2} onPress={() => pa.setNote(null)}>
            {pa.note}
          </Text>
        )}
      </View>
      <SidePanel side={side} setSide={setSide} r={r} p={p} pa={pa} music={music} sel={take?.path ?? null} setSel={setSel} />
      </>
      )}

      <Sheet visible={panel === 'tuner'} title="Afinador" onClose={() => setPanel(null)} wide>
        <View style={{ height: 300 }}>
          <TunerTab capturing={r.capturing} />
        </View>
      </Sheet>
      <Sheet visible={panel === 'study'} title={study.song ? `Estudo · ${study.song.title}` : 'Estudo'} onClose={() => setPanel(null)} wide>
        <ScrollView style={{ maxHeight: 280 }}>
          <StudyPanel p={p} study={study} trainer={trainer} canTimbre={!!amp} />
        </ScrollView>
      </Sheet>
      <Sheet visible={panel === 'cal'} title="Fone e atraso" onClose={() => setPanel(null)}>
        <CalPanel pa={pa} />
      </Sheet>
      <Sheet visible={panel === 'export' && !!take} title={take ? `Exportar ${takeTitle(take)}` : 'Exportar'} onClose={() => setPanel(null)}>
        {take && <ExportPanel pa={pa} take={take} meta={pa.metas[take.path]} />}
      </Sheet>
      <Sheet visible={panel === 'test'} title="Telas de teste" onClose={() => setPanel(null)} wide full>
        <TestScreens r={r} p={p} pa={pa} music={music} />
      </Sheet>
      <CalibrationModal pa={pa} />
    </View>
  );
}

// ---------------------------------------------------------------- topo

function TopRow({ r, mode, setMode, onTuner, onTest }: {
  r: Recorder; mode: 'takes' | 'looper'; setMode: (m: 'takes' | 'looper') => void; onTuner: () => void; onTest: () => void;
}) {
  return (
    <View style={styles.row}>
      <View style={styles.chip}>
        <View style={[styles.dot, { backgroundColor: r.capturing ? C.ok : C.ledOff }]} />
        <Text style={styles.chipText}>{r.capturing ? 'Amp (USB)' : 'Amp desconectado'}</Text>
      </View>
      <View style={styles.modeSeg} accessibilityRole="tablist">
        {(['takes', 'looper'] as const).map((m) => (
          <Pressable key={m} onPress={() => setMode(m)} style={[styles.modeItem, mode === m && styles.tabOn]} accessibilityRole="tab" accessibilityState={{ selected: mode === m }}>
            <Text style={[styles.tabText, mode === m && { color: '#fff' }]}>{m === 'takes' ? 'Tomadas' : 'Looper'}</Text>
          </Pressable>
        ))}
      </View>
      {r.recording && <Text style={styles.recLabel}>● gravando</Text>}
      <View style={{ flex: 1 }} />
      <SmallBtn label="Afinador" onPress={onTuner} />
      <SmallBtn label="Teste" onPress={onTest} />
    </View>
  );
}

// ---------------------------------------------------------------- faixa da música

function SongStrip({ p, pa, onCal, onPickSong, onStudy, trainerOn }: { p: Player; pa: PlayAlong; onCal: () => void; onPickSong: () => void; onStudy: () => void; trainerOn: boolean }) {
  const st = p.state;
  const loaded = pa.loaded && !pa.listening;
  const loop = st?.loop;
  const speedPct = Math.round((st?.speed ?? 1) * 100);
  const pitch = st?.pitch ?? 0;
  const setA = () => {
    const cur = KatanaPlayer?.getClock().frame ?? 0;
    const b = loop && loop.b > cur ? loop.b : Math.min(st?.durationFrames ?? 0, cur + 8 * PLAYER_RATE);
    p.setLoop(loop?.enabled ?? false, cur, b);
  };
  const setB = () => {
    const cur = KatanaPlayer?.getClock().frame ?? 0;
    p.setLoop(true, loop && loop.a < cur ? loop.a : 0, cur);
  };
  return (
    <View style={styles.strip}>
      <View style={styles.row}>
        <Pressable
          onPress={() => pa.setWithMusic(!pa.withMusic)}
          style={styles.ledBtn}
          accessibilityRole="switch"
          accessibilityState={{ checked: pa.withMusic }}
          accessibilityLabel="Tocar a música ao gravar"
        >
          <View style={[styles.led, { backgroundColor: pa.withMusic && p.song ? C.ok : C.ledOff }]} />
        </Pressable>
        <Pressable style={{ flex: 1 }} onPress={onPickSong}>
          <Text style={styles.songName} numberOfLines={1}>
            {p.song ? p.song.title : 'Sem música — escolha em Músicas'}
          </Text>
          <Text style={styles.small} numberOfLines={1}>
            {p.song
              ? `${formatTime(framesToMs(st?.durationFrames ?? 0))}${pa.withMusic ? ' · toca ao gravar' : ' · desligada na gravação'}`
              : 'a gravação fica só com a guitarra'}
          </Text>
        </Pressable>
        <Pressable style={styles.calBtn} onPress={onCal} accessibilityLabel="Fone e compensação de atraso">
          <Text style={[styles.calText, !pa.delay && { color: C.warn }]}>
            🎧 {pa.delay ? `${Math.round(pa.delay.delayMs)} ms` : 'calibrar'}
          </Text>
        </Pressable>
      </View>
      <View style={styles.row}>
        <SmallBtn label={st?.playing && !pa.listening ? '❚❚' : '▶'} onPress={p.toggle} disabled={!loaded} />
        <SmallBtn label="A" onPress={setA} disabled={!loaded} />
        <SmallBtn label="B" onPress={setB} disabled={!loaded} />
        <SmallBtn
          label="Loop"
          on={!!loop?.enabled}
          onPress={() => loop && p.setLoop(!loop.enabled, loop.a, loop.b)}
          disabled={!loaded || !loop || loop.b - loop.a < PLAYER_RATE / 10}
        />
        <Stepper label="vel" text={`${speedPct}%`} onMinus={() => p.setSpeed(Math.max(50, speedPct - 5))} onPlus={() => p.setSpeed(Math.min(150, speedPct + 5))} onReset={() => p.setSpeed(100)} disabled={!loaded} />
        <Stepper label="tom" text={`${pitch > 0 ? '+' : ''}${pitch}`} onMinus={() => p.setPitch(Math.max(-6, pitch - 1))} onPlus={() => p.setPitch(Math.min(6, pitch + 1))} onReset={() => p.setPitch(0)} disabled={!loaded} />
        <SmallBtn label={`Clique ${p.click.bpm}`} on={p.click.enabled} onPress={() => p.setClick({ enabled: !p.click.enabled })} disabled={!loaded} />
        <SmallBtn label={trainerOn ? 'Estudo ●' : 'Estudo'} on={trainerOn} onPress={onStudy} disabled={!p.song} />
      </View>
    </View>
  );
}

function Stepper({ label, text, onMinus, onPlus, onReset, disabled }: { label: string; text: string; onMinus: () => void; onPlus: () => void; onReset: () => void; disabled?: boolean }) {
  return (
    <View style={[styles.stepper, disabled && { opacity: 0.4 }]}>
      <Pressable onPress={onMinus} disabled={disabled} style={styles.stepBtn} accessibilityLabel={`${label} menos`}>
        <Text style={styles.stepText}>−</Text>
      </Pressable>
      <Text style={styles.stepVal} onPress={disabled ? undefined : onReset}>
        <Text style={styles.small}>{label} </Text>
        {text}
      </Text>
      <Pressable onPress={onPlus} disabled={disabled} style={styles.stepBtn} accessibilityLabel={`${label} mais`}>
        <Text style={styles.stepText}>+</Text>
      </Pressable>
    </View>
  );
}

// ---------------------------------------------------------------- formas de onda

function WavePanel({ r, p, pa, take, video }: { r: Recorder; p: Player; pa: PlayAlong; take: RecordingFile | null; video: TakeVideo }) {
  const songPeaks = useSongPeaks(p.song, !!p.state?.loaded);
  const takePeaks = useTakePeaks(take);
  const live = useLivePeaks(r);
  const rec = !!r.recording;
  const st = p.state;
  const loop = st?.loop;
  const dur = st?.durationFrames ?? 0;
  const region = loop && loop.b > loop.a && dur > 0 ? { a: loop.a / dur, b: loop.b / dur, on: loop.enabled } : null;
  let title: string;
  let sub: string;
  if (rec) {
    title = 'Gravando';
    sub = pa.withMusic && p.song ? `com "${p.song.title}"` : 'só a guitarra';
  } else if (pa.listening) {
    title = 'Ouvindo';
    sub = take ? takeTitle(take) : '';
  } else if (take) {
    title = takeTitle(take);
    sub = takeSub(take, pa.metas[take.path]);
  } else {
    title = 'Pronto para gravar';
    sub = 'som do amp pelo USB';
  }
  return (
    <View style={styles.wave}>
      <View style={[styles.row, { gap: 8 }]}>
        <Text style={[styles.waveTitle, rec && { color: RED }]} numberOfLines={1}>{title}</Text>
        <Text style={[styles.small, { flex: 1 }]} numberOfLines={1}>{sub}</Text>
        <Meter r={r} />
      </View>
      {/* música: toque para ir ao ponto */}
      <SongLane peaks={songPeaks} region={region} dur={dur} disabled={!pa.loaded || !!pa.listening} onSeek={(f) => p.seekMs(framesToMs(f * dur))} />
      {/* tomada */}
      <View style={{ flex: 1 }}>
        {rec ? (
          <Bars peaks={live} color={RED} align="end" />
        ) : take ? (
          <TakeLane peaks={takePeaks} listening={!!take.mixPath && pa.listening === take.mixPath} onSeek={(f) => pa.listen(take, f)} disabled={pa.mixing === take.path} />
        ) : (
          <Text style={[styles.small, { margin: 'auto' }]}>Toque no botão vermelho e toque a guitarra.</Text>
        )}
      </View>
      <VideoCorner v={video} take={take} recording={rec} />
    </View>
  );
}

function SongLane({ peaks, region, dur, disabled, onSeek }: { peaks: number[]; region: { a: number; b: number; on: boolean } | null; dur: number; disabled: boolean; onSeek: (f: number) => void }) {
  const onPress = useSeekPress(onSeek, 1);
  return (
    <Pressable
      ref={onPress.ref}
      style={styles.lane}
      disabled={disabled}
      onPress={onPress.handler}
      accessibilityLabel="Posição da música"
    >
      {region && (
        <View style={[styles.region, { left: `${region.a * 100}%`, width: `${(region.b - region.a) * 100}%`, opacity: region.on ? 1 : 0.4 }]} />
      )}
      <Bars peaks={peaks} color="#4B6E9C" />
      {dur > 0 && <SongCursor dur={dur} />}
    </Pressable>
  );
}

/**
 * Toque numa faixa → fração 0–1 da largura. Usa pageX e a posição da faixa na tela (o locationX do Android
 * vem relativo à view filha tocada e dava a posição errada).
 */
function useSeekPress(onSeek: (f: number) => void, max: number) {
  const ref = useRef<ComponentRef<typeof View>>(null);
  const handler = (e: GestureResponderEvent) => {
    const x = e.nativeEvent.pageX;
    ref.current?.measureInWindow((left, _top, width) => {
      if (width > 0) onSeek(Math.min(max, Math.max(0, (x - left) / width)));
    });
  };
  return { ref, handler };
}

/** Só o cursor redesenha com a posição (30 Hz). */
function SongCursor({ dur }: { dur: number }) {
  const pos = usePlayerPosition();
  const f = pos ? Math.min(1, pos.frame / dur) : 0;
  return <View style={[styles.cursor, { left: `${f * 100}%` }]} />;
}

/** Tocar num ponto = ouvir a tomada dali (ou pular, se já está ouvindo). */
function TakeLane({ peaks, listening, onSeek, disabled }: { peaks: number[]; listening: boolean; onSeek: (f: number) => void; disabled?: boolean }) {
  const onPress = useSeekPress(onSeek, 0.999);
  return (
    <Pressable
      ref={onPress.ref}
      style={{ flex: 1 }}
      disabled={disabled}
      onPress={onPress.handler}
      accessibilityLabel="Ouvir a tomada a partir deste ponto"
    >
      <Bars peaks={peaks} color={C.accent} />
      {listening && <TakeCursor />}
    </Pressable>
  );
}

function TakeCursor() {
  const pos = usePlayerPosition();
  const dur = KatanaPlayer?.getState().durationFrames ?? 0;
  const f = pos && dur ? Math.min(1, pos.frame / dur) : 0;
  return <View style={[styles.cursor, { left: `${f * 100}%`, backgroundColor: '#fff' }]} />;
}

/** Barras verticais centradas (pico 0–1). `align="end"`: poucas barras ficam encostadas à direita (ao vivo). */
const Bars = memo(function Bars({ peaks, color, align }: { peaks: number[]; color: string; align?: 'end' }) {
  return (
    <View style={[styles.bars, align === 'end' && { justifyContent: 'flex-end' }]} pointerEvents="none">
      {peaks.map((v, i) => (
        <View key={i} style={[styles.bar, { backgroundColor: color, height: `${Math.max(2, Math.min(100, v * 100))}%` }]} />
      ))}
    </View>
  );
});

function Meter({ r }: { r: Recorder }) {
  const l = r.level;
  return (
    <View style={styles.meter} accessibilityLabel="Nível do sinal">
      {[0, 1].map((c) => (
        <View key={c} style={styles.meterTrack}>
          <View style={[styles.meterFill, { width: `${meterFraction(l?.peak[c] ?? -150) * 100}%`, backgroundColor: (l?.peak[c] ?? -150) > -1 ? RED : C.ok }]} />
        </View>
      ))}
    </View>
  );
}

function useSongPeaks(song: Song | null, loaded: boolean): number[] {
  const [peaks, setPeaks] = useState<number[]>([]);
  useEffect(() => {
    if (!song || !loaded || !KatanaPlayer) return setPeaks([]);
    let alive = true;
    KatanaPlayer.songPeaks(song.file, LANE_BARS).then((v) => alive && setPeaks(normalize(v))).catch(() => {});
    return () => {
      alive = false;
    };
  }, [song, loaded]);
  return peaks;
}

const takePeakCache = new Map<string, number[]>();
function useTakePeaks(take: RecordingFile | null): number[] {
  const key = take ? `${take.path}:${take.frames}` : '';
  const [peaks, setPeaks] = useState<number[]>(() => takePeakCache.get(key) ?? []);
  useEffect(() => {
    if (!take || take.recording || !KatanaUsb || !take.frames) return setPeaks([]);
    const hit = takePeakCache.get(key);
    if (hit) return setPeaks(hit);
    let alive = true;
    const hop = Math.max(48, Math.ceil(take.frames / TAKE_BARS));
    KatanaUsb.recordingEnvelope(take.path, 0, hop)
      .then((e) => {
        const v = normalize(e.peak);
        takePeakCache.set(key, v);
        if (alive) setPeaks(v);
      })
      .catch(() => alive && setPeaks([]));
    return () => {
      alive = false;
    };
  }, [key, take]);
  return peaks;
}

/** Picos ao vivo durante a gravação (canal 1, 1 barra a cada evento de nível ~50 ms; últimas TAKE_BARS). */
function useLivePeaks(r: Recorder): number[] {
  const [peaks, setPeaks] = useState<number[]>([]);
  const rec = !!r.recording;
  useEffect(() => {
    if (rec) setPeaks([]);
  }, [rec]);
  useEffect(() => {
    if (!rec || !r.level) return;
    const db = Math.max(r.level.peak[0], r.level.peak[1]);
    const v = Math.max(0, (db + 60) / 60);
    setPeaks((a) => (a.length >= TAKE_BARS ? [...a.slice(1), v] : [...a, v]));
  }, [rec, r.level]);
  return peaks;
}

function normalize(v: number[]): number[] {
  const m = Math.max(1e-6, ...v);
  // escala raiz: deixa as partes baixas visíveis
  return v.map((x) => Math.sqrt(x / m));
}

// ---------------------------------------------------------------- transporte

function Transport({ r, pa, take, meta, canTimbre, onExport, video }: { r: Recorder; pa: PlayAlong; take: RecordingFile | null; meta?: TakeMeta; canTimbre: boolean; onExport: () => void; video: TakeVideo }) {
  const rec = !!r.recording;
  const listening = !!take && pa.listening === take.mixPath;
  const pos = usePlayerPositionIf(listening);
  const big = rec ? formatClock(r.level?.recSeconds ?? 0) : listening && pos ? formatClock(pos.positionMs / 1000) : formatClock(take?.seconds ?? 0);
  const small = rec ? 'gravando' : listening ? `de ${formatClock(take!.seconds)}` : take ? 'duração' : '';
  const canPlay = !!take && !take.recording && !rec && pa.mixing !== take.path;
  return (
    <View style={styles.transport}>
      <Pressable
        onPress={rec ? r.stop : () => video.record(() => pa.record('stereo+dry'))}
        disabled={r.busy || video.busy || (!rec && !r.capturing)}
        accessibilityRole="button"
        accessibilityLabel={rec ? 'Parar gravação' : 'Gravar'}
        style={[styles.recBtn, (r.busy || (!rec && !r.capturing)) && { opacity: 0.4 }]}
      >
        <View style={rec ? styles.stopIcon : styles.recIcon} />
      </Pressable>
      <View>
        <Text style={[styles.timer, rec && { color: RED }]}>{big}</Text>
        <Text style={styles.small}>{small}</Text>
      </View>
      <Pressable
        onPress={() => take && pa.listen(take)}
        disabled={!canPlay}
        style={[styles.playBtn, !canPlay && { opacity: 0.35 }]}
        accessibilityLabel={listening ? 'Parar' : 'Ouvir tomada'}
      >
        <Text style={styles.playIcon}>{listening ? '■' : '▶'}</Text>
      </Pressable>
      {take && pa.mixing === take.path && <Text style={styles.small}>preparando…</Text>}
      <View style={{ flex: 1 }} />
      <SmallBtn
        label="Usar este timbre"
        onPress={() => take && pa.useTimbre(take)}
        disabled={!take || rec || !canTimbre || !meta?.hasTimbre}
      />
      <SmallBtn label="Exportar" onPress={onExport} disabled={!take || take.recording || rec} />
      <SmallBtn
        label="Apagar"
        danger
        disabled={!take || rec}
        onPress={() =>
          take &&
          Alert.alert('Apagar tomada?', takeTitle(take) + ' (e o mix)', [
            { text: 'Cancelar', style: 'cancel' },
            {
              text: 'Apagar',
              style: 'destructive',
              onPress: async () => {
                if (pa.listening === take.mixPath) await pa.stopListening();
                r.remove(take.path);
              },
            },
          ])
        }
      />
    </View>
  );
}

/**
 * Ajuste fino de ouvido do alinhamento música × guitarra. Cada toque muda o valor na hora; o mix é refeito
 * 350 ms depois do último toque (e a tomada continua tocando do mesmo ponto).
 */
function AlignRow({ pa, take, meta }: { pa: PlayAlong; take: RecordingFile; meta: TakeMeta }) {
  const [val, setVal] = useState(meta.nudgeMs);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => setVal(meta.nudgeMs), [take.path, meta.nudgeMs]);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  const change = (v: number) => {
    const nv = Math.max(-200, Math.min(200, v));
    setVal(nv);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => pa.setNudge(take, nv), 350);
  };
  const busy = pa.mixing === take.path;
  return (
    <View style={styles.align}>
      <View style={{ flexShrink: 1 }}>
        <Text style={styles.alignTitle}>Alinhamento</Text>
        <Text style={styles.small} numberOfLines={1}>
          {busy ? 'refazendo o mix…' : `${Math.round(meta.baseDelayMs + val)} ms · + atrasa a música`}
        </Text>
      </View>
      <View style={{ flex: 1 }} />
      <SmallBtn label="−10" onPress={() => change(val - 10)} />
      <SmallBtn label="−1" onPress={() => change(val - 1)} />
      <Text style={styles.alignVal} onPress={() => change(0)} accessibilityLabel="Ajuste fino; toque para zerar">
        {val > 0 ? '+' : ''}
        {val} ms
      </Text>
      <SmallBtn label="+1" onPress={() => change(val + 1)} />
      <SmallBtn label="+10" onPress={() => change(val + 10)} />
      <SmallBtn label="Usar no fone" onPress={() => pa.applyNudgeToOutput(take)} disabled={val === 0 || busy} />
    </View>
  );
}

function usePlayerPositionIf(on: boolean) {
  const pos = usePlayerPosition();
  return on ? pos : null;
}

// ---------------------------------------------------------------- lateral

function SidePanel({
  side, setSide, r, p, pa, music, sel, setSel,
}: {
  side: 'takes' | 'songs'; setSide: (s: 'takes' | 'songs') => void; r: Recorder; p: Player; pa: PlayAlong; music: MusicStore;
  sel: string | null; setSel: (p: string) => void;
}) {
  const songs = useMemo(() => searchSongs(music.lib, ''), [music.lib]);
  const takes = r.files;
  return (
    <View style={styles.side}>
      <View style={styles.tabs} accessibilityRole="tablist">
        {(['takes', 'songs'] as const).map((id) => (
          <Pressable key={id} onPress={() => setSide(id)} style={[styles.tab, side === id && styles.tabOn]} accessibilityRole="tab" accessibilityState={{ selected: side === id }}>
            <Text style={[styles.tabText, side === id && { color: '#fff' }]}>
              {id === 'takes' ? `Tomadas · ${takes.length}` : `Músicas · ${songs.length}`}
            </Text>
          </Pressable>
        ))}
      </View>
      {side === 'takes' ? (
        <FlatList
          data={takes}
          keyExtractor={(f) => f.path}
          ListEmptyComponent={<Text style={styles.empty}>Nenhuma tomada ainda. Cada gravação guarda junto o timbre e a música usados.</Text>}
          renderItem={({ item }) => {
            const m = pa.metas[item.path];
            const on = item.path === sel;
            return (
              <Pressable style={[styles.item, on && styles.itemOn]} onPress={() => setSel(item.path)} disabled={item.recording}>
                <View style={[styles.row, { gap: 6 }]}>
                  <Text style={[styles.itemTitle, { flex: 1 }]} numberOfLines={1}>{takeTitle(item)}</Text>
                  <Text style={styles.small}>{item.recording ? '● gravando' : formatClock(item.seconds)}</Text>
                </View>
                <Text style={styles.small} numberOfLines={1}>{takeSub(item, m)}</Text>
              </Pressable>
            );
          }}
        />
      ) : (
        <>
          <FlatList
            data={songs}
            keyExtractor={(s) => s.id}
            ListEmptyComponent={<Text style={styles.empty}>Nenhuma música. Adicione um arquivo ou compartilhe de outro app (Compartilhar → Katana Editor).</Text>}
            renderItem={({ item }) => {
              const on = p.song?.id === item.id;
              return (
                <Pressable
                  style={[styles.item, on && styles.itemOn]}
                  onPress={() => !pa.listening && p.load(item).catch(() => {})}
                  onLongPress={() =>
                    Alert.alert('Apagar música?', `${item.title}\n(o arquivo copiado para o app também é apagado)`, [
                      { text: 'Cancelar', style: 'cancel' },
                      { text: 'Apagar', style: 'destructive', onPress: () => music.remove(item.id) },
                    ])
                  }
                >
                  <Text style={styles.itemTitle} numberOfLines={1}>{item.title}</Text>
                  <Text style={styles.small} numberOfLines={1}>
                    {[item.artist, formatTime(item.durationMs)].filter(Boolean).join(' · ')}
                    {p.decoding?.file === item.file ? ` · preparando ${Math.round(p.decoding.progress * 100)}%` : ''}
                  </Text>
                </Pressable>
              );
            }}
          />
          {music.importing && (
            <Text style={styles.small} numberOfLines={1}>
              Importando {music.importing.done + 1}/{music.importing.total}…
            </Text>
          )}
          <Pressable style={styles.addBtn} onPress={() => music.pick().catch((e) => p.setError(String(e)))} disabled={!!music.importing}>
            <Text style={styles.addText}>+ Adicionar música</Text>
          </Pressable>
        </>
      )}
    </View>
  );
}

/** "take_20261207_175025.wav" → "Tomada 07/12 17:50". */
export function takeTitle(f: RecordingFile): string {
  const m = /(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})/.exec(f.name);
  return m ? `Tomada ${m[3]}/${m[2]} ${m[4]}:${m[5]}` : f.name.replace(/\.wav$/, '');
}

function takeSub(f: RecordingFile, m?: TakeMeta): string {
  const parts: string[] = [];
  if (m?.songTitle) parts.push(`♪ ${m.songTitle}`);
  if (m?.timbreName) parts.push(`timbre ${m.timbreName}`);
  if (!parts.length) parts.push(f.syncPath ? 'só a guitarra' : 'sem dados (gravada antes)');
  return parts.join(' · ');
}

// ---------------------------------------------------------------- janelas

function Sheet({ visible, title, onClose, children, wide, full }: { visible: boolean; title: string; onClose: () => void; children: React.ReactNode; wide?: boolean; full?: boolean }) {
  return (
    <Modal transparent visible={visible} animationType="fade" onRequestClose={onClose} supportedOrientations={['landscape', 'portrait']}>
      <View style={styles.sheetBg}>
        <View style={[styles.sheet, wide && { width: 720 }, full && { height: '92%' }]}>
          <View style={styles.row}>
            <Text style={[styles.sheetTitle, { flex: 1 }]}>{title}</Text>
            <SmallBtn label="Fechar" onPress={onClose} />
          </View>
          {visible && children}
        </View>
      </View>
    </Modal>
  );
}

function CalPanel({ pa }: { pa: PlayAlong }) {
  return (
    <View style={{ gap: 10 }}>
      <Text style={styles.line}>
        A música sai em <Text style={{ fontWeight: '700' }}>{pa.outputLabel}</Text>; a guitarra, no alto-falante do amp. A gravação
        desconta o atraso do fone:{' '}
        <Text style={{ fontWeight: '700', color: pa.delay ? C.accent : C.warn }}>
          {pa.delay ? `${Math.round(pa.delay.delayMs)} ms (±${Math.round(pa.delay.spreadMs)})` : 'ainda não calibrado'}
        </Text>
        .
      </Text>
      <Text style={styles.small}>
        Melhor: encostar o fone no captador da guitarra (mede só os aparelhos). Precisa de uma música escolhida (fica muda durante o teste).
      </Text>
      <View style={styles.row}>
        <SmallBtn label="Calibrar: fone no captador" onPress={() => pa.calibrate('captador')} disabled={!pa.canCalibrate} />
        <SmallBtn label="Calibrar tocando" onPress={() => pa.calibrate('tocar')} disabled={!pa.canCalibrate} />
      </View>
    </View>
  );
}

const GAINS = [0, 0.25, 0.5, 0.75, 1];

function ExportPanel({ pa, take, meta }: { pa: PlayAlong; take: RecordingFile; meta?: TakeMeta }) {
  const hasSong = !!meta?.songTitle;
  const [content, setContent] = useState<ExportOptions['content']>(hasSong ? 'mix' : 'guitar');
  const [gain, setGain] = useState(0.5);
  const [format, setFormat] = useState<ExportOptions['format']>('m4a');
  const [busy, setBusy] = useState<null | 'share' | 'save'>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const go = async (action: 'share' | 'save') => {
    setBusy(action);
    setMsg(null);
    try {
      const f = await pa.exportTake(take, { content, musicGain: gain, format });
      if (action === 'share') KatanaPlayer!.shareFile(f.path, f.mime, f.name);
      else {
        await KatanaPlayer!.saveToMusic(f.path, f.name, f.mime);
        setMsg(`Salvo em ${f.mime.startsWith('video/') ? 'Filmes' : 'Música'}/Katana Editor/${f.name}`);
      }
    } catch (e) {
      setMsg('Erro: ' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(null);
    }
  };
  const seconds = take.seconds;
  // tamanho aproximado: WAV 16 bits estéreo 48 kHz = 192 kB/s; M4A 192 kbps = 24 kB/s
  const mb = (seconds * (format === 'wav' ? 192000 : 24000)) / 1e6;
  return (
    <View style={{ gap: 10 }}>
      <Text style={styles.small}>O que exportar</Text>
      <View style={[styles.row, { flexWrap: 'wrap' }]}>
        <SmallBtn label={hasSong ? `Guitarra + ${meta!.songTitle}` : 'Guitarra + música'} on={content === 'mix'} onPress={() => setContent('mix')} disabled={!hasSong} />
        <SmallBtn label="Só a guitarra" on={content === 'guitar'} onPress={() => setContent('guitar')} />
        <SmallBtn label="Guitarra seca (DI)" on={content === 'dry'} onPress={() => setContent('dry')} disabled={!take.dryPath} />
      </View>
      {content === 'mix' && (
        <>
          <Text style={styles.small}>Nível da música (a guitarra fica em 100 %)</Text>
          <View style={styles.row}>
            {GAINS.map((g) => (
              <SmallBtn key={g} label={`${Math.round(g * 100)} %`} on={gain === g} onPress={() => setGain(g)} />
            ))}
          </View>
        </>
      )}
      <Text style={styles.small}>Formato</Text>
      <View style={styles.row}>
        <SmallBtn label="M4A (AAC, menor)" on={format === 'm4a'} onPress={() => setFormat('m4a')} />
        <SmallBtn label="WAV (sem perda)" on={format === 'wav'} onPress={() => setFormat('wav')} />
        {hasVideo(take) && <SmallBtn label="Vídeo (MP4)" on={format === 'mp4'} onPress={() => setFormat('mp4')} />}
        {format !== 'mp4' && <Text style={styles.small}>≈ {mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB</Text>}
      </View>
      <View style={[styles.row, { marginTop: 4 }]}>
        <SmallBtn label={busy === 'share' ? 'Preparando…' : 'Compartilhar…'} onPress={() => go('share')} disabled={!!busy} on />
        <SmallBtn label={busy === 'save' ? 'Salvando…' : 'Salvar em Música'} onPress={() => go('save')} disabled={!!busy} />
      </View>
      {!!msg && <Text style={[styles.line, msg.startsWith('Erro') && { color: RED }]}>{msg}</Text>}
    </View>
  );
}

function TestScreens({ r, p, pa, music }: { r: Recorder; p: Player; pa: PlayAlong; music: MusicStore }) {
  const [which, setWhich] = useState<'rec' | 'player'>('rec');
  return (
    <View style={{ flex: 1, gap: 6 }}>
      <View style={styles.row}>
        <SmallBtn label="Gravação (diagnóstico)" on={which === 'rec'} onPress={() => setWhich('rec')} />
        <SmallBtn label="Player (detalhes)" on={which === 'player'} onPress={() => setWhich('player')} />
      </View>
      <View style={{ flex: 1 }}>
        {which === 'rec' ? <StudioTestTab r={r} p={p} pa={pa} insetLeft={0} insetRight={0} /> : <PlayerTestScreen p={p} music={music} />}
      </View>
    </View>
  );
}

function SmallBtn({ label, onPress, disabled, on, danger }: { label: string; onPress: () => void; disabled?: boolean; on?: boolean; danger?: boolean }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled, selected: on }}
      style={[styles.btn, on && styles.btnOn, disabled && { opacity: 0.4 }]}
    >
      <Text style={[styles.btnText, on && { color: '#fff' }, danger && { color: RED }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, flexDirection: 'row', gap: 12, paddingVertical: 8, backgroundColor: C.bg },
  main: { flex: 1, gap: 6 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 6, height: 28, paddingHorizontal: 10, borderRadius: 14, backgroundColor: C.control },
  chipText: { color: C.text, fontSize: 12, fontWeight: '600' },
  dot: { width: 8, height: 8, borderRadius: 4 },
  modeSeg: { flexDirection: 'row', height: 28, borderRadius: 8, overflow: 'hidden', backgroundColor: C.control },
  modeItem: { paddingHorizontal: 12, justifyContent: 'center' },
  recLabel: { color: RED, fontSize: 12, fontWeight: '700' },
  strip: { gap: 6, padding: 8, borderRadius: 12, backgroundColor: C.panel },
  ledBtn: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: C.control },
  led: { width: 12, height: 12, borderRadius: 6 },
  songName: { color: C.text, fontSize: 14, fontWeight: '700' },
  calBtn: { height: 32, paddingHorizontal: 10, borderRadius: 8, justifyContent: 'center', backgroundColor: C.control },
  calText: { color: C.accent, fontSize: 12, fontWeight: '700' },
  stepper: { flexDirection: 'row', alignItems: 'center', height: 30, borderRadius: 8, backgroundColor: C.control },
  stepBtn: { width: 28, height: 30, alignItems: 'center', justifyContent: 'center' },
  stepText: { color: C.text, fontSize: 16, fontWeight: '700' },
  stepVal: { color: C.text, fontSize: 12, fontWeight: '700', minWidth: 52, textAlign: 'center', fontVariant: ['tabular-nums'] },
  wave: { flex: 1, minHeight: 90, gap: 4, padding: 8, borderRadius: 12, backgroundColor: C.panel },
  waveTitle: { color: C.text, fontSize: 13, fontWeight: '700' },
  lane: { height: 28, borderRadius: 4, backgroundColor: C.card, overflow: 'hidden' },
  region: { position: 'absolute', top: 0, bottom: 0, backgroundColor: 'rgba(31,111,235,0.25)', borderLeftWidth: 1, borderRightWidth: 1, borderColor: C.accentFill },
  cursor: { position: 'absolute', top: 0, bottom: 0, width: 2, marginLeft: -1, backgroundColor: C.accent },
  bars: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, flexDirection: 'row', alignItems: 'center', gap: 1 },
  bar: { flex: 1, borderRadius: 1, minWidth: 1 },
  meter: { width: 70, gap: 3 },
  meterTrack: { height: 4, borderRadius: 2, backgroundColor: C.track, overflow: 'hidden' },
  meterFill: { height: 4 },
  align: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 10, backgroundColor: C.panel },
  alignTitle: { color: C.text, fontSize: 12, fontWeight: '700' },
  alignVal: { color: C.accent, fontSize: 14, fontWeight: '700', minWidth: 64, textAlign: 'center', fontVariant: ['tabular-nums'] },
  transport: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  recBtn: { width: 52, height: 52, borderRadius: 26, borderWidth: 2, borderColor: C.border2, alignItems: 'center', justifyContent: 'center', backgroundColor: C.control },
  recIcon: { width: 22, height: 22, borderRadius: 11, backgroundColor: RED },
  stopIcon: { width: 18, height: 18, borderRadius: 3, backgroundColor: RED },
  timer: { color: C.text, fontSize: 22, fontWeight: '700', fontVariant: ['tabular-nums'] },
  playBtn: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: C.accentFill },
  playIcon: { color: '#fff', fontSize: 16, fontWeight: '700' },
  note: { color: C.muted, fontSize: 12 },
  side: { width: 270, gap: 6, padding: 8, borderRadius: 12, backgroundColor: C.panel },
  tabs: { flexDirection: 'row', gap: 4 },
  tab: { flex: 1, height: 30, borderRadius: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: C.control },
  tabOn: { backgroundColor: C.accentFill },
  tabText: { color: C.muted, fontSize: 12, fontWeight: '700' },
  item: { paddingVertical: 8, paddingHorizontal: 10, borderRadius: 8, backgroundColor: C.card, marginBottom: 6, gap: 2 },
  itemOn: { backgroundColor: C.control, borderWidth: 1, borderColor: C.accentFill },
  itemTitle: { color: C.text, fontSize: 13, fontWeight: '600' },
  empty: { color: C.muted, fontSize: 12, padding: 8, lineHeight: 17 },
  addBtn: { height: 36, borderRadius: 8, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: C.border2, borderStyle: 'dashed' },
  addText: { color: C.accent, fontSize: 13, fontWeight: '700' },
  small: { color: C.faint, fontSize: 11 },
  muted: { color: C.muted, fontSize: 13, textAlign: 'center' },
  line: { color: C.text, fontSize: 13, lineHeight: 19 },
  btn: { height: 30, paddingHorizontal: 10, borderRadius: 8, justifyContent: 'center', backgroundColor: C.control },
  btnOn: { backgroundColor: C.accentFill },
  btnText: { color: C.text, fontSize: 12, fontWeight: '600' },
  sheetBg: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', alignItems: 'center', justifyContent: 'center' },
  sheet: { width: 480, maxWidth: '94%', maxHeight: '94%', backgroundColor: C.panel, borderRadius: 14, padding: 14, gap: 10, borderWidth: 1, borderColor: C.line },
  sheetTitle: { color: C.text, fontSize: 17, fontWeight: '700' },
});
