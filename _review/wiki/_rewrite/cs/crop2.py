"""按 shots.json 把截图裁到正文区域（PNG 像素高度与 CSS 视口高度按比例换算）。"""
from PIL import Image, ImageChops
import json, os

BASE = r"F:\Game\Debug-lite\_review\wiki\rewrite"
sh = json.load(open(os.path.join(BASE, "..", "_rewrite", "cs", "shots.json"), encoding="utf-8"))

for item in sh:
    p = os.path.join(BASE, item["name"])
    im = Image.open(p)
    w, H = im.size
    k = H / item["vh"]
    y0 = max(0, int(round((item["top"] - 14) * k)))
    y1 = min(H, int(round((item["top"] + item["h"] + 14) * k)))
    im.crop((0, y0, w, y1)).save(p)
    print(item["name"], (w, H), "k=%.4f" % k, "->", (w, y1 - y0), "demos=%d/%d" % (item["ready"], item["demos"]))
