"""Generate the PNG icon set for the extension from simple vector shapes.

Run: python tools/make_icons.py
"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / "icons"
SIZE = 512

FONT_CANDIDATES = [
    "C:/Windows/Fonts/arialbd.ttf",
    "C:/Windows/Fonts/segoeuib.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
]


def load_font(size: int):
    for path in FONT_CANDIDATES:
        if Path(path).exists():
            return ImageFont.truetype(path, size)
    return ImageFont.load_default()


def make_master() -> Image.Image:
    # Red gradient background from top to bottom, rounded corners.
    bg = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
    top = (239, 83, 80)
    bottom = (183, 28, 28)
    gradient = Image.new("RGBA", (SIZE, SIZE))
    gd = ImageDraw.Draw(gradient)
    for y in range(SIZE):
        t = y / (SIZE - 1)
        color = tuple(int(top[i] + (bottom[i] - top[i]) * t) for i in range(3)) + (255,)
        gd.line([(0, y), (SIZE, y)], fill=color)

    mask = Image.new("L", (SIZE, SIZE), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, SIZE - 1, SIZE - 1], radius=112, fill=255)
    bg.paste(gradient, (0, 0), mask)

    draw = ImageDraw.Draw(bg)

    # White shield.
    shield = [
        (256, 78),
        (388, 126),
        (388, 252),
        (372, 316),
        (332, 374),
        (256, 428),
        (180, 374),
        (140, 316),
        (124, 252),
        (124, 126),
    ]
    draw.polygon(shield, fill=(255, 255, 255, 255))

    # Red "AD" text on the shield.
    font = load_font(128)
    draw.text((256, 246), "AD", font=font, fill=(198, 40, 40, 255), anchor="mm")

    # Red diagonal slash across the shield.
    draw.line([(150, 120), (362, 400)], fill=(229, 57, 53, 255), width=34)
    draw.ellipse([(138, 108), (162, 132)], fill=(229, 57, 53, 255))
    draw.ellipse([(350, 388), (374, 412)], fill=(229, 57, 53, 255))

    return bg


def main():
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    master = make_master()
    for size in (16, 32, 48, 128):
        resized = master.resize((size, size), Image.LANCZOS)
        out = OUT_DIR / f"icon{size}.png"
        resized.save(out)
        print("Wrote", out)


if __name__ == "__main__":
    main()
