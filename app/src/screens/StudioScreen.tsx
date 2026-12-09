/**
 * Aba Studio. Seletor no topo com três modos (o escolhido é lembrado ao sair da aba e voltar):
 * - Tomadas: faixa da música (liga na gravação, fone/atraso), formas de onda da música e da tomada, transporte
 *   (gravar, ▶ do que está escolhido na lateral, vídeo, timbre, exportar, apagar); à direita Tomadas | Músicas.
 *   O ▶ grande toca o item da lista aberta: a tomada (mix) em Tomadas, a música em Músicas.
 * - Estudo: a música com A–B (um botão só: marca A, marca B, limpa), velocidade, tom e as ferramentas de
 *   StudySheet (clique/BPM, treino de velocidade, cortar, timbre da música); à direita a lista de músicas.
 * - Looper: LooperView + src/looper/ (o player vira um mixer de camadas).
 * Janelas: fone e atraso (calibração, não precisa de música), vídeo (câmera) e exportar (com o alinhamento e o
 * vídeo da tomada).
 *
 * Captura USB ligada enquanto a aba está aberta (useRecorder); usePlayAlong grava junto, guarda timbre/alinhamento
 * e faz o mix de cada tomada.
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
import { AmpAccess, CalMode, ExportOptions, PlayAlong, TakeMeta, usePlayAlong } from '../player/usePlayAlong';
import { Player, usePlayer, usePlayerPosition } from '../player/usePlayer';
import { usePrefs } from '../prefs/store';
import { CalButton } from '../ui/CalButton';
import { RenameDialog } from '../ui/RenameDialog';
import Svg, { Path } from 'react-native-svg';
import { C } from '../ui/theme';
import { CalibrationModal } from './StudioTestTab';
import { StudyPanel, useSpeedTrainer, useStudy } from './StudySheet';
import { VideoPreview, VideoSheetBody } from '../video/VideoCorner';
import { hasVideo } from '../video/exportVideo';
import { TakeVideo, useTakeVideo } from '../video/useTakeVideo';
import { Looper, SessionInfo, useLooper } from '../looper/useLooper';
import { sessionTitle } from '../looper/model';
import { LooperView, sessionSub } from './LooperView';

const RED = '#F85149';
const LANE_BARS = 160;
const TAKE_BARS = 160;

type Mode = 'takes' | 'study' | 'looper';
type Side = 'takes' | 'songs';
type Panel = null | 'cal' | 'export' | 'video' | 'loops';

/** Lembrados entre montagens: a aba Studio desmonta ao trocar de aba do app. */
let lastMode: Mode = 'takes';
let lastSide: Side = 'takes';
let lastSong: Song | null = null;

const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));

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
  const [side, setSideState] = useState<Side>(lastSide);
  const setSide = async (s: Side) => {
    lastSide = s;
    setSideState(s);
    // o ▶ grande passa a ser da música: para de ouvir a tomada
    if (s === 'songs' && pa.listening) await pa.stopListening();
  };
  const [sel, setSel] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [mode, setModeState] = useState<Mode>(lastMode);
  /** Looper fora do player durante a calibração (ela usa o player para o clique). */
  const [lpHold, setLpHold] = useState(false);
  const lp = useLooper(amp, p.output, mode === 'looper' && !lpHold);
  const setMode = async (m: Mode) => {
    if (m === mode) return;
    if (r.recording) return pa.setNote('Pare a gravação antes de trocar de modo');
    if (pa.listening) await pa.stopListening();
    p.pause(); // trocar de modo para o som que estava tocando
    lastMode = m;
    setModeState(m);
    // saindo do looper: a música volta ao player (o looper o usou como mixer de camadas)
    if (mode === 'looper' && p.song) p.load(p.song).catch(() => {});
  };

  // música escolhida volta ao remontar (o player nativo pode ter sido usado pelo metrônomo da rotina)
  const songSeen = useRef(false);
  useEffect(() => {
    // só depois do 1º valor (p.song começa null antes de recarregar a música lembrada)
    if (p.song || songSeen.current) lastSong = p.song;
    if (p.song) songSeen.current = true;
  }, [p.song]);
  useEffect(() => {
    if (lastSong && lastMode !== 'looper' && !music.shared.length) p.load(lastSong).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // nenhuma tomada escolhida por padrão: só ao tocar nela na lista (tocar de novo tira a seleção)
  const take = r.files.find((f) => f.path === sel && !f.recording) ?? null;

  // música recebida pelo Compartilhar: já carrega
  useEffect(() => {
    if (music.shared.length) {
      p.load(music.shared[0]).catch(() => {});
      music.clearShared();
      setSide('songs');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [music.shared]);

  const calibrate = async (m: CalMode) => {
    setPanel(null);
    if (mode !== 'looper') return pa.calibrate(m);
    setLpHold(true);
    try {
      await sleep(80); // deixa o efeito do looper desmontar
      await lp.whenIdle();
      await pa.calibrate(m, { restore: false });
    } finally {
      setLpHold(false);
    }
  };

  if (!r.available) {
    return (
      <View style={styles.center}>
        <Text style={styles.muted}>O Studio só funciona no app instalado (o Expo Go não tem os módulos de áudio).</Text>
      </View>
    );
  }

  const top = <TopRow r={r} mode={mode} setMode={setMode} />;
  const note = video.status ?? pa.note;
  return (
    <View style={[styles.root, { paddingLeft: 12 + insetLeft, paddingRight: 12 + insetRight }]}>
      {mode === 'looper' ? (
        <LooperView lp={lp} top={top} capturing={r.capturing} canTimbre={!!amp} onCal={() => setPanel('cal')} />
      ) : mode === 'study' ? (
        <>
          <View style={styles.main}>
            {top}
            <StudyMain p={p} pa={pa} study={study} trainer={trainer} canTimbre={!!amp} />
            {!!pa.note && (
              <Text style={styles.note} numberOfLines={2} onPress={() => pa.setNote(null)}>
                {pa.note}
              </Text>
            )}
          </View>
          <SidePanel only="songs" side="songs" setSide={setSide} r={r} p={p} pa={pa} music={music} sel={null} setSel={setSel} />
        </>
      ) : (
        <>
          <View style={styles.main}>
            {top}
            <SongStrip p={p} pa={pa} onCal={() => setPanel('cal')} onPickSong={() => setSide('songs')} />
            <WavePanel r={r} p={p} pa={pa} take={take} focusSong={side === 'songs' || !take} video={video} videoSheet={panel === 'video'} onVideo={() => setPanel('video')} />
            <Transport r={r} p={p} pa={pa} take={take} focusSong={side === 'songs' || !take} meta={take ? pa.metas[take.path] : undefined} canTimbre={!!amp} onExport={() => setPanel('export')} video={video} onVideo={() => setPanel('video')} />
            {!!note && (
              <Text style={styles.note} numberOfLines={2} onPress={() => (video.status ? video.setStatus(null) : pa.setNote(null))}>
                {note}
              </Text>
            )}
          </View>
          <SidePanel side={side} setSide={setSide} r={r} p={p} pa={pa} music={music} sel={take?.path ?? null} setSel={setSel} onLoops={() => setPanel('loops')} onVideo={video.open} />
        </>
      )}

      <Sheet visible={panel === 'cal'} title="Fone e atraso" onClose={() => setPanel(null)} wide>
        <CalPanel pa={pa} onCalibrate={calibrate} blocked={mode === 'looper' && (!lp.canEdit || lp.playing) ? 'Pare o looper para calibrar.' : null} />
      </Sheet>
      <Sheet visible={panel === 'video'} title="Vídeo" onClose={() => setPanel(null)} wide>
        <VideoSheetBody v={video} recording={!!r.recording} />
      </Sheet>
      <Sheet visible={panel === 'export' && !!take} title={take ? `Exportar ${takeTitle(take, pa.metas[take.path])}` : 'Exportar'} onClose={() => setPanel(null)} wide>
        {take && <ExportPanel pa={pa} take={take} meta={pa.metas[take.path]} video={video} />}
      </Sheet>
      <Sheet visible={panel === 'loops'} title="Tocar junto com um loop" onClose={() => setPanel(null)} wide>
        <LoopPicker
          lp={lp}
          music={music}
          onUse={async (song) => {
            await p.load(song);
            setSide('songs');
            setPanel(null);
          }}
        />
      </Sheet>
      <CalibrationModal pa={pa} />
    </View>
  );
}

// ---------------------------------------------------------------- topo

const MODES: { id: Mode; label: string }[] = [
  { id: 'takes', label: 'Tomadas' },
  { id: 'study', label: 'Estudo' },
  { id: 'looper', label: 'Looper' },
];

function TopRow({ r, mode, setMode }: { r: Recorder; mode: Mode; setMode: (m: Mode) => void }) {
  return (
    <View style={styles.row}>
      <View style={styles.modeSeg} accessibilityRole="tablist">
        {MODES.map((m) => (
          <Pressable key={m.id} onPress={() => setMode(m.id)} style={[styles.modeItem, mode === m.id && styles.tabOn]} accessibilityRole="tab" accessibilityState={{ selected: mode === m.id }}>
            <Text style={[styles.tabText, mode === m.id && { color: '#fff' }]}>{m.label}</Text>
          </Pressable>
        ))}
      </View>
      {r.recording && <Text style={styles.recLabel}>● gravando</Text>}
    </View>
  );
}

// ---------------------------------------------------------------- faixa da música (Tomadas)

/** Música da tomada: liga/desliga na gravação, nome (toque = lista de músicas), fone/atraso. */
function SongStrip({ p, pa, onCal, onPickSong }: { p: Player; pa: PlayAlong; onCal: () => void; onPickSong: () => void }) {
  const st = p.state;
  const extras: string[] = [];
  if (p.song) {
    const sp = Math.round((st?.speed ?? 1) * 100);
    if (sp !== 100) extras.push(`vel ${sp}%`);
    if (st?.pitch) extras.push(`tom ${st.pitch > 0 ? '+' : ''}${st.pitch}`);
    if (st?.loop?.enabled) extras.push('loop A–B');
    if (p.click.enabled) extras.push(`clique ${p.click.bpm}`);
  }
  return (
    <View style={[styles.strip, styles.row]}>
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
            ? [formatTime(framesToMs(st?.durationFrames ?? 0)), pa.withMusic ? 'toca ao gravar' : 'desligada na gravação', ...extras].join(' · ')
            : 'a gravação fica só com a guitarra'}
        </Text>
      </Pressable>
      <CalButton delayMs={pa.delay ? pa.delay.delayMs : null} onPress={onCal} />
    </View>
  );
}

// ---------------------------------------------------------------- Estudo

function StudyMain({ p, pa, study, trainer, canTimbre }: {
  p: Player; pa: PlayAlong; study: ReturnType<typeof useStudy>; trainer: ReturnType<typeof useSpeedTrainer>; canTimbre: boolean;
}) {
  const st = p.state;
  const loaded = pa.loaded && !pa.listening;
  const dur = st?.durationFrames ?? 0;
  const loop = st?.loop;
  const region = loop && loop.b > loop.a && dur > 0 ? { a: loop.a / dur, b: loop.b / dur, on: loop.enabled } : null;
  const songPeaks = useSongPeaks(p.song, !!st?.loaded);
  const speedPct = Math.round((st?.speed ?? 1) * 100);
  const pitch = st?.pitch ?? 0;
  return (
    <>
      <View style={styles.strip}>
        <View style={styles.row}>
          <Pressable onPress={p.toggle} disabled={!loaded} style={[styles.playBtn, !loaded && { opacity: 0.35 }]} accessibilityLabel={st?.playing ? 'Pausar a música' : 'Tocar a música'}>
            <Text style={styles.playIcon}>{st?.playing ? '❚❚' : '▶'}</Text>
          </Pressable>
          <View style={{ flex: 1 }}>
            <Text style={styles.songName} numberOfLines={1}>{p.song ? p.song.title : 'Escolha uma música na lista'}</Text>
            {p.song && <SongTime dur={dur} />}
          </View>
        </View>
        <SongLane peaks={songPeaks} region={region} dur={dur} disabled={!loaded} onSeek={(f) => p.seekMs(framesToMs(f * dur))} tall />
        <View style={styles.row}>
          <ABButton p={p} disabled={!loaded} />
          <Stepper label="vel" text={`${speedPct}%`} onMinus={() => p.setSpeed(Math.max(50, speedPct - 5))} onPlus={() => p.setSpeed(Math.min(150, speedPct + 5))} onReset={() => p.setSpeed(100)} disabled={!loaded} />
          <Stepper label="tom" text={`${pitch > 0 ? '+' : ''}${pitch}`} onMinus={() => p.setPitch(Math.max(-6, pitch - 1))} onPlus={() => p.setPitch(Math.min(6, pitch + 1))} onReset={() => p.setPitch(0)} disabled={!loaded} />
        </View>
      </View>
      <ScrollView style={[styles.strip, { flex: 1 }]} contentContainerStyle={{ paddingBottom: 8 }}>
        <StudyPanel p={p} study={study} trainer={trainer} canTimbre={canTimbre} />
      </ScrollView>
    </>
  );
}

function SongTime({ dur }: { dur: number }) {
  const pos = usePlayerPosition();
  return (
    <Text style={styles.small}>
      {formatTime(pos?.positionMs ?? 0)} / {formatTime(framesToMs(dur))}
    </Text>
  );
}

/**
 * Trecho A–B com um botão só: "Marcar A" (posição atual) → "Marcar B" (liga o loop) → "Limpar A–B".
 * Com um A–B lembrado e desligado, um toque longo religa.
 */
function ABButton({ p, disabled }: { p: Player; disabled: boolean }) {
  const [pendingA, setPendingA] = useState<number | null>(null);
  const loop = p.state?.loop;
  const songId = p.song?.id;
  useEffect(() => setPendingA(null), [songId]);
  const cur = () => KatanaPlayer?.getClock().frame ?? 0;
  let label: string;
  let onPress: () => void;
  if (loop?.enabled) {
    label = 'Limpar A–B';
    onPress = () => p.setLoop(false, loop.a, loop.b);
  } else if (pendingA != null) {
    label = 'Marcar B';
    onPress = () => {
      const b = cur();
      if (b - pendingA < PLAYER_RATE / 2) return; // B antes de A (ou colado): espera
      p.setLoop(true, pendingA, b);
      setPendingA(null);
    };
  } else {
    label = 'Marcar A';
    onPress = () => setPendingA(cur());
  }
  const canRestore = !loop?.enabled && pendingA == null && !!loop && loop.b - loop.a >= PLAYER_RATE / 2;
  return (
    <Pressable
      onPress={onPress}
      onLongPress={canRestore ? () => p.setLoop(true, loop!.a, loop!.b) : undefined}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityHint={canRestore ? 'Toque longo religa o último A–B' : undefined}
      style={[styles.btn, (loop?.enabled || pendingA != null) && styles.btnOn, { minWidth: 104, alignItems: 'center' }, disabled && { opacity: 0.4 }]}
    >
      <Text style={[styles.btnText, (loop?.enabled || pendingA != null) && { color: '#fff' }]}>{label}</Text>
    </Pressable>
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

function WavePanel({ r, p, pa, take, focusSong, video, videoSheet, onVideo }: {
  r: Recorder; p: Player; pa: PlayAlong; take: RecordingFile | null; focusSong: boolean; video: TakeVideo; videoSheet: boolean; onVideo: () => void;
}) {
  const songPeaks = useSongPeaks(p.song, !!p.state?.loaded);
  const takePeaks = useTakePeaks(take);
  const live = useLivePeaks(r);
  const large = usePrefs().videoPreview === 'large';
  const rec = !!r.recording;
  const st = p.state;
  const loop = st?.loop;
  const dur = st?.durationFrames ?? 0;
  const region = loop && loop.b > loop.a && dur > 0 ? { a: loop.a / dur, b: loop.b / dur, on: loop.enabled } : null;
  let title: string;
  if (rec) title = pa.withMusic && p.song ? `Gravando com "${p.song.title}"` : 'Gravando';
  else if (pa.listening) title = take ? `Ouvindo ${takeTitle(take, pa.metas[take.path])}` : 'Ouvindo';
  else if (focusSong && p.song) title = p.song.title;
  else if (take && !focusSong) title = takeTitle(take, pa.metas[take.path]);
  else title = r.capturing ? 'Pronto para gravar' : 'Amp desconectado';
  return (
    <View style={[styles.wave, styles.waveRow]}>
      <View style={{ flex: 1, gap: 4 }}>
        <View style={[styles.row, { gap: 8 }]}>
          <Text style={[styles.waveTitle, { flex: 1 }, rec && { color: RED }]} numberOfLines={1}>{title}</Text>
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
            <Text style={[styles.small, { margin: 'auto' }]}>{r.capturing ? 'Toque no botão vermelho e toque a guitarra.' : 'Conecte o amp pelo USB para gravar.'}</Text>
          )}
        </View>
      </View>
      <VideoPreview v={video} hidden={videoSheet} variant={large ? 'side' : 'corner'} onPress={onVideo} />
    </View>
  );
}

export function SongLane({ peaks, region, dur, disabled, onSeek, tall }: { peaks: number[]; region: { a: number; b: number; on: boolean } | null; dur: number; disabled: boolean; onSeek: (f: number) => void; tall?: boolean }) {
  const onPress = useSeekPress(onSeek, 1);
  return (
    <Pressable
      ref={onPress.ref}
      style={[styles.lane, tall && { height: 64 }]}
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

function Transport({ r, p, pa, take, focusSong, meta, canTimbre, onExport, video, onVideo }: {
  r: Recorder; p: Player; pa: PlayAlong; take: RecordingFile | null; focusSong: boolean; meta?: TakeMeta; canTimbre: boolean;
  onExport: () => void; video: TakeVideo; onVideo: () => void;
}) {
  const rec = !!r.recording;
  const listening = !!take && pa.listening === take.mixPath;
  const songPlaying = focusSong && !!p.state?.playing && !pa.listening;
  const pos = usePlayerPositionIf(listening || (focusSong && !!p.song));
  let big: string;
  let small: string;
  if (rec) {
    big = formatClock(r.level?.recSeconds ?? 0);
    small = 'gravando';
  } else if (focusSong) {
    big = formatClock((pos?.positionMs ?? 0) / 1000);
    small = p.song ? `de ${formatClock(framesToMs(p.state?.durationFrames ?? 0) / 1000)} · música` : 'sem música';
  } else if (listening && pos) {
    big = formatClock(pos.positionMs / 1000);
    small = `de ${formatClock(take!.seconds)}`;
  } else {
    big = formatClock(take?.seconds ?? 0);
    small = take ? 'tomada' : '';
  }
  const canPlay = focusSong ? pa.loaded && !pa.listening && !rec : !!take && !take.recording && !rec && pa.mixing !== take.path;
  const playing = focusSong ? songPlaying : listening;
  const takeOff = !take || take.recording || rec;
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
      <View style={{ minWidth: 78 }}>
        <Text style={[styles.timer, rec && { color: RED }]}>{big}</Text>
        <Text style={styles.small} numberOfLines={1}>{small}</Text>
      </View>
      <Pressable
        onPress={() => (focusSong ? p.toggle() : take && pa.listen(take))}
        disabled={!canPlay}
        style={[styles.playBtn, !canPlay && { opacity: 0.35 }]}
        accessibilityLabel={focusSong ? (playing ? 'Pausar a música' : 'Tocar a música') : playing ? 'Parar' : 'Ouvir tomada'}
      >
        <Text style={styles.playIcon}>{playing ? (focusSong ? '❚❚' : '■') : '▶'}</Text>
      </Pressable>
      {!focusSong && take && pa.mixing === take.path && <Text style={styles.small}>preparando…</Text>}
      <View style={{ flex: 1 }} />
      {video.available && (
        <IconBtn icon="camera" label={video.enabled ? 'Vídeo ligado' : 'Vídeo'} on={video.enabled} onPress={onVideo} disabled={video.recordingVideo} />
      )}
      <IconBtn icon="export" label="Exportar" onPress={onExport} disabled={focusSong || takeOff} />
      <IconBtn
        icon="trash"
        label="Apagar tomada"
        danger
        disabled={focusSong || !take || rec}
        onPress={() =>
          take &&
          Alert.alert('Apagar tomada?', takeTitle(take, meta) + ' (e o mix)', [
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
function AlignSection({ pa, take, meta }: { pa: PlayAlong; take: RecordingFile; meta: TakeMeta }) {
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
  const listening = !!take.mixPath && pa.listening === take.mixPath;
  return (
    <View style={{ gap: 8 }}>
      <Text style={styles.small}>
        Música × guitarra. Ouça e ajuste se a música parecer adiantada ou atrasada (+ atrasa a música). Atraso total:{' '}
        {busy ? 'refazendo o mix…' : `${Math.round(meta.baseDelayMs + val)} ms`}
      </Text>
      <View style={styles.row}>
        <SmallBtn label={listening ? '■ Parar' : '▶ Ouvir'} onPress={() => pa.listen(take)} disabled={busy} on={listening} />
        <SmallBtn label="−10" onPress={() => change(val - 10)} />
        <SmallBtn label="−1" onPress={() => change(val - 1)} />
        <Text style={styles.alignVal} onPress={() => change(0)} accessibilityLabel="Ajuste fino; toque para zerar">
          {val > 0 ? '+' : ''}
          {val} ms
        </Text>
        <SmallBtn label="+1" onPress={() => change(val + 1)} />
        <SmallBtn label="+10" onPress={() => change(val + 10)} />
      </View>
      <SmallBtn label="Usar este atraso no fone" onPress={() => pa.applyNudgeToOutput(take)} disabled={val === 0 || busy} />
    </View>
  );
}

function usePlayerPositionIf(on: boolean) {
  const pos = usePlayerPosition();
  return on ? pos : null;
}

// ---------------------------------------------------------------- lateral

function SidePanel({
  side, setSide, r, p, pa, music, sel, setSel, only, onLoops, onVideo,
}: {
  side: Side; setSide: (s: Side) => void; r: Recorder; p: Player; pa: PlayAlong; music: MusicStore;
  sel: string | null; setSel: (p: string | null) => void; only?: 'songs'; onLoops?: () => void; onVideo?: (path: string) => void;
}) {
  const songs = useMemo(() => searchSongs(music.lib, ''), [music.lib]);
  const takes = r.files;
  const [renaming, setRenaming] = useState<{ kind: 'song'; s: Song } | { kind: 'take'; f: RecordingFile; title: string } | null>(null);
  const songMenu = (s: Song) =>
    Alert.alert(s.title, undefined, [
      { text: 'Renomear', onPress: () => setRenaming({ kind: 'song', s }) },
      {
        text: 'Apagar',
        style: 'destructive',
        onPress: () =>
          Alert.alert('Apagar música?', `${s.title}\n(o arquivo copiado para o app também é apagado)`, [
            { text: 'Cancelar', style: 'cancel' },
            { text: 'Apagar', style: 'destructive', onPress: () => music.remove(s.id) },
          ]),
      },
      { text: 'Cancelar', style: 'cancel' },
    ]);
  return (
    <View style={styles.side}>
      <RenameDialog
        heading={renaming?.kind === 'take' ? 'Renomear tomada' : 'Renomear música'}
        initial={renaming ? (renaming.kind === 'song' ? renaming.s.title : renaming.title) : null}
        allowEmpty={renaming?.kind === 'take'}
        emptyHint="Nome (vazio = data e hora)"
        onClose={() => setRenaming(null)}
        onSave={(t) => {
          if (renaming?.kind === 'song') music.update(renaming.s.id, { title: t });
          else if (renaming?.kind === 'take') pa.renameTake(renaming.f, t);
          setRenaming(null);
        }}
      />
      {only ? (
        <Text style={styles.sideTitle}>Músicas · {songs.length}</Text>
      ) : (
      <View style={styles.tabs} accessibilityRole="tablist">
        {(['takes', 'songs'] as const).map((id) => (
          <Pressable key={id} onPress={() => setSide(id)} style={[styles.tab, side === id && styles.tabOn]} accessibilityRole="tab" accessibilityState={{ selected: side === id }}>
            <Text style={[styles.tabText, side === id && { color: '#fff' }]}>
              {id === 'takes' ? `Tomadas · ${takes.length}` : `Músicas · ${songs.length}`}
            </Text>
          </Pressable>
        ))}
      </View>
      )}
      {side === 'takes' && !only ? (
        <FlatList
          data={takes}
          keyExtractor={(f) => f.path}
          ListEmptyComponent={<Text style={styles.empty}>Nenhuma tomada ainda. Cada gravação guarda junto o timbre e a música usados.</Text>}
          renderItem={({ item }) => {
            const m = pa.metas[item.path];
            const on = item.path === sel;
            return (
              <Pressable style={[styles.item, on && styles.itemOn]} onPress={() => {
                  // trocar/tirar a seleção para de ouvir a tomada que estava tocando
                  if (pa.listening) pa.stopListening();
                  setSel(on ? null : item.path);
                }}
                onLongPress={() => {
                  if (!item.syncPath) return Alert.alert('Tomada antiga', 'Esta tomada foi gravada antes do app guardar os dados dela (nome, timbre).');
                  Alert.alert(takeTitle(item, m), undefined, [
                    { text: 'Renomear', onPress: () => setRenaming({ kind: 'take', f: item, title: m?.title ?? '' }) },
                    ...(m?.hasTimbre ? [{ text: `Usar o timbre${m.timbreName ? ` "${m.timbreName}"` : ''}`, onPress: () => pa.useTimbre(item) }] : []),
                    { text: 'Cancelar', style: 'cancel' as const },
                  ]);
                }}
                disabled={item.recording}>
                <View style={[styles.row, { gap: 6, alignItems: 'flex-start' }]}>
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={styles.itemTitle} numberOfLines={1}>{takeTitle(item, m)}</Text>
                    <Text style={styles.small} numberOfLines={2}>{takeSub(item, m)}</Text>
                  </View>
                  <View style={{ alignItems: 'flex-end', gap: 4 }}>
                    <Text style={styles.small}>{item.recording ? '● gravando' : formatClock(item.seconds)}</Text>
                    {!!item.videoPath && !item.recording && onVideo && (
                      <Pressable onPress={() => onVideo(item.videoPath!)} style={styles.vidPill} hitSlop={6} accessibilityLabel="Ver o vídeo da tomada">
                        <Text style={styles.vidPillText}>▶ vídeo</Text>
                      </Pressable>
                    )}
                  </View>
                </View>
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
                  onPress={() => {
                    if (pa.listening) return;
                    // tocar de novo na música escolhida tira a seleção: a gravação fica só com a guitarra
                    if (on) p.unload();
                    else p.load(item).catch(() => {});
                  }}
                  onLongPress={() => songMenu(item)}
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
          <View style={[styles.row, { gap: 6 }]}>
            <Pressable style={[styles.addBtn, { flex: 1 }]} onPress={() => music.pick().catch((e) => p.setError(String(e)))} disabled={!!music.importing}>
              <Text style={styles.addText}>+ Música</Text>
            </Pressable>
            {onLoops && (
              <Pressable style={[styles.addBtn, { flex: 1 }]} onPress={onLoops}>
                <Text style={styles.addText}>+ Loop</Text>
              </Pressable>
            )}
          </View>
        </>
      )}
    </View>
  );
}

/**
 * Sessões do looper para tocar junto em Tomadas: tocar = mix das camadas (repetido até ~2 min) vira música e é
 * carregado; de novo = atualiza a mesma música (o loop pode ter ganhado camadas). Renomear = nome da sessão.
 */
function LoopPicker({ lp, music, onUse }: { lp: Looper; music: MusicStore; onUse: (s: Song) => Promise<void> }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<{ dir: string; title: string } | null>(null);
  useEffect(() => {
    lp.refreshSessions();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const list = lp.sessions.filter((x) => (x.layers ?? 1) > 0 && (x.length ?? 1) > 0);
  const use = async (x: SessionInfo) => {
    setBusy(x.dir);
    setErr(null);
    try {
      const r = await lp.renderSession(x.dir);
      console.log('[loop→música] mix ok', r.path, r.repeats, r.session.length);
      const bpm = r.session.settings.mode === 'bars' ? r.session.settings.bpm : null;
      const song = await music.fromLoop(x.dir, r.path, r.title, bpm);
      console.log('[loop→música] importada', JSON.stringify(song));
      await onUse(song);
    } catch (e) {
      console.log('[loop→música] erro', e instanceof Error ? e.stack : String(e));
      setErr('Erro: ' + (e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(null);
    }
  };
  return (
    <View style={{ gap: 8, maxHeight: 290 }}>
      <RenameDialog
        heading="Renomear loop"
        initial={renaming?.title ?? null}
        allowEmpty
        emptyHint="Nome (vazio = data e hora)"
        onClose={() => setRenaming(null)}
        onSave={(t) => {
          if (renaming) lp.renameSession(renaming.dir, t);
          setRenaming(null);
        }}
      />
      <Text style={styles.small}>
        O mix das camadas (com volume, mudo e solo) entra em Músicas, repetido até uns 2 minutos, com o BPM do loop para o
        clique. Escolher o mesmo loop de novo atualiza a música.
      </Text>
      <FlatList
        data={list}
        keyExtractor={(x) => x.dir}
        ListEmptyComponent={<Text style={styles.empty}>Nenhum loop com camadas. Grave no modo Looper.</Text>}
        renderItem={({ item }) => {
          const title = sessionTitle(item.name, item.title);
          const exists = music.lib.songs.some((s) => s.sourceName === `loop:${item.dir}`);
          return (
            <View style={[styles.item, styles.row]}>
              <Pressable style={{ flex: 1 }} onPress={() => use(item)} disabled={!!busy}>
                <Text style={styles.itemTitle} numberOfLines={1}>{title}</Text>
                <Text style={styles.small} numberOfLines={1}>
                  {busy === item.dir ? 'preparando o mix…' : sessionSub(item) + (exists ? ' · já em Músicas' : '')}
                </Text>
              </Pressable>
              <SmallBtn label="Renomear" onPress={() => setRenaming({ dir: item.dir, title: item.title ?? '' })} disabled={!!busy} />
              <SmallBtn label={exists ? 'Atualizar' : 'Usar'} on onPress={() => use(item)} disabled={!!busy} />
            </View>
          );
        }}
      />
      {!!err && <Text style={[styles.line, { color: RED }]}>{err}</Text>}
    </View>
  );
}

/** "take_20261207_175025.wav" → "Tomada 07/12 17:50". */
export function takeTitle(f: RecordingFile, meta?: TakeMeta): string {
  if (meta?.title) return meta.title;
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
        <View style={[styles.sheet, wide && { width: 760 }, full && { height: '92%' }]}>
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

function CalPanel({ pa, onCalibrate, blocked }: { pa: PlayAlong; onCalibrate: (m: CalMode) => void; blocked: string | null }) {
  const off = !pa.canCalibrate || !!blocked;
  return (
    <View style={{ gap: 12 }}>
      <Text style={styles.line}>
        A música e o clique saem em <Text style={{ fontWeight: '700' }}>{pa.outputLabel}</Text>; a guitarra, no alto-falante do amp.
        Atraso descontado nas gravações:{' '}
        <Text style={{ fontWeight: '700', color: pa.delay ? C.accent : C.warn }}>
          {pa.delay ? `${Math.round(pa.delay.delayMs)} ms (±${Math.round(pa.delay.spreadMs)})` : 'ainda não calibrado'}
        </Text>
      </Text>
      <View style={[styles.row, { alignItems: 'stretch', gap: 10 }]}>
        <View style={styles.calCard}>
          <Text style={styles.alignTitle}>Fone no captador (recomendado)</Text>
          <Text style={styles.small}>
            Encoste o fone no captador, abafe as cordas e não toque: o captador ouve o clique. Mede só os aparelhos, com
            precisão de poucos ms.
          </Text>
          <View style={{ flex: 1 }} />
          <SmallBtn label="Calibrar (~20 s)" on onPress={() => onCalibrate('captador')} disabled={off} />
        </View>
        <View style={styles.calCard}>
          <Text style={styles.alignTitle}>Tocando junto</Text>
          <Text style={styles.small}>
            Notas curtas e abafadas junto com o clique. Inclui o seu tempo de mão, que varia 10–30 ms de nota para nota: a
            variação maior é normal.
          </Text>
          <View style={{ flex: 1 }} />
          <SmallBtn label="Calibrar (~19 s)" onPress={() => onCalibrate('tocar')} disabled={off} />
        </View>
      </View>
      <Text style={styles.small}>
        {blocked ??
          (pa.canCalibrate
            ? 'Não precisa de música: o teste toca só o clique, depois de 8 s para o fone Bluetooth estabilizar. Cada fone guarda o seu atraso.'
            : 'Para calibrar: amp conectado e nada gravando ou tocando.')}
      </Text>
    </View>
  );
}

const GAINS = [0, 0.25, 0.5, 0.75, 1];

function ExportPanel({ pa, take, meta, video }: { pa: PlayAlong; take: RecordingFile; meta?: TakeMeta; video: TakeVideo }) {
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
  const vid = !!take.videoPath;
  return (
    <ScrollView style={{ maxHeight: 290 }} contentContainerStyle={[styles.row, { alignItems: 'flex-start', gap: 16 }]}>
    {(meta?.canMix || vid) && (
      <View style={{ flex: 1, gap: 14 }}>
        {meta?.canMix && (
          <View style={{ gap: 6 }}>
            <Text style={styles.alignTitle}>Alinhamento</Text>
            <AlignSection pa={pa} take={take} meta={meta} />
          </View>
        )}
        {vid && (
          <View style={{ gap: 6 }}>
            <Text style={styles.alignTitle}>Vídeo da tomada</Text>
            <SmallBtn label="▶ Ver o vídeo" onPress={() => video.open(take.videoPath!)} />
          </View>
        )}
      </View>
    )}
    <View style={{ flex: 1, gap: 10 }}>
      <Text style={styles.alignTitle}>Exportar</Text>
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
    </ScrollView>
  );
}

type IconName = 'camera' | 'export' | 'trash';
const ICON_PATHS: Record<IconName, string[]> = {
  camera: ['M23 7l-7 5 7 5V7z', 'M3 5h11a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z'],
  export: ['M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7', 'M16 6l-4-4-4 4', 'M12 2v13'],
  trash: ['M3 6h18', 'M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2', 'M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6', 'M10 11v6', 'M14 11v6'],
};

function IconBtn({ icon, label, onPress, disabled, on, danger }: { icon: IconName; label: string; onPress: () => void; disabled?: boolean; on?: boolean; danger?: boolean }) {
  const color = on ? '#fff' : danger ? RED : C.text;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled, selected: on }}
      style={[styles.iconBtn, on && styles.btnOn, disabled && { opacity: 0.35 }]}
    >
      <Svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
        {ICON_PATHS[icon].map((d) => (
          <Path key={d} d={d} />
        ))}
      </Svg>
    </Pressable>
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
  modeSeg: { flexDirection: 'row', height: 32, borderRadius: 8, overflow: 'hidden', backgroundColor: C.control },
  modeItem: { paddingHorizontal: 16, justifyContent: 'center' },
  recLabel: { color: RED, fontSize: 12, fontWeight: '700' },
  strip: { gap: 6, padding: 8, borderRadius: 12, backgroundColor: C.panel },
  ledBtn: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: C.control },
  led: { width: 12, height: 12, borderRadius: 6 },
  songName: { color: C.text, fontSize: 14, fontWeight: '700' },
  stepper: { flexDirection: 'row', alignItems: 'center', height: 30, borderRadius: 8, backgroundColor: C.control },
  stepBtn: { width: 28, height: 30, alignItems: 'center', justifyContent: 'center' },
  stepText: { color: C.text, fontSize: 16, fontWeight: '700' },
  stepVal: { color: C.text, fontSize: 12, fontWeight: '700', minWidth: 52, textAlign: 'center', fontVariant: ['tabular-nums'] },
  wave: { flex: 1, minHeight: 90, gap: 4, padding: 8, borderRadius: 12, backgroundColor: C.panel },
  waveRow: { flexDirection: 'row', gap: 8 },
  waveTitle: { color: C.text, fontSize: 13, fontWeight: '700' },
  lane: { height: 28, borderRadius: 4, backgroundColor: C.card, overflow: 'hidden' },
  region: { position: 'absolute', top: 0, bottom: 0, backgroundColor: 'rgba(31,111,235,0.25)', borderLeftWidth: 1, borderRightWidth: 1, borderColor: C.accentFill },
  cursor: { position: 'absolute', top: 0, bottom: 0, width: 2, marginLeft: -1, backgroundColor: C.accent },
  bars: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, flexDirection: 'row', alignItems: 'center', gap: 1 },
  bar: { flex: 1, borderRadius: 1, minWidth: 1 },
  meter: { width: 70, gap: 3 },
  meterTrack: { height: 4, borderRadius: 2, backgroundColor: C.track, overflow: 'hidden' },
  meterFill: { height: 4 },
  vidPill: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 10, backgroundColor: C.accentFill },
  vidPillText: { color: '#fff', fontSize: 11, fontWeight: '700' },
  calCard: { flex: 1, gap: 6, padding: 10, borderRadius: 10, backgroundColor: C.card },
  sideTitle: { color: C.text, fontSize: 13, fontWeight: '700', paddingHorizontal: 4, paddingVertical: 6 },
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
  iconBtn: { width: 44, height: 40, borderRadius: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: C.control },
  btnText: { color: C.text, fontSize: 12, fontWeight: '600' },
  sheetBg: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', alignItems: 'center', justifyContent: 'center' },
  sheet: { width: 480, maxWidth: '94%', maxHeight: '94%', backgroundColor: C.panel, borderRadius: 14, padding: 14, gap: 10, borderWidth: 1, borderColor: C.line },
  sheetTitle: { color: C.text, fontSize: 17, fontWeight: '700' },
});
