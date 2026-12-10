#!/usr/bin/env python3
"""
Copia para o app (app/src/data/) os dados que ele usa:
  ui.json       = data/katana_ui.json (modelo de edição do BTS: grupos, seções, páginas, chain)
  effects.json  = tipos de efeito por enum, com pedal de referência e cor do ícone (data/pedais.json + tools/gen_icons.py)
  icons.ts      = os SVG de assets/icones/ como strings (SvgXml no app)
  patch_blocks.json = blocos do patch temporário (endereço, tamanho) do data/katana_map.json: um preset
                  é a leitura de todos eles (mesmo layout dos patches gravados 20 10.., 20 20.. ...)

    python3 tools/gen_app_data.py
"""
import importlib.util
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # raiz do repo (este arquivo está em tools/)
OUT = os.path.join(ROOT, "app", "src", "data")


def gen_icons_mod():
    spec = importlib.util.spec_from_file_location("gen_icons", os.path.join(ROOT, "tools", "tools/gen_icons.py"))
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


def main():
    os.makedirs(OUT, exist_ok=True)
    gi = gen_icons_mod()

    ui = json.load(open(os.path.join(ROOT, "data", "data/katana_ui.json")))
    json.dump(ui, open(os.path.join(OUT, "ui.json"), "w"), ensure_ascii=False, separators=(",", ":"))

    ped = json.load(open(os.path.join(ROOT, "data", "data/pedais.json")))
    effects = {}
    for enum, sec in ped["secoes"].items():
        tipos = []
        for t in sec["tipos"]:
            cor = gi.VISUAL.get(t["nome"], (None, None))[0] or gi.cor_generica(t["nome"])
            ref = f'{t["marca"]} {t["pedal"]}' if t["pedal"] else None
            tipos.append({"value": t["valor"], "name": t["nome"], "ref": ref, "color": cor,
                          "icon": t["imagem"].rsplit(".", 1)[0]})
        effects[enum] = tipos
    json.dump(effects, open(os.path.join(OUT, "effects.json"), "w"), ensure_ascii=False, indent=1)

    km = json.load(open(os.path.join(ROOT, "data", "data/katana_map.json")))
    lin = lambda b: (b[0] << 21) | (b[1] << 14) | (b[2] << 7) | b[3]
    blocks = {}
    for prm in km["params"]:
        a = [int(x, 16) for x in prm["addr"].split()]
        if a[0] != 0x20 or a[1] > 0x01:
            continue  # só o patch temporário (20 00 00 00 .. 20 01 7F 7F)
        key = tuple(a[:3]) + (0,)
        lo, hi = blocks.get(key, (1 << 30, 0))
        blocks[key] = (min(lo, lin(a)), max(hi, lin(a) + prm["bytes"]))
    out = [{"addr": list(k), "size": hi - lin(list(k))} for k, (lo, hi) in sorted(blocks.items(), key=lambda kv: lin(list(kv[0])))]
    json.dump(out, open(os.path.join(OUT, "patch_blocks.json"), "w"), separators=(",", ":"))

    icons_dir = os.path.join(ROOT, "assets", "icones")
    lines = ["// Gerado por tools/gen_app_data.py a partir de assets/icones/. Não editar à mão.",
             "export const ICONS: Record<string, string> = {"]
    for f in sorted(os.listdir(icons_dir)):
        if f.endswith(".svg"):
            svg = open(os.path.join(icons_dir, f)).read().strip()
            lines.append(f"  {json.dumps(f[:-4])}: {json.dumps(svg)},")
    lines.append("};")
    open(os.path.join(OUT, "icons.ts"), "w").write("\n".join(lines) + "\n")
    print("ok:", OUT)


if __name__ == "__main__":
    main()
