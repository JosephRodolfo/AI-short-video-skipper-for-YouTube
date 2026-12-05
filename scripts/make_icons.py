#!/usr/bin/env python3
"""Generate the extension icons (dark rounded square + amber warning triangle)."""

from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "icons"
SIZES = (16, 32, 48, 96, 128)
SCALE = 8  # supersampling factor


def render(size: int) -> Image.Image:
    s = size * SCALE
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    # Rounded dark background.
    radius = round(s * 0.22)
    d.rounded_rectangle((0, 0, s - 1, s - 1), radius=radius, fill=(24, 24, 27, 255))

    # Amber warning triangle.
    cx = s / 2
    top = s * 0.20
    bottom = s * 0.80
    half = s * 0.33
    d.polygon(
        [(cx, top), (cx + half, bottom), (cx - half, bottom)],
        fill=(251, 191, 36, 255),
    )

    # Punch a darker inner triangle so the shape reads as an outline.
    inset = s * 0.075
    d.polygon(
        [
            (cx, top + inset * 1.9),
            (cx + half - inset * 1.7, bottom - inset * 0.9),
            (cx - half + inset * 1.7, bottom - inset * 0.9),
        ],
        fill=(24, 24, 27, 255),
    )

    # Exclamation mark.
    stroke = max(2, round(s * 0.055))
    x = cx
    y0 = s * 0.40
    y1 = s * 0.60
    d.rounded_rectangle(
        (x - stroke / 2, y0, x + stroke / 2, y1),
        radius=stroke / 2,
        fill=(251, 191, 36, 255),
    )
    dot = stroke * 0.62
    d.ellipse((x - dot, s * 0.655 - dot, x + dot, s * 0.655 + dot), fill=(251, 191, 36, 255))

    return img.resize((size, size), Image.LANCZOS)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for size in SIZES:
        path = OUT / f"icon-{size}.png"
        render(size).save(path, "PNG")
        print(f"wrote {path.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
