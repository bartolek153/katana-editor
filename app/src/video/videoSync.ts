/**
 * Vídeo da câmera junto com a tomada: contas de alinhamento (funções puras, testadas com node:test).
 *
 * Linha do tempo: "tempo do vídeo" = 0 no 1º quadro do MP4 da câmera. D (`offsetMs`) = tempo do vídeo em
 * que acontece o quadro 0 da tomada (negativo = a tomada começou antes do vídeo).
 *
 * 1. **Relógio comum** (grosso): a tomada tem `startNs` (CLOCK_MONOTONIC, carimbado pela captura USB).
 *    O expo-camera não diz quando o 1º quadro foi gravado, mas manda eventos de progresso ("já gravei d s",
 *    lidos do CameraX); cada um chega ao JS depois do instante a que se refere, então
 *    min(chegada − d) é o melhor palpite do começo do vídeo — sempre um pouco tarde (latência do evento,
 *    tipicamente dezenas de ms; o celular precisa confirmar). Sem eventos, sobra a hora do `recordAsync`
 *    + o tempo típico para a câmera começar (~0,5 s, bem incerto).
 * 2. **Som** (fino): o microfone grava junto com o vídeo e ouve a guitarra saindo do amp; o nativo
 *    (`KatanaPlayer.alignVideo`) correlaciona os ataques do microfone com os da tomada dentro da janela do
 *    passo 1 e acha D com ~1 ms (testado na JVM com sala simulada). Precisão final esperada: a do
 *    sincronismo áudio×vídeo do próprio MP4 da câmera (o CameraX põe os dois na mesma base; tipicamente
 *    ±1 quadro = ±33 ms) + o atraso do som até o microfone (~3 ms por metro).
 * 3. Se o som não serve (microfone negado, sala em silêncio — fone no amp —, confiança baixa), fica o
 *    relógio: erro de dezenas a centenas de ms.
 */

export type ProgressMark = { atNs: number; durationS: number };

/** Abaixo disso a correlação pelo som não vale (na JVM: tomada certa ~0,35–0,45; outra tomada ~0,01). */
export const MIN_SOUND_CONFIDENCE = 0.12;
/** Latência típica de um evento de progresso até o JS (o palpite pelo relógio chega tarde isso). */
export const PROGRESS_LATENCY_MS = 50;
/** Sem eventos: tempo típico entre `recordAsync` e o 1º quadro. */
export const START_LATENCY_MS = 500;

/** Palpite do instante (ns) do 1º quadro do vídeo; null sem eventos. */
export function estimateVideoStartNs(callNs: number, marks: ProgressMark[]): number | null {
  let best: number | null = null;
  for (const m of marks) {
    if (!(m.durationS > 0)) continue; // o 1º evento às vezes vem com 0 (ainda sem amostra)
    const s = m.atNs - m.durationS * 1e9;
    if (best == null || s < best) best = s;
  }
  // não pode ser antes de pedir para gravar
  return best == null ? null : Math.max(best, callNs);
}

export type SearchWindow = {
  /** D pelo relógio (ms). */
  guessMs: number;
  /** Onde procurar pelo som (ms). */
  minMs: number;
  maxMs: number;
  /** De onde veio o palpite. */
  from: 'progresso' | 'chamada';
};

/** D pelo relógio e a janela para procurar pelo som. */
export function searchWindow(takeStartNs: number, callNs: number, videoStartEstNs: number | null): SearchWindow {
  if (videoStartEstNs != null) {
    // palpite tarde ⇒ D real um pouco maior que tomada − palpite
    const raw = (takeStartNs - videoStartEstNs) / 1e6;
    const guessMs = raw + PROGRESS_LATENCY_MS;
    return { guessMs, minMs: raw - 300, maxMs: raw + 800, from: 'progresso' };
  }
  const guessMs = (takeStartNs - callNs) / 1e6 - START_LATENCY_MS;
  return { guessMs, minMs: guessMs - 1500, maxMs: guessMs + 1500, from: 'chamada' };
}

export type SoundAlign = { offsetMs: number | null; confidence: number } | null;

export type VideoOffset = { offsetMs: number; method: 'som' | 'relógio'; confidence: number };

/** Fica com o som se ele achou um pico confiável dentro da janela; senão, o relógio. */
export function chooseVideoOffset(win: SearchWindow, sound: SoundAlign): VideoOffset {
  if (sound && sound.offsetMs != null && sound.confidence >= MIN_SOUND_CONFIDENCE && sound.offsetMs >= win.minMs - 1 && sound.offsetMs <= win.maxMs + 1) {
    return { offsetMs: sound.offsetMs, method: 'som', confidence: sound.confidence };
  }
  return { offsetMs: win.guessMs, method: 'relógio', confidence: sound?.confidence ?? 0 };
}

/** `<tomada>.video.json`: como o vídeo foi alinhado (para refazer o MP4 com outro mix na exportação). */
export type VideoInfo = {
  version: 1;
  /** Nome do vídeo cru (`<tomada>_cam.mp4`). */
  cam: string;
  offsetMs: number;
  method: VideoOffset['method'];
  confidence: number;
  guessMs: number;
  from: SearchWindow['from'];
  facing: 'front' | 'back';
  /** Gravado sem o microfone (permissão negada): só o relógio. */
  mute: boolean;
  callNs: number;
  videoStartEstNs: number | null;
  takeStartNs: number | null;
};

export const camPathOf = (wav: string) => wav.replace(/\.wav$/, '_cam.mp4');
export const videoPathOf = (wav: string) => wav.replace(/\.wav$/, '_video.mp4');
export const videoJsonPathOf = (wav: string) => wav.replace(/\.wav$/, '.video.json');

export function describeVideoOffset(v: Pick<VideoInfo, 'method' | 'confidence' | 'offsetMs'>): string {
  return v.method === 'som'
    ? `alinhado pelo som (confiança ${Math.round(v.confidence * 100)} %)`
    : 'alinhado pelo relógio (pode ficar fora uns quadros)';
}
