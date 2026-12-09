/**
 * Tocar junto: grava a guitarra (captura USB) enquanto a música toca no fone e guarda o alinhamento
 * (`<tomada>.sync.json`); mede o atraso a compensar (calibração com o clique) e mistura tomada + música
 * (`<tomada>_mix.wav`, nativo). A matemática está em takeSync.ts / clock.ts / calibration.ts.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { KatanaPlayer, OutputInfo, PLAYER_RATE } from '../../modules/katana-player';
import { KatanaUsb, RecordingFile, RecordingLayout, RecordingResult } from '../../modules/katana-usb';
import { Recorder } from '../audio/useRecorder';
import { PatchDump, dumpName } from '../amp/patch';
import { SyncDelay } from '../prefs/model';
import { setPref, usePrefs } from '../prefs/store';
import { ClockLog } from './clock';
import { fitClock, fittedClickTimesNs, fittedFrameAt } from './clockFit';
import { silentWav } from './silence';
import { TakeCalibration, TakeCalibrationOptions, calibrateFromTake, mixProblem, takeMap } from './takeSync';
import { Player } from './usePlayer';
import { exportVideo } from '../video/exportVideo';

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
 * Clique de cada modo. No fone BT o atraso cai ~20 ms nos primeiros ~8 s depois do play (07/12): a
 * calibração toca o clique sobre silêncio por CAL_PRE_ROLL_S antes dos cliques que contam (antes, os 8 toques
 * caíam justo nessa rampa e a variação ficava grande). Sem música: o player toca um WAV de silêncio.
 */
export const CAL_PLAN: Record<CalMode, { bpm: number; countIn: number; beats: number }> = {
  tocar: { bpm: 90, countIn: 4, beats: 12 },
  captador: { bpm: 120, countIn: 0, beats: 24 },
};
export const CAL_PRE_ROLL_S = 8;
const CAL_SILENCE_S = 30;
const CAL_COUNT_IN = CAL_PLAN.tocar.countIn;
const CAL_OPTS: Record<CalMode, TakeCalibrationOptions> = {
  tocar: { skipClicks: CAL_COUNT_IN, delay: { minMs: -150 } },
  captador: { skipClicks: 0, onset: { minLevel: 1e-5, aboveFloor: 6, rise: 2 }, delay: { minMs: -200, maxMs: 500 } },
};
const CAL_HOP = 48; // envoltória em blocos de 1 ms
const MUSIC_GAIN = 0.5; // música −6 dB no mix (a tomada fica como saiu do amp)

/**
 * `<tomada>.sync.json`: o que acompanha cada tomada. v2 (08/12): toda tomada tem um, com o timbre (patch
 * inteiro lido do amp ao começar); os campos da música valem quando `song` não é null e ela tocou.
 */
export type SyncFile = {
  version: 1 | 2;
  /** Nome dado pelo usuário (sem = data e hora do arquivo). */
  title?: string;
  /** Ajuste fino de ouvido (ms, somado ao atraso; + = música mais tarde no mix). */
  nudgeMs?: number;
  /** Quando a tomada começou (ms, relógio de parede). */
  startedAt?: number;
  timbre?: { name: string; dump: PatchDump } | null;
  song: { id: string; file: string; title: string } | null;
  delayMs: number;
  calibrated: boolean;
  output: string;
  outputLabel: string;
  pitch: number;
  /** Tom ao parar a tomada (se mudou no meio, não dá para misturar). Ausente = igual a `pitch`. */
  pitchEnd?: number;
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
  | { phase: 'running'; startedAt: number; preMs: number; beatMs: number; mode: CalMode; countIn: number; beats: number }
  | { phase: 'analyzing' }
  | { phase: 'done'; result: TakeCalibration; output: string; mode: CalMode }
  | { phase: 'error'; message: string };

type Armed = {
  path: string; song: SyncFile['song']; delay: SyncDelay | null; output: OutputInfo | null; pitch: number; startedMusic: boolean;
  startedAt: number; timbre: Promise<SyncFile['timbre']>;
};

/** Acesso ao amp para guardar/usar o timbre da tomada (null = sem amp). */
export type AmpAccess = { readCurrent(): Promise<PatchDump>; loadDump(d: PatchDump): Promise<void> } | null;

/** Resumo de uma tomada para a lista (lido do .sync.json). */
export type TakeMeta = {
  /** Nome dado pelo usuário (null = o padrão "Tomada dd/mm hh:mm"). */
  title: string | null;
  songTitle: string | null; timbreName: string | null; hasTimbre: boolean; startedAt: number | null;
  /** Dá para misturar com a música (tocou; velocidade e tom entram no mix). */
  canMix: boolean;
  /** Atraso usado no mix sem o ajuste fino, e o ajuste fino (ms). */
  baseDelayMs: number;
  nudgeMs: number;
};

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
export const syncPathOf = (wav: string) => wav.replace(/\.wav$/, '.sync.json');
export const mixPathOf = (wav: string) => wav.replace(/\.wav$/, '_mix.wav');
const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));

export function usePlayAlong(r: Recorder, p: Player, amp: AmpAccess = null) {
  const delays = usePrefs().syncDelays;
  const delaysRef = useRef(delays);
  delaysRef.current = delays;
  const key = outputKey(p.output);
  const delay: SyncDelay | null = delays[key] ?? null;
  const [withMusic, setWithMusic] = useState(true);
  const [calib, setCalib] = useState<CalibState>({ phase: 'idle' });
  const [mixing, setMixing] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const armed = useRef<Armed | null>(null);
  const [metas, setMetas] = useState<Record<string, TakeMeta>>({});
  const metasRef = useRef(metas);
  metasRef.current = metas;
  const ampRef = useRef(amp);
  ampRef.current = amp;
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
  const listen = useCallback(async (f0: RecordingFile, startFraction?: number) => {
    const P = KatanaPlayer;
    if (!P) return;
    let f = f0;
    if (f.mixPath && listening === f.mixPath) {
      if (startFraction == null) return stopListening();
      // já ouvindo esta tomada: só pula
      P.seek(Math.round(startFraction * P.getState().durationFrames));
      if (!P.getState().playing) P.play();
      return;
    }
    if (!f.mixPath) {
      // tomada sem mix (gravada antes do mix automático): faz um só com a guitarra
      try {
        setMixing(f.path);
        await P.mixTake(f.path, '', [0, -1], mixPathOf(f.path), 1, 0);
        f = { ...f, mixPath: mixPathOf(f.path) };
      } catch (e) {
        setNote('Ouvir: ' + msg(e));
        return;
      } finally {
        setMixing(null);
        r.refresh();
      }
    }
    const mixPath = f.mixPath!;
    if (!listenBack.current) listenBack.current = { song: p.song, frame: P.getClock().frame, click: p.click };
    try {
      P.pause();
      await P.loadFile(mixPath);
      P.setClick(false, p.click.bpm, p.click.beatsPerBar, p.click.beatFrame, p.click.volume);
      P.seek(Math.round((startFraction ?? 0) * P.getState().durationFrames));
      if (!P.play()) throw new Error('o Android negou o áudio');
      setListening(mixPath);
    } catch (e) {
      setNote('Ouvir: ' + msg(e));
      await stopListening();
    }
  }, [p, r, listening, stopListening]);

  /** Grava; com "tocar junto" e música carregada, solta a música junto. */
  const record = useCallback(
    async (layout: RecordingLayout) => {
      if (listenBack.current) await stopListening();
      const rec = await r.record(layout);
      if (!rec) return;
      const has = !!p.song && !!p.state?.loaded;
      const startMusic = has && withMusic && !p.state!.playing;
      // o timbre é lido do amp em paralelo (≈1 s de RQ1), sem atrasar o começo da gravação
      const a = ampRef.current;
      const timbre: Promise<SyncFile['timbre']> = a
        ? a.readCurrent().then((d) => ({ name: dumpName(d), dump: d })).catch(() => null)
        : Promise.resolve(null);
      armed.current = {
        path: rec.path, song: has ? { id: p.song!.id, file: p.song!.file, title: p.song!.title } : null, delay,
        output: p.output, pitch: p.state?.pitch ?? 0, startedMusic: startMusic, startedAt: Date.now(), timbre,
      };
      if (startMusic) p.play();
    },
    [r, p, withMusic, delay, stopListening],
  );

  /** Faz o `_mix.wav`: com a música alinhada (velocidade/tom pelo Sonic) se der, senão só a tomada (para ouvir/exportar). */
  /** Mapa tomada → música (gravada sem calibração e a saída agora tem uma: usa a calibrada). */
  const songMap = useCallback((sync: SyncFile) => {
    const delayMs = baseDelay(sync, delaysRef.current) + (sync.nudgeMs ?? 0);
    const m = takeMap(sync.log, sync.startNs, sync.endNs, sync.frames, delayMs);
    // velocidade de cada ponto + tom: o nativo passa a música pelo Sonic como tocou no fone
    return { delayMs, map: m.map, music: { speeds: m.mapSpeeds, semis: sync.pitch } };
  }, []);

  const mixWith = useCallback(async (path: string, sync: SyncFile) => {
    if (!KatanaPlayer) return;
    setMixing(path);
    try {
      const out = mixPathOf(path);
      if (canMixSong(sync)) {
        const sm = songMap(sync);
        const res = await KatanaPlayer.mixTake(path, sync.song!.file, sm.map, out, 1, MUSIC_GAIN, sm.music);
        if (res.clipped) setNote(`Mix com ${res.clipped} amostras cortadas`);
      } else {
        if (sync.song && songProblem(sync)) setNote(`Mix só com a guitarra: ${songProblem(sync)}`);
        await KatanaPlayer.mixTake(path, '', [0, -1], out, 1, 0);
      }
    } catch (e) {
      setNote('Mix: ' + msg(e));
    } finally {
      setMixing(null);
      r.refresh();
    }
  }, [r, songMap]);

  /**
   * Arquivo para compartilhar/salvar: mix com a música (nível `musicGain`), só a guitarra ou o seco, em WAV
   * 16 bits ou M4A. Fica na pasta de exportação (cache).
   */
  const exportTake = useCallback(async (f: RecordingFile, o: ExportOptions): Promise<ExportedFile> => {
    const P = KatanaPlayer;
    if (!P) throw new Error('módulo do player indisponível');
    P.cleanExports(24 * 3600e3);
    const dir = P.exportDir();
    const base = exportBaseName(f.name, metasRef.current[f.path]?.title) + (o.content === 'mix' ? '-com-musica' : o.content === 'dry' ? '-seco' : '');
    const wav = `${dir}/${base}.wav`;
    if (o.content === 'mix') {
      if (!KatanaUsb || !f.syncPath) throw new Error('esta tomada não foi gravada com música');
      const sync = parseSync(await KatanaUsb.readSyncFile(f.syncPath));
      if (!canMixSong(sync)) throw new Error(songProblem(sync) ?? 'esta tomada não foi gravada com música');
      if (!P.isDecoded(sync.song!.file)) throw new Error(`a música "${sync.song!.title}" precisa ser preparada: carregue-a em Músicas`);
      const sm = songMap(sync);
      await P.mixTake(f.path, sync.song!.file, sm.map, wav, 1, o.musicGain, sm.music);
    } else {
      const src = o.content === 'dry' ? f.dryPath : f.path;
      if (!src) throw new Error('esta tomada não tem a guitarra seca');
      await P.mixTake(src, '', [0, -1], wav, 1, 0);
    }
    if (o.format === 'wav') return { path: wav, name: `${base}.wav`, mime: 'audio/wav' };
    if (o.format === 'mp4') {
      const mp4 = `${dir}/${base}.mp4`;
      await exportVideo(f, wav, mp4);
      return { path: mp4, name: `${base}.mp4`, mime: 'video/mp4' };
    }
    const m4a = `${dir}/${base}.m4a`;
    await P.encodeM4a(wav, m4a, 192);
    return { path: m4a, name: `${base}.m4a`, mime: 'audio/mp4' };
  }, [songMap]);

  // a tomada terminou (Parar, amp desconectado, erro): guarda o alinhamento e para a música que soltamos
  const finish = useCallback(async (a: Armed, res: RecordingResult) => {
    if (a.startedMusic) p.pause();
    if (!res.path) return;
    const timbre = await a.timbre;
    const delayMs = a.delay?.delayMs ?? 0;
    const timed = res.startNs != null && res.endNs != null && !!KatanaPlayer;
    if (a.song && !timed) setNote('Tomada sem marca de tempo: não deu para alinhar com a música');
    const log: ClockLog =
      timed && a.song ? KatanaPlayer!.getClockLog(res.startNs! - delayMs * 1e6 - 3e9) : { ns: [], frame: [], speed: [], flags: [] };
    const info = takeMap(log, res.startNs ?? 0, res.endNs ?? 0, res.frames, delayMs);
    const withSong = !!a.song && info.playingFraction > 0;
    const pitchEnd = p.state?.pitch ?? a.pitch;
    const sync: SyncFile = {
      version: 2, startedAt: a.startedAt, timbre, song: withSong ? a.song : null, delayMs, calibrated: !!a.delay, output: outputKey(a.output), outputLabel: outputLabel(a.output),
      pitch: a.pitch, pitchEnd, startNs: res.startNs ?? 0, endNs: res.endNs ?? 0, frames: res.frames, musicStartFrame: info.musicStartFrame,
      playingFraction: info.playingFraction, speeds: info.speeds, jumps: info.jumps, mixProblem: mixProblem(info, a.pitch, pitchEnd),
      log: trimLog(log, (res.endNs ?? 0) + 1e9),
    };
    try {
      if (!KatanaUsb) throw new Error('módulo USB indisponível');
      await KatanaUsb.writeSyncFile(syncPathOf(res.path), JSON.stringify(sync));
      setMetas((m) => ({ ...m, [res.path!]: metaOf(sync, delaysRef.current) }));
      if (withSong) {
        setNote(
          `Alinhada com "${a.song!.title}"` +
            (info.musicStartFrame != null ? ` a partir de ${fmtSec(info.musicStartFrame / PLAYER_RATE)}` : '') +
            (a.delay ? ` (atraso ${Math.round(delayMs)} ms)` : ' (sem calibração: atraso 0)'),
        );
      }
    } catch (e) {
      setNote('Não consegui salvar os dados da tomada: ' + msg(e));
    }
    // mix pronto para ouvir/exportar (com a música, se deu; senão só a tomada)
    await mixWith(res.path, sync);
    r.refresh();
  }, [p, mixWith]);

  useEffect(() => {
    const a = armed.current;
    const res = r.last;
    if (a && res && res.path === a.path) {
      armed.current = null;
      finish(a, res);
    }
  }, [r.last, finish]);

  /**
   * Mede o atraso: o player toca só o clique (sobre um WAV de silêncio: não precisa de música), aquece o fone
   * por CAL_PRE_ROLL_S, grava o seco e compara as notas com os cliques. A música que estava carregada volta
   * depois no mesmo ponto (`restore: false` = não volta: o looper põe as camadas de novo).
   */
  const calibrate = useCallback(async (mode: CalMode, opts: { restore?: boolean } = {}) => {
    const P = KatanaPlayer;
    const usb = KatanaUsb;
    if (!P || !usb || r.recording || !r.capturing) return;
    cancelCal.current = false;
    setNote(null);
    const st0 = P.getState();
    const song = st0.loaded && p.song ? p.song : null;
    const saved = { click: p.click, loop: st0.loop, frame: P.getClock().frame, speed: st0.speed || 1 };
    const out = p.output;
    P.pause();
    let path: string | null = null;
    let swapped = false;
    try {
      const plan = CAL_PLAN[mode];
      const beatMs = 60000 / plan.bpm;
      const preMs = CAL_PRE_ROLL_S * 1000;
      const total = plan.countIn + plan.beats;
      const beatFrame = CAL_PRE_ROLL_S * PLAYER_RATE;
      await P.loadFile(await silentWav(CAL_SILENCE_S));
      swapped = true;
      P.setSpeed(1);
      P.setLoop(false, 0, 0);
      P.seek(0);
      P.setClick(true, plan.bpm, 4, beatFrame, 1);
      const rec = await usb.startRecording({ layout: 'stereo+dry', fadeMs: 0, name: `calib_${Date.now()}` });
      path = rec.path;
      if (!P.play()) throw new Error('o Android negou o áudio');
      const startedAt = Date.now();
      setCalib({ phase: 'running', startedAt, preMs, beatMs, mode, countIn: plan.countIn, beats: plan.beats });
      const until = startedAt + preMs + (total + 0.6) * beatMs;
      while (Date.now() < until && !cancelCal.current) await sleep(50);
      const res = await usb.stopRecording();
      P.pause();
      if (cancelCal.current) throw new Error('cancelada');
      setCalib({ phase: 'analyzing' });
      if (res.startNs == null || res.endNs == null) throw new Error('a captura não marcou o tempo da tomada');
      const env = await usb.recordingEnvelope(res.dryPath ?? rec.path, 0, CAL_HOP);
      const log = P.getClockLog(res.startNs - 3e9);
      const segs = fitClock(log);
      // só os cliques depois do aquecimento (o clique também soa antes, para ir pegando o tempo)
      const period = (PLAYER_RATE * 60) / plan.bpm;
      const clicks = fittedClickTimesNs(segs, beatFrame, plan.bpm, res.startNs, res.endNs).filter(
        (t) => (fittedFrameAt(segs, t) ?? -1) >= beatFrame - period / 2,
      );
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
          ...delaysRef.current,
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
      P.pause();
      P.setClick(false, saved.click.bpm, saved.click.beatsPerBar, saved.click.beatFrame, saved.click.volume);
      if (swapped) {
        P.unload();
        if (song && opts.restore !== false) {
          try {
            await p.load(song);
            p.setSpeed(Math.round(saved.speed * 100));
            p.setClick(saved.click);
            if (saved.loop) p.setLoop(saved.loop.enabled, saved.loop.a, saved.loop.b);
            P.seek(saved.frame);
          } catch {
            // a música não voltou: fica sem (escolher de novo em Músicas)
          }
        }
      }
      if (path) await usb.deleteRecording(path).catch(() => {});
      r.refresh();
    }
  }, [p, r]);

  const cancelCalibration = useCallback(() => {
    cancelCal.current = true;
  }, []);
  const closeCalibration = useCallback(() => setCalib({ phase: 'idle' }), []);

  /** Refaz o mix de uma tomada (lê o .sync.json; usa a calibração atual se a tomada foi gravada sem). */
  const mix = useCallback(async (f: RecordingFile) => {
    if (!KatanaUsb || !f.syncPath) return;
    try {
      const sync = parseSync(await KatanaUsb.readSyncFile(f.syncPath));
      await mixWith(f.path, sync);
    } catch (e) {
      setNote('Mix: ' + msg(e));
    }
  }, [mixWith]);

  // ajuste fino: uma mudança por vez (o mix reescreve o mesmo arquivo)
  const nudgeChain = useRef<Promise<void>>(Promise.resolve());
  const listeningRef = useRef(listening);
  listeningRef.current = listening;

  /** Renomeia a tomada (o nome fica no .sync.json; os arquivos não mudam de nome). Vazio = volta ao padrão. */
  const renameTake = useCallback(async (f: RecordingFile, title: string) => {
    const usb = KatanaUsb;
    if (!usb || !f.syncPath) return;
    try {
      const sync = parseSync(await usb.readSyncFile(f.syncPath));
      sync.title = title.trim() || undefined;
      await usb.writeSyncFile(f.syncPath, JSON.stringify(sync));
      setMetas((m) => ({ ...m, [f.path]: metaOf(sync, delaysRef.current) }));
    } catch (e) {
      setNote('Renomear: ' + msg(e));
    }
  }, []);

  /** Ajuste fino do alinhamento (ms): grava no .sync.json, refaz o mix e, se estava ouvindo, continua do mesmo ponto. */
  const setNudge = useCallback((f: RecordingFile, nudgeMs: number) => {
    const run = async () => {
      const usb = KatanaUsb;
      const P = KatanaPlayer;
      if (!usb || !P || !f.syncPath) return;
      try {
        const sync = parseSync(await usb.readSyncFile(f.syncPath));
        if (!canMixSong(sync)) return;
        sync.nudgeMs = Math.round(nudgeMs);
        await usb.writeSyncFile(f.syncPath, JSON.stringify(sync));
        setMetas((m) => ({ ...m, [f.path]: metaOf(sync, delaysRef.current) }));
        const mix = mixPathOf(f.path);
        const was = listeningRef.current === mix;
        const frame = was ? P.getClock().frame : 0;
        const playing = was && P.getState().playing;
        await mixWith(f.path, sync);
        if (was && listeningRef.current === mix) {
          await P.loadFile(mix);
          P.seek(Math.round(frame));
          if (playing) P.play();
        }
      } catch (e) {
        setNote('Ajuste: ' + msg(e));
      }
    };
    nudgeChain.current = nudgeChain.current.then(run);
    return nudgeChain.current;
  }, [mixWith]);

  /** Leva o atraso desta tomada (com o ajuste fino) para o fone: vale para as próximas tomadas. */
  const applyNudgeToOutput = useCallback(async (f: RecordingFile) => {
    const usb = KatanaUsb;
    if (!usb || !f.syncPath) return;
    try {
      await nudgeChain.current;
      const sync = parseSync(await usb.readSyncFile(f.syncPath));
      const d = delaysRef.current;
      const eff = Math.round(baseDelay(sync, d) + (sync.nudgeMs ?? 0));
      setPref('syncDelays', {
        ...d,
        [sync.output]: { delayMs: eff, spreadMs: d[sync.output]?.spreadMs ?? 0, at: Date.now(), label: sync.outputLabel, mode: 'ouvido' },
      });
      sync.delayMs = eff;
      sync.calibrated = true;
      sync.nudgeMs = 0;
      await usb.writeSyncFile(f.syncPath, JSON.stringify(sync));
      setMetas((m) => ({ ...m, [f.path]: metaOf(sync, d) }));
      setNote(`Atraso de ${sync.outputLabel}: ${eff} ms (vale para as próximas tomadas)`);
    } catch (e) {
      setNote('Ajuste: ' + msg(e));
    }
  }, []);

  /** Põe o timbre gravado com a tomada no som atual do amp (patch temporário; os canais não mudam). */
  const useTimbre = useCallback(async (f: RecordingFile) => {
    const a = ampRef.current;
    try {
      if (!a) throw new Error('amp desconectado');
      if (!KatanaUsb || !f.syncPath) throw new Error('esta tomada não guardou o timbre');
      const sync = parseSync(await KatanaUsb.readSyncFile(f.syncPath));
      if (!sync.timbre) throw new Error('esta tomada não guardou o timbre');
      await a.loadDump(sync.timbre.dump);
      setNote(`Timbre "${sync.timbre.name}" carregado (não salvo em canal)`);
    } catch (e) {
      setNote('Timbre: ' + msg(e));
    }
  }, []);

  // resumo (música, timbre) das tomadas da lista, lido dos .sync.json uma vez
  useEffect(() => {
    const usb = KatanaUsb;
    if (!usb) return;
    const missing = r.files.filter((f) => f.syncPath && !metas[f.path]);
    if (!missing.length) return;
    let alive = true;
    (async () => {
      const add: Record<string, TakeMeta> = {};
      for (const f of missing) {
        try {
          add[f.path] = metaOf(parseSync(await usb.readSyncFile(f.syncPath!)), delaysRef.current);
        } catch {
          add[f.path] = { title: null, songTitle: null, timbreName: null, hasTimbre: false, startedAt: null, canMix: false, baseDelayMs: 0, nudgeMs: 0 };
        }
      }
      if (alive) setMetas((m) => ({ ...m, ...add }));
    })();
    return () => {
      alive = false;
    };
  }, [r.files, metas]);

  return {
    loaded, withMusic, setWithMusic, delay, outputLabel: outputLabel(p.output), calib, calibrate, cancelCalibration,
    closeCalibration, mix, mixing, note, setNote, record, listen, listening, stopListening, useTimbre, metas, exportTake, setNudge, applyNudgeToOutput, renameTake,
    canCalibrate: !listening && r.capturing && !r.recording && calib.phase !== 'running' && calib.phase !== 'analyzing',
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

export type ExportOptions = { content: 'mix' | 'guitar' | 'dry'; musicGain: number; format: 'wav' | 'm4a' | 'mp4' };
export type ExportedFile = { path: string; name: string; mime: string };

/**
 * "take_20261207_181500.wav" → "katana_2026-12-07_18-15-00"; com nome dado pelo usuário, o nome (sem os
 * caracteres que não valem em arquivo).
 */
export function exportBaseName(name: string, title?: string | null): string {
  const t = title?.replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (t) return t;
  const m = /(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})/.exec(name);
  return m ? `katana_${m[1]}-${m[2]}-${m[3]}_${m[4]}-${m[5]}-${m[6]}` : name.replace(/\.wav$/, '');
}

/**
 * Por que a música não entra no mix desta tomada (null = entra). Recalculado (não usa o `mixProblem` gravado):
 * tomadas antigas com velocidade ≠ 100 % ou tom mudado passam a misturar.
 */
export function songProblem(s: SyncFile): string | null {
  return s.song ? mixProblem(s, s.pitch ?? 0, s.pitchEnd ?? s.pitch ?? 0) : 'esta tomada não foi gravada com música';
}

/** A tomada tem música alinhável? */
export function canMixSong(s: SyncFile): boolean {
  return !!s.song && s.playingFraction > 0 && !songProblem(s);
}

export function parseSync(text: string): SyncFile {
  const s = JSON.parse(text) as SyncFile;
  if (s.song && s.playingFraction == null) s.playingFraction = 1;
  return s;
}

export function metaOf(s: SyncFile, delays: Record<string, SyncDelay> = {}): TakeMeta {
  return {
    title: s.title?.trim() || null, songTitle: s.song?.title ?? null, timbreName: s.timbre?.name ?? null, hasTimbre: !!s.timbre, startedAt: s.startedAt ?? null,
    canMix: canMixSong(s), baseDelayMs: baseDelay(s, delays), nudgeMs: s.nudgeMs ?? 0,
  };
}

/** Atraso da tomada sem o ajuste fino: o da gravação, ou o calibrado agora se ela foi gravada sem calibração. */
export function baseDelay(s: SyncFile, delays: Record<string, SyncDelay>): number {
  const cal = !s.calibrated ? delays[s.output] : undefined;
  return cal ? cal.delayMs : s.delayMs;
}

export function fmtSec(s: number): string {
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return `${m}:${r.toFixed(1).padStart(4, '0')}`;
}
