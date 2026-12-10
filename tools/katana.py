#!/usr/bin/env python3
"""
Fala com o BOSS Katana Gen 3 pelo raw MIDI do ALSA (Linux), sem dependências.
Protocolo descoberto na captura usbmon do BOSS Tone Studio (ver CLAUDE.md).

Uso:
    python3 tools/katana.py info                    # patch atual + nomes dos patches (só leitura)
    python3 tools/katana.py read 20000600 10        # RQ1: lê 10 bytes a partir de 20 00 06 00
    python3 tools/katana.py listen                  # ativa modo editor e mostra o que o amp notifica
    python3 tools/katana.py write 20000600 3C       # DT1: GAIN = 0x3C (só endereços conhecidos)
    python3 tools/katana.py patch 2                 # troca para o patch 2
    python3 tools/katana.py fx                      # estado dos 5 efeitos
    python3 tools/katana.py fx booster              # liga/desliga (alterna) o booster
    python3 tools/katana.py fx mod on|off           # liga ou desliga
    python3 tools/katana.py fx delay vermelho       # escolhe a variação: verde, vermelho, amarelo
    python3 tools/katana.py fx booster tipos        # lista os tipos de efeito possíveis
    python3 tools/katana.py fx booster tipo t-scream          # troca o tipo da cor ativa
    python3 tools/katana.py fx mod tipo chorus amarelo        # troca o tipo de uma cor específica
Opções: --dev /dev/snd/midiC0D0 (padrão: acha o KATANA3 sozinho)
"""
import argparse
import glob
import json
import os
import re
import select
import time

MODEL = [0x01, 0x05, 0x07]
DEV_ID = 0x10

FX = ["booster", "mod", "fx", "delay", "reverb"]
CORES = ["verde", "vermelho", "amarelo"]   # variação 0, 1, 2 (confirmado pelo usuário)
FX_ON = [0x20, 0x00, 0x08, 0x00]     # + FX_SW[n]: 00 desligado / 01 ligado
FX_SW = [0, 1, 2, 3, 5]              # 08 04 é DELAY2 (delay do solo), REVERB é 08 05
FX_TYPE_BASE = [0x0A, 0x10, 0x16, 0x28, 0x34]   # tipo da cor v: 20 00 (base + 2v) 00
FX_ENUM = ["BOOSTER_TYPE", "FX_TYPE", "FX_TYPE", "DELAY_TYPE", "REVERB_TYPE"]
MAP_FILE = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "data/katana_map.json")
FX_VAR = [0x20, 0x00, 0x04, 0x00]    # + n: variação 0..2 (cor do botão)
FX_KNOB = [0x20, 0x01, 0x1C, 0x00]   # + n: posição do knob do efeito

# Escritas liberadas: o que vimos o BTS/painel usar + tudo que está no mapa oficial do BTS
# (data/katana_map.json, gerado por tools/gen_map.py a partir do address_map.js).
KNOWN_WRITES = {
    (0x7F, 0x00, 0x00, 0x01): "modo editor (01 = liga)",
    (0x7F, 0x00, 0x01, 0x00): "troca de patch (2 bytes: 00 nn)",
    (0x20, 0x00, 0x06, 0x00): "GAIN",
    (0x20, 0x00, 0x06, 0x01): "VOLUME",
    (0x20, 0x00, 0x06, 0x02): "BASS",
    (0x20, 0x00, 0x06, 0x03): "MIDDLE",
    (0x20, 0x00, 0x06, 0x04): "TREBLE",
    **{(0x20, 0x00, 0x08, FX_SW[n]): f"{FX[n].upper()} liga/desliga" for n in range(5)},
    **{(0x20, 0x00, 0x04, n): f"{FX[n].upper()} variação" for n in range(5)},
}


_MAP = None


def bts_map():
    """{(a,b,c,d): parâmetro} + enums, do data/katana_map.json (vazio se não existir)"""
    global _MAP
    if _MAP is None:
        try:
            m = json.load(open(MAP_FILE))
            _MAP = ({tuple(int(x, 16) for x in p["addr"].split()): p for p in m["params"]},
                    m["enums"])
        except FileNotFoundError:
            _MAP = ({}, {})
    return _MAP


def hx(b):
    return " ".join(f"{x:02X}" for x in b)


def checksum(data):
    return (128 - sum(data) % 128) % 128


def u32(n):
    """inteiro -> 4 bytes de 7 bits (endereços e tamanhos Roland)"""
    return [(n >> 21) & 0x7F, (n >> 14) & 0x7F, (n >> 7) & 0x7F, n & 0x7F]


def nibble(addr):
    """4 bytes de 7 bits -> inteiro linear"""
    a, b, c, d = addr
    return (a << 21) | (b << 14) | (c << 7) | d


def rq1(addr, size):
    body = list(addr) + u32(size)
    return bytes([0xF0, 0x41, DEV_ID, *MODEL, 0x11, *body, checksum(body), 0xF7])


def dt1(addr, data):
    body = list(addr) + list(data)
    return bytes([0xF0, 0x41, DEV_ID, *MODEL, 0x12, *body, checksum(body), 0xF7])


def parse_addr(s):
    s = s.replace(" ", "")
    if not re.fullmatch(r"[0-9A-Fa-f]{8}", s):
        raise SystemExit(f"endereço inválido: {s} (use 8 dígitos hex, ex. 20000600)")
    return [int(s[i:i + 2], 16) for i in range(0, 8, 2)]


def find_dev():
    for card in glob.glob("/proc/asound/card*/id"):
        if open(card).read().strip().upper().startswith("KATANA"):
            n = re.search(r"card(\d+)", card).group(1)
            return f"/dev/snd/midiC{n}D0"
    raise SystemExit("KATANA3 não encontrado no ALSA (está repassado para a VM?)")


class Amp:
    def __init__(self, dev):
        self.fd = os.open(dev, os.O_RDWR | os.O_NONBLOCK)
        self.buf = bytearray()
        self.pending = []   # notificações espontâneas recebidas durante read()
        self.recv(0.1)  # descarta pendências

    def send(self, msg):
        os.write(self.fd, msg)

    def recv(self, timeout):
        """lê mensagens SysEx completas até 'timeout' segundos sem nada novo"""
        msgs = []
        end = time.time() + timeout
        while time.time() < end:
            r, _, _ = select.select([self.fd], [], [], max(0, end - time.time()))
            if not r:
                break
            try:
                self.buf += os.read(self.fd, 4096)
            except BlockingIOError:
                continue
            while True:
                s = self.buf.find(0xF0)
                e = self.buf.find(0xF7, s + 1) if s >= 0 else -1
                if s < 0 or e < 0:
                    break
                msgs.append(bytes(self.buf[s:e + 1]))
                del self.buf[:e + 1]
            end = time.time() + timeout
        return msgs

    def read(self, addr, size, timeout=0.5):
        """RQ1 e espera a resposta; volta assim que ela chega (blocos grandes podem vir
        em várias mensagens com endereços seguidos, então junta até completar 'size')."""
        self.send(rq1(addr, size))
        out = bytearray()
        start = nibble(addr)
        end = time.time() + timeout
        while len(out) < size and time.time() < end:
            for m in self.recv(0.02):
                d = decode(m)
                # notificações espontâneas do amp (outros endereços) ficam guardadas
                if d and d[0] == 0x12 and nibble(d[1]) == start + len(out):
                    out += d[2]
                else:
                    self.pending.append(m)
        return bytes(out)


def decode(m):
    """-> (cmd, addr, data) ou None"""
    if len(m) < 12 or m[1] != 0x41 or list(m[3:6]) != MODEL:
        return None
    body = m[7:-2]
    if checksum(body) != m[-2]:
        print(f"  (checksum errado: {hx(m)})")
    return m[6], tuple(body[:4]), body[4:]


def show(m):
    d = decode(m)
    if not d:
        return f"{hx(m)}"
    cmd, addr, data = d
    txt = "".join(chr(c) if 32 <= c < 127 else "." for c in data)
    label = KNOWN_WRITES.get(addr) or bts_map()[0].get(addr, {}).get("name", "")
    return (f"{'DT1' if cmd == 0x12 else hex(cmd)} {hx(addr)} = {hx(data)}"
            f"  {('[' + label + ']') if label else ''}  {txt if len(data) > 3 else ''}")


def cmd_info(amp):
    cur = amp.read([0, 0, 0, 0], 2)
    print("patch atual:", hx(cur) if cur else "(sem resposta)")
    name = amp.read([0x20, 0, 0, 0], 16)
    print("nome do patch atual:", repr(name.decode("ascii", "replace")))
    for n in range(10):
        a = 0x20 * 128 ** 3 + (0x10 + n * 0x10) * 128 ** 2
        nm = amp.read(u32(a), 16)
        print(f"  patch {n}: {hx(u32(a))}  {nm.decode('ascii', 'replace')!r}")


def norm(t):
    return re.sub(r"[^a-z0-9]", "", t.lower())


def type_addr(n, v):
    return [0x20, 0x00, FX_TYPE_BASE[n] + 2 * v, 0x00]


def type_names(n):
    names = bts_map()[1].get(FX_ENUM[n])
    if not names:
        raise SystemExit("data/katana_map.json não encontrado: rode python3 tools/gen_map.py")
    return names


def cmd_fx(amp, args):
    sw = amp.read(FX_ON, 6)
    var = amp.read(FX_VAR, 5)
    if len(sw) != 6 or len(var) != 5:
        raise SystemExit("sem resposta do amp")
    on = [sw[i] for i in FX_SW]
    if not args:
        for n, nome in enumerate(FX):
            names = type_names(n)
            tipos = []
            for v in range(3):
                t = amp.read(type_addr(n, v), 1)
                txt = names[t[0]] if t and t[0] < len(names) else "?"
                tipos.append(f"[{txt}]" if v == var[n] else txt)
            print(f"  {nome:8} {'LIGADO   ' if on[n] else 'desligado'}  {CORES[var[n]]:8}  "
                  + "  /  ".join(tipos))
        print("  (tipos na ordem verde / vermelho / amarelo; [ ] = cor ativa)")
        return
    nome = args[0].lower()
    if nome not in FX:
        raise SystemExit(f"efeito desconhecido: {nome} (use {', '.join(FX)})")
    n = FX.index(nome)
    op = args[1].lower() if len(args) > 1 else "toggle"
    if op == "tipos":
        for i, t in enumerate(type_names(n)):
            print(f"  {i:2}  {t}")
        return
    if op == "tipo":
        if len(args) < 3:
            raise SystemExit("use: fx <efeito> tipo <nome ou número> [cor]")
        names = type_names(n)
        resto = args[2:]
        cor = var[n]
        if resto[-1].lower() in CORES and len(resto) > 1:
            cor = CORES.index(resto.pop().lower())
        alvo = " ".join(resto)
        if alvo.isdigit():
            val = int(alvo)
        else:
            achados = [i for i, t in enumerate(names) if norm(t) == norm(alvo)] or \
                      [i for i, t in enumerate(names) if norm(alvo) in norm(t)]
            if len(achados) != 1:
                op_ = ", ".join(names[i] for i in achados) if achados else "nenhum"
                raise SystemExit(f"tipo '{alvo}' ambíguo ou desconhecido ({op_}); veja 'fx {nome} tipos'")
            val = achados[0]
        if not 0 <= val < len(names):
            raise SystemExit(f"número fora da faixa 0..{len(names) - 1}")
        addr = type_addr(n, cor)
        desc = f"{CORES[cor]} = {names[val]}"
    elif op in CORES:
        addr, val = FX_VAR[:3] + [n], CORES.index(op)
        desc = op
    else:
        val = {"on": 1, "liga": 1, "off": 0, "desliga": 0, "toggle": 1 - (on[n] & 1)}.get(op)
        if val is None:
            raise SystemExit("use: on, off, verde, vermelho, amarelo, tipos, tipo <nome> (ou nada para alternar)")
        addr = FX_ON[:3] + [FX_SW[n]]
        desc = "LIGADO" if val else "desligado"
    amp.send(dt1(addr, [val]))
    novo = amp.read(addr, 1)
    ok = novo == bytes([val])
    print(f"{nome}: {desc}" + ("" if ok else f"  (ATENÇÃO: releitura deu {hx(novo)})"))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dev")
    ap.add_argument("acao", choices=["info", "read", "listen", "write", "patch", "fx"])
    ap.add_argument("args", nargs="*")
    a = ap.parse_args()
    amp = Amp(a.dev or find_dev())

    if a.acao == "info":
        cmd_info(amp)
    elif a.acao == "read":
        addr = parse_addr(a.args[0])
        size = int(a.args[1], 0) if len(a.args) > 1 else 1
        data = amp.read(addr, size, 0.5)
        print(hx(addr), "=", hx(data) if data else "(sem resposta)")
    elif a.acao == "listen":
        amp.send(dt1([0x7F, 0, 0, 1], [1]))
        print("modo editor ligado. Mexa nos knobs/botões do amp (Ctrl+C para sair).")
        try:
            while True:
                for m in amp.recv(0.5):
                    print(f"{time.strftime('%H:%M:%S')}  {show(m)}")
        except KeyboardInterrupt:
            print()
    elif a.acao == "write":
        addr = parse_addr(a.args[0])
        data = [int(x, 16) for x in a.args[1:]]
        if tuple(addr) not in KNOWN_WRITES and tuple(addr) not in bts_map()[0]:
            raise SystemExit("endereço fora do mapa do BTS; escrita bloqueada (regra do projeto)")
        if any(x > 0x7F for x in data):
            raise SystemExit("bytes de dados precisam ser <= 7F")
        amp.send(dt1(addr, data))
        for m in amp.recv(0.3):
            print("  <-", show(m))
        print("enviado:", hx(dt1(addr, data)))
    elif a.acao == "patch":
        n = int(a.args[0])
        amp.send(dt1([0x7F, 0, 1, 0], [0, n]))
        for m in amp.recv(0.5):
            print("  <-", show(m))
        print("nome:", amp.read([0x20, 0, 0, 0], 16).decode("ascii", "replace"))
    elif a.acao == "fx":
        cmd_fx(amp, a.args)


if __name__ == "__main__":
    main()
