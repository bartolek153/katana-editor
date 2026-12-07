/**
 * Configurações globais (SYSTEM) num hook: lê tudo quando a tela abre (fila do AmpClient), acompanha
 * as notificações do amp na região 10 00 .. e escreve na hora (knobs: 1 escrita/40 ms por endereço).
 * SYSTEM não faz parte do patch: não mexe no "alterado, não salvo" do canal.
 */
import { RefObject, useCallback, useEffect, useRef, useState } from 'react';
import { AmpClient } from './client';
import { SYS_BLOCKS, SysControl, SysMem, SysSection, isSystemAddr, readSystem, sysWrite, withBytes } from './systemModel';
import { createThrottle } from './throttle';

export type SysStatus = 'idle' | 'loading' | 'ready' | 'error';

export function useSystem(ampRef: RefObject<AmpClient | null>, online: boolean) {
  const [mem, setMem] = useState<SysMem>(() => new Map());
  const memRef = useRef<SysMem>(mem);
  const [status, setStatus] = useState<SysStatus>('idle');
  const [progress, setProgress] = useState<[number, number]>([0, SYS_BLOCKS.length]);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const throttleRef = useRef<ReturnType<typeof createThrottle> | null>(null);

  const commit = useCallback((m: SysMem) => {
    memRef.current = m;
    setMem(m);
  }, []);

  useEffect(() => {
    const amp = ampRef.current;
    if (!online || !amp) return;
    let alive = true;
    const send = (addr: Parameters<AmpClient['write']>[0], data: number[]) =>
      amp.write(addr, data).catch((e) => {
        console.log(`[system] escrita falhou: ${e}`);
        if (alive) setError(`A escrita falhou: ${e}`);
      });
    const throttle = createThrottle(send);
    throttleRef.current = throttle;
    // mudança feita no próprio amp (ou por outro editor): atualiza a tela
    const off = amp.onNotify((addr, data) => {
      if (isSystemAddr(addr)) commit(withBytes(memRef.current, addr, data));
    });
    setStatus('loading');
    setError(null);
    setProgress([0, SYS_BLOCKS.length]);
    readSystem(amp, (d, t) => alive && setProgress([d, t]))
      .then((m) => {
        if (!alive) return;
        commit(m);
        setStatus('ready');
      })
      .catch((e) => {
        if (!alive) return;
        setError(String(e));
        setStatus('error');
      });
    return () => {
      alive = false;
      off();
      throttle.flush();
      if (throttleRef.current === throttle) throttleRef.current = null;
    };
  }, [ampRef, online, nonce, commit]);

  /** Muda um controle: tela na hora, amp na hora (contínuos com limite de taxa). */
  const set = useCallback(
    (sec: SysSection, c: SysControl, v: number) => {
      const { addr, data } = sysWrite(c, sec, memRef.current, v);
      commit(withBytes(memRef.current, addr, data));
      const t = throttleRef.current;
      if (!t) return;
      t.write(addr, data);
      if (c.widget !== 'knob' && c.widget !== 'slider' && c.widget !== 'select') t.flush();
    },
    [commit],
  );

  const reload = useCallback(() => setNonce((n) => n + 1), []);

  return { mem, status, progress, error, set, reload };
}

export type SystemState = ReturnType<typeof useSystem>;
