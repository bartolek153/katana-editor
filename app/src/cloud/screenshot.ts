/**
 * Print da tela para o reporte de bug: tirado ao tocar na engrenagem, ANTES das Configurações abrirem (é a tela em
 * que o problema estava). Fica só na memória/cache até o próximo; vai para a nuvem só se o usuário enviar um
 * reporte com o print marcado (S3 privado).
 */
import { File } from 'expo-file-system';
import { viewShotMod } from './native';

export type Shot = { uri: string; size: number; at: number; width?: number; height?: number };

let last: Shot | null = null;

export function lastScreenshot(): Shot | null {
  return last;
}

export function dropScreenshot() {
  if (last) viewShotMod()?.releaseCapture(last.uri);
  last = null;
}

/** Tira o print (até `timeoutMs`; se demorar ou falhar, segue sem). */
export async function captureForReport(timeoutMs = 600): Promise<Shot | null> {
  const vs = viewShotMod();
  if (!vs) return null;
  try {
    const uri = await Promise.race([
      vs.captureScreen({ format: 'jpg', quality: 0.8, result: 'tmpfile' }),
      new Promise<null>((res) => setTimeout(() => res(null), timeoutMs)),
    ]);
    if (!uri) return null;
    const f = new File(uri);
    const shot: Shot = { uri, size: f.exists ? f.size ?? 0 : 0, at: Date.now() };
    dropScreenshot();
    last = shot;
    return shot;
  } catch (e) {
    console.log('[reporte] print falhou:', e);
    return null;
  }
}
