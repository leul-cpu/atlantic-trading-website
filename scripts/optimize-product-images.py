"""
Create web-friendly copies of every uploaded product photo in assets/products/:
  <name>-thumb.webp  (480px wide, product cards)
  <name>-full.webp   (960px wide, product detail gallery)
Photos that already have a -thumb.webp are skipped.
Run from the repository root:  python scripts/optimize-product-images.py
"""
import os
import re
import sys

try:
    from PIL import Image, ImageOps
except ImportError:
    print("Pillow is not installed (pip install pillow) - skipping image optimization")
    sys.exit(0)

IMG_DIR = "assets/products"
SIZES = {"thumb": (480, 72), "full": (960, 80)}  # variant: (max width, quality)
RAW = re.compile(r"\.(jpe?g|png|gif)$", re.I)


def load_rgb(path):
    img = Image.open(path)
    img = ImageOps.exif_transpose(img)  # respect phone camera rotation
    if img.mode in ("RGBA", "LA", "P"):
        img = img.convert("RGBA")
        background = Image.new("RGB", img.size, (255, 255, 255))
        background.paste(img, mask=img.getchannel("A"))
        return background
    return img.convert("RGB")


def main():
    if not os.path.isdir(IMG_DIR):
        print(f"{IMG_DIR} not found - nothing to optimize")
        return
    files = set(os.listdir(IMG_DIR))
    count = 0
    for fname in sorted(f for f in files if RAW.search(f)):
        stem = RAW.sub("", fname)
        if f"{stem}-thumb.webp" in files and f"{stem}-full.webp" in files:
            continue
        try:
            img = load_rgb(os.path.join(IMG_DIR, fname))
        except Exception as e:  # corrupt or unsupported file
            print(f"  WARN: could not open {fname}: {e}")
            continue
        for variant, (width, quality) in SIZES.items():
            out = img if img.width <= width else img.resize(
                (width, round(img.height * width / img.width)), Image.LANCZOS)
            out.save(os.path.join(IMG_DIR, f"{stem}-{variant}.webp"), "WEBP", quality=quality, method=6)
        print(f"  optimized: {stem}")
        count += 1
    print(f"Image optimization done. {count} new images processed.")


if __name__ == "__main__":
    main()
