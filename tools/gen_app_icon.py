#!/usr/bin/env python3
"""
Gera os ícones do app a partir de assets/icones/logo.jpg (kanji branco sobre fundo escuro).

  app/assets/icon.png                   1024, fundo + kanji (ícone comum / loja)
  app/assets/android-icon-foreground.png 1024, kanji branco em fundo transparente, dentro da área
                                         segura do ícone adaptativo (o sistema recorta em círculo,
                                         squircle etc. e pode cortar o que passar de ~66% do centro)
  app/assets/android-icon-background.png 1024, cor sólida
  app/assets/android-icon-monochrome.png 1024, igual ao foreground (ícone temático do Android 13+)
  landing/favicon.ico                    16/32/48, kanji maior (FAVICON_SCALE) para ler em tamanho pequeno
  landing/icon-192.png, apple-touch-icon.png  ícones da landing (192 e 180)

    python3 tools/gen_app_icon.py
"""
import os

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # raiz do repo (este arquivo está em tools/)
SRC = os.path.join(ROOT, "assets", "icones", "logo.jpg")
OUT = os.path.join(ROOT, "app", "assets")
BG = (0x14, 0x15, 0x18)  # mesmo fundo do app (C.bg)
N = 1024
FG_SCALE = 0.48  # kanji no ícone adaptativo (fração do lado; a área segura vai até ~0,66)
ICON_SCALE = 0.64  # kanji no icon.png
FAVICON_SCALE = 0.82  # kanji no favicon da landing (pequeno: quase sem margem)
LANDING = os.path.join(ROOT, "landing")


def glyph_alpha():
    """Máscara do kanji (branco) a partir da luminância, recortada no contorno do desenho."""
    lum = Image.open(SRC).convert("L")
    box = lum.point(lambda v: 255 if v > 128 else 0).getbbox()
    return lum.crop(box)


def place(alpha_src, frac):
    """Kanji redimensionado para ocupar `frac` do lado, centralizado, como máscara 1024x1024."""
    w, h = alpha_src.size
    s = frac * N / max(w, h)
    g = alpha_src.resize((round(w * s), round(h * s)), Image.LANCZOS)
    # níveis: o fundo escuro (até ~60) vira transparente; bordas ficam nítidas depois de ampliar
    g = g.point(lambda v: max(0, min(255, round((v - 60) * 255 / 140))))
    mask = Image.new("L", (N, N), 0)
    mask.paste(g, ((N - g.width) // 2, (N - g.height) // 2))
    return mask


def main():
    a = glyph_alpha()
    white = Image.new("RGBA", (N, N), (255, 255, 255, 255))

    fg = Image.new("RGBA", (N, N), (0, 0, 0, 0))
    fg.paste(white, (0, 0), place(a, FG_SCALE))
    fg.save(os.path.join(OUT, "android-icon-foreground.png"))
    fg.save(os.path.join(OUT, "android-icon-monochrome.png"))

    Image.new("RGBA", (N, N), BG + (255,)).save(os.path.join(OUT, "android-icon-background.png"))

    icon = Image.new("RGBA", (N, N), BG + (255,))
    icon.paste(white, (0, 0), place(a, ICON_SCALE))
    icon.convert("RGB").save(os.path.join(OUT, "icon.png"))
    icon.resize((48, 48), Image.LANCZOS).convert("RGB").save(os.path.join(OUT, "favicon.png"))

    fav = Image.new("RGBA", (N, N), BG + (255,))
    fav.paste(white, (0, 0), place(a, FAVICON_SCALE))
    fav = fav.convert("RGB")
    fav.save(os.path.join(LANDING, "favicon.ico"), sizes=[(16, 16), (32, 32), (48, 48)])
    fav.resize((192, 192), Image.LANCZOS).save(os.path.join(LANDING, "icon-192.png"))
    icon.convert("RGB").resize((180, 180), Image.LANCZOS).save(os.path.join(LANDING, "apple-touch-icon.png"))
    print("ok:", OUT, LANDING)


if __name__ == "__main__":
    main()
