#!/usr/bin/env python3
"""
Gera app/src/data/system.json: as configurações globais do amp (região SYSTEM 10 00 ..) que o
BOSS Tone Studio mostra na janela SYSTEM, com os mesmos rótulos, faixas e listas.

Fontes (só leitura, nada do BTS é executado):
  local/bts_extract/html/export/item.json   controle -> parâmetro ("SYSTEM%GRUPO%deslocamento")
  local/bts_extract/html/export/layout.div  rótulos, opções dos selects, botões, fórmulas de exibição
  data/katana_map.json                     endereço, tamanho, mín/máx/offset de cada parâmetro (address_map.js)
  local/bts_extract/html/js/businesslogic/ktn/model_info.js  o que cada modelo esconde

O que fica de fora (escondido pelo BTS no Katana-50 Gen 3 ou interno), ver HIDDEN abaixo.

    python3 tools/gen_system.py [local/bts_extract]
"""
import json
import os
import re
import sys

from gen_ui import DOM, find_all, text_of

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # raiz do repo (este arquivo está em tools/)
OUT = os.path.join(ROOT, "app", "src", "data", "system.json")

# Seções do app, na ordem do menu SYSTEM do BTS. Cada item: id do controle no item.json.
# "subst": grupo-modelo -> parâmetro que escolhe a instância (instância = 1 + valor dele).
# "when": [parâmetro, valor] = só aparece com aquele valor (na mesma instância).
SECTIONS = [
    {
        "key": "lineout", "label": "LINE OUT", "bts": "LINE OUT SETTING",
        "hint": "Som da saída PHONES/LINE OUT (fone, mesa, gravador). AIR FEEL usa um dos 3 ajustes prontos; "
                "CUSTOM usa a memória M1 ou M2 com microfone virtual.",
        "subst": {"LINEOUT": "SYSTEM_LINEOUT_COM_SELECT"},
        "items": [
            ("line-out-sw-btn", {"label": "MODO", "widget": "seg", "options": [[0, "AIR FEEL"], [1, "CUSTOM"]]}),
            ("line-out-setting-line-out-mode-select-box", {"widget": "seg", "when": ["SYSTEM_LINEOUT_COM_SW", 0]}),
            ("line-custom-select-box", {"label": "MEMÓRIA", "widget": "seg", "when": ["SYSTEM_LINEOUT_COM_SW", 1]}),
            ("line-custom-m1-mic-type-select-box", {"widget": "seg", "when": ["SYSTEM_LINEOUT_COM_SW", 1]}),
            ("line-custom-m1-mic-distance-slider", {"when": ["SYSTEM_LINEOUT_COM_SW", 1]}),
            ("line-custom-m1-mic-position-slider", {"when": ["SYSTEM_LINEOUT_COM_SW", 1]}),
            ("line-custom-m1-am-pre-slider", {"when": ["SYSTEM_LINEOUT_COM_SW", 1]}),
            ("line-custom-m1-am-level-slider", {"when": ["SYSTEM_LINEOUT_COM_SW", 1]}),
        ],
    },
    {
        "key": "globaleq", "label": "GLOBAL EQ", "bts": "GLOBAL EQ",
        "hint": "Equalizador que vale para todos os canais (ajusta o amp à sala ou ao fone). "
                "Três memórias: verde, vermelho e amarelo.",
        "subst": {"GLOBAL_EACH": "SYSTEM_GLOBAL_COM_GLOBAL_EQ_SELECT",
                  "GLOBAL_PEQ": "SYSTEM_GLOBAL_COM_GLOBAL_EQ_SELECT",
                  "GLOBAL_GE10": "SYSTEM_GLOBAL_COM_GLOBAL_EQ_SELECT"},
        "items": [
            ("toneshape-sw-btn", {"label": "SW", "widget": "seg", "options": [[0, "OFF"], [1, "ON"]]}),
            ("toneshape-switcher", {"label": "MEMÓRIA", "widget": "color",
                                    "options": [[0, "VERDE"], [1, "VERMELHO"], [2, "AMARELO"]]}),
            ("toneshape-position-select-box", {"widget": "seg"}),
            ("toneshape-type-select-box", {"widget": "seg"}),
        ] + [(f"toneshape-peq-{n}-dial", {"when": ["SYSTEM_GLOBAL_EACH_TYPE", 0]}) for n in (
            "low-cut", "low-gain", "low-mid-freq", "low-mid-q", "low-mid-gain",
            "high-mid-freq", "high-mid-q", "high-mid-gain", "high-gain", "high-cut", "level")]
          + [(f"toneshape-geq-{n}-slider", {"widget": "slider", "when": ["SYSTEM_GLOBAL_EACH_TYPE", 1]}) for n in (
            "31hz", "62hz", "125hz", "250hz", "500hz", "1khz", "2khz", "4khz", "8khz", "16khz", "level")],
    },
    {
        "key": "usb", "label": "USB", "bts": "USB SETTING",
        "hint": "Áudio pelo cabo USB (gravação no celular/computador).",
        "items": [
            ("usb-setting-mix-level-dial", {}),
            ("usb-setting-effect-out-level-dial", {}),
            ("usb-setting-dry-out-level-dial", {}),
            ("usb-setting-to-effect-level-dial", {}),
            ("usb-setting-loop-back-btn", {"widget": "seg"}),
        ],
    },
    {
        "key": "poweramp", "label": "POWER AMP IN", "bts": "POWER AMP IN SETTING",
        "hint": "Filtro e nível da entrada POWER AMP IN (só vale com algo ligado nela).",
        "items": [
            ("power-amp-in-setting-cab-eq-type-dial", {}),
            ("power-amp-in-setting-cab-eq-freq-dial", {}),
            ("power-amp-in-setting-cab-eq-level-dial", {}),
        ],
    },
    {
        "key": "midi", "label": "MIDI", "bts": "MIDI SETTING",
        "hint": "Mensagens MIDI que o amp recebe (pelo USB): canal, Program Change de cada canal "
                "e Control Change que liga/desliga cada efeito.",
        # Katana-50 Gen 3: só PANEL e CH1/CH2 de A e B (o BTS esconde CH3/CH4); sem os CC do GA-FC.
        "items": [("midi-setting-rx-channel-select-box", {"widget": "select"})]
        + [(f"midi-setting-rx-pc-p{i}-select-box", {"widget": "select"}) for i in (0, 1, 2, 5, 6)]
        + [(f"midi-setting-rx-cc-{n}-select-box", {"widget": "select"}) for n in (
            "booster-sw", "mod-sw", "fx-sw", "delay-sw", "reverb-sw", "sr-sw", "exp-pedal")],
    },
]

# Parâmetros SYSTEM que existem no mapa mas NÃO entram na tela (motivo em português).
HIDDEN = {
    "COM": "STEREO EXPAND: não aparece em nenhuma tela do BTS (interno).",
    "POWERADJUST": "POWER CONTROL: o BTS mascara essa página fora do KATANA Artist (powerctrl=false).",
    "GAFC": "GA-FC SETTING: o BTS mascara no Katana-50 Gen 3 (gafc=false; sem GA-FC).",
    "MIDI_CC_GAFC": "RX CC dos pedais/footswitches do GA-FC: escondidos no Katana-50 Gen 3 (gafc=false).",
    "MIDI_PC_CH34": "RX PC de CH-3/CH-4: canais que o Katana-50 Gen 3 não tem (o BTS esconde).",
    "GLOBAL_EQ_LEGACY": "global-eq-* (versão antiga da tela GLOBAL EQ): o BTS mostra a versão 'toneshape' nos Gen 3.",
}

# Códigos de modelo (byte 10 da resposta do identity), de model_info.js.
MODELS = {"05": "KATANA-50", "06": "KATANA-100", "07": "KATANA-100/212", "08": "KATANA-HEAD",
          "09": "KATANA Artist", "0A": "KATANA-50 EX", "0B": "KATANA Artist HEAD"}


def lin(a):
    x = [int(v, 16) for v in a.split()]
    return (x[0] << 21) | (x[1] << 14) | (x[2] << 7) | x[3]


def main():
    src = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "local", "local/bts_extract")
    d = ROOT
    while not os.path.isdir(src) and os.path.dirname(d) != d:
        d = os.path.dirname(d)  # git worktree (.claude/worktrees/x): a pasta não versionada fica no repo principal
        src = os.path.join(d, "local", "local/bts_extract")
    items = json.load(open(f"{src}/html/export/item.json", encoding="utf-8"))
    dom = DOM(f"{src}/html/export/layout.div")
    B = dom.byid
    amap = json.load(open(os.path.join(ROOT, "data", "data/katana_map.json")))

    groups, gbase = {}, {}
    for p in amap["params"]:
        if not p["group"].startswith("SYSTEM."):
            continue
        g = p["group"][7:]
        groups.setdefault(g, []).append(p)
    for g, ps in groups.items():
        gbase[g] = min((p["addr"] for p in ps), key=lin)
    goff = {g: {lin(p["addr"]) - lin(gbase[g]): p for p in ps} for g, ps in groups.items()}
    byname = {p["name"]: (g, p) for g, ps in groups.items() for p in ps}

    def label_of(iid, el):
        if el is not None and el.attrs.get("description") in B:
            return text_of(B[el.attrs["description"]])
        lab = B.get(re.sub(r"-(dial|select-box|btn|knob|switcher|slider)$", "-label", iid))
        return text_of(lab) if lab is not None else None

    def control(iid, extra):
        it = items[iid]
        sec, gname, idx = it["pid"].split("%")
        assert sec == "SYSTEM", iid
        p = goff[gname][int(idx)]
        el = B.get(iid)
        cls = el.attrs.get("class", "") if el is not None else ""
        c = {"id": iid, "label": label_of(iid, el) or p["name"].split("_")[-1], "group": gname,
             "param": "SYSTEM_" + p["name"].split("SYSTEM_", 1)[-1], "off": int(idx), "bytes": p["bytes"],
             "enc": p["fmt"], "min": p["min"], "max": p["max"], "ofs": p["display_offset"],
             "init": p["init"]}
        assert c["off"] == lin(p["addr"]) - lin(gbase[gname])
        assert (it.get("vofs") or 0) == p["display_offset"], (iid, it.get("vofs"), p["display_offset"])
        if el is not None and "elf-select-box-control" in cls:
            opts = [text_of(a) for a in find_all(el, lambda n: "elf-select-box-option-control" in n.attrs.get("class", ""))]
            order = it.get("list_order") or list(range(len(opts)))
            c["kind"], c["widget"] = "select", "select"
            c["options"] = [[order[i] + p["min"], o] for i, o in enumerate(opts) if i < len(order)]
        elif el is not None and "elf-radio-button-control" in cls:
            opts = [text_of(l) for l in find_all(el, lambda n: n.tag == "label")]
            c["kind"], c["widget"] = "select", "seg"
            if opts:
                c["options"] = [[p["min"] + i, o] for i, o in enumerate(opts)]
        elif p["max"] - p["min"] == 1 and "stringer" not in it:
            c["kind"], c["widget"] = "switch", "seg"
            c["options"] = [[p["min"], "OFF"], [p["max"], "ON"]]
        else:
            c["kind"] = "dial"
            c["widget"] = "slider" if "slider" in iid and "geq" in iid else "knob"
        st = B.get(it.get("stringer", ""))
        if st is not None:
            fmt = st.attrs.get("format", "")
            hidden = [d for d in st.children if "display:none" in d.attrs.get("style", "").replace(" ", "")]
            lst = [text_of(q) for q in find_all(hidden[0], lambda n: n.tag == "p")] if hidden else []
            if fmt:
                c["fmt"] = fmt
            elif len(lst) > 1:
                c["values"] = lst
        c.update(extra)
        if c.get("widget") == "seg" and c["kind"] == "dial":
            c["kind"] = "select"
        return c

    out_secs = []
    used_groups = set()
    for s in SECTIONS:
        ctls = [control(iid, extra) for iid, extra in s["items"]]
        for c in ctls:
            if c.get("when"):
                assert c["when"][0] in byname, c["when"]
        subst = {}
        for gpref, param in s.get("subst", {}).items():
            subst[gpref] = param
            assert param in byname, param
        for c in ctls:
            m = re.match(r"^(\w+)\((\d+)\)$", c["group"])
            if m and m.group(1) in subst:
                n = len([g for g in groups if g.startswith(m.group(1) + "(")])
                used_groups.update(f"{m.group(1)}({i})" for i in range(1, n + 1))
            else:
                used_groups.add(c["group"])
        sec = {k: s[k] for k in ("key", "label", "bts", "hint")}
        if subst:
            sec["subst"] = subst
        sec["controls"] = ctls
        out_secs.append(sec)

    # blocos lidos ao abrir a tela: um RQ1 por grupo usado (como o BTS, editor_setting.js)
    blocks = []
    for g in sorted(used_groups, key=lambda g: lin(gbase[g])):
        size = max(lin(p["addr"]) - lin(gbase[g]) + p["bytes"] for p in groups[g])
        blocks.append({"group": g, "addr": gbase[g], "size": size})

    # valores iniciais (bytes guardados) de TODO parâmetro SYSTEM, para o amp simulado
    init = [[p["addr"], p["init"] + p["display_offset"]] for g in groups for p in groups[g]]

    data = {
        "source": "tools/gen_system.py (BTS address_map.js + export/item.json + layout.div)",
        "groups": {g: gbase[g] for g in sorted(groups, key=lambda g: lin(gbase[g]))},
        "blocks": blocks,
        "sections": out_secs,
        "init": init,
        "models": MODELS,
        "hidden": HIDDEN,
    }
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    json.dump(data, open(OUT, "w"), ensure_ascii=False, indent=1)
    print(f"{len(out_secs)} seções, {sum(len(s['controls']) for s in out_secs)} controles, "
          f"{len(blocks)} blocos de leitura -> {OUT}")
    for s in out_secs:
        print(f"  {s['key']:9} " + ", ".join(f"{c['label']}" for c in s["controls"]))


if __name__ == "__main__":
    main()
