#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
tools/workshop-showcase.py —— 给本机演示内容生成展示图（桌面效果 / 浅色展示）

用法：
  python tools/workshop-showcase.py --state-dir "<桌宠家目录>"

读 <stateDir>/workshop/local/media/<id>.png（透明底预览图），写：
  <id>-desk.png   960x540  深色桌面效果
  <id>-light.png  640x640  浅色产品展示
只写本机 media 目录，不联网、不改形象文件。
"""
import argparse
import os
import sys

try:
    from PIL import Image, ImageDraw, ImageFilter
except Exception as e:  # pragma: no cover
    print("没装 Pillow，跳过展示图：" + str(e))
    sys.exit(0)


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))


def gradient(w, h, top, bottom):
    img = Image.new("RGB", (w, h))
    px = img.load()
    for y in range(h):
        c = lerp(top, bottom, y / max(1, h - 1))
        for x in range(w):
            px[x, y] = c
    return img


def glow(img, cx, cy, r, color, alpha=70):
    layer = Image.new("RGBA", img.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=color + (alpha,))
    layer = layer.filter(ImageFilter.GaussianBlur(r * 0.55))
    return Image.alpha_composite(img.convert("RGBA"), layer)


def fit_height(im, target_h):
    w, h = im.size
    scale = target_h / float(h)
    return im.resize((max(1, int(w * scale)), target_h), Image.LANCZOS)


def add_shadow(base, cx, cy, rx, ry, alpha=110):
    layer = Image.new("RGBA", base.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    d.ellipse([cx - rx, cy - ry, cx + rx, cy + ry], fill=(0, 0, 0, alpha))
    layer = layer.filter(ImageFilter.GaussianBlur(rx * 0.28))
    return Image.alpha_composite(base, layer)


def make_desk(src):
    w, h = 960, 540
    base = gradient(w, h, (26, 38, 68), (10, 15, 28)).convert("RGBA")
    base = glow(base, 760, 120, 240, (86, 150, 255), 70)
    base = glow(base, 180, 420, 260, (120, 90, 255), 55)
    # 几颗半透明光斑
    layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    for (x, y, r, a) in [(120, 120, 36, 26), (210, 80, 14, 30), (840, 330, 44, 22), (700, 420, 18, 26), (420, 150, 10, 24)]:
        d.ellipse([x - r, y - r, x + r, y + r], fill=(255, 255, 255, a))
    base = Image.alpha_composite(base, layer)
    # 底部任务栏
    bar = Image.new("RGBA", (w, 46), (255, 255, 255, 16))
    base.alpha_composite(bar, (0, h - 46))
    d = ImageDraw.Draw(base)
    for i, x in enumerate([22, 60, 98]):
        d.rounded_rectangle([x, h - 34, x + 22, h - 12], radius=6, fill=(255, 255, 255, 40 if i else 70))
    # 角色（右下）
    ch = fit_height(src, 330)
    cx = 760 - ch.size[0] // 2
    cy = h - 58 - ch.size[1]
    base = add_shadow(base, 760, h - 62, 130, 18, 130)
    base.alpha_composite(ch, (cx, cy))
    return base.convert("RGB")


def make_light(src):
    w, h = 640, 640
    base = gradient(w, h, (250, 247, 242), (231, 225, 214)).convert("RGBA")
    base = glow(base, 320, 250, 230, (255, 255, 255), 130)
    base = glow(base, 520, 560, 220, (255, 214, 170), 60)
    layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    d.ellipse([320 - 190, 320 - 190, 320 + 190, 320 + 190], fill=(255, 255, 255, 110))
    layer = layer.filter(ImageFilter.GaussianBlur(2))
    base = Image.alpha_composite(base, layer)
    ch = fit_height(src, 420)
    cx = 320 - ch.size[0] // 2
    cy = 320 - ch.size[1] // 2 - 6
    base = add_shadow(base, 320, 320 + ch.size[1] // 2 - 10, 150, 20, 60)
    base.alpha_composite(ch, (cx, cy))
    return base.convert("RGB")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--state-dir", required=True)
    args = ap.parse_args()
    media = os.path.join(args.state_dir, "workshop", "local", "media")
    if not os.path.isdir(media):
        print("没有本机 media 目录，先跑 workshop-local-pack.mjs：" + media)
        sys.exit(1)
    n = 0
    for name in sorted(os.listdir(media)):
        if not name.endswith(".png") or name.endswith("-desk.png") or name.endswith("-light.png"):
            continue
        src_path = os.path.join(media, name)
        try:
            src = Image.open(src_path).convert("RGBA")
        except Exception as e:
            print("  x " + name + " 读不了：" + str(e))
            continue
        stem = name[:-4]
        try:
            make_desk(src).save(os.path.join(media, stem + "-desk.png"), "PNG", optimize=True)
            make_light(src).save(os.path.join(media, stem + "-light.png"), "PNG", optimize=True)
            n += 1
            print("  OK " + stem + " → -desk.png / -light.png")
        except Exception as e:
            print("  x " + stem + " 生成失败：" + str(e))
    print("完成：%d 张" % n)


if __name__ == "__main__":
    main()
