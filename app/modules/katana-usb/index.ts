/**
 * Módulo nativo do USB do Katana (só Android, só no app de desenvolvimento/instalado — o Expo Go não
 * tem este módulo, e aí `KatanaUsb` é null).
 */
import { NativeModule, requireOptionalNativeModule } from 'expo';

export type UsbInfo = { productName: string | null; out: number | null; in: number | null; maxPacket: number | null };

type Events = {
  onData(e: { bytes: number[] }): void;
  onStatus(e: { attached: boolean; open: boolean }): void;
};

declare class KatanaUsbModule extends NativeModule<Events> {
  isAttached(): boolean;
  isOpen(): boolean;
  open(): Promise<UsbInfo>;
  write(bytes: number[]): Promise<void>;
  close(): Promise<void>;
  /** Teste de gravação, etapa 1: interfaces/endpoints e se as de áudio (1, 2) podem ser tomadas. */
  audioInfo(): Promise<AudioInfo>;
  /** Teste de gravação, etapas 2/3: grava `seconds` s crus (float32 × 4 canais?) num arquivo. */
  recordTest(seconds: number): Promise<{ summary: string; path: string }>;
  stopRecordTest(): void;
}

export type AudioInfo = {
  interfaces: {
    id: number; alt: number; cls: number; sub: number;
    endpoints: { address: number; type: number; attributes: number; maxPacket: number; interval: number }[];
  }[];
  claims: Record<string, boolean>;
};

/** Resumo devolvido pelo C (katana_audio.c). */
export type RecordSummary = {
  ok: boolean; error: string; maxPacket: number; interval: number; requested: number; stopped: boolean;
  bytes: number; frames: number; seconds: number; rate: number; packets: number; empty: number;
  errors: number; firstErr: number; xferErrors: number; misaligned: number; absurd: number;
  writeErrors: number; minLen: number; maxLen: number; peakDb: number[];
};

export const KatanaUsb = requireOptionalNativeModule<KatanaUsbModule>('KatanaUsb');
