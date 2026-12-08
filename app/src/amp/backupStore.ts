/** Backups do amp guardados no celular (pasta `backups/` do app) + compartilhar/importar arquivo. */
import { Directory, File, Paths } from 'expo-file-system';
import * as DocumentPicker from 'expo-document-picker';
import { KatanaPlayer } from '../../modules/katana-player';
import { AmpBackup, backupFileName, parseBackup } from './backup';

export type BackupEntry = { file: string; backup: AmpBackup };

function dir(): Directory {
  const d = new Directory(Paths.document, 'backups');
  if (!d.exists) d.create();
  return d;
}

/** Backups guardados, mais novos primeiro (arquivo ilegível fica de fora, sem apagar). */
export function listBackups(): BackupEntry[] {
  const out: BackupEntry[] = [];
  for (const it of dir().list()) {
    if (!(it instanceof File) || !it.name.endsWith('.json')) continue;
    try {
      out.push({ file: it.name, backup: parseBackup(it.textSync()) });
    } catch (e) {
      console.log(`[backup] ${it.name} ignorado:`, e);
    }
  }
  return out.sort((a, b) => b.backup.createdAt - a.backup.createdAt);
}

/** Guarda (troca atômica: .tmp e move). Devolve o nome do arquivo. */
export function saveBackup(b: AmpBackup): string {
  let name = backupFileName(b.createdAt);
  const d = dir();
  for (let i = 2; new File(d, name).exists; i++) name = backupFileName(b.createdAt).replace(/\.json$/, `_${i}.json`);
  const tmp = new File(d, name + '.tmp');
  tmp.create({ overwrite: true });
  tmp.writeSync(JSON.stringify(b));
  tmp.moveSync(new File(d, name), { overwrite: true });
  return name;
}

export function deleteBackup(name: string) {
  const f = new File(dir(), name);
  if (f.exists) f.delete();
}

/** Abre o Compartilhar do Android com o arquivo do backup (copiado para a pasta de exportação). */
export function shareBackup(name: string) {
  if (!KatanaPlayer) throw new Error('módulo indisponível');
  const exp = new Directory(Paths.cache, 'export');
  if (!exp.exists) exp.create();
  const dst = new File(exp, name);
  new File(dir(), name).copySync(dst, { overwrite: true });
  KatanaPlayer.shareFile(decodeURIComponent(dst.uri.replace(/^file:\/\//, '')), 'application/json', name);
}

/** Escolhe um arquivo de backup (Drive, Downloads…), confere e guarda na lista. null = cancelou. */
export async function importBackup(): Promise<BackupEntry | null> {
  const r = await DocumentPicker.getDocumentAsync({ type: ['application/json', 'application/octet-stream', 'text/plain'], copyToCacheDirectory: true });
  if (r.canceled || !r.assets?.length) return null;
  const b = parseBackup(await new File(r.assets[0].uri).text());
  return { file: saveBackup(b), backup: b };
}
