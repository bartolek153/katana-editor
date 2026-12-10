/**
 * Módulo nativo do USB do Katana (só Android, só no app de desenvolvimento/instalado — o Expo Go não
 * tem este módulo, e aí `KatanaUsb` é null).
 */
import { NativeModule, requireOptionalNativeModule } from 'expo';

export type UsbInfo = { productName: string | null; out: number | null; in: number | null; maxPacket: number | null };

type Events = {
  onData(e: { bytes: number[] }): void;
  onStatus(e: { attached: boolean; open: boolean }): void;
  /** A cada ~50 ms enquanto a captura de áudio está ligada. */
  onAudioLevel(e: AudioLevel): void;
  /** Captura ligou/desligou, gravação começou/terminou (inclusive sozinha: amp desconectado, erro). */
  onAudioStatus(e: AudioStatus): void;
  /** Leitura do afinador (~20/s) enquanto ligado com setTuner e a captura está ligada. */
  onTuner(e: TunerEvent): void;
};

/** Resultado do motor do afinador em C (app/native/tuner), sobre a guitarra seca (canal 3). */
export type TunerEvent = {
  active: boolean; hz: number; midi: number; cents: number; confidence: number; level_db: number;
  /** corda mais próxima da afinação configurada (−1 no cromático) e o desvio em relação a ela */
  stringIndex: number; stringCents: number;
};

declare class KatanaUsbModule extends NativeModule<Events> {
  isAttached(): boolean;
  isOpen(): boolean;
  open(): Promise<UsbInfo>;
  write(bytes: number[]): Promise<void>;
  close(): Promise<void>;
  /** Diagnóstico: interfaces/endpoints e se as de áudio (1, 2) podem ser tomadas (não testa com a captura ligada). */
  audioInfo(): Promise<AudioInfo>;

  /** Liga a captura contínua do áudio USB (interface 2 alt 1, iso 0x8E). Precisa do USB aberto. */
  startCapture(): Promise<void>;
  /** Desliga a captura (uma gravação em andamento é fechada com reason "capture"). */
  stopCapture(): Promise<void>;
  /** Começa a gravar em WAV (liga a captura se precisar). */
  startRecording(opts?: RecordingOptions): Promise<{ path: string; dryPath: string | null }>;
  /** Para e espera o WAV fechar. wasRecording false = não estava gravando (devolve a última gravação). */
  stopRecording(): Promise<RecordingResult & { wasRecording: boolean }>;
  audioState(): AudioState;
  /**
   * Relógio da gravação em andamento (o WAV pode ser lido enquanto cresce, ex. o looper): instante (ns,
   * CLOCK_MONOTONIC) do 1º quadro, quadros já escritos e instante do fim do último. recording false = nada.
   */
  recordingClock(): { recording: boolean; startNs: number | null; frames: number; endNs: number | null };
  /** Gravações na pasta do app (as com cabeçalho velho, de quando o app morreu gravando, são reparadas). */
  listRecordings(): Promise<RecordingFile[]>;
  /** Pico absoluto por bloco de `hop` quadros do canal `channel` (0 = 1º) de uma gravação. */
  recordingEnvelope(path: string, channel: number, hop: number): Promise<Envelope>;
  /** Lê/escreve `<gravação>.sync.json` na pasta de gravações (só esse tipo de arquivo). */
  writeSyncFile(path: string, text: string): Promise<void>;
  readSyncFile(path: string): Promise<string>;
  /** Vídeo da câmera (uri `file://` do expo-camera) → `<tomada>_cam.mp4` ao lado da tomada. Devolve o caminho. */
  adoptCameraFile(src: string, takePath: string): Promise<string>;
  /** Apaga a gravação (e o arquivo _seco.wav junto). */
  deleteRecording(path: string): Promise<void>;
  /**
   * Liga/desliga o afinador (precisa da captura ligada para ter leituras). strings = notas MIDI das cordas,
   * da mais grave para a mais aguda (vazio = cromático); fmin = menor frequência procurada (0 = padrão).
   */
  setTuner(on: boolean, a4: number, strings: number[], fmin: number): void;
}

export type AudioInfo = {
  interfaces: {
    id: number; alt: number; cls: number; sub: number;
    endpoints: { address: number; type: number; attributes: number; maxPacket: number; interval: number }[];
  }[];
  claims: Record<string, boolean>;
};

/**
 * Formato do WAV (sempre float 32 bits, 48 kHz — exatamente as amostras que o amp manda):
 * - stereo: canais 1/2 (som processado);
 * - stereo+dry: o estéreo + `<nome>_seco.wav` mono com a guitarra seca (canal 3) para re-amp/edição;
 * - quad: os 4 canais crus num arquivo só (diagnóstico; `tools/analisa_captura.py` lê direto).
 */
export type RecordingLayout = 'stereo' | 'stereo+dry' | 'quad';

export type RecordingOptions = {
  layout?: RecordingLayout; // padrão stereo+dry
  /** Rampa de entrada/saída em ms (evita estalo ao cortar no meio do som). Padrão 3; 0 = sem. */
  fadeMs?: number;
  /** Nome do arquivo (sem .wav); padrão take_AAAAMMDD_HHMMSS. */
  name?: string;
  /** Subpasta da sessão do looper (`loop_…` dentro de gravações): a tomada não aparece na lista. */
  subdir?: string;
};

export type EndReason = 'user' | 'device' | 'io' | 'limit' | 'capture' | 'none';

export type RecordingResult = {
  path: string | null;
  dryPath: string | null;
  channels: number;
  frames: number;
  seconds: number;
  reason: EndReason;
  error: string | null;
  /** Quadros descartados porque a escrita não deu conta (anel cheio) durante a gravação. */
  lostFrames: number;
  /** Pacotes isócronos com erro durante a gravação. */
  pktErrors: number;
  /** Índice (quadros desde que a captura ligou) do 1º quadro do WAV. */
  startIndex: number;
  /**
   * Instante (System.nanoTime / CLOCK_MONOTONIC, ns — o mesmo relógio do katana-player) em que o 1º quadro
   * do WAV chegou pelo USB, e em que terminou o último. null se a captura não marcou tempo.
   */
  startNs: number | null;
  endNs: number | null;
};

export type Envelope = { rate: number; frames: number; hop: number; peak: number[] };

export type AudioLevel = {
  /** dBFS por canal (1/2 processado, 3/4 seco) na janela de ~50 ms; −150 = silêncio. */
  peak: number[];
  rms: number[];
  /** Amostras em 0 dBFS ou acima desde que a captura ligou, por canal. */
  clips: number[];
  recording: boolean;
  recSeconds: number;
  recFrames: number;
  recLostFrames: number;
  recPktErrors: number;
  captureSeconds: number;
  framesIn: number;
  packets: number;
  emptyPackets: number;
  pktErrors: number;
  xferErrors: number;
  /** Quadros descartados (anel cheio) desde que a captura ligou. */
  lostFrames: number;
  misaligned: number;
  absurd: number;
  /** Atraso atual entre a thread USB e a de escrita. */
  bufferMs: number;
  // a cada ~1 s (ausentes no primeiro segundo)
  /** CPU em % de um núcleo: processo inteiro, thread USB e thread de escrita. */
  cpuProcess?: number;
  cpuUsb?: number;
  cpuWriter?: number;
  /** Taxa medida (quadros/s), deve dar ~48000. */
  rate?: number;
  battery?: number | null;
  /** Corrente da bateria em mA (negativo = descarregando na maioria dos aparelhos). */
  batteryCurrentMa?: number | null;
};

export type AudioStatus =
  | { type: 'capture'; capturing: boolean; error?: string | null }
  | { type: 'recording'; recording: true; path: string; dryPath: string | null }
  | { type: 'recording'; recording: false; result: RecordingResult };

export type AudioState = {
  capturing: boolean;
  recording: boolean;
  recSeconds: number;
  paths: string[];
  error: string | null;
  dir: string;
};

export type RecordingFile = {
  path: string;
  name: string;
  dryPath: string | null;
  /** Tomada misturada com a música (`<nome>_mix.wav`), se já foi feita. */
  mixPath: string | null;
  /** Alinhamento com a música (`<nome>.sync.json`, escrito pelo JS), se foi gravada tocando junto. */
  syncPath: string | null;
  /** Vídeo cru da câmera (`<nome>_cam.mp4`, com o som do microfone), se a tomada foi gravada com vídeo. */
  camPath?: string | null;
  /** Vídeo final (`<nome>_video.mp4`: câmera + som da tomada/mix alinhados). */
  videoPath?: string | null;
  /** Alinhamento do vídeo (`<nome>.video.json`). */
  videoJsonPath?: string | null;
  bytes: number;
  modified: number;
  ok: boolean;
  channels: number;
  seconds: number;
  frames: number;
  /** O cabeçalho estava velho (app morreu gravando) e foi corrigido agora. */
  repaired: boolean;
  /** Ainda está sendo gravada. */
  recording: boolean;
  error: string | null;
};

export const KatanaUsb = requireOptionalNativeModule<KatanaUsbModule>('KatanaUsb');
