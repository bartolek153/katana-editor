/**
 * Metrônomo da rotina usando o clique do player nativo: o clique só toca com algo carregado, então carrega
 * um WAV de silêncio (20 s, no cache) em loop com um número inteiro de tempos. Tira a música do Studio
 * (ao voltar lá, escolher a música de novo).
 */
import { File, Paths } from 'expo-file-system';
import { KatanaPlayer, PLAYER_RATE } from '../../modules/katana-player';

const SECONDS = 20;
let ready: Promise<string> | null = null;

function silentWav(): Promise<string> {
  if (ready) return ready;
  ready = (async () => {
    const f = new File(Paths.cache, 'metronomo_silencio.wav');
    const frames = SECONDS * PLAYER_RATE;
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
  ready.catch(() => (ready = null));
  return ready;
}

let loaded = false;

export async function metronomeStart(bpm: number, beatsPerBar = 4): Promise<boolean> {
  const P = KatanaPlayer;
  if (!P) return false;
  if (!loaded) {
    await P.loadFile(await silentWav());
    loaded = true;
  }
  metronomeSet(bpm, beatsPerBar);
  P.seek(0);
  return P.play();
}

export function metronomeSet(bpm: number, beatsPerBar = 4) {
  const P = KatanaPlayer;
  if (!P || !loaded) return;
  const period = (60 / bpm) * PLAYER_RATE;
  const beats = Math.max(beatsPerBar, Math.floor((SECONDS * PLAYER_RATE - 1) / period / beatsPerBar) * beatsPerBar);
  P.setSpeed(1);
  P.setLoop(true, 0, Math.round(beats * period));
  P.setClick(true, bpm, beatsPerBar, 0, 1);
}

export function metronomeStop() {
  const P = KatanaPlayer;
  if (!P || !loaded) return;
  P.pause();
  P.setClick(false, 120, 4, 0, 1);
  P.setLoop(false, 0, 0);
  P.unload();
  loaded = false;
}
