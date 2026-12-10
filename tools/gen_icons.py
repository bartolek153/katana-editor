#!/usr/bin/env python3
"""
Gera um ícone SVG simples para cada tipo de efeito (data/pedais.json) em assets/icones/,
e uma galeria em assets/galeria.html.

Desenhos originais: formato de pedal, cor aproximada do pedal de referência e o nome
do efeito como o Katana chama. Nada de logos/marcas.
Se existir uma foto em assets/pedais/<slug>.png, a galeria (e o app) usam a foto no lugar.

    python3 tools/gen_icons.py
"""
import colorsys
import hashlib
import html
import json
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # raiz do repo (este arquivo está em tools/)
OUT = os.path.join(ROOT, "assets", "icones")
FOTOS = os.path.join(ROOT, "assets", "pedais")

# cor e formato aproximados do pedal de referência (só quando conhecidos)
#   formato: boss (compacto com pedal basculante), caixa (stompbox comum), larga, redondo,
#            wah, rack
VISUAL = {
    "BLUES DRIVE": ("#1f5fbf", "boss"),
    "OVERDRIVE": ("#f2c400", "boss"),
    "DISTORTION": ("#f26b1d", "boss"),
    "METAL ZONE": ("#2b2b2b", "boss"),
    "HM-2": ("#1a1a1a", "boss"),
    "METAL CORE": ("#262626", "boss"),
    "T-SCREAM": ("#2f9e4f", "caixa"),
    "RAT": ("#151515", "caixa"),
    "GUV DS": ("#34302c", "caixa"),
    "DST+": ("#f5d000", "caixa"),
    "MUFF FUZZ": ("#c9c9c9", "larga"),
    "CENTA OD": ("#c9a54a", "caixa"),
    "'60S FUZZ": ("#b8322a", "redondo"),
    "TREMOLO": ("#3aa57a", "boss"),
    "PHASER 90E": ("#f07a1a", "caixa"),
    "FLANGER 117E": ("#8a8f96", "caixa"),
    "WAH 95E": ("#141414", "wah"),
    "PEDAL WAH": ("#2a2a2a", "wah"),
    "PEDAL BEND": ("#2a2a2a", "wah"),
    "DC-30": ("#6d7177", "rack"),
    "SDE-3000": ("#1d1d1f", "rack"),
    "TAPE ECHO": ("#2d3a2f", "rack"),
    "ANALOG": ("#d6337a", "boss"),
}


def cor_generica(nome):
    """cor estável a partir do nome (para efeitos sem referência)"""
    h = int(hashlib.md5(nome.encode()).hexdigest()[:4], 16) / 0xFFFF
    r, g, b = colorsys.hls_to_rgb(h, 0.45, 0.55)
    return "#%02x%02x%02x" % (int(r * 255), int(g * 255), int(b * 255))


def texto_cor(hexcor):
    r, g, b = (int(hexcor[i:i + 2], 16) for i in (1, 3, 5))
    return "#111" if (0.299 * r + 0.587 * g + 0.114 * b) > 150 else "#f5f5f5"


def linhas(nome, maxc=11):
    """quebra o nome em até 2 linhas"""
    palavras, out, cur = nome.split(), [], ""
    for p in palavras:
        if cur and len(cur) + 1 + len(p) > maxc:
            out.append(cur)
            cur = p
        else:
            cur = f"{cur} {p}".strip()
    out.append(cur)
    return out[:2]


def knobs(xs, y, r, cor_tampa):
    return "".join(
        f'<circle cx="{x}" cy="{y}" r="{r}" fill="{cor_tampa}" stroke="#000" stroke-opacity=".35"/>'
        f'<line x1="{x}" y1="{y}" x2="{x}" y2="{y - r + 2}" stroke="#fff" stroke-width="1.6"/>'
        for x in xs)


def label(nome, y, cor, size=13):
    ls = linhas(nome)
    size = min(size, round(80 / (0.68 * max(len(l) for l in ls)), 1))  # cabe em ~80 px
    t = "".join(f'<tspan x="60" dy="{0 if i == 0 else size + 2}">{html.escape(l, quote=False)}</tspan>'
                for i, l in enumerate(ls))
    return (f'<text x="60" y="{y - (len(ls) - 1) * (size + 2) / 2}" text-anchor="middle" '
            f'font-family="Helvetica, Arial, sans-serif" font-weight="700" font-size="{size}" '
            f'fill="{cor}">{t}</text>')


def svg(nome, cor, formato):
    tc = texto_cor(cor)
    body = []
    if formato == "boss":       # corpo com pedal basculante na metade de baixo
        body += [f'<rect x="14" y="8" width="92" height="144" rx="8" fill="{cor}"/>',
                 '<rect x="14" y="8" width="92" height="144" rx="8" fill="url(#brilho)"/>',
                 knobs([34, 60, 86], 30, 9, "#1b1b1b"),
                 label(nome, 66, tc),
                 '<rect x="20" y="84" width="80" height="62" rx="5" fill="#000" fill-opacity=".18"/>',
                 '<rect x="26" y="92" width="68" height="6" rx="3" fill="#000" fill-opacity=".25"/>']
    elif formato == "caixa":    # stompbox com chave redonda
        body += [f'<rect x="18" y="10" width="84" height="140" rx="6" fill="{cor}"/>',
                 '<rect x="18" y="10" width="84" height="140" rx="6" fill="url(#brilho)"/>',
                 knobs([38, 60, 82], 34, 9, "#1b1b1b"),
                 '<circle cx="60" cy="56" r="3" fill="#e33"/>',
                 label(nome, 86, tc),
                 '<circle cx="60" cy="126" r="11" fill="#c8c8c8" stroke="#555"/>',
                 '<circle cx="60" cy="126" r="6" fill="#999"/>']
    elif formato == "larga":
        body += [f'<rect x="6" y="22" width="108" height="122" rx="6" fill="{cor}"/>',
                 '<rect x="6" y="22" width="108" height="122" rx="6" fill="url(#brilho)"/>',
                 knobs([30, 60, 90], 44, 10, "#1b1b1b"),
                 label(nome, 84, tc),
                 '<circle cx="60" cy="122" r="10" fill="#c8c8c8" stroke="#555"/>']
    elif formato == "redondo":
        body += [f'<circle cx="60" cy="82" r="52" fill="{cor}"/>',
                 '<circle cx="60" cy="82" r="52" fill="url(#brilho)"/>',
                 knobs([42, 78], 56, 9, "#e6e6e6"),
                 label(nome, 86, tc, 12),
                 '<circle cx="60" cy="112" r="9" fill="#c8c8c8" stroke="#555"/>']
    elif formato == "wah":
        body += [f'<path d="M30 150 L22 30 Q60 6 98 30 L90 150 Z" fill="{cor}"/>',
                 '<path d="M30 150 L22 30 Q60 6 98 30 L90 150 Z" fill="url(#brilho)"/>',
                 '<path d="M34 120 L28 44 Q60 26 92 44 L86 120 Z" fill="#000" fill-opacity=".35"/>',
                 label(nome, 84, "#f5f5f5", 12)]
    else:                       # rack
        body += [f'<rect x="4" y="44" width="112" height="72" rx="4" fill="{cor}"/>',
                 '<rect x="4" y="44" width="112" height="72" rx="4" fill="url(#brilho)"/>',
                 '<rect x="4" y="44" width="8" height="72" fill="#000" fill-opacity=".3"/>',
                 '<rect x="108" y="44" width="8" height="72" fill="#000" fill-opacity=".3"/>',
                 knobs([30, 50, 70, 90], 62, 6, "#d0d0d0"),
                 label(nome, 96, tc, 12)]
    return ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 160" width="120" height="160">'
            '<defs><linearGradient id="brilho" x1="0" y1="0" x2="0" y2="1">'
            '<stop offset="0" stop-color="#fff" stop-opacity=".22"/>'
            '<stop offset=".5" stop-color="#fff" stop-opacity="0"/>'
            '<stop offset="1" stop-color="#000" stop-opacity=".18"/></linearGradient></defs>'
            + "".join(body) + "</svg>")


def main():
    dados = json.load(open(os.path.join(ROOT, "data", "data/pedais.json")))
    os.makedirs(OUT, exist_ok=True)
    os.makedirs(FOTOS, exist_ok=True)
    cards = []
    feitos = set()
    for enum, sec in dados["secoes"].items():
        cards.append(f'<h2>{html.escape(", ".join(s.upper() for s in sec["usado_em"]))}</h2><div class="grid">')
        for t in sec["tipos"]:
            slug = t["imagem"].rsplit(".", 1)[0]
            cor, formato = VISUAL.get(t["nome"], (None, None))
            if cor is None:
                cor = cor_generica(t["nome"])
                formato = "rack" if enum == "REVERB_TYPE" else "boss"
            if slug not in feitos:
                open(os.path.join(OUT, slug + ".svg"), "w").write(svg(t["nome"], cor, formato))
                feitos.add(slug)
            foto = os.path.join(FOTOS, t["imagem"])
            src = f"pedais/{t['imagem']}" if os.path.exists(foto) else f"icones/{slug}.svg"
            ref = ""
            if t["pedal"]:
                ref = f'{html.escape(t["marca"])} {html.escape(t["pedal"])}'   # sem "(provável)" na UI
            cards.append(f'<figure><img src="{src}" alt=""><figcaption><b>{html.escape(t["nome"])}</b>'
                         f'<br><small>{ref}</small></figcaption></figure>')
        cards.append("</div>")
    page = ("<!DOCTYPE html><html lang='pt-br'><meta charset='utf-8'><title>Ícones dos efeitos</title>"
            "<style>body{font-family:system-ui,sans-serif;background:#1e1f22;color:#ddd;margin:20px}"
            "h2{font-weight:600;border-bottom:1px solid #444;padding-bottom:4px}"
            ".grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:14px}"
            "figure{margin:0;text-align:center}img{width:100px;height:133px}"
            "small{color:#999}</style><body><h1>Ícones dos efeitos — Katana Gen 3</h1>"
            "<p>Desenhos gerados por tools/gen_icons.py. Foto em assets/pedais/&lt;nome&gt;.png substitui o desenho.</p>"
            + "".join(cards) + "</body></html>")
    open(os.path.join(ROOT, "assets", "galeria.html"), "w").write(page)
    print(f"{len(feitos)} ícones em {OUT}; galeria em assets/galeria.html")


if __name__ == "__main__":
    main()
