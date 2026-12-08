/**
 * Agenda das camadas sendo gravadas (funções puras, testadas com node:test).
 *
 * Como num pedal: REC com o loop tocando arma uma camada para a volta seguinte (contada pelas voltas
 * ouvidas, `looperInfo().pass`); a camada grava exatamente aquela volta. REC de novo durante a gravação
 * enfileira mais uma camada na volta seguinte (sem buraco: a mesma tomada continua). Parar = a camada da volta
 * atual termina ali (o resto da volta fica mudo) e as da fila são canceladas.
 *
 * A captura grava uma tomada contínua enquanto há camada pendente; cada volta é recortada dela assim que já
 * foi capturada (fim da volta ouvido + atraso + folga) e entra no loop na hora.
 */

export type PendingLayer = {
  id: string;
  /** Volta (ouvida) que esta camada grava. */
  pass: number;
  /** Atraso da saída na hora de armar (ms). */
  delayMs: number;
  /** Instante (ns) em que a volta terminou de ser ouvida (ou do Parar); null = ainda gravando/armada. */
  endNs: number | null;
  /** Parar no meio da volta (ns). */
  punchNs: number | null;
};

export type Plan = { pending: PendingLayer[] };

export const EMPTY_PLAN: Plan = { pending: [] };

/** Folga depois do fim da volta antes de recortar: a captura ainda está chegando ao arquivo. */
export const CUT_MARGIN_MS = 300;

/**
 * Arma uma camada: na volta seguinte à que está tocando (`curPass`), ou depois da última da fila. `pass`
 * força a volta (1ª camada no modo compassos: a primeira volta inteira depois da contagem).
 */
export function arm(plan: Plan, id: string, curPass: number, delayMs: number, pass?: number): Plan {
  const last = plan.pending[plan.pending.length - 1];
  const p = pass ?? Math.max(curPass + 1, last ? last.pass + 1 : -Infinity);
  return { pending: [...plan.pending, { id, pass: p, delayMs, endNs: null, punchNs: null }] };
}

/** Ouviu a volta `pass` começar em `wrapNs`: as camadas de voltas anteriores terminaram. */
export function onPass(plan: Plan, pass: number, wrapNs: number): Plan {
  let changed = false;
  const pending = plan.pending.map((l) => {
    if (l.endNs == null && l.pass < pass) {
      changed = true;
      return { ...l, endNs: wrapNs };
    }
    return l;
  });
  return changed ? { pending } : plan;
}

/**
 * Parar em `nowNs` com a volta `curPass` tocando: a camada desta volta termina agora; as armadas para
 * voltas seguintes são canceladas (devolvidas em `cancelled`).
 */
export function punch(plan: Plan, nowNs: number, curPass: number): { plan: Plan; cancelled: PendingLayer[] } {
  const cancelled = plan.pending.filter((l) => l.endNs == null && l.pass > curPass);
  const pending = plan.pending
    .filter((l) => !(l.endNs == null && l.pass > curPass))
    .map((l) => (l.endNs == null && l.pass === curPass ? { ...l, endNs: nowNs, punchNs: nowNs } : l));
  return { plan: { pending }, cancelled };
}

/** Camadas que já podem ser recortadas em `nowNs`. */
export function dueCuts(plan: Plan, nowNs: number, marginMs = CUT_MARGIN_MS): PendingLayer[] {
  return plan.pending.filter((l) => l.endNs != null && nowNs >= l.endNs + (Math.max(0, l.delayMs) + marginMs) * 1e6);
}

export function drop(plan: Plan, id: string): Plan {
  return { pending: plan.pending.filter((l) => l.id !== id) };
}

/** Camada gravando agora (a volta dela está tocando) e se há outra na fila depois dela. */
export function status(plan: Plan, curPass: number): { recording: PendingLayer | null; armed: PendingLayer | null; queued: number } {
  const open = plan.pending.filter((l) => l.endNs == null);
  const recording = open.find((l) => l.pass === curPass) ?? null;
  const future = open.filter((l) => l.pass > curPass);
  return { recording, armed: future[0] ?? null, queued: future.length };
}

/** A tomada pode parar depois deste recorte (nenhuma camada aberta nem esperando)? */
export function lastCut(plan: Plan, id: string): boolean {
  return plan.pending.every((l) => l.id === id);
}
