#!/usr/bin/env python3
"""
Sonda o BOSS Katana Gen 3 para descobrir o Model ID usado nas mensagens SysEx Roland.

v2: a captura do API Monitor mostrou que o Tone Studio manda pedidos de 17 bytes
e recebe respostas de 14 bytes. Isso só fecha com um Model ID de 3 BYTES
(a v1 testava 4 bytes, por isso o amp ignorava tudo).

Envia SOMENTE pedidos de leitura (RQ1, comando 0x11). Nada é gravado no amp.
Não precisa de bibliotecas: fala direto com o dispositivo ALSA raw MIDI.

Uso:
    python3 tools/katana_probe.py                 # etapa 1: Model IDs 00 00 xx  (~1 min)
    python3 tools/katana_probe.py --deep          # etapa 2: Model IDs 00 xx yy  (~10-15 min)
    python3 tools/katana_probe.py --model "00 00 07"   # testa um Model ID específico
    python3 tools/katana_probe.py --dev /dev/snd/midiC2D0
"""
import argparse
import os
import select
import time

# Endereços candidatos (4 bytes). Um deles precisa existir para o amp responder.
ADDRS_WIDE = [[hi, 0x00, 0x00, 0x00] for hi in
              (0x00, 0x01, 0x02, 0x10, 0x20, 0x30, 0x40, 0x50, 0x60, 0x70, 0x7F)]
ADDRS_WIDE += [[0x7F, 0x00, 0x00, 0x01], [0x00, 0x00, 0x00, 0x01]]
ADDRS_DEEP = [[0x00, 0x00, 0x00, 0x00], [0x60, 0x00, 0x00, 0x00], [0x7F, 0x00, 0x00, 0x00]]
SIZE = [0x00, 0x00, 0x00, 0x01]  # pede 1 byte -> resposta de 14 bytes, igual ao Tone Studio


def checksum(data):
    return (128 - sum(data) % 128) % 128


def rq1(dev_id, model, addr, size):
    body = addr + size
    return bytes([0xF0, 0x41, dev_id, *model, 0x11, *body, checksum(body), 0xF7])


def hx(b):
    return " ".join(f"{x:02X}" for x in b)


def read_sysex(fd, timeout):
    buf = bytearray()
    end = time.time() + timeout
    while True:
        left = end - time.time()
        if left <= 0:
            break
        r, _, _ = select.select([fd], [], [], left)
        if r:
            try:
                buf += os.read(fd, 4096)
            except BlockingIOError:
                pass
    msgs, cur = [], None
    for b in buf:
        if b == 0xF0:
            cur = bytearray([b])
        elif cur is not None:
            cur.append(b)
            if b == 0xF7:
                msgs.append(bytes(cur))
                cur = None
    return msgs


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dev", default="/dev/snd/midiC2D0",
                    help="dispositivo raw MIDI (hw:2,0,0 = /dev/snd/midiC2D0)")
    ap.add_argument("--devid", default="10", help="Device ID em hex (padrão 10)")
    ap.add_argument("--model", help='Model ID para testar, ex: "00 00 07"')
    ap.add_argument("--deep", action="store_true", help="varre 00 xx yy (demora mais)")
    ap.add_argument("--wait", type=float, default=0.06, help="espera por resposta (s)")
    args = ap.parse_args()

    dev_id = int(args.devid, 16)
    if args.model:
        candidates = [[int(x, 16) for x in args.model.split()]]
        addrs = ADDRS_WIDE
    elif args.deep:
        candidates = [[0x00, a, b] for a in range(1, 0x80) for b in range(0x80)]
        addrs = ADDRS_DEEP
    else:
        candidates = [[0x00, 0x00, b] for b in range(0x80)]
        addrs = ADDRS_WIDE

    fd = os.open(args.dev, os.O_RDWR | os.O_NONBLOCK)
    read_sysex(fd, 0.2)  # descarta lixo pendente

    found = []
    t0 = time.time()
    try:
        for i, model in enumerate(candidates):
            # manda uma rajada (um RQ1 por endereço) e escuta as respostas juntas
            for addr in addrs:
                os.write(fd, rq1(dev_id, model, addr, SIZE))
                time.sleep(0.002)
            replies = read_sysex(fd, args.wait)
            for rep in replies:
                print(f"\n[RESPOSTA] model testado={hx(model)}")
                print(f"   recebido: {hx(rep)}")
                if len(rep) >= 14:
                    m = rep[3:6]
                    print(f"   -> Model ID = {hx(m)}  cmd={rep[6]:02X}  "
                          f"endereço = {hx(rep[7:11])}  dados = {hx(rep[11:-2])}")
            if replies:
                found.append(model)
                if not args.model:
                    break
            if i % 16 == 0:
                print(f"testando {hx(model)} ... ({time.time() - t0:.0f}s)", end="\r")
    finally:
        os.close(fd)

    print()
    if found:
        print("Model ID encontrado:", ", ".join(hx(m) for m in found))
    elif not args.deep and not args.model:
        print("Nada em 00 00 xx. Rode de novo com --deep.")
    else:
        print("Nenhuma resposta.")


if __name__ == "__main__":
    main()
