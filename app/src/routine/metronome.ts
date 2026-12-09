/**
 * Metrônomo da rotina usando o clique do player nativo: o clique só toca com algo carregado, então carrega
 * um WAV de silêncio (20 s, no cache) em loop com um número inteiro de tempos. Tira a música do Studio
 * (ao voltar lá, escolher a música de novo).
 */
import { KatanaPlayer, PLAYER_RATE } from '../../modules/katana-player';
import { silentWav as silence } from '../player/silence';

const silentWav = () => silence(SECONDS);

const SECONDS = 20;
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
