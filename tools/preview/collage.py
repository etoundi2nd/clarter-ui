"""Builds clarter-ui/preview.png from window shots; see README.md beside it for taking them.

    python3 collage.py --shots DIR [--out ../../clarter-ui/preview.png]

The crop boxes assume `herdr-app shot` of a 1600x1000 window on a 2x display (3200x2000 px).
"""
import argparse
import os
from PIL import Image, ImageDraw, ImageFont, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
args = argparse.ArgumentParser()
args.add_argument("--shots", required=True, help="folder holding the s-*.png shots")
args.add_argument("--out", default=os.path.join(HERE, "..", "..", "clarter-ui", "preview.png"))
args = args.parse_args()

FONTS = [
    os.path.expanduser("~/Library/Fonts/Inter-VariableFont_opsz,wght.ttf"),
    "/Library/Fonts/Inter-VariableFont_opsz,wght.ttf",
    "/System/Library/Fonts/SFNS.ttf",
]


def font(size, weight="Regular"):
    path = next((p for p in FONTS if os.path.exists(p)), None)
    if not path:
        return ImageFont.load_default(size)
    f = ImageFont.truetype(path, size)
    try:
        f.set_variation_by_name(weight)
    except Exception:
        pass
    return f


def img(name):
    return Image.open(os.path.join(args.shots, name)).convert("RGB")


BG = (15, 17, 18)
CARD = (23, 25, 27)
BORDER = (54, 58, 63)
TEXT = (221, 223, 226)
MUTED = (150, 155, 162)
ACCENT = (130, 183, 237)

W = 2400
M = 64
GAP = 32
COLS = 5
TILE_W = (W - 2 * M - (COLS - 1) * GAP) // COLS
TILE_H = 420
CAP_H = 92

tiles = [
    ("s-launcher.png", (1205, 362, 1996, 1080), "+ menu", "One row per signed-in account"),
    ("s-files.png", (1950, 100, 3180, 1000), "Files panel", "Edit and save files in place"),
    ("s-filemenu.png", (1950, 110, 3180, 720), "Right-click menu", "New file, folder, rename, delete"),
    ("s-settings.png", (1145, 145, 2053, 950), "Layout settings", "AI commands, PR prompts, servers"),
    ("s-switcher.png", (1100, 840, 2100, 1160), "⌃Tab switcher", "Agents, most recent first"),
    ("s-close.png", (1215, 840, 1985, 1150), "Close dialog", "Asks before ending a working agent"),
    ("s-branches.png", (2600, 100, 3180, 660), "Branches panel", "Worktrees, branches, stashes"),
    ("s-notes.png", (2330, 0, 3190, 860), "Notes panel", "A Markdown notepad"),
    ("s-todos.png", (2330, 0, 3190, 860), "To-dos tab", "Ticked items fold away"),
    (None, None, "Shortcuts", "Keyboard first"),
]

SHORTCUTS = [
    ("⌘⇧A", "+ menu"),
    ("⌘⇧X", "close pane"),
    ("⌃Tab", "switch agent"),
    ("⌘⌥B", "Activity panel"),
    ("⌘⌥N", "Notes panel"),
    ("⌘⌥Q/K/C", "quote, ask, copy"),
    ("⌘⌥F/P/R", "fork, pin, read"),
]

hero = img("s-main.png")
hero_w = W - 2 * M
hero_h = round(hero.height * hero_w / hero.width)
hero = hero.resize((hero_w, hero_h), Image.LANCZOS)

HEAD = 170
rows = (len(tiles) + COLS - 1) // COLS
H = HEAD + hero_h + 72 + rows * (TILE_H + CAP_H) + (rows - 1) * GAP + M
canvas = Image.new("RGB", (W, H), BG)
d = ImageDraw.Draw(canvas)

d.text((M, 52), "Clarter UI", font=font(56, "Bold"), fill=TEXT)
d.text((M + 330, 74), "a Herdr layout for working with many coding agents at once", font=font(30), fill=MUTED)


def rounded(im, r):
    mask = Image.new("L", im.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, im.width - 1, im.height - 1), r, fill=255)
    out = Image.new("RGB", im.size, CARD)
    out.paste(im, (0, 0), mask)
    return out, mask


def shadow(x, y, w, h, r):
    sh = Image.new("L", (w + 80, h + 80), 0)
    ImageDraw.Draw(sh).rounded_rectangle((40, 50, w + 40, h + 50), r, fill=150)
    sh = sh.filter(ImageFilter.GaussianBlur(18))
    canvas.paste((0, 0, 0), (x - 40, y - 40), sh)


y = HEAD
shadow(M, y, hero_w, hero_h, 18)
h_img, h_mask = rounded(hero, 18)
canvas.paste(h_img, (M, y), h_mask)
d.rounded_rectangle((M, y, M + hero_w - 1, y + hero_h - 1), 18, outline=BORDER, width=2)

y0 = y + hero_h + 72
for i, (name, box, title, sub) in enumerate(tiles):
    r, c = divmod(i, COLS)
    in_row = min(COLS, len(tiles) - r * COLS)
    x = M + c * (TILE_W + GAP) + (COLS - in_row) * (TILE_W + GAP) // 2
    ty = y0 + r * (TILE_H + CAP_H + GAP)
    d.rounded_rectangle((x, ty, x + TILE_W, ty + TILE_H), 16, fill=CARD, outline=BORDER, width=2)
    if name:
        src = img(name).crop(box)
        scale = min((TILE_W - 32) / src.width, (TILE_H - 32) / src.height)
        src = src.resize((round(src.width * scale), round(src.height * scale)), Image.LANCZOS)
        s_img, s_mask = rounded(src, 10)
        canvas.paste(s_img, (x + (TILE_W - src.width) // 2, ty + (TILE_H - src.height) // 2), s_mask)
    else:
        ky = ty + 32
        for key, what in SHORTCUTS:
            d.rounded_rectangle((x + 24, ky - 6, x + 174, ky + 38), 9, fill=(36, 39, 43), outline=(74, 78, 83), width=2)
            kf = font(21, "SemiBold")
            kw = d.textlength(key, font=kf)
            d.text((x + 99 - kw / 2, ky + 3), key, font=kf, fill=TEXT)
            d.text((x + 192, ky + 4), what, font=font(21), fill=MUTED)
            ky += 52
    d.text((x + 4, ty + TILE_H + 18), title, font=font(30, "SemiBold"), fill=TEXT)
    d.text((x + 4, ty + TILE_H + 56), sub, font=font(24), fill=MUTED)

canvas.save(args.out, optimize=True)
print(args.out, canvas.size, os.path.getsize(args.out), "bytes")
