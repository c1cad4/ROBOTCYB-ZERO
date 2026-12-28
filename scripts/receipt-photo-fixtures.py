"""Generate fictional Russian-language receipt photo fixtures; no real records."""
import argparse
from pathlib import Path
from PIL import Image, ImageDraw, ImageEnhance, ImageFilter, ImageFont

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("out", type=Path)
parser.add_argument("--font", default="/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf")
args = parser.parse_args()
args.out.mkdir(parents=True, exist_ok=True)
font = ImageFont.truetype(args.font, 43)

def receipt(totals):
    image = Image.new("RGB", (880, 480), "#f7f5eb")
    draw = ImageDraw.Draw(image)
    for i, line in enumerate(["ТЕСТОВЫЙ ЧЕК", "ДАННЫЕ ВЫМЫШЛЕНЫ", "КОРМ 35 КГ", *totals]):
        draw.text((68, 46 + i * 70), line, font=font, fill="#212121")
    return image

clear = receipt(["ИТОГО 1400 РУБ"])
clear.save(args.out / "clear.jpg", quality=96)
tilted = receipt(["ИТОГО 1350 РУБ"]).resize((704, 384), Image.Resampling.BICUBIC)
tilted = tilted.rotate(1.2, resample=Image.Resampling.BICUBIC, expand=True, fillcolor="#efece0")
ImageEnhance.Contrast(tilted).enhance(.64).save(args.out / "tilted.jpg", quality=45)
glare = clear.copy()
ImageDraw.Draw(glare).rectangle((66, 251, 795, 322), fill="#ffffff")
glare.save(args.out / "glare.jpg", quality=62)
blur = clear.resize((132, 72), Image.Resampling.BICUBIC).filter(ImageFilter.GaussianBlur(radius=3.1))
blur.resize(clear.size, Image.Resampling.BICUBIC).save(args.out / "blurred.jpg", quality=70)
receipt(["ИТОГО 1400 РУБ", "К ОПЛАТЕ 1500 РУБ"]).save(args.out / "conflicting.jpg", quality=96)
clear.crop((0, 0, 880, 246)).save(args.out / "cropped.jpg", quality=96)
