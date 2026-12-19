"""Make every Panels app icon file from one master picture.

Usage: python3 scripts/app-icons/make_app_icons.py side-glance-edge
       python3 scripts/app-icons/make_app_icons.py deadpan-helmet-22
       python3 scripts/app-icons/make_app_icons.py emerald-drape-17

The masters are the 1024px pictures beside this script. They stay out of
assets/, which the desktop app packs and the server serves. Runs on a Mac,
because the Mac icon needs actool from Xcode 26 or later. Requires Pillow.
The written files are committed build inputs; nothing else needs Python.
"""

import base64
from io import BytesIO
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile

from PIL import Image, ImageChops, ImageDraw, ImageEnhance, ImageFilter, ImageOps

ROOT = Path(__file__).resolve().parents[2]
MASTERS = Path(__file__).resolve().parent
APP_ICON_SET = ROOT / "ios/Panels/Assets.xcassets/AppIcon.appiconset"
UPDATE_ICON = ROOT / "ios/Panels/Assets.xcassets/update-app-icon.imageset/icon-192.png"
DESKTOP = ROOT / "desktop/resources"
STATIC = ROOT / "static"
SITE = ROOT / "site/index.html"
CANVAS = 1024
LANCZOS = Image.Resampling.LANCZOS

# A master on a flat background can be cut out. The cut-out gives the iPhone
# dark and tinted icons and a padded maskable web icon. `small_crop` is the
# square that the 16px and 32px favicons show, so the face stays readable.
# `felt` is a figure-free strip of background, mirrored to pad the maskable icon.
HELMET = {"background": (252, 203, 4), "felt": (0, 0, 120, 400), "small_crop": (112, 0, 912, 800)}
ICONS = {
    "side-glance-edge": {"file": "side-glance-edge.png", **HELMET},
    "deadpan-helmet-22": {"file": "deadpan-helmet-22.jpg", **HELMET},
    "emerald-drape-17": {"file": "emerald-drape-17.jpg", "background": None, "small_crop": (128, 0, 896, 768)},
}


def cut_out(art, background):
    """Return the figure's alpha mask: everything not joined to the border background."""
    distance = ImageChops.difference(art, Image.new("RGB", art.size, background)).convert("L")
    near = distance.point(lambda value: 255 if value < 70 else 0)
    # Fill from the border, so background-coloured details inside the figure stay.
    mask = near.copy()
    for seed in [(0, 0), (CANVAS - 1, 0), (0, CANVAS // 2), (CANVAS - 1, CANVAS // 2)]:
        if mask.getpixel(seed) == 255:
            ImageDraw.floodfill(mask, seed, 128)
    figure = mask.point(lambda value: 0 if value == 128 else 255)
    figure = figure.filter(ImageFilter.MaxFilter(3)).filter(ImageFilter.MinFilter(5))
    return figure.filter(ImageFilter.GaussianBlur(1.2))


def felt(art, box):
    """A clean background of the master's own felt, mirrored from a figure-free strip."""
    patch = art.crop(box)
    tile = Image.new("RGB", (patch.width * 2, patch.height * 2))
    tile.paste(patch, (0, 0))
    tile.paste(ImageOps.mirror(patch), (patch.width, 0))
    tile.paste(ImageOps.flip(patch), (0, patch.height))
    tile.paste(ImageOps.flip(ImageOps.mirror(patch)), (patch.width, patch.height))
    out = Image.new("RGB", (CANVAS, CANVAS))
    for x in range(0, CANVAS, tile.width):
        for y in range(0, CANVAS, tile.height):
            out.paste(tile, (x, y))
    return out


def padded(art, figure, felt_box, scale):
    """The figure scaled down on its own felt, anchored to the bottom edge it stands on."""
    size = round(CANVAS * scale)
    out = felt(art, felt_box)
    small = art.resize((size, size), LANCZOS)
    out.paste(small, ((CANVAS - size) // 2, CANVAS - size), figure.resize((size, size), LANCZOS))
    return out


def dark(art, figure):
    """The figure on a transparent ground, lifted so it reads on the system's dark tile."""
    lifted = ImageEnhance.Brightness(art).enhance(1.45)
    lifted = ImageEnhance.Color(lifted).enhance(1.1).convert("RGBA")
    lifted.putalpha(figure)
    return lifted


def tinted(art, figure):
    """A grayscale figure on transparency. iOS colours it by brightness."""
    gray = ImageOps.autocontrast(art.convert("L"), cutoff=1)
    gray = gray.point(lambda value: round(110 + value * 145 / 255))
    out = Image.merge("RGBA", (gray, gray, gray, figure))
    return out


def mac(art):
    """The pre-26 macOS shape: an 824px rounded body with a soft shadow. Only icon.png uses it."""
    body, corner, scale = 824, 185, 4
    margin = (CANVAS - body) // 2
    mask = Image.new("L", (CANVAS * scale, CANVAS * scale))
    ImageDraw.Draw(mask).rounded_rectangle(
        (margin * scale, margin * scale, (margin + body) * scale - 1, (margin + body) * scale - 1),
        radius=corner * scale,
        fill=255,
    )
    mask = mask.resize((CANVAS, CANVAS), LANCZOS)
    shadow_mask = Image.new("L", (CANVAS, CANVAS))
    shadow_mask.paste(mask, (0, 12))
    shadow_mask = shadow_mask.filter(ImageFilter.GaussianBlur(12)).point(lambda value: round(value * 0.3))
    shadow = Image.new("RGBA", (CANVAS, CANVAS), "black")
    shadow.putalpha(shadow_mask)
    body_art = Image.new("RGBA", (CANVAS, CANVAS))
    body_art.paste(art.convert("RGBA").resize((body, body), LANCZOS), (margin, margin))
    body_art.putalpha(mask)
    return Image.alpha_composite(shadow, body_art)


def write_mac_icon(art, folder):
    """Compile the Mac app icon the way Xcode does: an Icon Composer file through actool.

    macOS 26 and later draw an icon that comes only as a pre-shaped icns inside a grey
    plate at 16 and 32 px. From the asset catalog's square art, macOS cuts the shape
    itself at every size and appearance. The app names the catalog's icon in
    CFBundleIconName (desktop/electron-builder.yml). The catalog also holds flat images
    for earlier macOS, and actool writes a fallback icns.
    """
    with tempfile.TemporaryDirectory() as scratch:
        source = Path(scratch) / "Panels.icon"
        (source / "Assets").mkdir(parents=True)
        save(art, source / "Assets/art.png")
        # Translucency lets the system fill show through, which paled the art in light mode.
        (source / "icon.json").write_text(json.dumps({
            "groups": [{
                "layers": [{"image-name": "art.png", "name": "art"}],
                "translucency": {"enabled": False, "value": 0.5},
            }],
            "supported-platforms": {"squares": ["macOS"]},
        }, indent=2) + "\n")
        compiled = Path(scratch) / "compiled"
        compiled.mkdir()
        subprocess.run([
            "xcrun", "actool", str(source), "--compile", str(compiled),
            "--output-format", "human-readable-text", "--errors", "--warnings",
            "--output-partial-info-plist", str(compiled / "partial.plist"),
            "--app-icon", "Panels", "--enable-on-demand-resources", "NO",
            "--development-region", "en", "--target-device", "mac",
            "--minimum-deployment-target", "12.0", "--platform", "macosx",
        ], check=True, stdout=subprocess.DEVNULL)
        (folder / "Assets.car").write_bytes((compiled / "Assets.car").read_bytes())
        (folder / "icon.icns").write_bytes((compiled / "Panels.icns").read_bytes())


def small(art, crop, size):
    # Reduce in two steps and sharpen, so the eyes survive at favicon sizes.
    face = art.crop(crop).resize((size * 4, size * 4), LANCZOS)
    return face.resize((size, size), LANCZOS).filter(ImageFilter.UnsharpMask(1, 60, 2))


def save(image, path, size=None):
    if size:
        image = image.resize((size, size), LANCZOS)
    image.save(path, format="PNG", optimize=True)


def app_icon_set(has_variants):
    def entry(filename, appearance=None):
        image = {"filename": filename, "idiom": "universal", "platform": "ios", "size": "1024x1024"}
        if appearance:
            image["appearances"] = [{"appearance": "luminosity", "value": appearance}]
        return image

    images = [entry("AppIcon.png")]
    if has_variants:
        images += [entry("AppIcon-dark.png", "dark"), entry("AppIcon-tinted.png", "tinted")]
    return json.dumps({"images": images, "info": {"author": "xcode", "version": 1}}, indent=2) + "\n"


def main(name):
    config = ICONS[name]
    with Image.open(MASTERS / config["file"]) as source:
        art = source.convert("RGB")
    assert art.size == (CANVAS, CANVAS), art.size
    figure = cut_out(art, config["background"]) if config["background"] else None

    # iPhone: an opaque App Store size icon, plus dark and tinted when the art cuts out.
    for stale in APP_ICON_SET.glob("AppIcon*.png"):
        stale.unlink()
    save(art, APP_ICON_SET / "AppIcon.png")
    if figure:
        save(dark(art, figure), APP_ICON_SET / "AppIcon-dark.png")
        save(tinted(art, figure), APP_ICON_SET / "AppIcon-tinted.png")
    (APP_ICON_SET / "Contents.json").write_text(app_icon_set(figure is not None))
    save(art, UPDATE_ICON, 192)

    # Mac
    save(mac(art), DESKTOP / "icon.png")
    write_mac_icon(art, DESKTOP)

    # Web. A maskable icon must keep the figure inside the central 80% circle.
    save(art, STATIC / "apple-touch-icon.png", 180)
    save(art, STATIC / "icon-192.png", 192)
    save(art, STATIC / "icon-512.png", 512)
    save(padded(art, figure, config["felt"], 0.8) if figure else art, STATIC / "icon-maskable-512.png", 512)
    save(small(art, config["small_crop"], 32), STATIC / "favicon-32.png")
    small(art, config["small_crop"], 32).save(
        STATIC / "favicon.ico", format="ICO", sizes=[(16, 16), (32, 32)],
        append_images=[small(art, config["small_crop"], 16)],
    )

    # The landing page is one self-contained file: its favicon and masthead mark are inline.
    picture = BytesIO()
    art.crop(config["small_crop"]).resize((96, 96), LANCZOS).save(picture, format="WEBP", quality=90)
    inline = "data:image/webp;base64," + base64.b64encode(picture.getvalue()).decode()
    page = SITE.read_text()
    page, count = re.subn(
        r'(<link rel="icon" href="|<header class="mast"><img src=")data:image/[a-z]+;base64,[A-Za-z0-9+/=]+',
        lambda match: match.group(1) + inline, page,
    )
    assert count == 2, f"expected the favicon and masthead mark in {SITE}, found {count}"
    SITE.write_text(page)


if __name__ == "__main__":
    if len(sys.argv) != 2 or sys.argv[1] not in ICONS:
        sys.exit(f"usage: make_app_icons.py {{{'|'.join(ICONS)}}}")
    main(sys.argv[1])
