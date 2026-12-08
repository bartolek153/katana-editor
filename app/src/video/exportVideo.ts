/** Exportar "Vídeo (MP4)": o vídeo cru da câmera + o WAV escolhido (mix/guitarra/seco), alinhados por D. */
import { KatanaPlayer } from '../../modules/katana-player';
import { KatanaUsb, RecordingFile } from '../../modules/katana-usb';
import { VideoInfo } from './videoSync';

export function hasVideo(f: RecordingFile): boolean {
  return !!f.camPath && !!f.videoJsonPath;
}

export async function exportVideo(f: RecordingFile, wav: string, out: string): Promise<void> {
  if (!KatanaPlayer || !KatanaUsb) throw new Error('módulos nativos indisponíveis');
  if (!f.camPath || !f.videoJsonPath) throw new Error('esta tomada não foi gravada com vídeo');
  const info = JSON.parse(await KatanaUsb.readSyncFile(f.videoJsonPath)) as VideoInfo;
  await KatanaPlayer.muxVideo(f.camPath, wav, out, info.offsetMs);
}
