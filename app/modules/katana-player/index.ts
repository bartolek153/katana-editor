/**
 * Módulo nativo do backing track (só Android; no Expo Go `KatanaPlayer` é null).
 *
 * ## O que faz
 * - **Importa** (`importAudio`): copia o arquivo (content:// do seletor ou do "Compartilhar") para
 *   `files/music/<id>.<ext>`, confere que há áudio e lê título/artista/duração.
 * - **Decodifica** (`decode`/`load`): MediaExtractor + MediaCodec → float → resampler polifásico (sinc
 *   janelado Kaiser, ~90 dB) → **48 kHz estéreo**, cache `cache/music/<id>.wav` (PCM 16 bits com dither).
 *   Progresso em `onDecodeProgress`.
 * - **Toca** numa thread própria (AudioTrack float, stream): play/pause/seek, loop A–B, velocidade 50–150 %
 *   sem mudar o tom e tom ±6 semitons sem mudar a velocidade (Sonic/WSOLA; com 100 % e 0 st o som passa
 *   direto, sem processamento), volume, clique (BPM manual, segue a música). Pede foco de áudio, pausa se
 *   o fone desconectar ou outro app tomar o foco.
 *
 * ## Relógio comum (integração com a gravação USB)
 * Todas as posições são **quadros a 48 kHz da música decodificada** (`frame`, float: interpolado).
 * Instantes são **`System.nanoTime()` em ns** (Android: igual a `clock_gettime(CLOCK_MONOTONIC)` no C
 * da captura USB; em `number` do JS a precisão é de 1 ns até ~104 dias ligado).
 *
 * Uma **âncora** `(ns, frame, speed)` diz: "no instante `ns`, o quadro `frame` da música estava saindo
 * do fone/alto-falante; a partir dali ela anda `speed` quadros da música por quadro de tempo real"
 * (speed = 0: pausado). Vem de `AudioTrack.getTimestamp` (flag PRECISE) — que já inclui o atraso do
 * Bluetooth quando o aparelho informa — ou, nos primeiros instantes, da cabeça de leitura menos o
 * atraso informado. O resíduo (Bluetooth que não informa direito + atraso da captura + reação) é medido
 * pela calibração (`src/player/calibration.ts`) e somado depois.
 *
 * Para saber qual quadro da música o guitarrista ouvia quando a captura USB recebeu a amostra do instante
 * `t` (CLOCK_MONOTONIC): `musicFrameAt(getClockLog(inicioDaTomada), t - atrasoCalibradoNs)` em
 * `src/player/clock.ts`. O registro guarda ~36 min de âncoras (30 por segundo, mais as de salto: seek,
 * volta do loop com instante exato, pausa e fim).
 *
 * ## Atraso da saída (`getOutputInfo`)
 * `type` ('bluetooth' | 'speaker' | 'wired' | 'usb' | 'other'), `reportedLatencyMs` (AudioTrack.getLatency
 * escondido − buffer do app: mixer + HAL + Bluetooth) e `measuredLatencyMs` (pelos timestamps: quadros que
 * o mixer já leu − quadros apresentados). Se o measured do Bluetooth vier pequeno (< ~80 ms), os
 * timestamps provavelmente não incluem o atraso do fone: a calibração resolve.
 */
import { NativeModule, requireOptionalNativeModule } from 'expo';

/** Taxa de tudo que o player conta (quadros). */
export const PLAYER_RATE = 48000;

export type ImportedAudio = {
  /** Nome do arquivo em files/music (chave da música no módulo). */
  file: string;
  /** Nome original (do seletor / Compartilhar). */
  sourceName: string;
  mime: string | null;
  codec: string | null;
  bytes: number;
  title: string | null;
  artist: string | null;
  album: string | null;
  durationMs: number | null;
};

export type DecodeInfo = {
  file: string;
  frames: number;
  durationMs: number;
  /** true = decodificou agora; false = o cache já existia. */
  decoded: boolean;
  sourceRate?: number;
  sourceChannels?: number;
  codec?: string;
  /** Amostras cortadas ao passar para 16 bits (overshoot do decodificador). */
  clipped?: number;
  decodeMs?: number;
  loaded?: boolean;
};

export type MixResult = { path: string; frames: number; musicFrames: number; clipped: number; ms: number };

export type VideoAlignResult = {
  offsetMs: number | null;
  /** 0–1: pico da correlação dos ataques e quanto ele passa do 2º melhor. */
  confidence: number;
  score?: number;
  second?: number;
  /** WAV que casou melhor (tomada ou seco). */
  ref?: string;
  reason?: string;
  ms: number;
};

export type VideoMuxResult = {
  path: string; durationMs: number; videoStartMs: number; audioPadMs: number; audioSkipMs: number; frames: number; ms: number;
};

export type SharedItem = { uri: string; mime: string | null };

export type TempoInfo = { bpm: number; beatFrame: number; confidence: number; minBpm: number; maxBpm: number };

export type PositionEvent = {
  frame: number;
  ns: number;
  speed: number;
  playing: boolean;
  precise: boolean;
  positionMs: number;
  durationMs: number;
};

export type PlayerState = {
  loaded: boolean;
  file: string | null;
  playing: boolean;
  durationFrames: number;
  speed: number;
  pitch: number;
  volume: number;
  loop: { enabled: boolean; a: number; b: number };
  click: { enabled: boolean; bpm: number; beatsPerBar: number; offsetFrames: number; volume: number };
  /** Modo looper (looperLoad): tamanho do loop e camadas no mixer; null/ausente = música. */
  looper?: { length: number; layers: string[] } | null;
  /** Só nos eventos: 'ended' | 'focus' | 'noisy' | 'error'. */
  reason?: string;
};

export type OutputKind = 'bluetooth' | 'speaker' | 'wired' | 'usb' | 'other';

export type OutputInfo = {
  type: OutputKind;
  bluetooth: boolean;
  /** AudioDeviceInfo.TYPE_* */
  deviceType: number;
  name: string | null;
  /** true = ainda não tocou: é o palpite pela lista de saídas. */
  guessed: boolean;
  bufferMs: number;
  reportedLatencyMs: number | null;
  measuredLatencyMs: number | null;
};

export type Clock = { ns: number; frame: number; speed: number; playing: boolean; precise: boolean };

/** Registro de âncoras em colunas (mesmo índice = mesma âncora). flags: 1 = PRECISE, 2 = JUMP depois. */
export type ClockLog = { ns: number[]; frame: number[]; speed: number[]; flags: number[] };

type Events = {
  onDecodeProgress(e: { file: string; progress: number }): void;
  onPosition(e: PositionEvent): void;
  onState(e: PlayerState): void;
  onRoute(e: OutputInfo): void;
  /** Chegou arquivo por Compartilhar/Abrir com: chamar getPendingShares(). */
  onShare(e: { count: number }): void;
  onError(e: { message: string }): void;
};

declare class KatanaPlayerModule extends NativeModule<Events> {
  getPendingShares(): SharedItem[];
  importAudio(uri: string, nameHint: string | null): Promise<ImportedAudio>;
  deleteSong(file: string): Promise<boolean>;
  isDecoded(file: string): boolean;
  cacheInfo(): { bytes: number; count: number; freeBytes: number };
  decode(file: string): Promise<DecodeInfo>;
  cancelDecode(): void;
  /** Decodifica se preciso e carrega (pausado no início). */
  load(file: string): Promise<DecodeInfo>;
  unload(): void;
  /** Carrega um WAV 16 bits 48 kHz estéreo (ex.: o mix de uma tomada) no lugar da música. Pausado no início. */
  loadFile(path: string): Promise<DecodeInfo>;
  /** false = foco de áudio negado ou nada carregado. */
  play(): boolean;
  pause(): void;
  /** Posição em quadros de 48 kHz. */
  seek(frame: number): void;
  /** 0,5 – 1,5 */
  setSpeed(speed: number): void;
  /** −6 – +6 semitons */
  setPitch(semitones: number): void;
  /** 0 – 1 */
  setVolume(volume: number): void;
  /** Quadros; loop de pelo menos 100 ms. */
  setLoop(enabled: boolean, a: number, b: number): void;
  /** Batidas da música em offsetFrames + k·(48000·60/bpm); acento a cada beatsPerBar. */
  setClick(enabled: boolean, bpm: number, beatsPerBar: number, offsetFrames: number, volume: number): void;
  getState(): PlayerState;
  nowNs(): number;
  getClock(): Clock;
  getClockLog(sinceNs: number): ClockLog;
  getOutputInfo(): OutputInfo;
  /**
   * Mistura a tomada `takePath` (WAV float 32 da gravação USB) com a música `songFile` (decodificada) em
   * `outPath` (WAV 16 bits estéreo). `map` = [quadroTomada, quadroMúsica, …] de `takeSync.ts` (quadro da
   * música < 0 = parada). Com `music` a música passa pelo Sonic (velocidade/tom como tocou). `songFile` vazio = só a tomada (map [0, -1]).
   */
  /** Corta a música decodificada em [a, b) quadros e guarda como música nova (WAV). A original não muda. */
  trimSong(file: string, a: number, b: number): Promise<{ file: string; bytes: number; durationMs: number }>;
  /** BPM e batida (quadro) da música decodificada; null se não decodificada ou sem pulso claro. */
  analyzeTempo(file: string): Promise<TempoInfo | null>;
  /** Pasta dos arquivos exportados (cache do app). */
  exportDir(): string;
  /** Apaga exportados com mais de `maxAgeMs`. */
  cleanExports(maxAgeMs: number): void;
  /** WAV 16 bits → M4A AAC-LC. Devolve o tamanho (bytes). */
  encodeM4a(wavPath: string, outPath: string, kbps: number): Promise<number>;
  /** Compartilhar do Android (arquivo da pasta de exportação). */
  shareFile(path: string, mime: string, title: string): void;
  /** Copia para Música/Katana Editor (Android 10+). Devolve a URI. */
  saveToMusic(path: string, displayName: string, mime: string): Promise<string>;
  /** `n` picos (0–1) da música decodificada, para desenhar a forma de onda; vazio se não decodificada. */
  songPeaks(file: string, n: number): Promise<number[]>;
  /**
   * Tomada + música alinhada pelo `map` (takeSync.ts). `music.speeds` = velocidade da música em cada ponto do
   * mapa (omitido = 1) e `music.semis` = tom (omitido = 0): a música passa pelo Sonic como tocou no fone.
   */
  mixTake(
    takePath: string, songFile: string, map: number[], outPath: string, takeGain: number, musicGain: number,
    music?: { speeds?: number[]; semis?: number },
  ): Promise<MixResult>;
  /** Relógio comum (System.nanoTime = CLOCK_MONOTONIC, ns): o mesmo de startNs da captura e do getClockLog. */
  nowNs(): number;
  /**
   * D (ms) = tempo do vídeo (desde o 1º quadro) em que a tomada começa, pelo som do microfone do vídeo × os
   * WAVs da tomada (`refs`: processada, seca), procurando em [minMs, maxMs]. offsetMs null = sem som no vídeo.
   */
  alignVideo(camPath: string, refs: string[], minMs: number, maxMs: number): Promise<VideoAlignResult>;
  /** MP4 = vídeo da câmera (copiado) + WAV 16 bits (AAC) começando em D = `offsetMs` no tempo do vídeo. */
  muxVideo(camPath: string, audioPath: string, outPath: string, offsetMs: number): Promise<VideoMuxResult>;
  /** Abre o arquivo no app do Android que souber mostrar (ex.: o vídeo da tomada). */
  openFile(path: string, mime: string): void;

  // ---------------- looper (src/looper/) ----------------
  /**
   * Modo looper: no lugar da música, um mixer de camadas de `length` quadros tocando em loop [0, length) (sem
   * velocidade/tom). O relógio é o mesmo (posição = quadro do loop; cada volta é um salto). Pausado no início.
   * Para voltar à música: `load` de novo (ou `unload`).
   */
  looperLoad(length: number): void;
  /** Camada (WAV float 32 estéreo de `length` quadros, numa sessão): entra em rampa de 10 ms de onde o cursor estiver. */
  looperAddLayer(id: string, path: string, gain: number): Promise<void>;
  /** Ganho (0–4; 0 = mudo) em rampa de 10 ms. */
  looperSetGain(id: string, gain: number): void;
  /** Tira a camada (rampa de saída). */
  looperRemoveLayer(id: string): void;
  looperClearLayers(): void;
  /** Clique só nas primeiras `n` voltas depois do seek (−1 = sempre): contagem antes da 1ª camada. */
  setClickPasses(n: number): void;
  looperInfo(): LooperInfo;
  /**
   * Recorta uma volta da tomada (`takePath`, WAV float 32 da sessão) numa camada `outPath` de `length` quadros.
   * `map` = [posição do loop, quadro da tomada (fracionário; ≤ −1e12 = sem dado), …] de `src/looper/align.ts`.
   */
  looperCut(takePath: string, map: number[], outPath: string, opts: LoopCutOptions): Promise<LoopCutResult>;
  looperPeaks(path: string, n: number): Promise<number[]>;
  /** Mix das camadas × ganhos repetido `repeats` vezes → WAV 16 bits (normaliza se passar de 0 dBFS). */
  looperExport(paths: string[], gains: number[], length: number, repeats: number, outPath: string, fadeOutMs: number): Promise<LoopExportResult>;
  /** Pasta das gravações (as sessões ficam em `loop_…` dentro dela). */
  looperRoot(): string;
  /** Cria a pasta de uma sessão nova e devolve o caminho. */
  looperNewSession(): Promise<string>;
  looperSessions(): Promise<{ dir: string; name: string; modified: number; bytes: number }[]>;
  /** Só `.json` dentro de uma sessão (troca atômica). */
  looperWriteText(path: string, text: string): Promise<void>;
  looperReadText(path: string): Promise<string>;
  /** Apaga um arquivo de uma sessão ou a pasta da sessão inteira. */
  looperDelete(path: string): Promise<void>;
}

export type LooperInfo = {
  active: boolean;
  length: number;
  layers: string[];
  /** Voltas completadas (ouvidas) desde o último seek, e o instante (ns) da última volta. */
  pass: number;
  wrapNs: number;
  frame: number;
  ns: number;
  playing: boolean;
  precise: boolean;
};

export type LoopCutOptions = {
  length: number;
  /** Quadros da tomada além deste ficam de fora (Parar no meio da volta). */
  maxTakeFrame?: number;
  /** Rampa nas bordas e emenda do loop (quadros; padrão 240 = 5 ms). */
  fadeFrames?: number;
  /** A tomada ainda está sendo gravada: vale o tamanho do arquivo, até `takeFrames`. */
  growing?: boolean;
  takeFrames?: number;
};

export type LoopCutResult = { path: string; frames: number; validFrames: number; peak: number; seam: boolean; ms: number };
export type LoopExportResult = { path: string; frames: number; peak: number; gain: number; clipped: number; ms: number };

export const KatanaPlayer = requireOptionalNativeModule<KatanaPlayerModule>('KatanaPlayer');
