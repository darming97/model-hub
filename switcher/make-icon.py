#!/usr/bin/env python3
"""生成 Claude 模型切换器的图标（1024 PNG + .icns）.

设计：暖色渐变圆角底 + 深色双向箭头（⇄），表达"在两个模型来源之间切换"。
所有形状按 4 倍尺寸绘制再缩小，边缘才够干净。
"""

from __future__ import annotations

import math
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

SIZE = 1024
SS = 4                      # supersample factor
W = SIZE * SS

TOP_LEFT = (255, 197, 158)
BOTTOM_RIGHT = (210, 89, 58)
GLYPH = (42, 23, 16)
RADIUS = int(0.225 * W)


def gradient(w: int, h: int) -> Image.Image:
    """Diagonal linear gradient."""
    x = np.linspace(0, 1, w, dtype=np.float32)[None, :]
    y = np.linspace(0, 1, h, dtype=np.float32)[:, None]
    t = np.clip((x + y) / 2.0, 0, 1)

    channels = []
    for a, b in zip(TOP_LEFT, BOTTOM_RIGHT):
        channels.append((a + (b - a) * t).astype(np.uint8))
    arr = np.stack(channels, axis=-1)
    return Image.fromarray(arr, mode="RGB").convert("RGBA")


def rounded_mask(w: int, h: int, radius: int) -> Image.Image:
    mask = Image.new("L", (w, h), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, w - 1, h - 1], radius=radius, fill=255)
    return mask


def arrow(draw: ImageDraw.ImageDraw, start, end, width, color, head=1.9) -> None:
    """Draw a thick arrow with a rounded shaft and a triangular head."""
    x1, y1 = start
    x2, y2 = end
    dx, dy = x2 - x1, y2 - y1
    length = math.hypot(dx, dy)
    ux, uy = dx / length, dy / length

    head_len = width * head
    head_half = width * 0.95
    base_x, base_y = x2 - ux * head_len, y2 - uy * head_len

    draw.line([x1, y1, base_x, base_y], fill=color, width=int(width))
    r = width / 2
    draw.ellipse([x1 - r, y1 - r, x1 + r, y1 + r], fill=color)

    px, py = -uy, ux
    draw.polygon(
        [
            (x2, y2),
            (base_x + px * head_half, base_y + py * head_half),
            (base_x - px * head_half, base_y - py * head_half),
        ],
        fill=color,
    )


def build() -> Image.Image:
    canvas = gradient(W, W)
    canvas.putalpha(rounded_mask(W, W, RADIUS))

    # 左上角柔光，避免纯色发闷
    glow = Image.new("L", (W, W), 0)
    ImageDraw.Draw(glow).ellipse(
        [-int(W * 0.35), -int(W * 0.45), int(W * 0.75), int(W * 0.55)], fill=70
    )
    glow = glow.filter(ImageFilter.GaussianBlur(W // 12))
    canvas = Image.composite(Image.new("RGBA", (W, W), (255, 255, 255, 255)), canvas, glow.point(lambda v: v // 2))

    draw = ImageDraw.Draw(canvas)
    stroke = 74 * SS
    left, right = 330 * SS, 694 * SS
    top_y, bottom_y = 430 * SS, 594 * SS

    arrow(draw, (left, top_y), (right, top_y), stroke, GLYPH)
    arrow(draw, (right, bottom_y), (left, bottom_y), stroke, GLYPH)

    return canvas.resize((SIZE, SIZE), Image.LANCZOS)


def export_iconset(png: Image.Image, iconset: Path) -> None:
    iconset.mkdir(parents=True, exist_ok=True)
    for base in (16, 32, 128, 256, 512):
        png.resize((base, base), Image.LANCZOS).save(iconset / f"icon_{base}x{base}.png")
        png.resize((base * 2, base * 2), Image.LANCZOS).save(
            iconset / f"icon_{base}x{base}@2x.png"
        )


if __name__ == "__main__":
    out_dir = Path(sys.argv[1] if len(sys.argv) > 1 else Path(__file__).parent)
    png = build()
    png_path = out_dir / "icon.png"
    png.save(png_path)
    export_iconset(png, out_dir / "icon.iconset")
    print("wrote", png_path)
