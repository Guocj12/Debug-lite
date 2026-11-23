"""把截图裁到正文区域：图片高度与 CSS 视口高度不同，按比例换算后裁剪。"""
from PIL import Image
import os

BASE = r"F:\Game\Debug-lite\_review\wiki\rewrite"
# name: (css_top, css_h, css_viewport_h)
PLAN = {
    "01-def-formula.png": (599, 1537, 2168),
    "02-bullet-level.png": (842, 1827, 2701),
    "03-clash-matrix.png": (842, 1827, 2701),
    "04-frame-one-action.png": (599, 1537, 2020),
    "05-melee-skill.png": (842, 1827, 2701),
    "06-straight-skill.png": (842, 1827, 2701),
}

for name, (top, h, vh) in PLAN.items():
    p = os.path.join(BASE, name)
    im = Image.open(p)
    w, H = im.size
    k = H / vh
    y0 = max(0, int(round((top - 16) * k)))
    y1 = min(H, int(round((top + h + 16) * k)))
    im.crop((0, y0, w, y1)).save(p)
    print(name, (w, H), "k=%.4f" % k, "->", (w, y1 - y0))
