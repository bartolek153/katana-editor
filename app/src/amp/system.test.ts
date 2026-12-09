/// <reference types="node" />
/** Configurações globais (SYSTEM 10 00 ..): endereços, exibição, leitura/escrita com o amp simulado. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AmpClient } from './client';
import { MockTransport } from '../transport/mock';
import { showValue } from '../protocol/params';
import { dt1, hex, nibble } from '../protocol/sysex';
import {
  SYS, SYS_BLOCKS, SYS_SECTIONS, SysControl, describeIdentity, getValue, readSystem, sysAddr, sysSection, sysWrite,
  visible, withBytes,
} from './systemModel';
import { createThrottle } from './throttle';
import { EMPTY_CLOUD, parsePrefs } from '../prefs/model';

const ctl = (sec: string, id: string): SysControl => {
  const c = sysSection(sec).controls.find((x) => x.id === id);
  if (!c) throw new Error('sem controle ' + id);
  return c;
};

test('SYSTEM: todo controle cai dentro de um bloco lido, em todas as memórias', () => {
  const inBlock = (a: number, n: number) =>
    SYS_BLOCKS.some((b) => a >= nibble(b.addr) && a + n <= nibble(b.addr) + b.size);
  for (const sec of SYS_SECTIONS) {
    for (const c of sec.controls) {
      for (let sel = 0; sel < 3; sel++) {
        // memória escolhida = sel (GLOBAL EQ tem 3, LINE OUT CUSTOM tem 2)
        let mem = new Map<number, number>();
        for (const p of Object.values(sec.subst ?? {})) {
          const s = sec.controls.find((x) => x.param === p)!;
          mem = withBytes(mem, sysAddr(s, sec, mem), [Math.min(sel, s.max)]);
        }
        const a = nibble(sysAddr(c, sec, mem));
        assert.ok(inBlock(a, c.bytes), `${c.id} (${sel}) fora dos blocos`);
      }
    }
  }
});

test('SYSTEM: endereços conferem com o address_map do BTS', () => {
  const empty = new Map<number, number>();
  const usb = sysSection('usb');
  assert.equal(hex(sysAddr(ctl('usb', 'usb-setting-mix-level-dial'), usb, empty)), '10 00 02 02');
  assert.equal(hex(sysAddr(ctl('usb', 'usb-setting-dry-out-level-dial'), usb, empty)), '10 00 02 04');
  const lo = sysSection('lineout');
  assert.equal(hex(sysAddr(ctl('lineout', 'line-out-sw-btn'), lo, empty)), '10 00 18 02');
  // GLOBAL EQ: memória vermelha (1) -> GLOBAL_PEQ(2) = 10 00 0E 00
  const g = sysSection('globaleq');
  const sel = ctl('globaleq', 'toneshape-switcher');
  assert.equal(hex(sysAddr(sel, g, empty)), '10 00 04 01');
  const red = withBytes(empty, sysAddr(sel, g, empty), [1]);
  assert.equal(hex(sysAddr(ctl('globaleq', 'toneshape-peq-low-gain-dial'), g, red)), '10 00 0E 01');
  assert.equal(hex(sysAddr(ctl('globaleq', 'toneshape-geq-16khz-slider'), g, red)), '10 00 14 09');
  assert.equal(hex(sysAddr(ctl('globaleq', 'toneshape-type-select-box'), g, red)), '10 00 08 01');
  // LINE OUT CUSTOM M2 -> LINEOUT(2) = 10 00 1C ..
  const m2 = withBytes(empty, [0x10, 0x00, 0x18, 0x00], [1]);
  assert.equal(hex(sysAddr(ctl('lineout', 'line-custom-m1-mic-type-select-box'), lo, m2)), '10 00 1C 00');
  assert.equal(hex(sysAddr(ctl('midi', 'midi-setting-rx-cc-exp-pedal-select-box'), sysSection('midi'), empty)), '10 00 26 06');
});

test('SYSTEM: exibição e codificação como no BTS', () => {
  const usbMix = ctl('usb', 'usb-setting-mix-level-dial');
  assert.equal(showValue(usbMix, 25), '50%'); // (value * 2) + '%'
  const toFx = ctl('usb', 'usb-setting-to-effect-level-dial');
  assert.equal(showValue(toFx, 3), '+3 dB');
  const g = sysSection('globaleq');
  const empty = new Map<number, number>();
  assert.deepEqual(sysWrite(toFx, sysSection('usb'), empty, -20).data, [0]); // ofs 20
  const band = ctl('globaleq', 'toneshape-geq-31hz-slider');
  assert.equal(showValue(band, 3), '+1.5 dB');
  assert.deepEqual(sysWrite(band, g, empty, 99).data, [48]); // limitado a +24 (+12 dB), ofs 24
  const freq = ctl('poweramp', 'power-amp-in-setting-cab-eq-freq-dial');
  assert.deepEqual(sysWrite(freq, sysSection('poweramp'), empty, 1).data, [0]); // ofs -1: 1 Hz = 00
  assert.equal(showValue(freq, 1), '1 Hz');
  const air = ctl('lineout', 'line-out-setting-line-out-mode-select-box');
  assert.deepEqual(air.options!.map((o) => o[1]), ['REC', 'BLEND', 'LIVE']);
  assert.equal(showValue(air, 1), 'LIVE'); // list_order [0, 2, 1] do BTS
  assert.equal(showValue(ctl('midi', 'midi-setting-rx-cc-booster-sw-select-box'), 15), 'CC#16');
  assert.equal(showValue(ctl('midi', 'midi-setting-rx-cc-booster-sw-select-box'), 31), 'CC#64');
});

test('SYSTEM: controles condicionais (AIR FEEL x CUSTOM, PEQ x GE-10)', () => {
  const lo = sysSection('lineout');
  const empty = new Map<number, number>();
  const air = ctl('lineout', 'line-out-setting-line-out-mode-select-box');
  const mic = ctl('lineout', 'line-custom-m1-mic-type-select-box');
  assert.equal(visible(air, lo, empty), true); // padrão SW = 0
  assert.equal(visible(mic, lo, empty), false);
  const custom = withBytes(empty, [0x10, 0x00, 0x18, 0x02], [1]);
  assert.equal(visible(air, lo, custom), false);
  assert.equal(visible(mic, lo, custom), true);
  const g = sysSection('globaleq');
  const ge10 = withBytes(empty, [0x10, 0x00, 0x06, 0x01], [1]); // TYPE da memória verde
  assert.equal(visible(ctl('globaleq', 'toneshape-geq-1khz-slider'), g, ge10), true);
  assert.equal(visible(ctl('globaleq', 'toneshape-peq-level-dial'), g, ge10), false);
});

test('SYSTEM: leitura e escrita com o amp simulado', async () => {
  const amp = new AmpClient(new MockTransport(1));
  await amp.connect();
  let steps = 0;
  const mem = await readSystem(amp, () => steps++);
  assert.equal(steps, SYS_BLOCKS.length);
  const usb = sysSection('usb');
  const mix = ctl('usb', 'usb-setting-mix-level-dial');
  assert.equal(getValue(mix, usb, mem), 25); // padrão do mapa
  assert.equal(getValue(ctl('midi', 'midi-setting-rx-cc-exp-pedal-select-box'), sysSection('midi'), mem), 47);
  const { addr, data } = sysWrite(mix, usb, mem, 40);
  await amp.write(addr, data);
  const again = await readSystem(amp);
  assert.equal(getValue(mix, usb, again), 40);
  assert.equal(describeIdentity(amp.identityReply)?.model, 'KATANA-50');
  await amp.close();
});

test('SYSTEM: notificação do amp chega pela região 10 00 ..', async () => {
  const mock = new MockTransport(1);
  const amp = new AmpClient(mock);
  await amp.connect();
  const got = new Promise<string>((resolve) => amp.onNotify((a, d) => resolve(hex([...a, ...d]))));
  // o amp real manda DT1 sozinho quando algo muda no painel; o simulado não, então simulamos a chegada
  (mock as unknown as { emit(m: number[]): void }).emit(dt1([0x10, 0x00, 0x04, 0x00], [1]));
  assert.equal(await got, '10 00 04 00 01');
  await amp.close();
});

test('identity: modelo pelo byte 10, como o BTS', () => {
  const id = describeIdentity([0xf0, 0x7e, 0x10, 0x06, 0x02, 0x41, 0x07, 0x05, 0x00, 0x00, 0x05, 0x00, 0x00, 0x00, 0xf7]);
  assert.equal(id?.model, 'KATANA-50');
  assert.equal(id?.revision, '05 00 00 00');
  assert.equal(describeIdentity(null), null);
  assert.equal(Object.keys(SYS.hidden).length > 0, true);
});

test('limite de escrita: no máximo 1 a cada 40 ms por endereço, a última sempre vai', async () => {
  const sent: number[] = [];
  const t = createThrottle((_a, d) => sent.push(d[0]), 40);
  for (let i = 1; i <= 5; i++) t.write([0x10, 0, 2, 1], [i]);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(sent, [5]); // rajada vira uma escrita só, com o último valor
  t.write([0x10, 0, 2, 1], [6]);
  t.flush(); // fechar a tela não perde a mudança pendente
  assert.deepEqual(sent, [5, 6]);
});

test('preferências: arquivo estragado ou incompleto volta ao padrão', () => {
  assert.deepEqual(parsePrefs(null), { reduceMotion: 'system', realNames: false, syncDelays: {}, videoQuality: '720p', videoPreview: 'small', cloud: EMPTY_CLOUD });
  assert.deepEqual(parsePrefs('{nada'), { reduceMotion: 'system', realNames: false, syncDelays: {}, videoQuality: '720p', videoPreview: 'small', cloud: EMPTY_CLOUD });
  assert.deepEqual(parsePrefs('{"reduceMotion":"reduce"}'), { reduceMotion: 'reduce', realNames: false, syncDelays: {}, videoQuality: '720p', videoPreview: 'small', cloud: EMPTY_CLOUD });
  assert.deepEqual(parsePrefs('{"reduceMotion":"x","realNames":true}'), { reduceMotion: 'system', realNames: true, syncDelays: {}, videoQuality: '720p', videoPreview: 'small', cloud: EMPTY_CLOUD });
  const d = parsePrefs('{"syncDelays":{"bluetooth:Fone":{"delayMs":183,"spreadMs":4,"at":1,"label":"Fone"},"x":{"delayMs":"a"},"y":{"delayMs":5000}}}');
  assert.deepEqual(d.syncDelays, { 'bluetooth:Fone': { delayMs: 183, spreadMs: 4, at: 1, label: 'Fone' } });
  assert.equal(parsePrefs('{"videoQuality":"1080p"}').videoQuality, '1080p');
  assert.equal(parsePrefs('{"videoQuality":"8k"}').videoQuality, '720p');
  assert.deepEqual(parsePrefs('{"cloud":{"apiUrl":" https://x.on.aws ","domain":3}}').cloud, { apiUrl: 'https://x.on.aws', domain: '', clientId: '' });
});
