/**
 * Backup completo do amp num arquivo: o patch inteiro dos 4 canais (como os presets) + as configurações
 * globais (os blocos SYSTEM que a tela Configurações usa). Sem React, testável.
 *
 * Ler é só RQ1. Restaurar escreve: SYSTEM por DT1 direto (o BTS também não tem comando de gravar) e cada
 * canal como o "Gravar em canal" dos Presets (patch temporário + PATCH_WRITE), feito por quem chama.
 */
import { WRITABLE_PATCHES, channelLabel } from '../protocol/katana';
import { Addr, hex, parseAddr } from '../protocol/sysex';
import { PatchDump, Progress, Reader, Writer, dumpName, isCompleteDump, readPatch } from './patch';
import { SYS_BLOCKS } from './systemModel';

export type BackupChannel = { patch: number; label: string; name: string; dump: PatchDump };
export type BackupSystemBlock = { addr: string; data: number[] };

export type AmpBackup = {
  kind: 'katana-backup';
  v: 1;
  createdAt: number;
  /** Modelo pelo identity ("KATANA-50"…), para avisar ao restaurar noutro amp. */
  model: string | null;
  channels: BackupChannel[];
  system: BackupSystemBlock[];
};

/** Lê tudo do amp (só leitura). Canal que falhar faz o backup falhar: backup pela metade engana. */
export async function readBackup(amp: Reader, model: string | null, onProgress?: Progress, now = Date.now()): Promise<AmpBackup> {
  const perPatch = 86;
  const total = WRITABLE_PATCHES.length * perPatch + SYS_BLOCKS.length;
  let done = 0;
  const channels: BackupChannel[] = [];
  for (const patch of WRITABLE_PATCHES) {
    const base = done;
    const dump = await readPatch(amp, patch, (d) => onProgress?.(base + d, total));
    done = base + perPatch;
    channels.push({ patch, label: channelLabel(patch), name: dumpName(dump), dump });
  }
  const system: BackupSystemBlock[] = [];
  for (const b of SYS_BLOCKS) {
    system.push({ addr: hex(b.addr), data: await amp.read(b.addr, b.size, 1200) });
    onProgress?.(++done, total);
  }
  return { kind: 'katana-backup', v: 1, createdAt: now, model, channels, system };
}

/** Escreve as configurações globais do backup (DT1 por bloco). */
export async function writeBackupSystem(amp: Writer, b: AmpBackup, onProgress?: Progress): Promise<void> {
  for (let i = 0; i < b.system.length; i++) {
    const s = b.system[i];
    await amp.write(parseAddr(s.addr) as Addr, s.data);
    onProgress?.(i + 1, b.system.length);
  }
}

/** Confere um arquivo de backup; erro em português se não for um. */
export function parseBackup(text: string): AmpBackup {
  let o: unknown;
  try {
    o = JSON.parse(text);
  } catch {
    throw new Error('o arquivo não é um backup (JSON inválido)');
  }
  const b = o as Partial<AmpBackup> | null;
  if (!b || b.kind !== 'katana-backup' || b.v !== 1) throw new Error('o arquivo não é um backup do Katana Editor');
  if (!Array.isArray(b.channels) || !Array.isArray(b.system)) throw new Error('backup incompleto');
  const known = new Map(SYS_BLOCKS.map((s) => [hex(s.addr), s.size]));
  for (const c of b.channels) {
    if (!c || !WRITABLE_PATCHES.includes(c.patch) || !isCompleteDump(c.dump)) throw new Error('backup com canal estragado');
  }
  for (const s of b.system) {
    const size = s && known.get(s.addr);
    if (!size || !Array.isArray(s.data) || s.data.length !== size || !s.data.every((x) => Number.isInteger(x) && x >= 0 && x < 128)) {
      throw new Error('backup com configurações estragadas');
    }
  }
  return {
    kind: 'katana-backup', v: 1, createdAt: typeof b.createdAt === 'number' ? b.createdAt : 0,
    model: typeof b.model === 'string' ? b.model : null,
    channels: b.channels.map((c) => ({ patch: c.patch, label: channelLabel(c.patch), name: dumpName(c.dump), dump: c.dump })),
    system: b.system.map((s) => ({ addr: s.addr, data: [...s.data] })),
  };
}

/** "katana-backup_2026-12-08_14-30.json" */
export function backupFileName(createdAt: number): string {
  const d = new Date(createdAt);
  const p = (n: number) => String(n).padStart(2, '0');
  return `katana-backup_${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}.json`;
}
