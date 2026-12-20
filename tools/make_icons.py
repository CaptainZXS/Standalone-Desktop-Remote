#!/usr/bin/env python3
"""Generate legacy launcher PNGs for API 24-25 (no third-party dependencies).

Draws the same remote/play mark as the adaptive vector icon, supersampled 4x for
smooth edges, then encodes PNG with the standard library.
"""
import os
import struct
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RES = os.path.join(ROOT, "app", "src", "main", "res")

SIZES = {
    "mipmap-mdpi": 48,
    "mipmap-hdpi": 72,
    "mipmap-xhdpi": 96,
    "mipmap-xxhdpi": 144,
    "mipmap-xxxhdpi": 192,
}

BG = (8, 19, 15)
BODY = (16, 35, 27)
GREEN = (99, 214, 127)


def clamp(v, lo=0.0, hi=1.0):
    return max(lo, min(hi, v))


def mix(a, b, t):
    return tuple(int(round(a[i] + (b[i] - a[i]) * t)) for i in range(3))


def in_round_rect(x, y, x0, y0, x1, y1, r):
    if x < x0 or x > x1 or y < y0 or y > y1:
        return False
    cx = min(max(x, x0 + r), x1 - r)
    cy = min(max(y, y0 + r), y1 - r)
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r


def in_triangle(px, py, ax, ay, bx, by, cx, cy):
    def sign(x1, y1, x2, y2, x3, y3):
        return (x1 - x3) * (y2 - y3) - (x2 - x3) * (y1 - y3)
    d1 = sign(px, py, ax, ay, bx, by)
    d2 = sign(px, py, bx, by, cx, cy)
    d3 = sign(px, py, cx, cy, ax, ay)
    neg = d1 < 0 or d2 < 0 or d3 < 0
    pos = d1 > 0 or d2 > 0 or d3 > 0
    return not (neg and pos)


def sample_icon(u, v, round_mask):
    """Return RGBA at unit coordinates 0..1."""
    # Icon design space is 108x108, matching the adaptive vector.
    x, y = u * 108.0, v * 108.0

    if round_mask:
        if (u - 0.5) ** 2 + (v - 0.5) ** 2 > 0.5 ** 2:
            return (0, 0, 0, 0)
    else:
        if not in_round_rect(u, v, 0.0, 0.0, 1.0, 1.0, 0.22):
            return (0, 0, 0, 0)

    color = BG

    # Remote body with soft green stroke.
    body = in_round_rect(x, y, 36, 22, 72, 86, 12)
    stroke = in_round_rect(x, y, 36, 22, 72, 86, 12) and not in_round_rect(
        x, y, 38.5, 24.5, 69.5, 83.5, 9.5
    )
    if body:
        color = BODY
    if stroke:
        color = GREEN

    # Play disc.
    if (x - 54) ** 2 + (y - 44) ** 2 <= 10 ** 2:
        color = GREEN

    # Play triangle.
    if in_triangle(x, y, 51.2, 39, 60.4, 44, 51.2, 49):
        color = BG

    # Lower keys.
    for cy, alpha in ((63.5, 1.0), (71.5, 0.65), (79.5, 0.38)):
        if (x - 54) ** 2 + (y - cy) ** 2 <= 2 ** 2:
            color = mix(BG, GREEN, alpha) if not body else mix(BODY, GREEN, alpha)

    return color + (255,)


def render(size, round_mask):
    ss = 4
    big = size * ss
    pixels = bytearray()
    for py in range(big):
        pixels.append(0)  # PNG filter type 0
        v = (py + 0.5) / big
        for px in range(big):
            u = (px + 0.5) / big
            pixels.extend(sample_icon(u, v, round_mask))

    # Box-filter downsample RGBA.
    out = bytearray()
    for y in range(size):
        out.append(0)
        for x in range(size):
            r = g = b = a = 0
            for dy in range(ss):
                row = ((y * ss + dy) * (big * 4 + 1)) + 1 + (x * ss) * 4
                for dx in range(ss):
                    i = row + dx * 4
                    pr, pg, pb, pa = pixels[i], pixels[i + 1], pixels[i + 2], pixels[i + 3]
                    r += pr * pa
                    g += pg * pa
                    b += pb * pa
                    a += pa
            if a:
                out.extend((round(r / a), round(g / a), round(b / a), round(a / (ss * ss))))
            else:
                out.extend((0, 0, 0, 0))
    return bytes(out)


def chunk(tag, data):
    return (
        struct.pack(">I", len(data))
        + tag
        + data
        + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
    )


def write_png(path, width, height, raw):
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    png = (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", zlib.compress(raw, 9))
        + chunk(b"IEND", b"")
    )
    with open(path, "wb") as f:
        f.write(png)


def main():
    for folder, size in SIZES.items():
        target = os.path.join(RES, folder)
        os.makedirs(target, exist_ok=True)
        for name, round_mask in (("ic_launcher.png", False), ("ic_launcher_round.png", True)):
            raw = render(size, round_mask)
            write_png(os.path.join(target, name), size, size, raw)
        print("wrote", folder, size)


if __name__ == "__main__":
    main()
