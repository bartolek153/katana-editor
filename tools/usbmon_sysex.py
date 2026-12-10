#!/usr/bin/env python3
"""
Extrai as mensagens SysEx de uma captura usbmon (pcap) do Katana Gen 3.

Captura (no host Linux, com o amp repassado para a VM Windows):
    sudo modprobe usbmon
    sudo tshark -i usbmon1 -F pcap -w captura.pcap      # 1 = barramento do amp (lsusb)

Uso:
    python3 tools/usbmon_sysex.py captura.pcap
    python3 tools/usbmon_sysex.py captura.pcap --devnum 12     # filtra um dispositivo
    python3 tools/usbmon_sysex.py captura.pcap --raw           # mostra também os pacotes USB crus

Lê pcap clássico (não pcapng) com link type 189 ou 220 (usbmon). Sem dependências.
Descobre sozinho se os bytes vêm empacotados em eventos USB-MIDI de 4 bytes ou crus,
e para cada SysEx Roland testa tamanhos de Model ID de 1 a 5 bytes, aceitando o que
fecha o checksum.
"""
import argparse
import struct

EP_OUT = {0x03}
EP_IN = {0x84, 0x85}
XFER_INTR, XFER_BULK = 1, 3

# Quantos bytes MIDI cada Code Index Number (CIN) do USB-MIDI carrega
CIN_LEN = {0x4: 3, 0x5: 1, 0x6: 2, 0x7: 3, 0x8: 3, 0x9: 3, 0xA: 3, 0xB: 3,
           0xC: 2, 0xD: 2, 0xE: 3, 0xF: 1, 0x2: 2, 0x3: 3}


def hx(b):
    return " ".join(f"{x:02X}" for x in b)


def read_pcap(path):
    with open(path, "rb") as f:
        gh = f.read(24)
        if len(gh) < 24:
            raise SystemExit("arquivo vazio")
        magic = gh[:4]
        if magic in (b"\xd4\xc3\xb2\xa1", b"\x4d\x3c\xb2\xa1"):
            e = "<"
        elif magic in (b"\xa1\xb2\xc3\xd4", b"\xa1\xb2\x3c\x4d"):
            e = ">"
        elif magic == b"\x0a\x0d\x0d\x0a":
            raise SystemExit("isso é pcapng: grave com 'tshark -F pcap' ou converta com "
                             "'editcap -F pcap entrada.pcapng saida.pcap'")
        else:
            raise SystemExit("não é um arquivo pcap")
        linktype = struct.unpack(e + "I", gh[20:24])[0]
        if linktype == 220:
            hdr_len = 64
        elif linktype == 189:
            hdr_len = 48
        else:
            raise SystemExit(f"link type {linktype} não é usbmon (esperado 189 ou 220)")
        while True:
            ph = f.read(16)
            if len(ph) < 16:
                return
            _, _, incl, _ = struct.unpack(e + "IIII", ph)
            pkt = f.read(incl)
            if len(pkt) < hdr_len:
                continue
            # cabeçalho usbmon: sempre na ordem de bytes da máquina que capturou (little endian aqui)
            (_id, ev, xfer, ep, devnum, busnum, _fs, _fd,
             ts_sec, ts_usec, _status, length, len_cap) = struct.unpack_from("<QBBBBHBBqiiII", pkt, 0)
            yield {
                "ev": chr(ev), "xfer": xfer, "ep": ep, "dev": devnum, "bus": busnum,
                "t": ts_sec + ts_usec / 1e6, "data": pkt[hdr_len:hdr_len + len_cap],
            }


def looks_usb_midi(data):
    if len(data) == 0 or len(data) % 4:
        return False
    for i in range(0, len(data), 4):
        cin = data[i] & 0x0F
        if data[i:i + 4] == b"\x00\x00\x00\x00":
            continue  # preenchimento
        if cin not in CIN_LEN:
            return False
    return True


def unpack_usb_midi(data):
    out = bytearray()
    for i in range(0, len(data), 4):
        cin = data[i] & 0x0F
        if cin in CIN_LEN and data[i:i + 4] != b"\x00\x00\x00\x00":
            out += data[i + 1:i + 1 + CIN_LEN[cin]]
    return bytes(out)


def decode_roland(msg):
    """Tenta F0 41 dev [model x k] cmd [addr 4] ... cs F7 com k = 1..5; devolve texto ou None."""
    if len(msg) < 8 or msg[1] != 0x41:
        return None
    for k in range(1, 6):
        ci = 3 + k
        if ci >= len(msg) - 2:
            break
        cmd = msg[ci]
        body = msg[ci + 1:-2]
        if cmd not in (0x11, 0x12) or len(body) < 4:
            continue
        if (sum(body) + msg[-2]) % 128 != 0:
            continue
        model = msg[3:ci]
        addr = body[:4]
        rest = body[4:]
        name = "RQ1" if cmd == 0x11 else "DT1"
        extra = f"tamanho={hx(rest)}" if cmd == 0x11 else f"dados={hx(rest)}"
        txt = ""
        if cmd == 0x12 and rest and all(0x20 <= c < 0x7F for c in rest):
            txt = f'  "{rest.decode()}"'
        return f"{name} model={hx(model)} end={hx(addr)} {extra}{txt}"
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("pcap")
    ap.add_argument("--devnum", type=int, help="só este número de dispositivo USB")
    ap.add_argument("--raw", action="store_true", help="mostra os pacotes USB crus")
    args = ap.parse_args()

    bufs = {}  # (dev, direção) -> SysEx em montagem
    t0 = None
    n_msgs = 0
    models = set()
    for p in read_pcap(args.pcap):
        if p["xfer"] not in (XFER_BULK, XFER_INTR) or not p["data"]:
            continue
        if args.devnum is not None and p["dev"] != args.devnum:
            continue
        if p["ep"] in EP_OUT and p["ev"] == "S":
            d = "OUT"
        elif p["ep"] in EP_IN and p["ev"] == "C":
            d = "IN "
        else:
            continue
        if t0 is None:
            t0 = p["t"]
        data = p["data"]
        midi = unpack_usb_midi(data) if looks_usb_midi(data) else data
        if args.raw:
            fmt = "usb-midi" if looks_usb_midi(data) else "cru"
            print(f"   [{d} ep={p['ep']:02X} dev={p['dev']} {fmt}] {hx(data)}")
        key = (p["dev"], d)
        for b in midi:
            if b == 0xF0:
                bufs[key] = bytearray([b])
            elif key in bufs:
                bufs[key].append(b)
                if b == 0xF7:
                    msg = bytes(bufs.pop(key))
                    n_msgs += 1
                    info = decode_roland(msg)
                    print(f"{p['t'] - t0:9.3f}s {d} ({len(msg):3d}) {hx(msg)}")
                    if info:
                        print(f"{'':12}-> {info}")
                        models.add(info.split("model=")[1].split(" end=")[0])

    print(f"\n{n_msgs} mensagens SysEx.")
    if models:
        print("Model ID(s) com checksum válido:", ", ".join(sorted(models)))


if __name__ == "__main__":
    main()
