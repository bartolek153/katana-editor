/**
 * Tocar junto: grava a guitarra (captura USB) enquanto a música toca no fone e guarda o alinhamento
 * (`<tomada>.sync.json`); mede o atraso a compensar (calibração com o clique) e mistura tomada + música
 * (`<tomada>_mix.wav`, nativo). A matemática está em takeSync.ts / clock.ts / calibration.ts.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { KatanaPlayer, OutputInfo, PLAYER_RATE } from '../../modules/katana-player';
import { KatanaUsb, RecordingFile, RecordingLayout, RecordingResult } from '../../modules/katana-usb';
import { Recorder } from '../audio/useRecorder';
import { SyncDelay } from '../prefs/model';
import { setPref, usePrefs } from '../prefs/store';
import { ClockLog } from './clock';
import { fitClock, fittedClickTimesNs } from './clockFit';
import { TakeCalibration, TakeCalibrationOptions, calibrateFromTake, mixProblem, takeMap } from './takeSync';
import { Player } from './usePlayer';

const OUTPUT_LABEL: Record<OutputInfo['type'], string> = {
  bluetooth: 'Fone Bluetooth', speaker: 'Alto-falante', wired: 'Fone com fio', usb: 'USB', other: 'Outra saída',
};

/** Chave da saída de áudio para lembrar o atraso calibrado (cada fone Bluetooth tem o seu). */
export function outputKey(o: OutputInfo | null): string {
  return o ? `${o.type}:${o.name ?? ''}` : 'desconhecida';
}
export function outputLabel(o: OutputInfo | null): string {
  if (!o) return 'saída desconhecida';
  return o.name && o.type === 'bluetooth' ? `${OUTPUT_LABEL[o.type]} (${o.name})` : OUTPUT_LABEL[o.type];
}

/**
 * Calibração, dois modos:
 * - 'captador': o fone encostado no captador da guitarra (o captador pega o campo magnético do alto-falante
 *   do fone). Mede só o atraso dos aparelhos (fone + captura USB), sem o tempo de reação: é o que importa
 *   para alinhar a tomada com o que se ouviu. Sinal fraco: limiares baixos, todos os cliques valem.
 * - 'tocar': tocar uma nota abafada junto com o clique (4 de contagem + 8). Inclui o costume de quem toca.
 */
export type CalMode = 'captador' | 'tocar';
/**
 * Clique de cada modo. No captador são 40 cliques (20 s): no fone BT o atraso cai ~20 ms nos primeiros 8 s
 * depois do play (07/12) e o log mostra a curva (`pairs`) para ver onde estabiliza.
 */
export const CAL_PLAN: Record<CalMode, { bpm: number; countIn: number; beats: number }> = {
  tocar: { bpm: 90, countIn: 4, beats: 8 },
  captador: { bpm: 120, countIn: 0, beats: 40 },
};
const CAL_COUNT_IN = CAL_PLAN.tocar.countIn;
const CAL_OPTS: Record<CalMode, TakeCalibrationOptions> = {
  tocar: { skipClicks: CAL_COUNT_IN, delay: { minMs: -150 } },
  captador: { skipClicks: 0, onset: { minLevel: 1e-5, aboveFloor: 6, rise: 2 }, delay: { minMs: -200, maxMs: 500 } },
};
const CAL_HOP = 48; // envoltória em blocos de 1 ms
const MUSIC_GAIN = 0.5; // música −6 dB no mix (a tomada fica como saiu do amp)

export type SyncFile = {
  version: 1;
  song: { id: string; file: string; title: string };
  delayMs: number;
  calibrated: boolean;
  output: string;
  outputLabel: string;
  pitch: number;
  startNs: number;
  endNs: number;
  frames: number;
  musicStartFrame: number | null;
  playingFraction: number;
  speeds: number[];
  jumps: number;
  mixProblem: string | null;
  /** Âncoras do relógio do player em volta da tomada (para refazer o mapa com outro atraso). */
  log: ClockLog;
};

export type CalibState =
  | { phase: 'idle' }
  | { phase: 'running'; startedAt: number; beatMs: number; mode: CalMode; countIn: number; beats: number }
  | { phase: 'analyzing' }
  | { phase: 'done'; result: TakeCalibration; output: string; mode: CalMode }
  | { phase: 'error'; message: string };

type Armed = { path: string; song: SyncFile['song']; delay: SyncDelay | null; output: OutputInfo | null; pitch: number; startedMusic: boolean };

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
export const syncPathOf = (wav: string) => wav.replace(/\.wav$/, '.sync.json');
export const mixPathOf = (wav: string) => wav.replace(/\.wav$/, '_mix.wav');
const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));

export function usePlayAlong(r: Recorder, p: Player) {
  const delays = usePrefs().syncDelays;
  const key = outputKey(p.output);
  const delay: SyncDelay | null = delays[key] ?? null;
  const [withMusic, setWithMusic] = useState(true);
  const [calib, setCalib] = useState<CalibState>({ phase: 'idle' });
  const [mixing, setMixing] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const armed = useRef<Armed | null>(null);
  /** Mix tocando no player (no lugar da música) e como voltar à música depois. */
  const [listening, setListening] = useState<string | null>(null);
  const listenBack = useRef<{ song: Player['song']; frame: number; click: Player['click'] } | null>(null);
  const cancelCal = useRef(false);

  const loaded = !!p.state?.loaded && !!p.song;

  /** Para de ouvir o mix e põe a música de volta no player, onde estava. */
  const stopListening = useCallback(async () => {
    const back = listenBack.current;
    listenBack.current = null;
    setListening(null);
    if (!KatanaPlayer || !back) return;
    KatanaPlayer.pause();
    if (back.song) {
      try {
        await p.load(back.song);
        KatanaPlayer.seek(back.frame);
      } catch (e) {
        setNote('Não consegui voltar à música: ' + msg(e));
      }
    } else {
      KatanaPlayer.unload();
    }
    p.setClick(back.click);
  }, [p]);

  /** Toca o `_mix.wav` de uma tomada no player (a música sai e volta ao parar). */
  const listen = useCallback(async (f: RecordingFile) => {
    const P = KatanaPlayer;
    if (!P || !f.mixPath) return;
    if (listening === f.mixPath) return stopListening();
    if (!listenBack.current) listenBack.current = { song: p.song, frame: P.getClock().frame, click: p.click };
    try {
      P.pause();
      await P.loadFile(f.mixPath);
      P.setClick(false, p.click.bpm, p.click.beatsPerBar, p.click.beatFrame, p.click.volume);
      P.seek(0);
      if (!P.play()) throw new Error('o Android negou o áudio');
      setListening(f.mixPath);
    } catch (e) {
      setNote('Ouvir: ' + msg(e));
      await stopListening();
    }
  }, [p, listening, stopListening]);

  /** Grava; com "tocar junto" e música carregada, solta a música junto. */
  const record = useCallback(
    async (layout: RecordingLayout) => {
      if (listenBack.current) await stopListening();
      const rec = await r.record(layout);
      if (!rec || !p.song || !p.state?.loaded) return;
      const startMusic = withMusic && !p.state.playing;
      armed.current = {
        path: rec.path, song: { id: p.song.id, file: p.song.file, title: p.song.title }, delay,
        output: p.output, pitch: p.state.pitch, startedMusic: startMusic,
      };
      if (startMusic) p.play();
    },
    [r, p, withMusic, delay, stopListening],
  );

  // a tomada terminou (Parar, amp desconectado, erro): guarda o alinhamento e para a música que soltamos
  const finish = useCallback(async (a: Armed, res: RecordingResult) => {
    if (a.startedMusic) p.pause();
    if (!res.path || res.startNs == null || res.endNs == null || !KatanaPlayer) {
      if (res.path) setNote('Tomada sem marca de tempo: não deu para alinhar com a música');
      return;
    }
    const delayMs = a.delay?.delayMs ?? 0;
    const log = KatanaPlayer.getClockLog(res.startNs - delayMs * 1e6 - 3e9);
    const info = takeMap(log, res.startNs, res.endNs, res.frames, delayMs);
    if (info.playingFraction === 0) return; // gravou sem música
    const sync: SyncFile = {
      version: 1, song: a.song, delayMs, calibrated: !!a.delay, output: outputKey(a.output), outputLabel: outputLabel(a.output),
      pitch: a.pitch, startNs: res.startNs, endNs: res.endNs, frames: res.frames, musicStartFrame: info.musicStartFrame,
      playingFraction: info.playingFraction, speeds: info.speeds, jumps: info.jumps, mixProblem: mixProblem(info, a.pitch),
      log: trimLog(log, res.endNs + 1e9),
    };
    try {
      if (!KatanaUsb) throw new Error('módulo USB indisponível');
      await KatanaUsb.writeSyncFile(syncPathOf(res.path), JSON.stringify(sync));
      setNote(
        `Alinhada com "${a.song.title}"` +
          (info.musicStartFrame != null ? ` a partir de ${fmtSec(info.musicStartFrame / PLAYER_RATE)}` : '') +
          (a.delay ? ` (atraso ${Math.round(delayMs)} ms)` : ' (sem calibração: atraso 0)'),
      );
    } catch (e) {
      setNote('Não consegui salvar o alinhamento: ' + msg(e));
    }
    r.refresh();
  }, [p, r]);

  useEffect(() => {
    const a = armed.current;
    const res = r.last;
    if (a && res && res.path === a.path) {
      armed.current = null;
      finish(a, res);
    }
  }, [r.last, finish]);

  /** Mede o atraso: música muda, clique a 90 BPM, grava o seco e compara as notas com os cliques. */
  const calibrate = useCallback(async (mode: CalMode) => {
    const P = KatanaPlayer;
    const usb = KatanaUsb;
    const st = p.state;
    if (!P || !usb || !st?.loaded || r.recording || !r.capturing) return;
    cancelCal.current = false;
    setNote(null);
    const saved = { volume: st.volume, click: p.click, loop: st.loop, frame: P.getClock().frame, playing: st.playing };
    const out = p.output;
    if (st.playing) p.pause();
    let path: string | null = null;
    try {
      const plan = CAL_PLAN[mode];
      const speed = st.speed || 1;
      const beatMs = 60000 / plan.bpm / speed;
      const total = plan.countIn + plan.beats;
      const needFrames = ((total + 2) * beatMs * PLAYER_RATE * speed) / 1000;
      const f0 = st.durationFrames - saved.frame > needFrames ? saved.frame : 0;
      const beatFrame = f0 + 0.5 * PLAYER_RATE * speed;
      if (saved.loop) p.setLoop(false, saved.loop.a, saved.loop.b);
      P.seek(f0);
      p.setVolume(0);
      p.setClick({ enabled: true, bpm: plan.bpm, beatFrame, volume: 1 });
      const rec = await usb.startRecording({ layout: 'stereo+dry', fadeMs: 0, name: `calib_${Date.now()}` });
      path = rec.path;
      p.play();
      const startedAt = Date.now();
      setCalib({ phase: 'running', startedAt, beatMs, mode, countIn: plan.countIn, beats: plan.beats });
      const until = startedAt + 500 + (total + 0.6) * beatMs;
      while (Date.now() < until && !cancelCal.current) await sleep(50);
      const res = await usb.stopRecording();
      p.pause();
      if (cancelCal.current) throw new Error('cancelada');
      setCalib({ phase: 'analyzing' });
      if (res.startNs == null || res.endNs == null) throw new Error('a captura não marcou o tempo da tomada');
      const env = await usb.recordingEnvelope(res.dryPath ?? rec.path, 0, CAL_HOP);
      const log = P.getClockLog(res.startNs - 3e9);
      const segs = fitClock(log);
      const clicks = fittedClickTimesNs(segs, beatFrame, plan.bpm, res.startNs, res.endNs);
      const result = calibrateFromTake(env.peak, CAL_HOP, res.startNs, res.endNs, res.frames, clicks, CAL_OPTS[mode]);
      // diagnóstico: âncoras do relógio (precisas = timestamp do AudioTrack) e atraso medido/informado
      const inTake = log.ns.map((t, i) => [t, i] as const).filter(([t]) => t >= res.startNs! && t <= res.endNs!);
      const precise = inTake.filter(([, i]) => log.flags[i] & 1).length;
      const oi = P.getOutputInfo();
      console.log(
        '[calibração]', mode, outputKey(out), JSON.stringify(result),
        `âncoras ${inTake.length} (precisas ${precise}) · retas ${segs.map((s) => `${s.n} pts dp ${s.sdMs.toFixed(1)} ms`).join(', ')} · atraso medido ${oi.measuredLatencyMs?.toFixed(1)} informado ${oi.reportedLatencyMs?.toFixed(1)} ms`,
      );
      if (result.ok && result.delayMs != null) {
        setPref('syncDelays', {
          ...delays,
          [outputKey(out)]: {
            delayMs: result.delayMs, spreadMs: result.spreadMs ?? 0, at: Date.now(), label: outputLabel(out), mode,
          },
        });
      }
      setCalib({ phase: 'done', result, output: outputLabel(out), mode });
    } catch (e) {
      setCalib(cancelCal.current ? { phase: 'idle' } : { phase: 'error', message: msg(e) });
      if (usb.audioState().recording) await usb.stopRecording().catch(() => {});
    } finally {
      // devolve o player como estava
      p.pause();
      p.setVolume(saved.volume);
      p.setClick(saved.click);
      if (saved.loop) p.setLoop(saved.loop.enabled, saved.loop.a, saved.loop.b);
      P.seek(saved.frame);
      if (path) await usb.deleteRecording(path).catch(() => {});
      r.refresh();
    }
  }, [p, r, delays]);

  const cancelCalibration = useCallback(() => {
    cancelCal.current = true;
  }, []);
  const closeCalibration = useCallback(() => setCalib({ phase: 'idle' }), []);

  /** Mistura a tomada com a música (precisa do .sync.json). */
  const mix = useCallback(async (f: RecordingFile) => {
    if (!KatanaPlayer || !f.syncPath) return;
    setMixing(f.path);
    setNote(null);
    try {
      if (!KatanaUsb) throw new Error('módulo USB indisponível');
      const sync = JSON.parse(await KatanaUsb.readSyncFile(f.syncPath)) as SyncFile;
      if (sync.mixProblem) throw new Error(`não dá para misturar: ${sync.mixProblem}`);
      // gravada sem calibração e a saída agora tem uma: usa a calibrada
      const cal = !sync.calibrated ? delays[sync.output] : undefined;
      const delayMs = cal ? cal.delayMs : sync.delayMs;
      const info = takeMap(sync.log, sync.startNs, sync.endNs, sync.frames, delayMs);
      const out = mixPathOf(f.path);
      const res = await KatanaPlayer.mixTake(f.path, sync.song.file, info.map, out, 1, MUSIC_GAIN);
      setNote(
        `Mix pronto (${fmtSec(res.frames / PLAYER_RATE)}, atraso ${Math.round(delayMs)} ms${res.clipped ? `, ${res.clipped} amostras cortadas` : ''}): ` +
          out.split('/').pop(),
      );
    } catch (e) {
      setNote('Mix: ' + msg(e));
    } finally {
      setMixing(null);
      r.refresh();
    }
  }, [r, delays]);

  return {
    loaded, withMusic, setWithMusic, delay, outputLabel: outputLabel(p.output), calib, calibrate, cancelCalibration,
    closeCalibration, mix, mixing, note, setNote, record, listen, listening, stopListening,
    canCalibrate: loaded && !listening && r.capturing && !r.recording && calib.phase !== 'running' && calib.phase !== 'analyzing',
  };
}

export type PlayAlong = ReturnType<typeof usePlayAlong>;

/** Só as âncoras até `toNs` (o registro devolvido vai até agora). */
function trimLog(log: ClockLog, toNs: number): ClockLog {
  let n = log.ns.length;
  while (n > 1 && log.ns[n - 2] > toNs) n--;
  return {
    ns: log.ns.slice(0, n), frame: log.frame.slice(0, n).map((x) => Math.round(x * 100) / 100),
    speed: log.speed.slice(0, n), flags: log.flags.slice(0, n),
  };
}

export function fmtSec(s: number): string {
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return `${m}:${r.toFixed(1).padStart(4, '0')}`;
}
