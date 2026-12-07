#!/usr/bin/env python3
"""Analisa uma captura crua do teste de gravação do app (PLANO_GRAVACAO.md, etapa 2).

Formato esperado: float32 little-endian, 4 canais intercalados, 48 kHz
(1/2 = som processado estéreo, 3/4 = guitarra seca mono duplicada).

    python3 analisa_captura.py captura_XXXX.raw [--wav]

Mostra duração, pico/RMS por canal, se 3 == 4, buracos de zeros no meio do som (possível perda de
pacotes) e saltos bruscos no canal seco; --wav grava <nome>_proc.wav (1/2, estéreo) e <nome>_seco.wav
(3, mono) em float 32 bits (sem perda: exatamente as amostras que o amp mandou).
Python puro (sem numpy): uma captura de 10 min leva alguns minutos.
"""
import argparse
import math
import struct
import sys
from array import array

RATE = 48000
CH = 4
CHUNK = RATE  # quadros por bloco (1 s)


def db(v):
    return 20 * math.log10(v) if v > 0 else float('-inf')


class FloatWav:
    """WAV float 32 bits (WAVE_FORMAT_IEEE_FLOAT); o módulo wave só faz PCM inteiro."""

    def __init__(self, path, channels):
        self.f = open(path, 'wb')
        self.ch = channels
        self.n = 0
        self.f.write(self._header())

    def _header(self):
        data = self.n * self.ch * 4
        fmt = struct.pack('<HHIIHHH', 3, self.ch, RATE, RATE * self.ch * 4, self.ch * 4, 32, 0)
        return (b'RIFF' + struct.pack('<I', 4 + 8 + len(fmt) + 12 + 8 + data) + b'WAVE'
                + b'fmt ' + struct.pack('<I', len(fmt)) + fmt
                + b'fact' + struct.pack('<II', 4, self.n)
                + b'data' + struct.pack('<I', data))

    def write(self, samples):  # array('f') intercalado
        self.f.write(samples.tobytes())
        self.n += len(samples) // self.ch

    def close(self):
        self.f.seek(0)
        self.f.write(self._header())
        self.f.close()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('arquivo')
    ap.add_argument('--wav', action='store_true')
    a = ap.parse_args()
    if sys.byteorder != 'little':
        sys.exit('precisa de máquina little-endian')

    peak = [0.0] * CH
    sq = [0.0] * CH
    eq34 = eq12 = True
    absurd = 0
    frames = 0
    holes = []  # (quadro, tamanho) de zeros exatos com som em volta
    zrun_start = None
    last_loud = -10 ** 9  # último quadro com som
    jumps = []
    prev_dry = None
    leftover = 0
    base = a.arquivo.rsplit('.', 1)[0]
    wp = ws = None
    if a.wav:
        wp = FloatWav(base + '_proc.wav', 2)
        ws = FloatWav(base + '_seco.wav', 1)

    with open(a.arquivo, 'rb') as f:
        while True:
            b = f.read(CHUNK * CH * 4)
            if not b:
                break
            leftover = len(b) % (CH * 4)
            if leftover:
                b = b[: len(b) - leftover]
            s = array('f')
            s.frombytes(b)
            for i in range(len(s)):
                v = s[i]
                if not (abs(v) <= 8.0):  # NaN/enorme
                    absurd += 1
                    s[i] = 0.0
            n = len(s) // CH
            chans = [s[c::CH] for c in range(CH)]
            for c in range(CH):
                ch = chans[c]
                peak[c] = max(peak[c], max(map(abs, ch), default=0.0))
                sq[c] += math.fsum(v * v for v in ch)
            if eq34 and chans[2] != chans[3]:
                eq34 = False
            if eq12 and chans[0] != chans[1]:
                eq12 = False
            dry = chans[2]
            for k in range(n):
                fr = frames + k
                loud = abs(s[k * CH]) > 1e-3 or abs(dry[k]) > 1e-3
                silent = s[k * CH] == 0.0 and s[k * CH + 1] == 0.0 and dry[k] == 0.0
                if silent:
                    if zrun_start is None:
                        zrun_start = fr
                else:
                    if zrun_start is not None:
                        ln = fr - zrun_start
                        if ln >= 4 and fr - ln - last_loud < 480 and loud:
                            holes.append((zrun_start, ln))
                        zrun_start = None
                    if loud:
                        last_loud = fr
                if prev_dry is not None and abs(dry[k] - prev_dry) > 0.5:
                    jumps.append((fr, prev_dry, dry[k]))
                prev_dry = dry[k]
            if wp:
                st = array('f', bytes(n * 8))
                st[0::2] = chans[0]
                st[1::2] = chans[1]
                wp.write(st)
                ws.write(dry)
            frames += n

    print(f'{frames} quadros = {frames / RATE:.2f} s a {RATE} Hz')
    if leftover:
        print(f'aviso: arquivo não termina num quadro inteiro ({leftover} bytes sobrando)')
    if absurd:
        print(f'ATENÇÃO: {absurd} valores absurdos/NaN — o formato não é float32 × {CH}?')
    for c in range(CH):
        rms = math.sqrt(sq[c] / frames) if frames else 0
        print(f'  canal {c + 1}: pico {db(peak[c]):6.1f} dBFS   RMS {db(rms):6.1f} dBFS')
    print(f'  3 == 4: {eq34}   1 == 2: {eq12}')
    print(f'buracos de zeros no meio do som: {len(holes)}')
    for s0, ln in holes[:10]:
        print(f'  em {s0 / RATE:8.3f} s: {ln} quadros ({ln / RATE * 1000:.2f} ms)')
    print(f'saltos bruscos no canal 3 (> 0.5 entre amostras): {len(jumps)}')
    for fr, p, v in jumps[:10]:
        print(f'  em {fr / RATE:8.3f} s: {p:+.3f} → {v:+.3f}')
    if wp:
        wp.close(); ws.close()
        print(f'gravado {base}_proc.wav e {base}_seco.wav')
    return 0


if __name__ == '__main__':
    sys.exit(main())
