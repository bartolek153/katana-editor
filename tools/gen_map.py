#!/usr/bin/env python3
"""
Gera data/katana_map.json a partir do address_map.js e do resource.js do BOSS Tone Studio
(extraídos do ZIP embutido no .exe para local/bts_extract/).

    python3 tools/gen_map.py [local/bts_extract] [data/katana_map.json]

Endereços no JS estão no formato "bytes de 7 bits" (ex. 0x20000600 = 20 00 06 00);
somamos em linear (nibble) e convertemos de volta, como o converter.js do BTS.
Só leitura de texto: nada do BTS é executado.
"""
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # raiz do repo (este arquivo está em tools/)

SIZES = {"INTEGER1x1": 1, "INTEGER1x2": 1, "INTEGER1x3": 1, "INTEGER1x4": 1, "INTEGER1x5": 1,
         "INTEGER1x6": 1, "INTEGER1x7": 1, "INTEGER2x4": 2, "INTEGER2x7": 2, "INTEGER4x4": 4}


def nibble(x):
    """bytes de 7 bits -> linear"""
    return ((x & 0x7F000000) >> 3) | ((x & 0x007F0000) >> 2) | ((x & 0x00007F00) >> 1) | (x & 0x7F)


def denibble(n):
    """linear -> bytes de 7 bits"""
    return [(n >> 21) & 0x7F, (n >> 14) & 0x7F, (n >> 7) & 0x7F, n & 0x7F]


def parse_blocks(js):
    """var NOME = [ {...}, ... ]; -> {NOME: [linhas]}"""
    blocks = {}
    for m in re.finditer(r"var (\w+) = \[(.*?)\];", js, re.S):
        blocks[m.group(1)] = re.findall(r"\{([^{}]*)\}", m.group(2))
    return blocks


def num(v):
    try:
        return int(v, 0)
    except (TypeError, ValueError):
        return v


def field(entry, key):
    m = re.search(key + r":\s*([^,\s]+)", entry)
    return m.group(1).strip("'") if m else None


def main():
    src = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "local", "local/bts_extract")
    out = sys.argv[2] if len(sys.argv) > 2 else os.path.join(ROOT, "data", "data/katana_map.json")
    js = open(f"{src}/html/js/config/address_map.js", encoding="utf-8").read()
    blocks = parse_blocks(js)

    def params_of(block):
        res = []
        for e in blocks[block]:
            size = field(e, "size")
            res.append({
                "off": int(field(e, "addr"), 16),
                "size": SIZES.get(size, int(size) if size and size.isdigit() else 1),
                "fmt": size,
                "min": num(field(e, "min")), "max": num(field(e, "max")),
                "ofs": num(field(e, "ofs") or "0"), "init": num(field(e, "init") or "0"),
                "name": field(e, "name"),
            })
        return res

    params = []
    # raízes que interessam: patch temporário (20 00 00 00), sistema, setup, temp, comando
    roots = [("SETUP", 0x00000000), ("SYSTEM", 0x10000000), ("PATCH", 0x20000000),
             ("TEMP", 0x30000000), ("COMMAND", 0x7F000000)]
    for group, base in roots:
        for g in blocks[group]:
            gaddr = int(field(g, "addr"), 16)
            child, gname = field(g, "child"), field(g, "name")
            for p in params_of(child):
                lin = nibble(base) + nibble(gaddr) + nibble(p["off"])
                a = denibble(lin)
                params.append({
                    "addr": " ".join(f"{x:02X}" for x in a),
                    "group": f"{group}.{gname}", "name": p["name"].replace("PRMID_", ""),
                    "bytes": p["size"], "fmt": p["fmt"], "min": p["min"], "max": p["max"],
                    "display_offset": p["ofs"], "init": p["init"],
                })

    # listas de nomes (resource.js): pegamos as que interessam pelo conteúdo
    res = open(f"{src}/html/js/config/resource.js", encoding="utf-8").read()
    texts = re.findall(r'text:\s*"([^"]*)"', res)

    def find_list(first):
        for t in texts:
            items = [s.strip() for s in t.split(",")]
            if items[0] == first:
                return items
        return None

    enums = {
        "BOOSTER_TYPE": find_list("MID BOOST"),
        "FX_TYPE": find_list("T.WAH"),          # usado por MOD (FX 1-3) e FX (FX 4-6)
        "DELAY_TYPE": find_list("DIGITAL"),
        "REVERB_TYPE": find_list("PLATE"),
        "CHANNEL": find_list("PANEL"),
    }
    json.dump({"model_id": "01 05 07", "params": params, "enums": enums},
              open(out, "w"), indent=1, ensure_ascii=False)
    print(f"{len(params)} parâmetros -> {out}")
    for k, v in enums.items():
        print(f"  {k}: {len(v) if v else 'NÃO ACHADO'} nomes")


if __name__ == "__main__":
    main()
