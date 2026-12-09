/**
 * WAV de silêncio no cache, para tocar só o clique do player nativo (o clique só sai com algo carregado):
 * metrônomo da rotina e calibração do fone (que assim não depende de música escolhida).
 */
import { File, Paths } from 'expo-file-system';
import { PLAYER_RATE } from '../../modules/katana-player';

const ready = new Map<number, Promise<string>>();

/** Caminho (sem file://) de um WAV de `seconds` s de silêncio, 16 bits estéreo 48 kHz. */
export function silentWav(seconds: number): Promise<string> {
  const hit = ready.get(seconds);
  if (hit) return hit;
  const p = (async () => {
    const f = new File(Paths.cache, `silencio_${seconds}s.wav`);
    const frames = seconds * PLAYER_RATE;
    const data = frames * 4;
    if (!f.exists || f.size !== 44 + data) {
      const b = new Uint8Array(44 + data);
      const v = new DataView(b.buffer);
      const s = (o: number, t: string) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
      s(0, 'RIFF'); v.setUint32(4, 36 + data, true); s(8, 'WAVE');
      s(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 2, true);
      v.setUint32(24, PLAYER_RATE, true); v.setUint32(28, PLAYER_RATE * 4, true); v.setUint16(32, 4, true); v.setUint16(34, 16, true);
      s(36, 'data'); v.setUint32(40, data, true);
      f.create({ overwrite: true });
      f.writeSync(b);
    }
    return decodeURIComponent(f.uri.replace(/^file:\/\//, ''));
  })();
  p.catch(() => ready.delete(seconds));
  ready.set(seconds, p);
  return p;
}
