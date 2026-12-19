"""
Regenerates the compressed font files in src/assets/fonts/. Not part of the
build: the output is committed, so only run it after adding or replacing a font.

    python3 -m venv /tmp/ft && /tmp/ft/bin/pip install fonttools brotli
    /tmp/ft/bin/python scripts/compress-fonts.py

Why: an S3 visitor whose mirrors are all blocked downloads every font from
the bucket, which bills each byte.
  - .ttf becomes .woff2, byte-for-byte the same font in a compressed container
    (about 30% smaller than the gzipped .ttf the bucket used to send).
  - Each SF Compact weight gets a "-latin" subset. App.css declares it after
    the full font with a unicode-range, so browsers fetch the ~28 KB subset for
    Latin text and the full ~107 KB file only for a character outside it.
"""
from pathlib import Path

from fontTools.subset import Options, Subsetter
from fontTools.ttLib import TTFont

FONTS = Path(__file__).resolve().parent.parent / "src" / "assets" / "fonts"

# Keep in step with the unicode-range in src/App.css. Google Fonts' "latin".
LATIN = (
    list(range(0x00, 0x100))
    + [0x131, 0x152, 0x153, 0x2BB, 0x2BC, 0x2C6, 0x2DA, 0x2DC, 0x304, 0x308, 0x329]
    + list(range(0x2000, 0x2070))
    + [0x20AC, 0x2122, 0x2191, 0x2193, 0x2212, 0x2215, 0xFEFF, 0xFFFD]
)

for ttf in sorted(FONTS.glob("*/*.ttf")):
    font = TTFont(ttf)
    font.flavor = "woff2"
    font.save(ttf.with_suffix(".woff2"))
    ttf.unlink()
    print(f"{ttf.name} -> woff2")

for full in sorted(FONTS.glob("sfc/*.woff2")):
    if full.stem.endswith("-latin"):
        continue
    options = Options()
    options.layout_features = ["*"]
    options.flavor = "woff2"
    font = TTFont(full)
    subsetter = Subsetter(options)
    subsetter.populate(unicodes=LATIN)
    subsetter.subset(font)
    out = full.with_name(f"{full.stem}-latin.woff2")
    font.save(out)
    print(f"{full.name} -> {out.name} ({out.stat().st_size} bytes)")

# The unicode-range for the full SF Compact faces in App.css: every character
# any weight has.
cps = sorted({cp for f in FONTS.glob("sfc/*.woff2") if not f.stem.endswith("-latin") for cp in TTFont(f).getBestCmap()})
runs = []
for cp in cps:
    if runs and cp == runs[-1][1] + 1:
        runs[-1][1] = cp
    else:
        runs.append([cp, cp])
print("unicode-range:", ", ".join(f"U+{a:04X}" if a == b else f"U+{a:04X}-{b:04X}" for a, b in runs))
