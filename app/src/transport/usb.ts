/** Transporte pelo módulo nativo: empacota SysEx em USB-MIDI (4 bytes) e remonta o que chega. */
import { KatanaUsb } from '../../modules/katana-usb';
import { UsbMidiParser, packSysEx } from '../protocol/usbMidi';
import { Transport } from './types';

export function usbAvailable(): boolean {
  return !!KatanaUsb;
}

export function usbAttached(): boolean {
  try {
    return !!KatanaUsb?.isAttached();
  } catch {
    return false;
  }
}

// O módulo nativo é um só: abrir e fechar entram numa fila, para o close() de uma conexão antiga
// (reconexão) não cair depois do open() da nova e derrubá-la.
let order: Promise<unknown> = Promise.resolve();
function inOrder<T>(f: () => Promise<T>): Promise<T> {
  const r = order.then(f, f);
  order = r.catch(() => undefined);
  return r;
}

export class UsbTransport implements Transport {
  readonly kind = 'usb' as const;
  private parser = new UsbMidiParser();
  private listeners = new Set<(m: number[]) => void>();
  private sub: { remove(): void } | null = null;
  private opened = false;

  async open() {
    if (!KatanaUsb) throw new Error('módulo USB indisponível (o Expo Go não tem; use o app de desenvolvimento)');
    this.sub = KatanaUsb.addListener('onData', ({ bytes }) => {
      for (const m of this.parser.feed(bytes)) this.listeners.forEach((cb) => cb(m));
    });
    const usb = KatanaUsb;
    await inOrder(async () => {
      await usb.close(); // começa do zero: fecha o que tiver ficado aberto (ex.: thread de leitura morta)
      await usb.open();
      this.opened = true;
    });
  }

  async close() {
    this.sub?.remove();
    this.sub = null;
    this.listeners.clear();
    if (!this.opened) return;
    this.opened = false;
    await inOrder(async () => {
      await KatanaUsb?.close();
    });
  }

  async send(sysex: number[]) {
    if (!KatanaUsb) throw new Error('módulo USB indisponível');
    await KatanaUsb.write(packSysEx(sysex));
  }

  onMessage(cb: (m: number[]) => void) {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }
}
