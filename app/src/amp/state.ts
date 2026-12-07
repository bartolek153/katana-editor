/**
 * Estado do patch atual e ações, num hook React (useKatana). Lê o painel do amp ao
 * conectar e quando ele notifica mudanças; escreve na hora (com limite de taxa nos knobs).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { AmpClient } from './client';
import { PatchDump, Progress, readPatch, writeTemp } from './patch';
import { SaveResult, savePatch } from './save';
import { FxKey } from './effects';
import {
  ADDR, AMP, CHANNELS, NAME_LEN, PATCH_WRITE_ENABLED, WRITABLE_PATCHES, ampAddr, channelLabel, colorAddr, nameFromBytes,
  patchNameAddr, swAddr,
} from '../protocol/katana';
import { Control, controlAddr, encode, section } from '../protocol/params';
import { Addr, nibble } from '../protocol/sysex';
import { Transport } from '../transport/types';

export { loadPanel, readControls } from './panel';
export type { FxState, PanelState } from './panel';
import { PEDALFX, PanelState, loadPanel, readControls } from './panel';

type Status = 'connecting' | 'ready' | 'error';
/** ok = conversando; reconnecting = perdeu o amp e está abrindo a conexão de novo (a tela continua). */
export type Link = 'ok' | 'reconnecting';

const WATCH_MS = 2500; // de quanto em quanto tempo o vigia olha
const QUIET_MS = 5000; // silêncio do amp a partir do qual o vigia pergunta se ele está lá
const MAX_RETRIES = 3; // reconexões seguidas antes de mostrar a tela de erro

export function useKatana(makeTransport: () => Transport) {
  const ampRef = useRef<AmpClient | null>(null);
  const [status, setStatus] = useState<Status>('connecting');
  const [error, setError] = useState<string | null>(null);
  const [panel, setPanel] = useState<PanelState | null>(null);
  const [names, setNames] = useState<Record<number, string>>({});
  const [dirty, setDirty] = useState(false);
  const [rev, setRev] = useState(0); // muda quando o patch é recarregado (telas releem knobs)
  const [link, setLink] = useState<Link>('ok');
  const [session, setSession] = useState(0); // muda para reconectar
  const retries = useRef(0);
  const checking = useRef(false);
  /** Gravando/carregando um patch inteiro: o vigia não pergunta nada (a fila está ocupada de propósito). */
  const busy = useRef(false);
  const panelRef = useRef<PanelState | null>(null);
  panelRef.current = panel;
  const reloadTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const writeTimers = useRef(new Map<number, { t: ReturnType<typeof setTimeout>; addr: Addr; data: number[] }>());
  const lastWrite = useRef(new Map<number, number>());

  const reload = useCallback(async () => {
    const amp = ampRef.current;
    if (!amp) return;
    try {
      setPanel(await loadPanel(amp));
      setRev((r) => r + 1);
    } catch (e) {
      setError(String(e));
    }
  }, []);

  const reconnect = useCallback((why: string) => {
    console.log(`[amp] reconectando: ${why}`);
    setLink('reconnecting');
    setSession((n) => n + 1);
  }, []);

  /** Pergunta ao amp se ele está lá; falhou duas vezes seguidas → reconecta. */
  const check = useCallback(
    async (force: boolean) => {
      const amp = ampRef.current;
      if (!amp || checking.current || busy.current) return;
      if (!force && Date.now() - amp.lastRx < QUIET_MS) return;
      checking.current = true;
      try {
        let ok = false;
        for (let i = 0; i < 2 && !ok && ampRef.current === amp; i++) {
          try {
            const patch = await amp.ping();
            ok = true;
            // trocou de canal enquanto não ouvíamos (app em segundo plano, por exemplo)
            if (patch !== panelRef.current?.patch) reload();
          } catch (e) {
            console.log(`[amp] sem resposta (${i + 1}/2): ${e}`);
          }
        }
        if (!ok && ampRef.current === amp) reconnect('o amp parou de responder');
      } finally {
        checking.current = false;
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [reconnect],
  );

  useEffect(() => {
    const amp = new AmpClient(makeTransport());
    ampRef.current = amp;
    amp.lastRx = Date.now();
    let alive = true;
    const off = amp.onNotify((addr) => {
      const a = nibble(addr);
      if (a === nibble(ADDR.currentPatch)) setDirty(false);
      // mudança no painel ou troca de patch: relê (agrupa rajadas de notificações)
      if (reloadTimer.current) clearTimeout(reloadTimer.current);
      reloadTimer.current = setTimeout(reload, 150);
    });
    (async () => {
      try {
        await amp.connect();
        const n: Record<number, string> = {};
        for (const ch of CHANNELS) n[ch.patch] = nameFromBytes(await amp.read(patchNameAddr(ch.patch), NAME_LEN));
        if (!alive) return;
        setNames(n);
        await reload();
        if (!alive) return;
        retries.current = 0;
        setLink('ok');
        setStatus('ready');
      } catch (e) {
        if (!alive) return;
        console.log(`[amp] falha ao conectar: ${e}`);
        // perdeu a conexão no meio do uso: tenta mais algumas vezes antes da tela de erro
        if (panelRef.current && retries.current < MAX_RETRIES) {
          retries.current++;
          setTimeout(() => alive && setSession((n) => n + 1), 800 * retries.current);
          return;
        }
        retries.current = 0;
        setLink('ok');
        setError(String(e));
        setStatus('error');
      }
    })();
    return () => {
      alive = false;
      off();
      if (ampRef.current === amp) ampRef.current = null;
      amp.close().catch(() => undefined);
    };
  }, [makeTransport, reload, session]);

  // vigia: se o amp fica quieto, pergunta se ele ainda está lá
  useEffect(() => {
    if (status !== 'ready' || link !== 'ok') return;
    const t = setInterval(() => check(false), WATCH_MS);
    // voltou do segundo plano / tela desbloqueada: confere na hora
    const sub = AppState.addEventListener('change', (st) => {
      if (st === 'active') check(true);
    });
    return () => {
      clearInterval(t);
      sub.remove();
    };
  }, [status, link, check]);

  /** Escrita que falhou (USB travado, cabo...) dispara a conferência na hora. */
  const sendWrite = useCallback(
    (amp: AmpClient, addr: Addr, data: number[]) => {
      amp.write(addr, data).catch((e) => {
        console.log(`[amp] escrita falhou: ${e}`);
        check(true);
      });
    },
    [check],
  );

  /** Escreve já, ou no máximo a cada 40 ms por endereço (arrastar knob gera muitas mudanças). */
  const write = useCallback((addr: Addr, data: number[], throttle = false) => {
    const amp = ampRef.current;
    if (!amp) return;
    setDirty(true);
    const key = nibble(addr);
    if (!throttle) {
      sendWrite(amp, addr, data);
      return;
    }
    const now = Date.now();
    const last = lastWrite.current.get(key) ?? 0;
    const pend = writeTimers.current.get(key);
    if (pend) clearTimeout(pend.t);
    const wait = Math.max(0, 40 - (now - last));
    const t = setTimeout(() => {
      writeTimers.current.delete(key);
      lastWrite.current.set(key, Date.now());
      sendWrite(amp, addr, data);
    }, wait);
    writeTimers.current.set(key, { t, addr, data });
  }, [sendWrite]);

  /** Escritas de knob ainda esperando o limite de taxa: manda já (flush) ou descarta. */
  const settleWrites = useCallback((send: boolean) => {
    const amp = ampRef.current;
    for (const [key, pend] of writeTimers.current) {
      clearTimeout(pend.t);
      if (send && amp) sendWrite(amp, pend.addr, pend.data);
      lastWrite.current.set(key, Date.now());
    }
    writeTimers.current.clear();
  }, [sendWrite]);

  const readNames = useCallback(async () => {
    const amp = ampRef.current;
    if (!amp) return;
    const n: Record<number, string> = {};
    for (const ch of CHANNELS) n[ch.patch] = nameFromBytes(await amp.read(patchNameAddr(ch.patch), NAME_LEN));
    setNames(n);
  }, []);

  const update = useCallback((next: PanelState) => {
    panelRef.current = next;
    setPanel(next);
  }, []);

  const actions = useMemo(() => {
    const cur = () => panelRef.current;
    const setAmp = (off: number, value: number, throttle = true) => {
      const p = cur();
      if (!p) return;
      const amp = p.amp.slice();
      amp[off] = value;
      update({ ...p, amp });
      write(ampAddr(off), [value], throttle);
    };
    return {
      toggleFx(key: FxKey) {
        const p = cur();
        if (!p) return;
        const on = !p.fx[key].on;
        update({ ...p, fx: { ...p.fx, [key]: { ...p.fx[key], on } } });
        write(swAddr(section(key).sw!), [on ? 1 : 0]);
      },
      togglePedalFx() {
        const p = cur();
        if (!p) return;
        const on = !p.pedalfx.on;
        const pf = PEDALFX();
        update({ ...p, pedalfx: { ...p.pedalfx, on } });
        write(controlAddr(pf.sw, section('pedalfx')), encode(pf.sw, on ? 1 : 0));
      },
      setColor(key: FxKey, color: number) {
        const p = cur();
        if (!p) return;
        update({ ...p, fx: { ...p.fx, [key]: { ...p.fx[key], color } } });
        write(colorAddr(section(key).color!), [color]);
      },
      setType(key: FxKey | 'pedalfx', type: number) {
        const p = cur();
        if (!p) return;
        const sec = section(key);
        if (key === 'pedalfx') {
          update({ ...p, pedalfx: { ...p.pedalfx, type } });
          write(controlAddr(sec.type!, sec), encode(sec.type!, type));
          return;
        }
        const f = p.fx[key];
        const types = f.types.slice();
        types[f.color] = type;
        update({ ...p, fx: { ...p.fx, [key]: { ...f, types } } });
        write(controlAddr(sec.type!, sec, f.color), encode(sec.type!, type));
      },
      setAmp,
      setAmpType(t: number) {
        setAmp(AMP.type, t, false);
      },
      toggleAmpVariation() {
        const p = cur();
        if (p) setAmp(AMP.variation, p.amp[AMP.variation] ? 0 : 1, false);
      },
      writeControl(c: Control, addr: Addr, value: number) {
        write(addr, encode(c, value), true);
      },
      /**
       * Troca de canal. Selecionar o canal atual de novo = Reverter: o amp recarrega o que está gravado
       * (o BTS não tem comando de descartar; clicar no patch atual na lista manda o mesmo PATCH_SELECT).
       */
      async selectPatch(patch: number) {
        const amp = ampRef.current;
        if (!amp) return;
        settleWrites(false); // knob ainda pendente não pode sujar o canal recém-carregado
        await amp.write(ADDR.patchSelect, [0, patch]);
        setDirty(false);
        // o amp notifica 00 00 00 00 e o reload vem pela notificação; garante mesmo assim
        setTimeout(reload, 200);
      },
      /** Lê o patch temporário inteiro (o som atual), para guardar como preset. Só leitura. */
      async readCurrent(onProgress?: Progress): Promise<PatchDump> {
        const amp = ampRef.current;
        if (!amp) throw new Error('amp desconectado');
        return readPatch(amp, null, onProgress);
      },
      /** Lê um canal gravado (patch 1..8) sem trocar de canal. Só leitura. */
      async readStored(patch: number, onProgress?: Progress): Promise<PatchDump> {
        const amp = ampRef.current;
        if (!amp) throw new Error('amp desconectado');
        return readPatch(amp, patch, onProgress);
      },
      /** Carrega um preset no som atual (patch temporário). Os canais gravados não mudam. */
      async loadDump(dump: PatchDump, onProgress?: Progress) {
        const amp = ampRef.current;
        if (!amp) throw new Error('amp desconectado');
        settleWrites(false);
        setDirty(true); // antes: se falhar no meio, o som atual já mudou em parte
        busy.current = true;
        try {
          await writeTemp(amp, dump, onProgress);
        } finally {
          busy.current = false;
          amp.lastRx = Date.now();
          await reload();
        }
      },
      /**
       * Grava o som atual (patch temporário) no canal `patch` com o nome `name` (padrão: o nome atual),
       * como o WRITE do BTS, e seleciona esse canal. Ver save.ts.
       */
      async savePatch(patch: number, name?: string): Promise<SaveResult> {
        const amp = ampRef.current;
        if (!amp) throw new Error('amp desconectado');
        if (!PATCH_WRITE_ENABLED) throw new Error('Gravar no canal está desligado (PATCH_WRITE_ENABLED).');
        if (!WRITABLE_PATCHES.includes(patch)) throw new Error(`Não dá para gravar em ${channelLabel(patch)}.`);
        settleWrites(true); // o que o usuário acabou de mexer entra na gravação
        busy.current = true;
        let res: SaveResult;
        try {
          res = await savePatch(amp, patch, name ?? cur()?.name ?? '');
        } finally {
          busy.current = false;
          amp.lastRx = Date.now();
        }
        setNames((n) => ({ ...n, [patch]: res.name }));
        setDirty(false);
        // como o BTS: 500 ms depois relê os nomes e o patch atual
        setTimeout(() => {
          readNames().catch((e) => console.log(`[amp] relendo nomes: ${e}`));
          reload();
        }, 500);
        return res;
      },
      readControls(ctls: { c: Control; addr: Addr }[]) {
        const amp = ampRef.current;
        return amp ? readControls(amp, ctls) : Promise.resolve(ctls.map(() => 0));
      },
    };
  }, [write, reload, update, settleWrites, readNames]);

  return { status, error, panel, names, dirty, rev, link, kind: ampRef.current?.kind, actions, ampRef };
}

