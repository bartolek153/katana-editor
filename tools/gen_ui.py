#!/usr/bin/env python3
"""
Gera data/katana_ui.json: o modelo de edição do BOSS Tone Studio (quais controles cada tipo de
efeito tem, rótulos, faixas, listas de valores e formatos), lido de
local/bts_extract/html/export/{item.json,layout.div} + data/katana_map.json.

    python3 tools/gen_ui.py [local/bts_extract] [data/katana_ui.json]

Só lê texto; nada do BTS é executado.
"""
import json
import os
import re
import sys
from html.parser import HTMLParser

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # raiz do repo (este arquivo está em tools/)

VOID = {"br", "img", "input", "hr", "meta", "link", "source", "wbr", "area", "col", "embed"}


class Node:
    __slots__ = ("tag", "attrs", "children", "parent", "text")

    def __init__(self, tag, attrs, parent):
        self.tag, self.attrs, self.children, self.parent, self.text = tag, dict(attrs), [], parent, ""


class DOM(HTMLParser):
    """árvore mínima do layout.div (só precisamos de ids, atributos e textos)"""

    def __init__(self, path):
        super().__init__(convert_charrefs=True)
        self.root = Node("root", {}, None)
        self.cur = self.root
        self.byid = {}
        self.feed(open(path, encoding="utf-8").read())

    def handle_starttag(self, tag, attrs):
        n = Node(tag, attrs, self.cur)
        self.cur.children.append(n)
        if "id" in n.attrs:
            self.byid[n.attrs["id"]] = n
        if tag == "br":
            self.cur.text += " "
        elif tag not in VOID:
            self.cur = n

    def handle_endtag(self, tag):
        if tag in VOID:
            return
        c = self.cur
        while c is not self.root and c.tag != tag:
            c = c.parent
        if c is not self.root:
            self.cur = c.parent

    def handle_data(self, d):
        self.cur.text += d


def text_of(n):
    """texto de um nó e descendentes, com espaços normalizados"""
    parts = [n.text] + [text_of(c) for c in n.children]
    return re.sub(r"\s+", " ", " ".join(parts)).strip()


def find_all(n, pred):
    out = []
    for c in n.children:
        if pred(c):
            out.append(c)
        out += find_all(c, pred)
    return out


# ---------------------------------------------------------------------------
# seções do editor. "subst": grupo-modelo do item.json -> grupo base da cor verde
# (cor v usa base+v). "pages": frame com uma página por tipo (+ "order": tipo -> página).
SECTIONS = [
    {"key": "booster", "label": "BOOSTER", "prefix": "booster-", "type": "booster-type-select-box",
     "subst": {"BOOSTER": 1}, "sw": 0, "color": 0},
    {"key": "mod", "label": "MOD", "type": "modfx-mod-type-select-box", "pages": "modfx-content-frame",
     "subst": {"FX": 1, "FX_DETAIL": 1}, "sw": 1, "color": 1},
    {"key": "fx", "label": "FX", "type": "modfx-fx-type-select-box", "pages": "modfx-content-frame",
     "subst": {"FX": 4, "FX_DETAIL": 4}, "sw": 2, "color": 2},
    {"key": "delay", "label": "DELAY", "type": "delay-delay1-type-select-box",
     "pages": "delay-content-frame", "subst": {"DELAY": 1}, "sw": 3, "color": 3},
    {"key": "delay2", "label": "DELAY 2", "type": "delay-delay2-type-select-box",
     "pages": "delay-content-frame", "subst": {"DELAY": 4}, "sw": 4, "color": 3},
    {"key": "reverb", "label": "REVERB", "type": "reverb-type-select-box",
     "pages": "reverb-content-frame", "subst": {"REVERB": 1}, "sw": 5, "color": 4},
    {"key": "pedalfx", "label": "PEDAL FX", "prefix": "pedalfx-", "type": "pedalfx-type-select-box",
     "pages": "pedalfx-content-frame"},
    {"key": "eq1", "label": "EQ 1", "prefix": "eq-", "type": "eq-type-select-box",
     "pages": "eq-content-frame"},
    {"key": "eq2", "label": "EQ 2", "prefix": "eq2-", "type": "eq2-type-select-box",
     "pages": "eq2-content-frame"},
    {"key": "ns", "label": "NOISE SUPPRESSOR", "prefix": "ns-"},
    {"key": "solo", "label": "SOLO", "prefix": "solo-"},
    {"key": "contour", "label": "CONTOUR", "prefix": "contour-"},
    {"key": "sendreturn", "label": "SEND/RETURN", "prefix": "sr-"},
]


def main():
    src = sys.argv[1] if len(sys.argv) > 1 else os.path.join(ROOT, "local", "local/bts_extract")
    out = sys.argv[2] if len(sys.argv) > 2 else os.path.join(ROOT, "data", "data/katana_ui.json")
    items = json.load(open(f"{src}/html/export/item.json", encoding="utf-8"))
    dom = DOM(f"{src}/html/export/layout.div")
    amap = json.load(open(os.path.join(ROOT, "data", "data/katana_map.json")))
    B = dom.byid

    # grupos do patch temporário: nome -> endereço base, parâmetros por índice
    groups = {}
    for p in amap["params"]:
        if not p["group"].startswith("PATCH."):
            continue
        g = p["group"][6:]
        groups.setdefault(g, []).append(p)

    def lin(a):
        x = [int(v, 16) for v in a.split()]
        return (x[0] << 21) | (x[1] << 14) | (x[2] << 7) | x[3]

    gbase = {g: ps[0]["addr"] for g, ps in groups.items()}   # 1º parâmetro = offset 0
    goff = {g: {lin(p["addr"]) - lin(gbase[g]): p for p in ps} for g, ps in groups.items()}

    def page_of(node):
        while node is not None:
            i = node.attrs.get("id", "")
            if i.endswith("-page"):
                return i
            node = node.parent
        return None

    def control(it):
        """item.json + layout.div -> descrição do controle"""
        sec, gname, idx = it["pid"].split("%")
        if sec != "PATCH" or gname not in groups:
            return None
        idx = int(idx)                 # deslocamento LINEAR dentro do grupo (não índice da lista)
        p = goff[gname].get(idx)
        if p is None:
            return None
        el = B.get(it["id"])
        cls = el.attrs.get("class", "") if el else ""
        label = None
        if el is not None and el.attrs.get("description") in B:
            label = text_of(B[el.attrs["description"]])
        if not label:
            lab = B.get(re.sub(r"-(dial|select-box|btn|knob|switcher|spinner)$", "-label", it["id"]))
            label = text_of(lab) if lab is not None else None
        if not label:
            label = re.sub(r"^.*?_(?=[A-Z])", "", p["name"].split("_", 3)[-1]).replace("_", " ")
        vofs = it.get("vofs", 0) or 0
        c = {"id": it["id"], "label": label, "group": gname, "index": idx, "param": p["name"],
             "off": lin(p["addr"]) - lin(gbase[gname]), "bytes": p["bytes"], "enc": p["fmt"],
             "min": p["min"], "max": p["max"], "ofs": p["display_offset"], "vofs": vofs}
        if "elf-select-box-control" in cls and el is not None:
            opts = [text_of(a) for a in find_all(el, lambda n: "elf-select-box-option-control"
                                                  in n.attrs.get("class", ""))]
            order = it.get("list_order") or list(range(len(opts)))
            c["kind"] = "select"
            c["options"] = [[order[i], o] for i, o in enumerate(opts) if i < len(order)]
        elif p["max"] - p["min"] == 1 and "stringer" not in it:
            c["kind"] = "switch"
        else:
            c["kind"] = "dial"
        st = B.get(it.get("stringer", ""))
        if st is not None:
            fmt = st.attrs.get("format", "")
            hidden = [d for d in st.children if "display:none" in d.attrs.get("style", "").replace(" ", "")]
            lst = [text_of(q) for q in find_all(hidden[0], lambda n: n.tag == "p")] if hidden else []
            if fmt:
                c["fmt"] = fmt
            elif lst and len(lst) > 1:
                c["values"] = lst      # índice 0 = valor mínimo (mostrado)
        return c

    # controles por página e soltos por prefixo
    pages, loose, todos = {}, {}, []
    for it in items.values():
        if "pid" not in it or not it["pid"].startswith("PATCH%"):
            continue
        if re.search(r"asgn|panel-|-type-select-box$|exppdl|gafc|assign", it["id"]):
            continue
        c = control(it)
        if not c:
            continue
        pg = page_of(B.get(it["id"]))
        todos.append((pg, c))
        if pg:
            pages.setdefault(pg, []).append(c)
        else:
            loose.setdefault(it["id"].split("-")[0] + "-", []).append(c)

    out_secs = []
    for s in SECTIONS:
        sec = {k: s[k] for k in ("key", "label", "subst", "sw", "color") if k in s}
        if "type" in s:
            t = items[s["type"]]
            tc = control(t)
            tc["kind"] = "select"
            sec["type"] = tc
            if "pages" in s:
                frame = B[s["pages"]]
                plist = [c.attrs["id"] for c in frame.children if "id" in c.attrs]
                order = t.get("order") or list(range(len(plist)))
                sec["pages"] = {str(v): plist[o] for v, o in enumerate(order) if o < len(plist)}
        if "prefix" in s:
            tipo_pages = set(sec.get("pages", {}).values())
            comuns = [c for pg, c in todos
                      if c["id"].startswith(s["prefix"]) and pg not in tipo_pages]
            sec["common"] = [c for c in comuns
                             if not (sec.get("type") and c["param"] == sec["type"]["param"])
                             and not ("color" in sec and c["group"] in ("SW", "COLOR"))]
        out_secs.append(sec)

    # página sem tipo (booster): controles soltos já estão em "common"
    used = {p for s in out_secs for p in s.get("pages", {}).values()}
    # ordens dos blocos para cada valor de CHAIN (pedal fx e send/return nas posições padrão)
    cc = open(f"{src}/html/js/businesslogic/chain/chain_config.js", encoding="utf-8").read()
    primeiro = cc[cc.index("CHAIN_BASE_FLOW"):]
    primeiro = primeiro.split("pdlVal")[1]        # só o 1º bloco (pdlVal 0, srVal 0)
    nomes = {"pdl": "PEDAL FX", "bst": "BOOSTER", "amp": "AMP", "mod": "MOD", "fx": "FX", "fv": "FV",
             "sr": "S/R", "dly1": "DELAY", "dly2": "DELAY2", "rev": "REVERB"}
    chain_orders = [[nomes.get(x, x) for x in re.findall(r"'(\w+)'", l)]
                    for l in re.findall(r"\[('[^\]]*)\]", primeiro)]

    json.dump({"groups": gbase, "sections": out_secs, "chain_orders": chain_orders,
               "pages": {k: v for k, v in pages.items() if k in used},
               "chain": [c for c in (control(items["patch_other_chain_switcher"]),) if c]},
              open(out, "w"), indent=1, ensure_ascii=False)
    n = sum(len(v) for k, v in pages.items() if k in used)
    print(f"{len(out_secs)} seções, {len(used)} páginas de tipo, {n} controles -> {out}")
    for s in out_secs:
        print(f"  {s['key']:10} tipos/páginas: {len(s.get('pages', {})):2}  comuns: {len(s.get('common', []))}")


if __name__ == "__main__":
    main()
