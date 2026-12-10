/// <reference types="node" />
/**
 * Testes do protocolo (node:test, rodar com `npm test`).
 * Mensagens esperadas copiadas da captura real do BTS (docs/capturas/cap_sysex.txt, 06/12).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checksum, decode, dt1, nibble, parseAddr, rq1, u32, hex } from './sysex';
import { UsbMidiParser, packSysEx } from './usbMidi';
import { controlAddr, decodeValue, encode, fmtStringer, section, showValue, Control } from './params';
import { ADDR, patchNameAddr } from './katana';

const H = (s: string) => s.trim().split(/\s+/).map((x) => parseInt(x, 16));

test('RQ1 igual ao do BTS', () => {
  assert.equal(hex(rq1([0x7f, 0x01, 0x02, 0x02], 1)), 'F0 41 10 01 05 07 11 7F 01 02 02 00 00 00 01 7B F7');
  assert.equal(hex(rq1([0x20, 0x10, 0, 0], 16)), 'F0 41 10 01 05 07 11 20 10 00 00 00 00 00 10 40 F7');
  assert.equal(hex(rq1(patchNameAddr(3), 16)), 'F0 41 10 01 05 07 11 20 40 00 00 00 00 00 10 10 F7');
});

test('DT1 do modo editor igual ao do BTS', () => {
  assert.equal(hex(dt1(ADDR.editorMode, [1])), 'F0 41 10 01 05 07 12 7F 00 00 01 01 7F F7');
});

test('decode da resposta com nome do patch', () => {
  const d = decode(H('F0 41 10 01 05 07 12 20 30 00 00 42 61 73 65 20 20 20 20 20 20 20 20 20 20 20 20 35 F7'))!;
  assert.ok(d.checksumOk);
  assert.deepEqual(d.addr, [0x20, 0x30, 0, 0]);
  assert.equal(String.fromCharCode(...d.data).trim(), 'Base');
});

test('u32/nibble/checksum', () => {
  assert.deepEqual(u32(nibble([0x20, 0x01, 0x1e, 0x05])), [0x20, 0x01, 0x1e, 0x05]);
  assert.equal(checksum([0x7f, 0, 0, 1, 1]), 0x7f);
  assert.deepEqual(parseAddr('20 00 06 00'), [0x20, 0, 6, 0]);
  assert.deepEqual(patchNameAddr(7), [0x21, 0x00, 0, 0]); // passa de 7F para o próximo byte
});

test('USB-MIDI: identity request como no usbmon', () => {
  assert.equal(hex(packSysEx(H('F0 7E 7F 06 01 F7'))), '04 F0 7E 7F 07 06 01 F7');
  assert.equal(hex(packSysEx(H('F0 01 F7'))), '07 F0 01 F7');
  assert.equal(hex(packSysEx(H('F0 01 02 03 F7'))), '04 F0 01 02 06 03 F7 00');
});

test('USB-MIDI: remonta mensagens quebradas entre transferências', () => {
  const m1 = H('F0 41 10 01 05 07 12 20 30 00 00 42 61 73 65 20 20 20 20 20 20 20 20 20 20 20 20 35 F7');
  const m2 = H('F0 41 10 01 05 07 12 7F 00 00 01 01 7F F7');
  const all = [...packSysEx(m1), ...packSysEx(m2)];
  const p = new UsbMidiParser();
  const got = [...p.feed(all.slice(0, 20)), ...p.feed(all.slice(20, 36)), ...p.feed(all.slice(36))];
  assert.deepEqual(got, [m1, m2]);
});

test('params: endereço por cor (BOOSTER vermelho = BOOSTER(2))', () => {
  const sec = section('booster');
  const tone = sec.common!.find((c) => c.label === 'TONE')!;
  assert.deepEqual(controlAddr(tone, sec, 0), [0x20, 0x00, 0x0a, 0x03]);
  assert.deepEqual(controlAddr(tone, sec, 1), [0x20, 0x00, 0x0c, 0x03]);
  assert.deepEqual(controlAddr(sec.type!, sec, 1), [0x20, 0x00, 0x0c, 0x00]);
  assert.deepEqual(encode(tone, 0), [50]);
  assert.equal(decodeValue(tone, [60]), 10);
  assert.equal(showValue(tone, 10), '+10');
});

test('params: tipo do REVERB na cor amarela = 20 00 38 00', () => {
  const sec = section('reverb');
  assert.deepEqual(controlAddr(sec.type!, sec, 2), [0x20, 0x00, 0x38, 0x00]);
});

test('params: INTEGER4x4 (DELAY TIME)', () => {
  const c = { enc: 'INTEGER4x4', ofs: 0 } as Control;
  assert.deepEqual(encode(c, 912), [0x0, 0x3, 0x9, 0x0]); // 912 = 0x390
  assert.equal(decodeValue(c, [0x0, 0x3, 0x9, 0x0]), 912);
});

test('stringers do BTS', () => {
  assert.equal(fmtStringer("value + 'ms'", 400), '400 ms');
  assert.equal(fmtStringer("(value/10) + ((value%10)? '':'.0') + 's'", 25), '2.5 s');
  assert.equal(fmtStringer("((value>0)?'+':'')+(value/2)+((value&1)?'':'.0')+'<br>dB'", -7), '-3.5 dB');
  assert.equal(fmtStringer("(value < 0)? 'OFF' : value", -1), 'OFF');
  assert.equal(fmtStringer("value + '%'", 50), '50%');
});
