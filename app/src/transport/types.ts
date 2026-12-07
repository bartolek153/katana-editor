/**
 * Canal de SysEx com o amp. Mensagens são SysEx completas (F0 ... F7), sem o
 * empacotamento USB-MIDI: quem empacota é a implementação USB.
 */
export interface Transport {
  readonly kind: 'usb' | 'mock';
  open(): Promise<void>;
  close(): Promise<void>;
  send(sysex: number[]): Promise<void>;
  /** Chamado para cada SysEx recebido. Devolve a função para cancelar. */
  onMessage(cb: (msg: number[]) => void): () => void;
}
