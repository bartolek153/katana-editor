/**
 * Vídeo da câmera junto com a tomada (Studio, botão "Vídeo / Só áudio").
 *
 * Gravar com vídeo: liga o `recordAsync` do expo-camera e espera o 1º evento de progresso (a câmera já está
 * gravando; até 2 s) antes de soltar a tomada e a música, para o vídeo cobrir a tomada inteira. Ao parar a
 * tomada (botão, amp desconectado…), para o vídeo. Depois, sem travar a tela:
 *   1. traz o MP4 da câmera para `<tomada>_cam.mp4` (katana-usb);
 *   2. acha D pelo relógio comum + som do microfone (videoSync.ts, `KatanaPlayer.alignVideo`);
 *   3. grava `<tomada>.video.json`;
 *   4. espera o `_mix.wav` da tomada (feito pelo usePlayAlong ao parar) e monta `<tomada>_video.mp4`
 *      (vídeo copiado + som do mix em AAC, `KatanaPlayer.muxVideo`). O som do microfone não entra.
 * A exportação ("Vídeo (MP4)") refaz o MP4 com o mix escolhido (exportVideo.ts).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CameraView } from 'expo-camera';
import { useCameraPermissions, useMicrophonePermissions } from 'expo-camera';
import { KatanaPlayer } from '../../modules/katana-player';
import { KatanaUsb, RecordingResult } from '../../modules/katana-usb';
import { Recorder } from '../audio/useRecorder';
import { PlayAlong, mixPathOf } from '../player/usePlayAlong';
import {
  ProgressMark, VideoInfo, chooseVideoOffset, describeVideoOffset, estimateVideoStartNs, searchWindow, videoJsonPathOf, videoPathOf,
} from './videoSync';

type Job = {
  callNs: number;
  marks: ProgressMark[];
  facing: 'front' | 'back';
  mute: boolean;
  video: Promise<{ uri: string } | undefined>;
  takePath: string | null;
  stopped: boolean;
  done: boolean;
};

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));

export function useTakeVideo(r: Recorder, pa: PlayAlong) {
  const [enabled, setEnabled] = useState(false);
  const [facing, setFacing] = useState<'front' | 'back'>('front');
  const [camPerm, reqCam] = useCameraPermissions();
  const [micPerm, reqMic] = useMicrophonePermissions();
  const cam = useRef<CameraView>(null);
  const [ready, setReady] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const job = useRef<Job | null>(null);
  const firstMark = useRef<(() => void) | null>(null);
  // estado atual para os passos assíncronos (o mix fica pronto depois)
  const live = useRef({ r, pa });
  live.current = { r, pa };

  const micOk = !!micPerm?.granted;
  const camOk = !!camPerm?.granted;
  const recordingVideo = !!job.current && !job.current.stopped;

  /** Liga/desliga o vídeo (pede câmera; o microfone é opcional: sem ele o alinhamento fica só pelo relógio). */
  const setVideo = useCallback(async (on: boolean) => {
    if (!on) {
      if (job.current && !job.current.stopped) return; // gravando: não desliga no meio
      setEnabled(false);
      setReady(false);
      return;
    }
    const c = camPerm?.granted ? camPerm : await reqCam();
    if (!c.granted) {
      setStatus('Sem permissão da câmera');
      return;
    }
    if (!micPerm?.granted) {
      const m = await reqMic();
      if (!m.granted) setStatus('Sem o microfone o vídeo é alinhado só pelo relógio (menos preciso)');
    }
    setEnabled(true);
  }, [camPerm, micPerm, reqCam, reqMic]);

  const flip = useCallback(() => {
    if (job.current && !job.current.stopped) return;
    setReady(false);
    setFacing((f) => (f === 'front' ? 'back' : 'front'));
  }, []);

  const onCameraReady = useCallback(() => setReady(true), []);

  const onRecordingProgress = useCallback((e: { duration: number }) => {
    const j = job.current;
    if (!j || j.stopped || !KatanaPlayer) return;
    j.marks.push({ atNs: KatanaPlayer.nowNs(), durationS: e.duration });
    if (e.duration > 0 && firstMark.current) {
      firstMark.current();
      firstMark.current = null;
    }
  }, []);

  /** Grava a tomada (`start`), com vídeo se ligado e pronto. */
  const record = useCallback(async (start: () => Promise<void>) => {
    const c = cam.current;
    if (!enabled || !ready || !c || !KatanaPlayer || !KatanaUsb || (job.current && !job.current.stopped)) {
      if (enabled) setStatus('A câmera não estava pronta: gravando só o áudio');
      return start();
    }
    setStatus(null);
    const callNs = KatanaPlayer.nowNs();
    const rolling = new Promise<void>((res) => (firstMark.current = res));
    const j: Job = {
      callNs, marks: [], facing, mute: !micOk, takePath: null, stopped: false, done: false,
      video: c.recordAsync({ progressUpdateInterval: 0.1 }).catch((e) => {
        setStatus('Vídeo: ' + msg(e));
        return undefined;
      }),
    };
    job.current = j;
    setBusy(true);
    // espera a câmera começar de verdade (ou desistir em 2 s) para a tomada não começar antes do vídeo
    await Promise.race([rolling, sleep(2000), j.video.then(() => undefined)]);
    firstMark.current = null;
    if (j.marks.length === 0) setStatus('A câmera demorou: o começo da tomada pode ficar fora do vídeo');
    try {
      await start();
    } finally {
      setBusy(false);
      // a tomada não começou (sem captura, erro): para a câmera e descarta
      setTimeout(() => {
        if (job.current === j && !j.takePath && !j.stopped) {
          j.stopped = true;
          job.current = null;
          cam.current?.stopRecording();
        }
      }, 1500);
    }
  }, [enabled, ready, facing, micOk]);

  // tomada começou / terminou: amarra o vídeo a ela e para a câmera junto
  useEffect(() => {
    const j = job.current;
    if (!j) return;
    if (r.recording && !j.takePath) j.takePath = r.recording.path;
    else if (!r.recording && !j.stopped && (j.takePath || !r.busy)) {
      j.stopped = true;
      cam.current?.stopRecording();
      if (!j.takePath) {
        // a tomada nem começou (erro): descarta o vídeo
        job.current = null;
        j.video.then((v) => v && setStatus('Vídeo descartado (a tomada não começou)'));
      }
    }
  }, [r.recording, r.busy]);

  // resultado da tomada chegou: monta o vídeo
  useEffect(() => {
    const j = job.current;
    const res = r.last;
    if (!j || j.done || !res?.path || res.path !== j.takePath) return;
    j.done = true;
    job.current = null;
    process(j, res);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [r.last]);

  const process = async (j: Job, res: RecordingResult) => {
    const P = KatanaPlayer;
    const usb = KatanaUsb;
    if (!P || !usb || !res.path) return;
    const takePath = res.path;
    try {
      setStatus('Preparando o vídeo…');
      const v = await j.video;
      if (!v?.uri) throw new Error('a câmera não entregou o vídeo');
      const camPath = await usb.adoptCameraFile(v.uri, takePath);
      // 1. relógio
      const est = estimateVideoStartNs(j.callNs, j.marks);
      const takeStart = res.startNs ?? null;
      const win = searchWindow(takeStart ?? j.callNs, j.callNs, est);
      // 2. som do microfone
      setStatus('Alinhando o vídeo pelo som…');
      const sound = j.mute || takeStart == null
        ? null
        : await P.alignVideo(camPath, [takePath, res.dryPath ?? ''], win.minMs, win.maxMs).catch((e) => {
          console.warn('[vídeo] alinhar', msg(e));
          return null;
        });
      const off = chooseVideoOffset(win, sound);
      const info: VideoInfo = {
        version: 1, cam: camPath.split('/').pop()!, offsetMs: Math.round(off.offsetMs * 10) / 10, method: off.method,
        confidence: Math.round(off.confidence * 1000) / 1000, guessMs: Math.round(win.guessMs * 10) / 10, from: win.from,
        facing: j.facing, mute: j.mute, callNs: j.callNs, videoStartEstNs: est, takeStartNs: takeStart,
      };
      console.log('[vídeo]', JSON.stringify({ ...info, marks: j.marks.length, sound }));
      await usb.writeSyncFile(videoJsonPathOf(takePath), JSON.stringify(info));
      // 3. espera o mix da tomada (o usePlayAlong faz ao parar; até 2 min)
      setStatus('Esperando o mix…');
      // o muxVideo lê WAV 16 bits (o mix); se o mix não começou em 10 s, faz um só com a guitarra (a tomada é float)
      const audio = mixPathOf(takePath);
      let haveMix = false;
      for (let k = 0; k < 1200; k++) {
        const { r: rr, pa: pp } = live.current;
        const f = rr.files.find((x) => x.path === takePath);
        if (f?.mixPath && pp.mixing !== takePath) {
          haveMix = true;
          break;
        }
        if (k >= 100 && pp.mixing !== takePath) break;
        await sleep(100);
      }
      if (!haveMix) await P.mixTake(takePath, '', [0, -1], audio, 1, 0);
      // 4. MP4 final
      setStatus('Montando o vídeo…');
      await P.muxVideo(camPath, audio, videoPathOf(takePath), info.offsetMs);
      setStatus(`Vídeo pronto, ${describeVideoOffset(info)}`);
    } catch (e) {
      setStatus('Vídeo: ' + msg(e));
    } finally {
      live.current.r.refresh();
    }
  };

  /** Abre o vídeo pronto da tomada no player do Android. */
  const open = useCallback((videoPath: string) => {
    try {
      KatanaPlayer?.openFile(videoPath, 'video/mp4');
    } catch (e) {
      setStatus('Abrir vídeo: ' + msg(e));
    }
  }, []);

  return {
    enabled, setVideo, facing, flip, cam, ready, onCameraReady, onRecordingProgress, record, status, setStatus, busy,
    micOk, camOk, recordingVideo, open, available: !!KatanaPlayer && !!KatanaUsb,
  };
}

export type TakeVideo = ReturnType<typeof useTakeVideo>;
