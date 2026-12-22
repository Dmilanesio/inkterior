#!/usr/bin/env python3
"""Development utility: render Draftlight's Windows icon with Pillow."""
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / ".tools" / "python"))
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent
SIZE = 1024
image = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))

# Diagonal purple-to-blue gradient inside a rounded square.
gradient = Image.new("RGBA", (SIZE, SIZE))
pixels = gradient.load()
start = (139, 124, 255)
end = (91, 140, 255)
for y in range(SIZE):
    for x in range(SIZE):
        amount = (x + y) / (2 * (SIZE - 1))
        pixels[x, y] = tuple(round(start[i] * (1 - amount) + end[i] * amount) for i in range(3)) + (255,)
mask = Image.new("L", (SIZE, SIZE), 0)
ImageDraw.Draw(mask).rounded_rectangle((54, 54, 970, 970), radius=230, fill=255)
image.paste(gradient, (0, 0), mask)

# A simple, readable white D mark, using the Windows UI font when available.
draw = ImageDraw.Draw(image)
font_paths = [
    Path("C:/Windows/Fonts/segoeuib.ttf"),
    Path("C:/Windows/Fonts/arialbd.ttf"),
]
font = None
for font_path in font_paths:
    if font_path.exists():
        font = ImageFont.truetype(str(font_path), 570)
        break
if font is None:
    font = ImageFont.load_default(size=570)
box = draw.textbbox((0, 0), "D", font=font)
width = box[2] - box[0]
height = box[3] - box[1]
draw.text(((SIZE - width) / 2 - box[0], (SIZE - height) / 2 - box[1] - 12), "D", font=font, fill=(255, 255, 255, 255))

image.resize((512, 512), Image.Resampling.LANCZOS).save(ROOT / "icon.png")
image.save(ROOT / "icon.ico", sizes=[(16, 16), (20, 20), (24, 24), (32, 32), (40, 40), (48, 48), (64, 64), (128, 128), (256, 256)])
print(ROOT / "icon.png")
print(ROOT / "icon.ico")
