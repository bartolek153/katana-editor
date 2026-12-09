/**
 * Reporte de bug / ideia (sem React Native; testável). Monta o `ReportInput` do contrato e confere os limites.
 * Bug: anexa versão do app, Android, modelo do celular, amp (se conectado), log e print (privados no S3; a issue
 * pública só leva o ID do reporte). Ideia: sem log/print, a não ser que o usuário marque.
 */
import { LIMITS, ReportInput, ReportKind } from './types';

export type ReportDraft = {
  kind: ReportKind;
  title: string;
  description: string;
  attachLog: boolean;
  attachScreenshot: boolean;
};

export type ReportContext = {
  app: { version: string; build?: string };
  device: { model: string; android?: string };
  amp?: { model: string; firmware?: string } | null;
  /** Texto do log (o anel); cortado aqui no limite. */
  log?: string;
  screenshot?: { contentType: 'image/png' | 'image/jpeg'; size: number } | null;
};

/** Problema do formulário (null = pode enviar). */
export function draftProblem(d: ReportDraft): string | null {
  const t = d.title.trim();
  if (t.length < LIMITS.reportTitleMin) return `O título precisa de pelo menos ${LIMITS.reportTitleMin} letras.`;
  if (t.length > LIMITS.reportTitle) return `O título passa de ${LIMITS.reportTitle} caracteres.`;
  if (d.description.length > LIMITS.reportDescription) return `A descrição passa de ${LIMITS.reportDescription} caracteres.`;
  return null;
}

/** Corta pelo começo (fica o fim, o mais recente) até caber em `maxBytes` UTF-8. */
export function tailBytes(s: string, maxBytes: number): string {
  let bytes = 0;
  let i = s.length;
  while (i > 0) {
    const c = s.charCodeAt(i - 1);
    const lowSurrogate = c >= 0xdc00 && c <= 0xdfff && i >= 2;
    const b = lowSurrogate ? 4 : c < 0x80 ? 1 : c < 0x800 ? 2 : 3;
    if (bytes + b > maxBytes) break;
    bytes += b;
    i -= lowSurrogate ? 2 : 1;
  }
  return s.slice(i);
}

export function buildReport(d: ReportDraft, ctx: ReportContext): ReportInput {
  const p = draftProblem(d);
  if (p) throw new Error(p);
  const input: ReportInput = { kind: d.kind, title: d.title.trim() };
  const desc = d.description.trim();
  if (desc) input.description = desc;
  // versão/aparelho vão sempre (o bug exige; na ideia ajudam e não são privados)
  input.app = { version: ctx.app.version || '?', ...(ctx.app.build ? { build: ctx.app.build } : {}) };
  input.device = { model: ctx.device.model || '?', ...(ctx.device.android ? { android: ctx.device.android } : {}) };
  if (ctx.amp) input.amp = { model: ctx.amp.model, ...(ctx.amp.firmware ? { firmware: ctx.amp.firmware } : {}) };
  if (d.attachLog && ctx.log) {
    const log = tailBytes(ctx.log, LIMITS.reportLog);
    if (log) input.log = log;
  }
  if (d.attachScreenshot && ctx.screenshot && ctx.screenshot.size > 0) {
    if (ctx.screenshot.size > LIMITS.screenshot) throw new Error('O print passa de 5 MB; tire o anexo.');
    input.screenshot = ctx.screenshot;
  }
  return input;
}

/** Padrões ao trocar o tipo: bug anexa log e print; ideia não. */
export function defaultsFor(kind: ReportKind): Pick<ReportDraft, 'attachLog' | 'attachScreenshot'> {
  return kind === 'bug' ? { attachLog: true, attachScreenshot: true } : { attachLog: false, attachScreenshot: false };
}
