/**
 * Hook do player de backing track: estado, posição (~30 Hz), saída de áudio e decodificação, com
 * comandos em ms/% para a UI. Tudo o que é tempo vai ao módulo em quadros de 48 kHz.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { DecodeInfo, KatanaPlayer, OutputInfo, PlayerState, PositionEvent } from '../../modules/katana-player';
import { msToFrames } from './clock';
import { Song } from './library';

export type ClickSettings = { enabled: boolean; bpm: number; beatsPerBar: number; beatFrame: number; volume: number };

const DEFAULT_CLICK: ClickSettings = { enabled: false, bpm: 100, beatsPerBar: 4, beatFrame: 0, volume: 0.7 };

export function usePlayer() {
  const P = KatanaPlayer;
  const [state, setState] = useState<PlayerState | null>(() => P?.getState() ?? null);
  const [output, setOutput] = useState<OutputInfo | null>(() => P?.getOutputInfo() ?? null);
  const [decoding, setDecoding] = useState<{ file: string; progress: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [song, setSong] = useState<Song | null>(null);
  const [click, setClickState] = useState<ClickSettings>(DEFAULT_CLICK);
  const [lastDecode, setLastDecode] = useState<DecodeInfo | null>(null);
  const clickRef = useRef(click);

  const refresh = useCallback(() => P && setState(P.getState()), [P]);

  useEffect(() => {
    if (!P) return;
    const subs = [
      P.addListener('onState', (s) => {
        setState(s);
        if (s.reason === 'noisy') setError('Fone desconectado: pausado');
        if (s.reason === 'focus' && !s.playing) setError('Outro app tomou o áudio: pausado');
      }),
      P.addListener('onRoute', setOutput),
      P.addListener('onDecodeProgress', (e) => setDecoding(e)),
      P.addListener('onError', (e) => setError(e.message)),
    ];
    return () => subs.forEach((s) => s.remove());
  }, [P]);

  // o atraso medido muda nos primeiros segundos de reprodução: atualiza a cada 1 s enquanto toca
  const playing = !!state?.playing;
  useEffect(() => {
    if (!P || !playing) return;
    const id = setInterval(() => setOutput(P.getOutputInfo()), 1000);
    return () => clearInterval(id);
  }, [P, playing]);

  const applyClick = useCallback(
    (c: ClickSettings) => {
      clickRef.current = c;
      setClickState(c);
      P?.setClick(c.enabled, c.bpm, c.beatsPerBar, c.beatFrame, c.volume);
    },
    [P],
  );

  const load = useCallback(
    async (s: Song) => {
      if (!P) throw new Error('módulo do player indisponível');
      setError(null);
      setDecoding({ file: s.file, progress: 0 });
      try {
        const info = await P.load(s.file);
        setLastDecode(info);
        setSong(s);
        if (s.loop) P.setLoop(false, s.loop.a, s.loop.b); // lembra o A–B, desligado
        applyClick({ ...clickRef.current, bpm: s.bpm ?? clickRef.current.bpm, beatFrame: s.beatFrame ?? 0 });
        refresh();
        return info;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (!/cancel/i.test(msg)) setError(msg);
        throw e;
      } finally {
        setDecoding(null);
      }
    },
    [P, applyClick, refresh],
  );

  /** Tira a música do player (gravar só a guitarra). */
  const unload = useCallback(() => {
    P?.pause();
    P?.unload();
    setSong(null);
    refresh();
  }, [P, refresh]);

  const play = useCallback(() => {
    if (!P) return;
    if (!P.play()) setError('O Android negou o áudio (ligação em andamento?)');
    else setError(null);
    refresh();
  }, [P, refresh]);
  const pause = useCallback(() => {
    P?.pause();
    refresh();
  }, [P, refresh]);
  const toggle = useCallback(() => (state?.playing ? pause() : play()), [state?.playing, play, pause]);

  const seekMs = useCallback((ms: number) => P?.seek(msToFrames(Math.max(0, ms))), [P]);
  const setSpeed = useCallback((pct: number) => {
    P?.setSpeed(pct / 100);
    refresh();
  }, [P, refresh]);
  const setPitch = useCallback((st: number) => {
    P?.setPitch(st);
    refresh();
  }, [P, refresh]);
  const setVolume = useCallback((v: number) => {
    P?.setVolume(v);
    refresh();
  }, [P, refresh]);
  /** A e B em quadros. */
  const setLoop = useCallback((enabled: boolean, a: number, b: number) => {
    P?.setLoop(enabled, a, b);
    refresh();
  }, [P, refresh]);
  const setClick = useCallback((patch: Partial<ClickSettings>) => applyClick({ ...clickRef.current, ...patch }), [applyClick]);

  return {
    available: !!P, state, output, decoding, error, setError, song, click, lastDecode,
    load, unload, play, pause, toggle, seekMs, setSpeed, setPitch, setVolume, setLoop, setClick,
    cancelDecode: () => P?.cancelDecode(),
  };
}

export type Player = ReturnType<typeof usePlayer>;

/**
 * Posição da música (~30 Hz). Fica fora do usePlayer de propósito: só o componente que mostra a posição
 * redesenha 30 vezes por segundo, não a aba inteira.
 */
export function usePlayerPosition(): PositionEvent | null {
  const [pos, setPos] = useState<PositionEvent | null>(null);
  useEffect(() => {
    const sub = KatanaPlayer?.addListener('onPosition', setPos);
    return () => sub?.remove();
  }, []);
  return pos;
}
