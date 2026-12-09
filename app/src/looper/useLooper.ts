/**
 * Looper de camadas no Studio (estilo pedal). Junta o player em modo looper (`looperLoad`: mixer de camadas
 * em loop), a captura USB (uma tomada contínua enquanto há camada armada/gravando, na pasta da sessão) e a
 * agenda das voltas (machine.ts). Cada volta gravada é recortada da tomada (align.ts + `looperCut`) assim que
 * foi capturada e entra no loop na hora, de onde o cursor estiver.
 *
 * Fluxo:
 * - Compassos: REC → (contagem de 1 compasso) → a 1ª volta grava a 1ª camada → o loop segue tocando.
 * - Livre: REC abre, REC fecha (o tamanho é o tempo entre os dois); o loop começa a tocar no tempo de quem tocou.
 * - Com o loop tocando: REC arma a próxima camada (grava a volta seguinte); REC de novo durante a gravação
 *   enfileira mais uma; ■ = Parar (a camada termina ali; sem gravação, pausa o loop).
 *
 * O guitarrista ouve o loop no celular e a guitarra no amp: o alinhamento desconta o atraso calibrado da saída
 * (`syncDelays`, o mesmo do "tocar junto"); o ajuste fino de ouvido de cada camada refaz o recorte.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { KatanaPlayer, OutputInfo } from '../../modules/katana-player';
import { KatanaUsb } from '../../modules/katana-usb';
import { dumpName } from '../amp/patch';
import { recorderMounted } from '../audio/useRecorder';
import { AmpAccess, outputKey, outputLabel } from '../player/usePlayAlong';
import { setPref, usePrefs } from '../prefs/store';
import { TakeClock, freeHeardMap, freeStartFrame, heardMapFromLog, maxTakeFrame, takeMapFromHeard } from './align';
import { EMPTY_PLAN, PendingLayer, Plan, arm, drop, dueCuts, lastCut, onPass, punch, status } from './machine';
import {
  LoopLayer, LoopSession, LoopSettings, RATE, addLayer, clampSettings, countInStart, effectiveGains, filesToDelete,
  freeLoopFrames, loopFrames, newSession, parseSession, redoLayer, removeLayer, sessionTitle, undoLayer, updateLayer,
} from './model';

const P = KatanaPlayer;
const USB = KatanaUsb;
const FADE = 240; // 5 ms: emenda e bordas das camadas
const PEAK_BARS = 96;
const SESSION = 'session.json';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const base = (path: string) => path.split('/').pop() ?? path;

/** Camada armada/gravando: o que se sabe dela antes do recorte. */
type Meta = {
  n: number; armNs: number; take: string; output: string; outputLabel: string; calibrated: boolean; timbre: Promise<LoopLayer['timbre']>;
};

export type SessionInfo = {
  dir: string; name: string; modified: number; bytes: number;
  /** Do session.json (ausentes se não deu para ler). */
  title?: string; length?: number; layers?: number; bpm?: number | null;
};

/** Sessões com o resumo de cada session.json (nome, tamanho, camadas, BPM). */
async function listSessions(): Promise<SessionInfo[]> {
  if (!P) return [];
  const list = await P.looperSessions();
  return Promise.all(
    list.map(async (x) => {
      try {
        const s = parseSession(await P.looperReadText(`${x.dir}/${SESSION}`));
        return { ...x, title: s.title, length: s.length, layers: s.layers.length, bpm: s.settings.mode === 'bars' ? s.settings.bpm : null };
      } catch {
        return x;
      }
    }),
  );
}
export type LoopExport = { repeats: number; format: 'wav' | 'm4a' };

export function useLooper(amp: AmpAccess, output: OutputInfo | null, active: boolean) {
  const delays = usePrefs().syncDelays;
  const delay = delays[outputKey(output)] ?? null;
  const delayRef = useRef({ ms: delay?.delayMs ?? 0, calibrated: !!delay, key: outputKey(output), label: outputLabel(output) });
  delayRef.current = { ms: delay?.delayMs ?? 0, calibrated: !!delay, key: outputKey(output), label: outputLabel(output) };
  const ampRef = useRef(amp);
  ampRef.current = amp;

  const [cur, setCur] = useState<{ dir: string; s: LoopSession } | null>(null);
  const curRef = useRef(cur);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [plan, setPlanState] = useState<Plan>(EMPTY_PLAN);
  const planRef = useRef<Plan>(EMPTY_PLAN);
  const metas = useRef(new Map<string, Meta>());
  const [pass, setPass] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [firstFree, setFirstFree] = useState<{ t0: number } | null>(null);
  const firstFreeRef = useRef(firstFree);
  const [peaks, setPeaks] = useState<Record<string, number[]>>({});
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  /** Tomada crua sendo gravada (nome do arquivo na sessão). */
  const rec = useRef<{ path: string; file: string } | null>(null);
  /** Relógio final de cada tomada já fechada (para recortar/refazer depois). */
  const takeClocks = useRef(new Map<string, TakeClock>());
  /** Instante aproximado (ns) em que cada volta começou a ser ouvida. */
  const passStarts = useRef(new Map<number, number>());
  const lastPass = useRef(0);
  const ignoreUntil = useRef(0);
  const wasPlaying = useRef(false);
  const nextN = useRef(1);
  const saveChain = useRef<Promise<void>>(Promise.resolve());
  const opChain = useRef<Promise<unknown>>(Promise.resolve());
  const cutting = useRef(new Set<string>());
  /** Parando a tomada (a próxima só pode começar depois). */
  const stopping = useRef<Promise<unknown> | null>(null);
  /** Um REC está em andamento (a tomada já abriu, a camada ainda não foi armada). */
  const starting = useRef(false);
  const freeId = useRef<string | null>(null);

  const setPlan = (p: Plan) => {
    planRef.current = p;
    setPlanState(p);
  };

  // ---------------- sessão: salvar, abrir, motor ----------------

  const save = useCallback((dir: string, s: LoopSession) => {
    const c = { dir, s };
    curRef.current = c;
    setCur(c);
    nextN.current = Math.max(nextN.current, s.nextN);
    if (!P) return;
    const text = JSON.stringify(s);
    saveChain.current = saveChain.current.then(() => P.looperWriteText(`${dir}/${SESSION}`, text)).catch((e) => setNote('Não consegui salvar a sessão: ' + msg(e)));
  }, []);

  const refreshSessions = useCallback(async () => {
    if (!P) return;
    try {
      setSessions(await listSessions());
    } catch (e) {
      setNote(msg(e));
    }
  }, []);

  const loadPeaks = useCallback(async (dir: string, l: LoopLayer) => {
    if (!P) return;
    try {
      const v = await P.looperPeaks(`${dir}/${l.file}`, PEAK_BARS);
      setPeaks((m) => ({ ...m, [l.id]: v }));
    } catch {
      // camada sem arquivo: fica sem forma de onda
    }
  }, []);

  /** Clique conforme os ajustes; `countIn` = só a contagem antes desta volta (se não houver metrônomo). */
  const applyClick = useCallback((st: LoopSettings, countIn: boolean) => {
    if (!P) return;
    const bars = st.mode === 'bars';
    const on = bars && (st.metronome || (countIn && st.countIn));
    P.setClick(on, st.bpm, st.beatsPerBar, 0, st.clickVolume);
    P.setClickPasses(st.metronome ? -1 : countIn && st.countIn ? 1 : 0);
  }, []);

  const syncGains = useCallback((s: LoopSession) => {
    if (!P) return;
    const g = effectiveGains(s.layers);
    s.layers.forEach((l, i) => P.looperSetGain(l.id, g[i]));
  }, []);

  /** Põe a sessão no player (modo looper) com as camadas, pausado. */
  const prepareEngine = useCallback(async (dir: string, s: LoopSession) => {
    if (!P) return;
    P.pause();
    if (s.length <= 0) {
      P.unload();
      return;
    }
    P.looperLoad(s.length);
    applyClick(s.settings, false);
    const g = effectiveGains(s.layers);
    for (let i = 0; i < s.layers.length; i++) {
      try {
        await P.looperAddLayer(s.layers[i].id, `${dir}/${s.layers[i].file}`, g[i]);
      } catch (e) {
        setNote(`${s.layers[i].file}: ${msg(e)}`);
      }
    }
    lastPass.current = 0;
    passStarts.current.clear();
  }, [applyClick]);

  const deleteFiles = useCallback((dir: string, files: string[]) => {
    if (!P) return;
    for (const f of files) P.looperDelete(`${dir}/${f}`).catch(() => {});
  }, []);

  /** Sessão que nunca teve camada não fica para trás ao trocar de sessão. */
  const dropIfEmpty = useCallback((nextDir: string | null) => {
    const old = curRef.current;
    if (P && old && old.dir !== nextDir && !old.s.layers.length && !old.s.redo.length) P.looperDelete(old.dir).catch(() => {});
  }, []);

  const openSession = useCallback(async (dir: string) => {
    if (!P) return;
    if (rec.current || planRef.current.pending.length || firstFreeRef.current) return setNote('Pare a gravação antes de trocar de sessão');
    try {
      const s = parseSession(await P.looperReadText(`${dir}/${SESSION}`));
      dropIfEmpty(dir);
      setPeaks({});
      nextN.current = s.nextN;
      takeClocks.current.clear();
      curRef.current = { dir, s };
      setCur({ dir, s });
      await prepareEngine(dir, s);
      s.layers.forEach((l) => loadPeaks(dir, l));
    } catch (e) {
      setNote(`Não consegui abrir ${base(dir)}: ${msg(e)}`);
    }
  }, [prepareEngine, loadPeaks, dropIfEmpty]);

  const createSession = useCallback(async (settings?: LoopSettings) => {
    if (!P) return;
    if (rec.current || planRef.current.pending.length || firstFreeRef.current) return setNote('Pare a gravação antes de começar outra sessão');
    try {
      const dir = await P.looperNewSession();
      const s = newSession(settings ?? curRef.current?.s.settings);
      dropIfEmpty(dir);
      setPeaks({});
      nextN.current = 1;
      takeClocks.current.clear();
      save(dir, s);
      await prepareEngine(dir, s);
      refreshSessions();
    } catch (e) {
      setNote('Não consegui criar a sessão: ' + msg(e));
    }
  }, [save, prepareEngine, refreshSessions, dropIfEmpty]);

  const deleteSession = useCallback(async (dir: string) => {
    if (!P) return;
    const c = curRef.current;
    if (c?.dir === dir && (rec.current || planRef.current.pending.length || firstFreeRef.current)) return setNote('Pare a gravação antes de apagar');
    try {
      if (c?.dir === dir) {
        P.pause();
        P.unload();
        curRef.current = null;
        setCur(null);
      }
      await P.looperDelete(dir);
      const list = await listSessions();
      setSessions(list);
      if (c?.dir === dir) {
        if (list[0]) await openSession(list[0].dir);
        else await createSession();
      }
    } catch (e) {
      setNote('Apagar: ' + msg(e));
    }
  }, [openSession, createSession]);


  // ---------------- gravação (tomada crua contínua) ----------------

  const ensureRecording = useCallback(async (): Promise<string> => {
    const c = curRef.current;
    if (!USB || !c) throw new Error('captura indisponível');
    if (stopping.current) await stopping.current;
    if (rec.current) return rec.current.file;
    const n = c.s.nextRec;
    const r = await USB.startRecording({ layout: 'stereo', fadeMs: 0, name: `rec_${n}`, subdir: base(c.dir) });
    rec.current = { path: r.path, file: base(r.path) };
    const c2 = curRef.current ?? c;
    save(c2.dir, { ...c2.s, nextRec: Math.max(c2.s.nextRec, n + 1) });
    return rec.current.file;
  }, [save]);

  /** Para a tomada crua e guarda o relógio final dela. */
  const stopRecording = useCallback(async (): Promise<TakeClock | null> => {
    const r = rec.current;
    if (!USB || !r) return null;
    rec.current = null;
    let done: () => void = () => {};
    stopping.current = new Promise<void>((res) => (done = res));
    try {
      const res = await USB.stopRecording();
      if (res.startNs == null || res.endNs == null) throw new Error('a captura não marcou o tempo');
      const tc = { startNs: res.startNs, frames: res.frames, endNs: res.endNs };
      takeClocks.current.set(r.file, tc);
      return tc;
    } catch (e) {
      setNote('Gravação: ' + msg(e));
      return null;
    } finally {
      // a tomada só fica se alguma camada usa
      const c = curRef.current;
      if (c && ![...c.s.layers, ...c.s.redo].some((l) => l.src?.take === r.file) && !planRef.current.pending.length) {
        // espera recortes em andamento desta tomada
        setTimeout(() => {
          const c2 = curRef.current;
          if (c2 && !starting.current && ![...c2.s.layers, ...c2.s.redo].some((l) => l.src?.take === r.file)) P?.looperDelete(r.path).catch(() => {});
        }, 3000);
      }
      stopping.current = null;
      done();
      if (!recorderMounted()) USB.stopCapture().catch(() => {});
    }
  }, []);

  const readTimbre = useCallback((): Promise<LoopLayer['timbre']> => {
    const a = ampRef.current;
    return a ? a.readCurrent().then((d) => ({ name: dumpName(d), dump: d })).catch(() => null) : Promise.resolve(null);
  }, []);

  const newMeta = useCallback((take: string): { id: string; meta: Meta } => {
    const d = delayRef.current;
    const n = nextN.current++;
    const id = `${Date.now().toString(36)}${n}`;
    const meta: Meta = { n, armNs: P?.nowNs() ?? 0, take, output: d.key, outputLabel: d.label, calibrated: d.calibrated, timbre: readTimbre() };
    metas.current.set(id, meta);
    return { id, meta };
  }, [readTimbre]);

  /** Camada recortada → sessão + mixer. */
  const commitLayer = useCallback(async (dir: string, l: LoopLayer) => {
    const c = curRef.current;
    if (!P || !c || c.dir !== dir) return;
    const a = addLayer(c.s, l);
    deleteFiles(dir, filesToDelete(a.session, a.dropped));
    save(dir, a.session);
    loadPeaks(dir, l);
    if (!P.looperInfo().active) return; // saiu do looper enquanto recortava: fica só na sessão
    const g = effectiveGains(a.session.layers);
    await P.looperAddLayer(l.id, `${dir}/${l.file}`, g[g.length - 1]);
    syncGains(a.session);
  }, [save, syncGains, loadPeaks, deleteFiles]);

  /** Recorta uma volta gravada (machine.ts disse que já foi capturada) e põe no loop. */
  const cutPending = useCallback(async (pl: PendingLayer) => {
    const c = curRef.current;
    const meta = metas.current.get(pl.id);
    if (!P || !USB || !c || !meta) return;
    const L = c.s.length;
    try {
      const file = meta.take;
      let take: TakeClock | null = takeClocks.current.get(file) ?? null;
      let growing = false;
      if (rec.current?.file === file) {
        if (lastCut(planRef.current, pl.id)) take = await stopRecording();
        else {
          // a mesma tomada continua (camada na fila): recorta o arquivo enquanto cresce
          const rc = USB.recordingClock();
          take = rc.recording && rc.startNs != null && rc.endNs != null ? { startNs: rc.startNs, frames: rc.frames, endNs: rc.endNs } : null;
          growing = true;
        }
      }
      if (!take) throw new Error('a gravação não marcou o tempo');
      const log = P.getClockLog(meta.armNs - 5e9);
      const approx = passStarts.current.get(pl.pass) ?? (passStarts.current.get(pl.pass - 1) ?? meta.armNs) + (L * 1e9) / RATE;
      const m = heardMapFromLog(log, approx, L);
      if (!m) throw new Error('não achei a volta no relógio do player (a música parou?)');
      const map = takeMapFromHeard(m.heard, pl.delayMs, take);
      const id = pl.id;
      const out = `${c.dir}/layer_${id}.wav`;
      const res = await P.looperCut(`${c.dir}/${file}`, map, out, {
        length: L, maxTakeFrame: maxTakeFrame(take, pl.punchNs), fadeFrames: FADE, growing, takeFrames: growing ? take.frames : -1,
      });
      if (res.validFrames < RATE / 20) {
        P.looperDelete(out).catch(() => {});
        setNote(`Camada ${meta.n}: nada gravado`);
        return;
      }
      const layer: LoopLayer = {
        id, n: meta.n, file: base(out), createdAt: Date.now(), gain: 1, muted: false, solo: false, timbre: await meta.timbre,
        src: {
          take: file, takeStartNs: take.startNs, takeFrames: take.frames, takeEndNs: take.endNs, heard: m.heard,
          delayMs: pl.delayMs, nudgeMs: 0, punchNs: pl.punchNs, output: meta.output, outputLabel: meta.outputLabel, calibrated: meta.calibrated,
        },
        peak: res.peak,
      };
      await commitLayer(c.dir, layer);
    } catch (e) {
      setNote(`Camada ${meta.n}: ${msg(e)}`);
    } finally {
      metas.current.delete(pl.id);
      setPlan(drop(planRef.current, pl.id));
      if (!planRef.current.pending.length && rec.current && !firstFreeRef.current && !starting.current) await stopRecording();
    }
  }, [stopRecording, commitLayer]);

  /** Tomadas que terminaram agora: atualiza o relógio final nas camadas que vieram delas (recorte mais exato depois). */
  useEffect(() => {
    const c = cur;
    if (!c) return;
    let changed = false;
    const layers = c.s.layers.map((l) => {
      const tc = l.src && takeClocks.current.get(l.src.take);
      if (!l.src || !tc || (l.src.takeEndNs === tc.endNs && l.src.takeFrames === tc.frames)) return l;
      changed = true;
      return { ...l, src: { ...l.src, takeStartNs: tc.startNs, takeFrames: tc.frames, takeEndNs: tc.endNs } };
    });
    if (changed) save(c.dir, { ...c.s, layers });
  }, [cur, save]);

  // ---------------- relógio: voltas, recortes ----------------

  useEffect(() => {
    if (!active || !P) return;
    const id = setInterval(() => {
      const c = curRef.current;
      if (!c || c.s.length <= 0) return;
      const i = P.looperInfo();
      if (!i.active) return;
      const now = P.nowNs();
      if (now >= ignoreUntil.current && i.pass !== lastPass.current) {
        if (i.pass > lastPass.current) {
          for (let k = lastPass.current + 1; k < i.pass; k++) passStarts.current.set(k, i.wrapNs - ((i.pass - k) * c.s.length * 1e9) / RATE);
          passStarts.current.set(i.pass, i.wrapNs);
          setPlan(onPass(planRef.current, i.pass, i.wrapNs));
        }
        lastPass.current = i.pass;
        setPass(i.pass);
      }
      // o loop parou (Parar, outro app, segundo plano) com camada aberta: termina ali
      const settled = now >= ignoreUntil.current;
      if (settled && wasPlaying.current && !i.playing && planRef.current.pending.some((l) => l.endNs == null)) {
        const r = punch(planRef.current, now, lastPass.current);
        r.cancelled.forEach((l) => metas.current.delete(l.id));
        setPlan(r.plan);
      }
      if (settled && wasPlaying.current !== i.playing) {
        wasPlaying.current = i.playing;
        setPlaying(i.playing);
      }
      for (const l of dueCuts(planRef.current, now)) {
        if (cutting.current.has(l.id)) continue;
        cutting.current.add(l.id);
        opChain.current = opChain.current.then(() => cutPending(l)).catch(() => {}).finally(() => cutting.current.delete(l.id));
      }
      // nada pendente e a tomada ficou aberta (ex.: tudo cancelado): fecha
      const idle = () => !planRef.current.pending.length && !!rec.current && !firstFreeRef.current && !starting.current;
      if (idle() && !cutting.current.size && !stopping.current) {
        opChain.current = opChain.current.then(() => (idle() ? stopRecording() : null)).catch(() => {});
      }
    }, 40);
    return () => clearInterval(id);
  }, [active, cutPending, stopRecording]);

  /** Toca o loop a partir de `frame` (zera a contagem de voltas). */
  const startAt = useCallback((frame: number, countIn: boolean): boolean => {
    const c = curRef.current;
    if (!P || !c) return false;
    applyClick(c.s.settings, countIn);
    P.seek(frame);
    lastPass.current = 0;
    setPass(0);
    passStarts.current.clear();
    const now = P.nowNs();
    // logo depois do seek/play o motor ainda informa a volta e o "tocando" antigos
    ignoreUntil.current = now + 300e6;
    const lat = (output?.measuredLatencyMs ?? output?.reportedLatencyMs ?? 150) + (output?.bufferMs ?? 0);
    // começou no quadro 0: a volta 0 é inteira e começa a ser ouvida depois do atraso da saída
    if (frame === 0) passStarts.current.set(0, now + lat * 1e6);
    if (!P.play()) {
      setNote('O Android negou o áudio (ligação em andamento?)');
      return false;
    }
    wasPlaying.current = true;
    setPlaying(true);
    return true;
  }, [applyClick, output]);

  // ---------------- ações ----------------

  /** Fecha o loop livre: tamanho = tempo desde o 1º REC; toca (ou não) e recorta a 1ª camada. */
  const closeFree = useCallback(async (play: boolean) => {
    const c = curRef.current;
    const ff = firstFreeRef.current;
    const id = freeId.current;
    if (!P || !c || !ff || !id) return;
    const t1 = P.nowNs();
    starting.current = true; // a tomada fecha aqui, não pelo relógio
    const L = freeLoopFrames(ff.t0, t1);
    const s = { ...c.s, length: L };
    save(c.dir, s);
    P.looperLoad(L);
    applyClick(s.settings, false);
    if (play) startAt(freeStartFrame(P.nowNs(), t1, delayRef.current.ms + 30, L), false);
    firstFreeRef.current = null;
    setFirstFree(null);
    freeId.current = null;
    const meta = metas.current.get(id);
    setBusy('Preparando a 1ª camada…');
    try {
      await sleep(250); // o fim da tomada ainda está chegando
      if (!meta) throw new Error('camada perdida');
      const take = rec.current?.file === meta.take ? await stopRecording() : takeClocks.current.get(meta.take) ?? null;
      if (!take) throw new Error('a gravação não marcou o tempo');
      const heard = freeHeardMap(ff.t0, L);
      const out = `${c.dir}/layer_${id}.wav`;
      const res = await P.looperCut(`${c.dir}/${meta.take}`, takeMapFromHeard(heard, 0, take), out, { length: L, fadeFrames: FADE });
      await commitLayer(c.dir, {
        id, n: meta.n, file: base(out), createdAt: Date.now(), gain: 1, muted: false, solo: false, timbre: await meta.timbre,
        src: {
          take: meta.take, takeStartNs: take.startNs, takeFrames: take.frames, takeEndNs: take.endNs, heard, delayMs: 0, nudgeMs: 0,
          punchNs: null, output: '', outputLabel: 'loop livre', calibrated: false,
        },
        peak: res.peak,
      });
    } catch (e) {
      setNote('1ª camada: ' + msg(e));
    } finally {
      metas.current.delete(id);
      setBusy(null);
      starting.current = false;
    }
  }, [save, applyClick, startAt, stopRecording, commitLayer]);

  /** Botão REC. */
  const recPress = useCallback(async () => {
    const c = curRef.current;
    if (!P || !USB || !c || starting.current) return;
    setNote(null);
    const st = c.s.settings;
    // loop livre: 2º REC fecha
    if (firstFreeRef.current) return closeFree(true);
    if (c.s.length > 0 && status(planRef.current, lastPass.current).armed) return; // já tem uma na fila: ■ cancela
    starting.current = true;
    try {
      if (c.s.length <= 0 && st.mode === 'free') {
        // 1º REC do loop livre: grava até o próximo REC (o loop começa quando a gravação começa)
        const take = await ensureRecording();
        const { id } = newMeta(take);
        let t0 = P.nowNs();
        firstFreeRef.current = { t0 };
        setFirstFree({ t0 });
        freeId.current = id;
        for (let k = 0; k < 15; k++) {
          const rc = USB.recordingClock();
          if (rc.recording && rc.startNs != null) {
            t0 = Math.max(t0, rc.startNs);
            break;
          }
          await sleep(20);
        }
        firstFreeRef.current = { t0 };
        setFirstFree({ t0 });
        return;
      }
      let s = c.s;
      if (s.length <= 0) {
        // compassos: tamanho pelo BPM; a 1ª volta inteira (depois da contagem) grava a 1ª camada
        s = { ...s, length: loopFrames(st) };
        save(c.dir, s);
        P.looperLoad(s.length);
      }
      const L = s.length;
      const info = P.looperInfo();
      const take = await ensureRecording();
      const { id } = newMeta(take);
      if (!info.playing || c.s.length <= 0) {
        // loop parado: toca do começo (com contagem no modo compassos) e grava a 1ª volta inteira
        const ci = st.mode === 'bars' && st.countIn;
        if (!startAt(ci ? countInStart(st) : 0, true)) throw new Error('não deu para tocar');
        setPlan(arm(planRef.current, id, -1, delayRef.current.ms, ci ? 1 : 0));
      } else {
        setPlan(arm(planRef.current, id, info.pass, delayRef.current.ms));
      }
    } catch (e) {
      setNote('REC: ' + msg(e));
    } finally {
      starting.current = false;
    }
  }, [closeFree, ensureRecording, newMeta, save, startAt]);

  /** Botão ■ / ▶: Parar a camada (ou cancelar a armada); sem gravação, pausa/toca o loop. */
  const stopPress = useCallback(async () => {
    const c = curRef.current;
    if (!P || !c) return;
    if (firstFreeRef.current) return closeFree(false);
    if (planRef.current.pending.some((l) => l.endNs == null)) {
      const r = punch(planRef.current, P.nowNs(), lastPass.current);
      r.cancelled.forEach((l) => metas.current.delete(l.id));
      setPlan(r.plan);
      return;
    }
    const info = P.looperInfo();
    if (info.playing) {
      P.pause();
      wasPlaying.current = false;
      setPlaying(false);
    } else if (c.s.length > 0) startAt(0, false);
  }, [closeFree, startAt]);

  const canEdit = useCallback(() => !rec.current && !planRef.current.pending.length && !firstFreeRef.current, []);

  const undo = useCallback(() => {
    const c = curRef.current;
    if (!P || !c || !canEdit()) return;
    const u = undoLayer(c.s);
    if (!u.layer) return;
    P.looperRemoveLayer(u.layer.id);
    save(c.dir, u.session);
    syncGains(u.session);
  }, [save, syncGains, canEdit]);

  const redo = useCallback(async () => {
    const c = curRef.current;
    if (!P || !c || !canEdit()) return;
    const r = redoLayer(c.s);
    if (!r.layer) return;
    save(c.dir, r.session);
    const g = effectiveGains(r.session.layers);
    try {
      await P.looperAddLayer(r.layer.id, `${c.dir}/${r.layer.file}`, g[g.length - 1]);
      syncGains(r.session);
      if (!peaks[r.layer.id]) loadPeaks(c.dir, r.layer);
    } catch (e) {
      setNote('Refazer: ' + msg(e));
    }
  }, [save, syncGains, canEdit, peaks, loadPeaks]);

  const deleteLayer = useCallback((id: string) => {
    const c = curRef.current;
    if (!P || !c || !canEdit()) return;
    const r = removeLayer(c.s, id);
    P.looperRemoveLayer(id);
    deleteFiles(c.dir, filesToDelete(r.session, r.dropped));
    save(c.dir, r.session);
    syncGains(r.session);
  }, [save, syncGains, canEdit, deleteFiles]);

  const patchLayer = useCallback((id: string, patch: Partial<LoopLayer>) => {
    const c = curRef.current;
    if (!c) return;
    const s = updateLayer(c.s, id, patch);
    save(c.dir, s);
    syncGains(s);
  }, [save, syncGains]);

  const setGain = useCallback((id: string, gain: number) => patchLayer(id, { gain: Math.round(Math.min(1.5, Math.max(0, gain)) * 100) / 100 }), [patchLayer]);
  const toggleMute = useCallback((id: string) => {
    const l = curRef.current?.s.layers.find((x) => x.id === id);
    if (l) patchLayer(id, { muted: !l.muted });
  }, [patchLayer]);
  const toggleSolo = useCallback((id: string) => {
    const l = curRef.current?.s.layers.find((x) => x.id === id);
    if (l) patchLayer(id, { solo: !l.solo });
  }, [patchLayer]);

  /** Ajustes (BPM, compassos, modo…): só antes da 1ª camada; metrônomo e volume do clique a qualquer hora. */
  const setSettings = useCallback((patch: Partial<LoopSettings>) => {
    const c = curRef.current;
    if (!c) return;
    const st = clampSettings({ ...c.s.settings, ...patch });
    const structural = (['mode', 'bpm', 'beatsPerBar', 'bars'] as const).some((k) => k in patch && patch[k] !== c.s.settings[k]);
    if (structural && (c.s.layers.length || !canEdit())) return setNote('Para mudar o tamanho do loop, desfaça as camadas ou comece uma sessão nova');
    let s: LoopSession = { ...c.s, settings: st };
    if (structural && s.length) {
      // loop sem camadas (todas desfeitas): recomeça do zero
      deleteFiles(c.dir, filesToDelete({ ...s, redo: [] }, s.redo));
      s = { ...s, length: 0, redo: [] };
      P?.pause();
      P?.unload();
    }
    save(c.dir, s);
    // metrônomo/volume do clique mudam na hora (a contagem só vale ao começar a tocar)
    if (s.length > 0 && P?.looperInfo().active) applyClick(st, false);
  }, [save, canEdit, deleteFiles, applyClick]);

  const useTimbre = useCallback(async (id: string) => {
    const l = curRef.current?.s.layers.find((x) => x.id === id);
    const a = ampRef.current;
    try {
      if (!a) throw new Error('amp desconectado');
      if (!l?.timbre) throw new Error('esta camada não guardou o timbre');
      await a.loadDump(l.timbre.dump);
      setNote(`Timbre "${l.timbre.name}" carregado (não salvo em canal)`);
    } catch (e) {
      setNote('Timbre: ' + msg(e));
    }
  }, []);

  /** Ajuste fino de ouvido (ms; + = guitarra mais cedo no loop): refaz o recorte da tomada crua. */
  const setNudge = useCallback((id: string, nudgeMs: number) => {
    const run = async () => {
      const c = curRef.current;
      const l = c?.s.layers.find((x) => x.id === id);
      if (!P || !c || !l?.src) return;
      if (rec.current?.file === l.src.take) return setNote('Espere a gravação terminar para ajustar esta camada');
      const src = { ...l.src, nudgeMs: Math.round(nudgeMs) };
      const take = { startNs: src.takeStartNs, frames: src.takeFrames, endNs: src.takeEndNs };
      try {
        setBusy(`Ajustando camada ${l.n}…`);
        const res = await P.looperCut(`${c.dir}/${src.take}`, takeMapFromHeard(src.heard, src.delayMs + src.nudgeMs, take), `${c.dir}/${l.file}`, {
          length: c.s.length, maxTakeFrame: maxTakeFrame(take, src.punchNs), fadeFrames: FADE,
        });
        const c2 = curRef.current!;
        const s = updateLayer(c2.s, id, { src, peak: res.peak });
        save(c2.dir, s);
        const g = effectiveGains(s.layers);
        await P.looperAddLayer(id, `${c2.dir}/${l.file}`, g[s.layers.findIndex((x) => x.id === id)]);
        loadPeaks(c2.dir, l);
      } catch (e) {
        setNote('Ajuste: ' + msg(e));
      } finally {
        setBusy(null);
      }
    };
    opChain.current = opChain.current.then(run);
    return opChain.current;
  }, [save, loadPeaks]);

  /** Leva atraso + ajuste fino desta camada para a saída (vale para as próximas camadas e tomadas). */
  const applyNudgeToOutput = useCallback(async (id: string) => {
    await opChain.current;
    const c = curRef.current;
    const l = c?.s.layers.find((x) => x.id === id);
    if (!c || !l?.src || !l.src.output) return;
    const d = delays;
    const eff = Math.round(l.src.delayMs + l.src.nudgeMs);
    setPref('syncDelays', { ...d, [l.src.output]: { delayMs: eff, spreadMs: d[l.src.output]?.spreadMs ?? 0, at: Date.now(), label: l.src.outputLabel, mode: 'ouvido' } });
    save(c.dir, updateLayer(c.s, id, { src: { ...l.src, delayMs: eff, nudgeMs: 0, calibrated: true } }));
    setNote(`Atraso de ${l.src.outputLabel}: ${eff} ms (vale para as próximas camadas e tomadas)`);
  }, [delays, save]);

  /** Nome da sessão (vazio = volta ao padrão "Loop dd/mm hh:mm"). */
  const renameSession = useCallback(async (dir: string, title: string) => {
    if (!P) return;
    const t = title.trim();
    try {
      const c = curRef.current;
      if (c?.dir === dir) {
        const { title: _old, ...rest } = c.s;
        save(dir, t ? { ...rest, title: t } : rest);
        await saveChain.current;
      } else {
        const { title: _old, ...rest } = parseSession(await P.looperReadText(`${dir}/${SESSION}`));
        await P.looperWriteText(`${dir}/${SESSION}`, JSON.stringify(t ? { ...rest, title: t } : rest));
      }
      setSessions(await listSessions());
    } catch (e) {
      setNote('Renomear: ' + msg(e));
    }
  }, [save]);

  /**
   * Mix de uma sessão (volume/mudo/solo) repetido até ~`minSeconds` (no mínimo 4 voltas) → WAV na pasta de
   * exportação, para virar música (tocar junto em Tomadas).
   */
  const renderSession = useCallback(async (dir: string, minSeconds = 120) => {
    if (!P) throw new Error('módulo do player indisponível');
    await saveChain.current;
    const c = curRef.current;
    const s = c?.dir === dir ? c.s : parseSession(await P.looperReadText(`${dir}/${SESSION}`));
    if (!s.layers.length || s.length <= 0) throw new Error('este loop ainda não tem camadas');
    const repeats = Math.min(64, Math.max(4, Math.ceil((minSeconds * RATE) / s.length)));
    P.cleanExports(24 * 3600e3);
    const out = `${P.exportDir()}/loop_musica_${Date.now()}.wav`;
    await P.looperExport(s.layers.map((l) => `${dir}/${l.file}`), effectiveGains(s.layers), s.length, repeats, out, 30);
    return { path: out, session: s, repeats, title: sessionTitle(dir, s.title) };
  }, []);

  /** Mix das camadas (com volume/mudo/solo) repetido N vezes → arquivo na pasta de exportação. */
  const exportLoop = useCallback(async (o: LoopExport): Promise<{ path: string; name: string; mime: string }> => {
    const c = curRef.current;
    if (!P || !c || !c.s.layers.length) throw new Error('o loop não tem camadas');
    P.cleanExports(24 * 3600e3);
    const dir = P.exportDir();
    const m = /loop_(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})/.exec(c.dir);
    const name = (m ? `katana_loop_${m[1]}-${m[2]}-${m[3]}_${m[4]}-${m[5]}` : 'katana_loop') + `_x${o.repeats}`;
    const wav = `${dir}/${name}.wav`;
    const g = effectiveGains(c.s.layers);
    const r = await P.looperExport(c.s.layers.map((l) => `${c.dir}/${l.file}`), g, c.s.length, o.repeats, wav, 30);
    if (r.gain < 1) setNote(`A soma das camadas passava de 0 dBFS: exportado ${(20 * Math.log10(r.gain)).toFixed(1)} dB mais baixo`);
    if (o.format === 'wav') return { path: wav, name: `${name}.wav`, mime: 'audio/wav' };
    const m4a = `${dir}/${name}.m4a`;
    await P.encodeM4a(wav, m4a, 192);
    return { path: m4a, name: `${name}.m4a`, mime: 'audio/mp4' };
  }, []);

  // ---------------- entrar/sair do modo looper ----------------

  /** Para tudo: Parar nas camadas abertas, recorta as que deram tempo, fecha a tomada, tira o looper do player. */
  const shutdown = useCallback(async () => {
    if (!P) return;
    const now = P.nowNs();
    if (firstFreeRef.current) {
      // loop livre não fechado: descarta
      firstFreeRef.current = null;
      setFirstFree(null);
      freeId.current = null;
      const r = rec.current;
      await stopRecording();
      if (r) P.looperDelete(r.path).catch(() => {});
    }
    if (planRef.current.pending.length) {
      const r = punch(planRef.current, now, lastPass.current);
      r.cancelled.forEach((l) => metas.current.delete(l.id));
      setPlan(r.plan);
      if (P.looperInfo().active) P.pause();
      const wait = Math.max(0, ...r.plan.pending.map((l) => l.delayMs)) + 400;
      await sleep(wait);
      for (const l of dueCuts(planRef.current, P.nowNs(), 0)) {
        if (cutting.current.has(l.id)) continue;
        cutting.current.add(l.id);
        await cutPending(l).finally(() => cutting.current.delete(l.id));
      }
    }
    await opChain.current.catch(() => {});
    if (rec.current) await stopRecording();
    setPlan(EMPTY_PLAN);
    // a música pode já ter voltado ao player (aba Tomadas): só mexe se ainda for o looper
    if (P.looperInfo().active) {
      P.pause();
      P.unload();
    }
    wasPlaying.current = false;
    setPlaying(false);
  }, [stopRecording, cutPending]);

  const activeRef = useRef(active);
  activeRef.current = active;
  /** Fim do último shutdown (a calibração espera o looper sair do player antes de usá-lo). */
  const idle = useRef<Promise<void>>(Promise.resolve());
  useEffect(() => {
    if (!active || !P) return;
    let alive = true;
    (async () => {
      const list = await listSessions().catch(() => [] as SessionInfo[]);
      if (!alive) return;
      setSessions(list);
      const c = curRef.current;
      if (c) await prepareEngine(c.dir, c.s);
      else if (list[0]) await openSession(list[0].dir);
      else await createSession();
    })();
    return () => {
      alive = false;
      idle.current = shutdown().catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  const st = status(plan, pass);
  const s = cur?.s ?? null;
  const pendingN = (id: string | undefined) => (id ? metas.current.get(id)?.n ?? null : null);
  return {
    available: !!P && !!USB,
    dir: cur?.dir ?? null, session: s, sessions, refreshSessions, openSession, createSession, deleteSession,
    pass, playing, firstFree, peaks, note, setNote, busy,
    recordingN: pendingN(st.recording?.id), armedN: pendingN(st.armed?.id), queued: st.queued,
    /** Contagem antes da 1ª camada / da volta armada com o loop recém-começado. */
    countingIn: !!st.armed && st.armed.pass === 1 && pass === 0 && !!s && s.settings.mode === 'bars' && s.settings.countIn,
    cutting: plan.pending.some((l) => l.endNs != null),
    canEdit: !plan.pending.length && !firstFree && !rec.current,
    delayMs: delay?.delayMs ?? null, outputLabel: outputLabel(output),
    recPress, stopPress, undo, redo, deleteLayer, setGain, toggleMute, toggleSolo, setSettings, useTimbre, setNudge,
    applyNudgeToOutput, exportLoop, whenIdle: () => idle.current, renameSession, renderSession,
  };
}

export type Looper = ReturnType<typeof useLooper>;
