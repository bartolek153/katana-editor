#!/usr/bin/env python3
"""
GUI de teste (Tkinter, sem dependências) para o BOSS Katana Gen 3 no Linux.

    python3 tools/katana_gui.py

Abas:
  Painel  — canal, AMP, e os 5 efeitos (liga, cor ativa, tipo de cada cor)
  Efeitos — todos os subparâmetros de cada efeito/tipo, como no BOSS Tone Studio:
            BOOSTER, MOD, FX, DELAY, DELAY 2, REVERB, PEDAL FX, EQ 1/2, NS, SOLO, CONTOUR, SEND/RETURN
  Chain   — ordem dos efeitos
O modelo de edição vem de data/katana_ui.json (tools/gen_ui.py) e data/katana_map.json (tools/gen_map.py).
Liga o modo editor e acompanha o painel do amp. Nada é salvo no canal.
"""
import json
import os
import re
import tkinter as tk
from tkinter import ttk

import katana as k

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # raiz do repo (este arquivo está em tools/)
AMP_TYPES = ["ACOUSTIC", "CLEAN", "PUSHED", "CRUNCH", "LEAD", "BROWN"]  # ordem do layout do BTS
AMP_KNOBS = ["GAIN", "VOLUME", "BASS", "MIDDLE", "TREBLE", "PRESENCE"]  # 20 00 06 00..05
COR_HEX = ["#2e9d3a", "#c8312b", "#d9a400"]
CHAIN_ADDR = (0x20, 0x00, 0x02, 0x00)


def lin(a):
    return k.nibble(a)


# ---------------------------------------------------------------- valores
def js_fmt(js, v):
    """traduz os poucos formatos JS do BTS (stringers) para texto"""
    j = (js or "").replace(" ", "")
    if not j or j == "value" or "toUpperCase" in j:
        return str(v)
    if "'OFF'" in j:
        return "OFF" if v < 0 else str(v)
    if j == "value+1":
        return str(v + 1)
    if "value/2" in j:
        s = f"{v / 2:.1f}"
    elif "value/10" in j:
        s = f"{v / 10:.1f}"
    elif "value*2" in j:
        s = str(v * 2)
    else:
        s = str(v)
    if "'+'" in j and v > 0:
        s = "+" + s
    suf = re.findall(r"'([^']*)'\)?$", j)
    if suf and suf[0] not in ("+", ""):
        s += " " + suf[0].replace("<br>", "").strip()
    return s


def show_value(c, v):
    if "values" in c and 0 <= v - c["min"] < len(c["values"]):
        return c["values"][v - c["min"]]
    if "options" in c:
        for val, txt in c["options"]:
            if val == v:
                return txt
    return js_fmt(c.get("fmt"), v)


def encode(c, v):
    """valor mostrado -> bytes (cada formato do address_map)"""
    raw = v + c.get("ofs", 0)
    enc = c.get("enc") or "INTEGER1x7"
    if enc == "INTEGER4x4":
        return [(raw >> 12) & 0xF, (raw >> 8) & 0xF, (raw >> 4) & 0xF, raw & 0xF]
    if enc == "INTEGER2x7":
        return [(raw >> 7) & 0x7F, raw & 0x7F]
    if enc == "INTEGER2x4":
        return [(raw >> 4) & 0xF, raw & 0xF]
    return [raw & 0x7F]


def decode(c, data):
    enc = c.get("enc") or "INTEGER1x7"
    if enc == "INTEGER4x4":
        raw = (data[0] << 12) | (data[1] << 8) | (data[2] << 4) | data[3]
    elif enc == "INTEGER2x7":
        raw = (data[0] << 7) | data[1]
    elif enc == "INTEGER2x4":
        raw = (data[0] << 4) | data[1]
    else:
        raw = data[0]
    return raw - c.get("ofs", 0)


class App:
    def __init__(self, root):
        self.root = root
        self.amp = k.Amp(k.find_dev())
        self.enums = k.bts_map()[1]
        try:
            self.ui = json.load(open(os.path.join(ROOT, "data", "data/katana_ui.json")))
        except FileNotFoundError:
            raise SystemExit("data/katana_ui.json não encontrado: rode python3 tools/gen_ui.py")
        self.gbase = {g: lin([int(x, 16) for x in a.split()]) for g, a in self.ui["groups"].items()}
        self.secs = {s["key"]: s for s in self.ui["sections"]}
        self.loading = False
        self.pending_writes = {}
        self.watch = {}        # endereço -> função(bytes, posição) para notificações (fixos)
        self.ed_watch = {}     # idem, só do editor (recriado a cada troca de seção/tipo)
        root.title("Katana Gen 3 — editor de teste")

        top = ttk.Frame(root, padding=(8, 8, 8, 0))
        top.pack(fill="x")
        ttk.Label(top, text="Canal:").pack(side="left")
        self.ch = ttk.Combobox(top, values=self.enums["CHANNEL"], state="readonly", width=12)
        self.ch.pack(side="left", padx=4)
        self.ch.bind("<<ComboboxSelected>>", self.on_channel)
        self.name = ttk.Label(top, text="", font=("TkDefaultFont", 11, "bold"))
        self.name.pack(side="left", padx=10)
        ttk.Button(top, text="Recarregar", command=self.load_all).pack(side="right")

        self.nb = ttk.Notebook(root)
        self.nb.pack(fill="both", expand=True, padx=8, pady=6)
        self.build_panel(ttk.Frame(self.nb, padding=6))
        self.build_editor(ttk.Frame(self.nb, padding=6))
        self.build_chain(ttk.Frame(self.nb, padding=6))

        self.status = ttk.Label(root, text="", foreground="#555", padding=(8, 2))
        self.status.pack(fill="x")

        self.amp.send(k.dt1([0x7F, 0, 0, 1], [1]))   # modo editor: amp notifica o painel
        self.load_all()
        root.after(100, self.poll)

    # ================================================================ Painel
    def build_panel(self, f):
        self.nb.add(f, text="Painel")
        fa = ttk.LabelFrame(f, text="AMP", padding=8)
        fa.pack(fill="x", pady=4)
        ttk.Label(fa, text="Tipo").grid(row=0, column=0, sticky="w")
        self.amp_type = ttk.Combobox(fa, values=AMP_TYPES, state="readonly", width=10)
        self.amp_type.grid(row=0, column=1, sticky="w")
        self.amp_type.bind("<<ComboboxSelected>>",
                           lambda e: self.write((0x20, 0, 6, 7), [self.amp_type.current()]))
        self.watch[(0x20, 0, 6, 7)] = lambda v: self.amp_type.current(v) if v < 6 else None
        self.amp_var = tk.IntVar()
        ttk.Checkbutton(fa, text="Variação", variable=self.amp_var,
                        command=lambda: self.write((0x20, 0, 6, 9), [self.amp_var.get()])
                        ).grid(row=0, column=2, padx=10)
        self.watch[(0x20, 0, 6, 9)] = self.amp_var.set
        self.knobs = []
        for i, nome in enumerate(AMP_KNOBS):
            var = tk.IntVar()
            ttk.Label(fa, text=nome).grid(row=1, column=i, padx=6)
            tk.Scale(fa, from_=100, to=0, variable=var, length=120, width=14,
                     command=lambda _v, i=i, var=var: self.slider((0x20, 0, 6, i),
                                                                 lambda: [var.get()])
                     ).grid(row=2, column=i, padx=6)
            self.watch[(0x20, 0, 6, i)] = var.set
            self.knobs.append(var)

        fe = ttk.LabelFrame(f, text="Efeitos (tipo de cada cor; a cor marcada é a ativa)", padding=8)
        fe.pack(fill="x", pady=4)
        for c, t in enumerate(["", "Ligado", "Cor ativa", "Verde", "Vermelho", "Amarelo", ""]):
            ttk.Label(fe, text=t).grid(row=0, column=c, padx=4)
        self.fx = {}
        for n, nome in enumerate(k.FX):
            r = n + 1
            names = self.enums[k.FX_ENUM[n]]
            ttk.Label(fe, text=nome.upper(), width=8).grid(row=r, column=0, sticky="w")
            on = tk.IntVar()
            ttk.Checkbutton(fe, variable=on, command=lambda n=n, on=on: self.write(
                (0x20, 0, 8, k.FX_SW[n]), [on.get()])).grid(row=r, column=1)
            self.watch[(0x20, 0, 8, k.FX_SW[n])] = on.set
            cor = tk.IntVar()
            fc = tk.Frame(fe)
            fc.grid(row=r, column=2, padx=4)
            for v in range(3):
                tk.Radiobutton(fc, variable=cor, value=v, bg=COR_HEX[v], selectcolor=COR_HEX[v],
                               indicatoron=False, width=2, activebackground=COR_HEX[v],
                               command=lambda n=n, cor=cor: self.set_color(n, cor.get())
                               ).pack(side="left", padx=1)
            self.watch[(0x20, 0, 4, n)] = lambda v, cor=cor: (cor.set(v), self.color_changed())
            combos = []
            for v in range(3):
                cb = ttk.Combobox(fe, values=names, state="readonly", width=14)
                cb.grid(row=r, column=3 + v, padx=2)
                cb.bind("<<ComboboxSelected>>", lambda e, n=n, v=v, cb=cb: (
                    self.write(tuple(k.type_addr(n, v)), [cb.current()]), self.type_changed()))
                self.watch[tuple(k.type_addr(n, v))] = lambda val, cb=cb, names=names: (
                    cb.current(val) if val < len(names) else None, self.type_changed())
                combos.append(cb)
            key = ["booster", "mod", "fx", "delay", "reverb"][n]
            ttk.Button(fe, text="Editar ›", width=8,
                       command=lambda key=key: self.open_editor(key)).grid(row=r, column=6, padx=4)
            self.fx[nome] = {"on": on, "cor": cor, "combos": combos}

    def load_panel(self):
        rd = self.amp.read
        cur = rd([0, 0, 0, 0], 2)
        nome = rd([0x20, 0, 0, 0], 16)
        amp = rd([0x20, 0, 6, 0], 10)
        sw = rd(list(k.FX_ON), 6)
        cor = rd(list(k.FX_VAR), 5)
        if len(amp) != 10 or len(sw) != 6 or len(cor) != 5:
            self.status.config(text="sem resposta do amp")
            return False
        tipos = {(n, v): rd(k.type_addr(n, v), 1) for n in range(5) for v in range(3)}

        def apply():
            if len(cur) == 2:
                self.ch.current(cur[1])
            self.name.config(text=nome.decode("ascii", "replace").strip())
            for i in range(6):
                self.knobs[i].set(amp[i])
            if amp[7] < 6:
                self.amp_type.current(amp[7])
            self.amp_var.set(amp[9])
            for n, fxn in enumerate(k.FX):
                f = self.fx[fxn]
                f["on"].set(sw[k.FX_SW[n]])
                f["cor"].set(cor[n])
                for v in range(3):
                    t = tipos[(n, v)]
                    if t and t[0] < len(f["combos"][v]["values"]):
                        f["combos"][v].current(t[0])
        self.set_ui(apply)
        return True

    def set_color(self, n, v):
        self.write((0x20, 0, 4, n), [v])
        self.color_changed()

    # ================================================================ Editor
    def build_editor(self, f):
        self.nb.add(f, text="Efeitos")
        self.ed_frame = f
        left = ttk.Frame(f)
        left.pack(side="left", fill="y")
        self.sec_list = tk.Listbox(left, height=len(self.secs), exportselection=False, width=16,
                                   font=("TkDefaultFont", 10))
        for s in self.ui["sections"]:
            self.sec_list.insert("end", s["label"])
        self.sec_list.pack(fill="y", expand=True)
        self.sec_list.bind("<<ListboxSelect>>", lambda e: self.build_section())
        self.sec_list.selection_set(0)
        self.ed_body = ttk.Frame(f, padding=(12, 0))
        self.ed_body.pack(side="left", fill="both", expand=True)

    def open_editor(self, key):
        keys = [s["key"] for s in self.ui["sections"]]
        self.sec_list.selection_clear(0, "end")
        self.sec_list.selection_set(keys.index(key))
        self.nb.select(1)
        self.build_section()

    def cur_section(self):
        sel = self.sec_list.curselection()
        return self.ui["sections"][sel[0] if sel else 0]

    def inst(self, group, sec, v):
        """grupo-modelo do BTS (ex. FX_DETAIL(1)) -> grupo real da seção e cor"""
        m = re.match(r"(\w+)\((\d+)\)$", group)
        if m and m.group(1) in sec.get("subst", {}):
            return f"{m.group(1)}({sec['subst'][m.group(1)] + v})"
        return group

    def addr(self, c, sec, v):
        g = self.inst(c["group"], sec, v)
        return tuple(k.u32(self.gbase[g] + c["off"]))

    def read_controls(self, ctrls):
        """lê os valores de vários controles agrupando por bloco (uma leitura por grupo)"""
        spans = {}
        for c, a in ctrls:
            la = lin(a)
            g0, g1 = spans.get(c["_g"], (la, la))
            spans[c["_g"]] = (min(g0, la), max(g1, la + c["bytes"]))
        data = {}
        for g, (a0, a1) in spans.items():
            d = self.amp.read(k.u32(a0), a1 - a0, 1.0)
            data[g] = (a0, d)
        out = []
        for c, a in ctrls:
            a0, d = data[c["_g"]]
            i = lin(a) - a0
            chunk = d[i:i + c["bytes"]]
            out.append(decode(c, chunk) if len(chunk) == c["bytes"] else None)
        return out

    def build_section(self):
        for w in self.ed_body.winfo_children():
            w.destroy()
        self.ed_watch = {}
        sec = self.cur_section()
        v = 0
        hdr = ttk.Frame(self.ed_body)
        hdr.grid(row=0, column=0, columnspan=4, sticky="w", pady=(0, 8))
        ttk.Label(hdr, text=sec["label"], font=("TkDefaultFont", 13, "bold")).pack(side="left")
        if "color" in sec:
            cor = self.amp.read([0x20, 0, 4, sec["color"]], 1)
            v = cor[0] if cor else 0
            cv = tk.IntVar(value=v)
            for i in range(3):
                tk.Radiobutton(hdr, variable=cv, value=i, bg=COR_HEX[i], selectcolor=COR_HEX[i],
                               indicatoron=False, width=2, activebackground=COR_HEX[i],
                               command=lambda cv=cv, sec=sec: self.set_color(sec["color"], cv.get())
                               ).pack(side="left", padx=(8 if i == 0 else 1, 1))
            if sec["key"] == "delay2":
                ttk.Label(hdr, text="(usa a cor do DELAY — a confirmar)", foreground="#888"
                          ).pack(side="left", padx=6)
        if "sw" in sec:
            onv = tk.IntVar()
            d = self.amp.read([0x20, 0, 8, sec["sw"]], 1)
            onv.set(d[0] if d else 0)
            ttk.Checkbutton(hdr, text="Ligado", variable=onv,
                            command=lambda sec=sec, onv=onv: self.write(
                                (0x20, 0, 8, sec["sw"]), [onv.get()])).pack(side="left", padx=12)
            self.ed_watch[(0x20, 0, 8, sec["sw"])] = onv.set
        page = None
        if "type" in sec:
            tc = sec["type"]
            a = self.addr(tc, sec, v)
            tv = self.amp.read(list(a), 1)
            tval = tv[0] if tv else 0
            opts = sorted(tc["options"], key=lambda o: o[0])
            ttk.Label(hdr, text="Tipo:").pack(side="left", padx=(12, 2))
            cb = ttk.Combobox(hdr, values=[o[1] for o in opts], state="readonly", width=16)
            cb.pack(side="left")
            if tval < len(opts):
                cb.current(tval)
            cb.bind("<<ComboboxSelected>>", lambda e, a=a, cb=cb: (
                self.write(a, [cb.current()]), self.root.after(150, self.build_section)))
            self.ed_watch[a] = lambda val: self.root.after(150, self.build_section)
            page = sec.get("pages", {}).get(str(tval))
            self.add_icon(hdr, sec, opts[tval][1] if tval < len(opts) else None)

        ctrls = list(sec.get("common", [])) + (self.ui["pages"].get(page, []) if page else [])
        if not ctrls:
            ttk.Label(self.ed_body, text="(sem parâmetros)").grid(row=1, column=0)
            return
        resolved = []
        for c in ctrls:
            c = dict(c)
            c["_g"] = self.inst(c["group"], sec, v)
            resolved.append((c, self.addr(c, sec, v)))
        vals = self.read_controls(resolved)
        cols = 3
        for i, ((c, a), val) in enumerate(zip(resolved, vals)):
            cell = ttk.Frame(self.ed_body, padding=4)
            cell.grid(row=1 + i // cols, column=i % cols, sticky="nw")
            self.make_control(cell, c, a, val)
        self.status.config(text=f"{sec['label']}: {len(resolved)} parâmetros lidos")

    def add_icon(self, parent, sec, tipo):
        """ícone do pedal (foto em assets/pedais ou desenho; PNG apenas — Tk não lê SVG)"""
        if not tipo:
            return
        try:
            ped = json.load(open(os.path.join(ROOT, "data", "data/pedais.json")))
        except FileNotFoundError:
            return
        for s in ped["secoes"].values():
            if sec["key"] in s["usado_em"]:
                for t in s["tipos"]:
                    if t["nome"] == tipo:
                        foto = os.path.join(ROOT, "assets", "pedais", t["imagem"])
                        if os.path.exists(foto):
                            img = tk.PhotoImage(file=foto)
                            f = max(1, img.height() // 60)
                            img = img.subsample(f, f)
                            lb = ttk.Label(parent, image=img)
                            lb.image = img
                            lb.pack(side="left", padx=8)
                        if t["pedal"]:
                            ttk.Label(parent, text=f"≈ {t['marca']} {t['pedal']}",
                                      foreground="#777").pack(side="left", padx=6)
                        return

    def make_control(self, cell, c, a, val):
        ttk.Label(cell, text=c["label"], font=("TkDefaultFont", 9, "bold")).pack(anchor="w")
        if val is None:
            ttk.Label(cell, text="(sem leitura)").pack(anchor="w")
            return
        if c["kind"] == "select" and c.get("options"):
            opts = sorted(c["options"], key=lambda o: o[0])
            cb = ttk.Combobox(cell, values=[o[1] for o in opts], state="readonly", width=16)
            idx = [o[0] for o in opts]
            if val in idx:
                cb.current(idx.index(val))
            cb.bind("<<ComboboxSelected>>", lambda e: self.write(a, encode(c, idx[cb.current()])))
            cb.pack(anchor="w")
            self.ed_watch[a] = lambda raw: cb.current(idx.index(raw - c.get("ofs", 0))) \
                if raw - c.get("ofs", 0) in idx else None
        elif c["kind"] == "switch" or (c["max"] - c["min"] == 1 and "values" not in c):
            var = tk.IntVar(value=val)
            ttk.Checkbutton(cell, variable=var, text="ligado",
                            command=lambda: self.write(a, encode(c, var.get()))).pack(anchor="w")
            self.ed_watch[a] = lambda raw: var.set(raw - c.get("ofs", 0))
        else:
            var = tk.IntVar(value=val)
            txt = ttk.Label(cell, text=show_value(c, val), width=12)

            def moved(_v, var=var, txt=txt):
                txt.config(text=show_value(c, var.get()))
                self.slider(a, lambda: encode(c, var.get()))
            tk.Scale(cell, from_=c["min"], to=c["max"], orient="horizontal", variable=var,
                     showvalue=False, length=170, width=12, command=moved).pack(anchor="w")
            txt.pack(anchor="w")
            if c["bytes"] == 1:
                self.ed_watch[a] = lambda raw, var=var, txt=txt: (
                    var.set(raw - c.get("ofs", 0)), txt.config(text=show_value(c, var.get())))

    def color_changed(self):
        if self.nb.index(self.nb.select()) == 1 and "color" in self.cur_section():
            self.root.after(150, self.build_section)

    def type_changed(self):
        if self.nb.index(self.nb.select()) == 1:
            self.root.after(150, self.build_section)

    # ================================================================ Chain
    def build_chain(self, f):
        self.nb.add(f, text="Chain")
        ttk.Label(f, text="Ordem dos efeitos (PEDAL FX e SEND/RETURN nas posições padrão; "
                          "as posições deles ficam na aba Efeitos)", foreground="#666"
                  ).pack(anchor="w", pady=(0, 8))
        self.chain_var = tk.IntVar()
        for i, ordem in enumerate(self.ui["chain_orders"]):
            ttk.Radiobutton(f, variable=self.chain_var, value=i,
                            text=f"{i + 1}.  " + "  →  ".join(ordem),
                            command=lambda: self.write(CHAIN_ADDR, [self.chain_var.get()])
                            ).pack(anchor="w", pady=2)
        self.watch[CHAIN_ADDR] = self.chain_var.set

    def load_chain(self):
        d = self.amp.read(list(CHAIN_ADDR), 1)
        if d:
            self.set_ui(lambda: self.chain_var.set(d[0]))

    # ================================================================ comum
    def set_ui(self, fn):
        self.loading = True
        try:
            fn()
        finally:
            self.loading = False

    def load_all(self):
        if self.load_panel():
            self.load_chain()
            self.build_section()
            self.status.config(text="estado lido do amp")

    def poll(self):
        """aplica as notificações que o amp manda quando mexem no painel"""
        msgs = self.amp.pending + self.amp.recv(0.001)
        self.amp.pending = []
        for m in msgs:
            d = k.decode(m)
            if not d or d[0] != 0x12:
                continue
            _, addr, data = d
            if addr == (0, 0, 0, 0):          # trocaram de canal no amp
                self.root.after(50, self.load_all)
                continue
            base = k.nibble(addr)
            for i, val in enumerate(data):    # mensagens podem trazer vários bytes seguidos
                ad = tuple(k.u32(base + i))
                for w in (self.watch, self.ed_watch):
                    fn = w.get(ad)
                    if fn:
                        self.set_ui(lambda fn=fn, val=val: fn(val))
        self.root.after(100, self.poll)

    def write(self, addr, data):
        if self.loading:
            return
        self.amp.send(k.dt1(list(addr), list(data)))
        nome = k.KNOWN_WRITES.get(tuple(addr)) or k.bts_map()[0].get(tuple(addr), {}).get("name", "")
        self.status.config(text=f"enviado {k.hx(addr)} = {k.hx(data)}  {nome}")

    def slider(self, addr, get_data):
        """agrupa movimentos rápidos do slider num envio a cada 40 ms"""
        if self.loading:
            return
        first = addr not in self.pending_writes
        self.pending_writes[addr] = get_data
        if first:
            self.root.after(40, lambda: self.write(addr, self.pending_writes.pop(addr)()))

    def on_channel(self, _e):
        self.amp.send(k.dt1([0x7F, 0, 1, 0], [0, self.ch.current()]))
        self.root.after(300, self.load_all)


def main():
    root = tk.Tk()
    root.geometry("1000x620")
    App(root)
    root.mainloop()


if __name__ == "__main__":
    main()
