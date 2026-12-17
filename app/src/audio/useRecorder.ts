/**
 * Estado da gravação para a aba Studio: liga a captura do áudio USB enquanto a aba está aberta (e o USB
 * aberto), acompanha nível/status e a lista de gravações. Sair da aba desliga a captura, MENOS se estiver
 * gravando: aí a gravação continua (dá para mexer nos pedais gravando) e a aba, ao voltar, retoma o estado.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AudioLevel, KatanaUsb, RecordingFile, RecordingLayout, RecordingResult,
} from '../../modules/katana-usb';
import { Hold, holdPeaks } from './meter';

export type Recorder = ReturnType<typeof useRecorder>;

let mounts = 0;
/** Alguma tela com o gravador aberta (o looper desliga a captura ao parar se não houver). */
export const recorderMounted = () => mounts > 0;

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

import { CAPTURE_BLOCKED_MSG, CAPTURE_DROPS_MAX, countDrop } from './captureGuard';

export { CAPTURE_BLOCKED_MSG };

let captureStartedAt: number | null = null;
let captureDrops = 0;
export const captureBlocked = () => captureDrops >= CAPTURE_DROPS_MAX;

export function useRecorder() {
  const [available] = useState(() => !!KatanaUsb);
  const [capturing, setCapturing] = useState(false);
  const [level, setLevel] = useState<AudioLevel | null>(null);
  const [hold, setHold] = useState<Hold[] | null>(null);
  const [recording, setRecording] = useState<{ path: string; dryPath: string | null } | null>(null);
  const [last, setLast] = useState<RecordingResult | null>(null);
  const [files, setFiles] = useState<RecordingFile[]>([]);
  const [dir, setDir] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const holdRef = useRef<Hold[] | null>(null);

  const refresh = useCallback(async () => {
    if (!KatanaUsb) return;
    try {
      setFiles(await KatanaUsb.listRecordings());
    } catch (e) {
      setError(msg(e));
    }
  }, []);

  const startCapture = useCallback(async () => {
    if (!KatanaUsb || !KatanaUsb.isOpen()) return;
    if (captureBlocked()) {
      setError(CAPTURE_BLOCKED_MSG);
      return;
    }
    try {
      await KatanaUsb.startCapture();
      captureStartedAt = Date.now();
      setError('');
    } catch (e) {
      setError(msg(e));
    }
  }, []);

  useEffect(() => {
    const usb = KatanaUsb;
    if (!usb) return;
    mounts++;
    const subs = [
      usb.addListener('onAudioLevel', (l) => {
        setLevel(l);
        holdRef.current = holdPeaks(holdRef.current, l.peak, Date.now());
        setHold(holdRef.current);
      }),
      usb.addListener('onAudioStatus', (s) => {
        if (s.type === 'capture') {
          setCapturing(s.capturing);
          if (!s.capturing) {
            setLevel(null);
            if (s.error) setError(s.error);
          }
        } else if (s.recording) {
          setRecording({ path: s.path, dryPath: s.dryPath });
        } else {
          setRecording(null);
          setLast(s.result);
          refresh();
        }
      }),
      // USB reconectou (vigia do MIDI): religa a captura
      usb.addListener('onStatus', (s) => {
        if (!s.open) {
          captureDrops = countDrop(captureDrops, captureStartedAt, Date.now());
          captureStartedAt = null;
          if (captureBlocked()) setError(CAPTURE_BLOCKED_MSG);
          return;
        }
        startCapture();
      }),
    ];
    const st = usb.audioState();
    setDir(st.dir);
    setCapturing(st.capturing);
    if (st.recording && st.paths[0]) setRecording({ path: st.paths[0], dryPath: st.paths[1] ?? null });
    startCapture();
    refresh();
    return () => {
      mounts--;
      subs.forEach((x) => x.remove());
      // outro usuário da captura aberto (ex.: afinador por cima do Studio): continua ligada
      if (mounts === 0 && !usb.audioState().recording) usb.stopCapture().catch(() => {});
    };
  }, [refresh, startCapture]);

  const record = useCallback(async (layout: RecordingLayout) => {
    if (!KatanaUsb) return null;
    setBusy(true);
    setError('');
    try {
      const r = await KatanaUsb.startRecording({ layout, fadeMs: 3 });
      setRecording(r);
      refresh();
      return r;
    } catch (e) {
      setError(msg(e));
      return null;
    } finally {
      setBusy(false);
    }
  }, [refresh]);

  const stop = useCallback(async () => {
    if (!KatanaUsb) return null;
    setBusy(true);
    try {
      const r = await KatanaUsb.stopRecording();
      setRecording(null);
      setLast(r);
      refresh();
      return r;
    } catch (e) {
      setError(msg(e));
      return null;
    } finally {
      setBusy(false);
    }
  }, [refresh]);

  const remove = useCallback(async (path: string) => {
    if (!KatanaUsb) return;
    try {
      await KatanaUsb.deleteRecording(path);
    } catch (e) {
      setError(msg(e));
    }
    refresh();
  }, [refresh]);

  /** Depois do aviso de queda: zera a contagem e tenta ligar a captura de novo. */
  const retryCapture = useCallback(() => {
    captureDrops = 0;
    setError('');
    startCapture();
  }, [startCapture]);

  return { retryCapture, available, capturing, level, hold, recording, last, files, dir, error, busy, record, stop, remove, refresh, startCapture };
}
