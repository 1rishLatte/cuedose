"""Deterministic build-time asset generator.

Creates:
  backend/seed_assets/strips/*.png        demo strips cropped from CC0 Wikimedia Commons pill photos
                                          (sources + credits in backend/seed_assets/photos/)
  backend/seed_assets/audio/{en,hi,ta}/*.mp3  pre-cached local cue MP3s (synthesised, no samples)
  frontend/public/demo/...                copies for the static PWA fallback
  frontend/public/icons/*.png             flat PWA / home-screen icons (no gradients)

Usage:  py -3.12 backend/scripts/generate_demo_assets.py
"""
from __future__ import annotations

import array
import math
import shutil
import sys
from pathlib import Path

import lameenc
from PIL import Image, ImageDraw, ImageFont

BACKEND_DIR = Path(__file__).resolve().parents[1]
ROOT_DIR = BACKEND_DIR.parent
FRONTEND_PUBLIC = ROOT_DIR / "frontend" / "public"
SEED_STRIPS = BACKEND_DIR / "seed_assets" / "strips"
SEED_AUDIO = BACKEND_DIR / "seed_assets" / "audio"
PHOTO_DIR = BACKEND_DIR / "seed_assets" / "photos"

# (source photo, 3:2 crop box) — CC0 sources documented in photos/CREDITS.md
PHOTO_STRIPS: dict[str, tuple[str, tuple[int, int, int, int]]] = {
    "telma_40": ("pills_blister_mix.jpg", (350, 0, 950, 400)),
    "dolo_650": ("brexpiprazole_blister.jpg", (40, 150, 610, 530)),
    "glycomet_gp1": ("valaciclovir_blister.jpg", (25, 200, 885, 773)),
}

INK = "#18181A"
SURFACE = "#222225"
CREAM = "#F3E7CC"
EMERALD = "#22C55E"
AMBER = "#F59E0B"
CORAL = "#FF5A36"  # Dolo packaging artwork (strip photo) keeps its warm packaging colour
BRONZE = "#C98B55"
BRONZE_LIGHT = "#D9A066"


def _font(size: int, bold: bool = True) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    candidates = [
        "C:/Windows/Fonts/segoeuib.ttf" if bold else "C:/Windows/Fonts/segoeui.ttf",
        "C:/Windows/Fonts/arialbd.ttf" if bold else "C:/Windows/Fonts/arial.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    ]
    for path in candidates:
        try:
            return ImageFont.truetype(path, size)
        except OSError:
            continue
    return ImageFont.load_default()


def _text_center(draw: ImageDraw.ImageDraw, xy: tuple[float, float], text: str, font, fill: str) -> None:
    box = draw.textbbox((0, 0), text, font=font)
    width, height = box[2] - box[0], box[3] - box[1]
    draw.text((xy[0] - width / 2 - box[0], xy[1] - height / 2 - box[1]), text, font=font, fill=fill)


def _strip_telma() -> Image.Image:
    img = Image.new("RGB", (1080, 720), "#0B3B34")
    d = ImageDraw.Draw(img)
    d.ellipse((-220, 420, 300, 940), fill="#0F4A41")
    d.ellipse((820, -220, 1280, 240), fill="#0F4A41")
    d.rounded_rectangle((84, 136, 1024, 616), radius=52, fill="#072822")
    d.rounded_rectangle((70, 120, 1010, 600), radius=52, fill=CREAM, outline="#0B3B34", width=6)
    _text_center(d, (540, 190), "TELMA 40", _font(72), INK)
    _text_center(d, (540, 252), "Telmisartan 40 mg", _font(30, bold=False), "#3A4A44")
    d.line((150, 282, 930, 282), fill="#CBBE9F", width=3)
    for row in range(2):
        cy = 378 + row * 152
        for col in range(5):
            cx = 190 + col * 175
            d.ellipse((cx - 70, cy - 34, cx + 70, cy + 38), fill="#0B4A3E")
            d.ellipse((cx - 70, cy - 40, cx + 70, cy + 32), fill="#146B59", outline="#0B3B34", width=4)
            d.arc((cx - 48, cy - 28, cx + 20, cy + 12), 200, 300, fill="#48A48F", width=7)
            d.line((cx - 22, cy - 4, cx + 22, cy - 4), fill="#0B3B34", width=4)
    return img


def _strip_dolo() -> Image.Image:
    img = Image.new("RGB", (1080, 720), "#93301F")
    d = ImageDraw.Draw(img)
    d.rectangle((0, 0, 1080, 46), fill="#7C2718")
    d.rectangle((0, 674, 1080, 720), fill="#7C2718")
    d.rounded_rectangle((82, 82, 1006, 648), radius=46, fill="#6C2114")
    d.rounded_rectangle((68, 68, 992, 634), radius=46, fill=CREAM, outline="#FF5A36", width=8)
    _text_center(d, (530, 136), "DOLO 650", _font(68), "#C63F25")
    _text_center(d, (530, 192), "Paracetamol 650 mg", _font(28, bold=False), "#4D3A32")
    d.line((130, 222, 930, 222), fill="#D8C7A4", width=3)
    for row in range(3):
        cy = 298 + row * 112
        for col in range(5):
            cx = 180 + col * 175
            d.ellipse((cx - 48, cy - 38, cx + 48, cy + 54), fill="#CDBFA4")
            d.ellipse((cx - 48, cy - 46, cx + 48, cy + 46), fill="#FBF7EE", outline="#B8A98D", width=4)
            d.arc((cx - 28, cy - 30, cx + 24, cy + 18), 195, 300, fill="#D9D0C0", width=6)
            d.line((cx - 26, cy, cx + 26, cy), fill="#C9BEA8", width=5)
    return img


def _strip_glycomet() -> Image.Image:
    img = Image.new("RGB", (1080, 720), "#6B4A0F")
    d = ImageDraw.Draw(img)
    d.polygon([(0, 0), (300, 0), (0, 260)], fill="#7B5613")
    d.polygon([(1080, 720), (760, 720), (1080, 440)], fill="#7B5613")
    d.rounded_rectangle((84, 132, 1024, 612), radius=52, fill="#2B200A")
    d.rounded_rectangle((70, 116, 1010, 596), radius=52, fill=INK, outline=AMBER, width=8)
    _text_center(d, (540, 186), "GLYCOMET GP 1", _font(66), AMBER)
    _text_center(d, (540, 246), "Metformin 500 mg + Glimepiride 1 mg", _font(25, bold=False), CREAM)
    d.line((150, 282, 930, 282), fill="#4A4030", width=3)
    for row in range(2):
        cy = 380 + row * 142
        for col in range(5):
            cx = 190 + col * 175
            d.rounded_rectangle((cx - 70, cy - 26, cx + 78, cy + 42), radius=34, fill="#0C0C0D")
            d.rounded_rectangle((cx - 70, cy - 38, cx + 70, cy + 30), radius=32, fill=AMBER, outline="#3B2A08", width=4)
            d.rounded_rectangle((cx - 2, cy - 38, cx + 70, cy + 30), radius=32, fill=CREAM, outline="#3B2A08", width=4)
            d.rectangle((cx - 2, cy - 34, cx + 2, cy + 26), fill="#3B2A08")
            d.ellipse((cx - 52, cy - 24, cx - 14, cy - 12), fill="#F8C55B")
    return img


# ---------------------------------------------------------------------------
# Local fallback MP3 cues (valid audio/mpeg, deterministic, no external TTS)
# ---------------------------------------------------------------------------
SAMPLE_RATE = 44100

_CUE_NOTES: dict[str, list[tuple[float, float, float, str]]] = {
    # clip: (start_s, freq_hz, duration_s, timbre)
    "morning": [(0.00, 523.25, 0.34, "bell"), (0.17, 659.25, 0.34, "bell"), (0.34, 783.99, 0.38, "bell"), (0.53, 1046.50, 0.62, "bell")],
    "noon": [(0.00, 587.33, 0.30, "bell"), (0.18, 739.99, 0.30, "bell"), (0.36, 880.00, 0.55, "bell")],
    "night": [(0.00, 783.99, 0.40, "bell"), (0.24, 659.25, 0.40, "bell"), (0.48, 523.25, 0.70, "bell")],
    "match_confirm": [(0.00, 523.25, 0.22, "bell"), (0.12, 659.25, 0.22, "bell"), (0.24, 783.99, 0.22, "bell"), (0.36, 1046.50, 0.50, "bell"), (0.60, 1318.51, 0.55, "bell")],
    "mismatch_warn": [(0.00, 196.00, 0.24, "buzz"), (0.00, 233.08, 0.24, "buzz"), (0.32, 164.81, 0.26, "buzz"), (0.32, 196.00, 0.26, "buzz"), (0.64, 164.81, 0.36, "buzz"), (0.64, 196.00, 0.36, "buzz")],
}

_LANG_TRANSPOSE = {"en": 1.0, "hi": 1.06, "ta": 0.95}


def _render_cue(clip: str, language: str) -> bytes:
    notes = _CUE_NOTES[clip]
    transpose = _LANG_TRANSPOSE[language]
    duration = max(start + dur for start, _, dur, _ in notes) + 0.35
    total = int(duration * SAMPLE_RATE)
    samples = [0.0] * total
    for start, freq, dur, timbre in notes:
        freq *= transpose
        start_i = int(start * SAMPLE_RATE)
        length = int((dur + 0.18) * SAMPLE_RATE)
        for i in range(length):
            idx = start_i + i
            if idx >= total:
                break
            t = i / SAMPLE_RATE
            if timbre == "bell":
                env = min(1.0, t / 0.012) * math.exp(-t * 4.2)
                value = (
                    math.sin(2 * math.pi * freq * t)
                    + 0.32 * math.sin(2 * math.pi * freq * 2.0 * t)
                    + 0.12 * math.sin(2 * math.pi * freq * 3.01 * t)
                ) * env * 0.26
            else:
                env = min(1.0, t / 0.015) * min(1.0, max(0.0, (dur - t) / 0.04))
                # Soft low harmonic buzz, deliberately distinct from the bright bells.
                raw = math.sin(2 * math.pi * freq * t) + 0.5 * math.sin(2 * math.pi * freq * 2 * t) + 0.25 * math.sin(2 * math.pi * freq * 3 * t)
                value = raw * env * 0.22
            samples[idx] += value

    # tiny fade-out on the whole clip to prevent clicks
    fade = int(0.08 * SAMPLE_RATE)
    for i in range(fade):
        idx = total - 1 - i
        if idx >= 0:
            samples[idx] *= i / fade

    pcm = array.array("h")
    for value in samples:
        clamped = max(-1.0, min(1.0, value))
        pcm.append(int(clamped * 32767))
    if pcm.itemsize != 2:
        raise RuntimeError("unexpected int16 size")
    encoder = lameenc.Encoder()
    encoder.set_bit_rate(96)
    encoder.set_in_sample_rate(SAMPLE_RATE)
    encoder.set_channels(1)
    encoder.set_quality(4)
    mp3 = encoder.encode(pcm.tobytes()) + encoder.flush()
    if len(mp3) < 500:
        raise RuntimeError(f"MP3 cue unexpectedly small for {clip}/{language}")
    return bytes(mp3)


def generate_audio() -> None:
    """Preserve existing spoken ElevenLabs demo clips; generate tone cues only when missing.

    Pass --force-cues to overwrite all clips with offline synthesised fallback cues.
    """
    force_cues = "--force-cues" in sys.argv
    clips = ["morning", "noon", "night", "match_confirm", "mismatch_warn"]
    for language in ("en", "hi", "ta"):
        for clip in clips:
            seed_dest = SEED_AUDIO / language / f"{clip}.mp3"
            public_dest = FRONTEND_PUBLIC / "demo" / "audio" / language / f"{clip}.mp3"
            if not force_cues and seed_dest.is_file():
                public_dest.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(seed_dest, public_dest)
                print(f"  audio {language}/{clip}.mp3  (kept existing clip, {seed_dest.stat().st_size} bytes)")
                continue
            data = _render_cue(clip, language)
            for dest in (seed_dest, public_dest):
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(data)
            print(f"  cue audio {language}/{clip}.mp3  ({len(data)} bytes)")


def _draw_droplet(d: ImageDraw.ImageDraw, cx: float, cy: float, r: float, fill: str) -> None:
    d.ellipse((cx - r, cy - r * 0.15, cx + r, cy + r * 1.2), fill=fill)
    d.polygon([(cx, cy - r * 1.65), (cx - r * 0.82, cy + r * 0.22), (cx + r * 0.82, cy + r * 0.22)], fill=fill)
    d.ellipse((cx - r * 0.95, cy - r * 0.05, cx + r * 0.95, cy + r * 1.18), fill=fill)


def generate_icons() -> None:
    scale = 4
    size = 512 * scale
    img = Image.new("RGB", (size, size), INK)
    d = ImageDraw.Draw(img)
    s = scale
    # Flat Butter Cream disc for strong contrast on home screens.
    d.ellipse((58 * s, 58 * s, 454 * s, 454 * s), fill=CREAM)
    # Bronze droplet (matches the app's bronze accent scheme)
    _draw_droplet(d, 256 * s, 248 * s, 118 * s, BRONZE)
    # Cream check mark on the droplet
    d.line([(196 * s, 282 * s), (240 * s, 326 * s), (322 * s, 232 * s)], fill=CREAM, width=30 * s, joint="curve")
    # Emerald confirmation dot
    d.ellipse((350 * s, 338 * s, 430 * s, 418 * s), fill=EMERALD, outline=INK, width=10 * s)
    d.line([(369 * s, 378 * s), (386 * s, 395 * s), (412 * s, 362 * s)], fill=INK, width=10 * s, joint="curve")

    icons_dir = FRONTEND_PUBLIC / "icons"
    icons_dir.mkdir(parents=True, exist_ok=True)
    big = img.resize((512, 512), Image.Resampling.LANCZOS)
    big.save(icons_dir / "icon-512.png", optimize=True)
    big.save(icons_dir / "maskable-512.png", optimize=True)
    img.resize((192, 192), Image.Resampling.LANCZOS).save(icons_dir / "icon-192.png", optimize=True)
    img.resize((180, 180), Image.Resampling.LANCZOS).save(icons_dir / "apple-touch-icon.png", optimize=True)
    print("  icons: 192, 512, maskable-512, apple-touch-icon")


def generate_strips() -> None:
    """Crop real CC0 pill/blister photographs into 1080x720 demo strips."""
    for name, (source_name, crop_box) in PHOTO_STRIPS.items():
        source = PHOTO_DIR / source_name
        if not source.is_file():
            raise FileNotFoundError(
                f"Missing photo source {source}. See {PHOTO_DIR / 'CREDITS.md'}"
            )
        image = (
            Image.open(source)
            .convert("RGB")
            .crop(crop_box)
            .resize((1080, 720), Image.Resampling.LANCZOS)
        )
        for dest in (
            SEED_STRIPS / f"{name}.png",
            FRONTEND_PUBLIC / "demo" / "strips" / f"{name}.png",
        ):
            dest.parent.mkdir(parents=True, exist_ok=True)
            image.save(dest, format="PNG", optimize=True)
        print(f"  photo strip {name}.png  ({image.size[0]}x{image.size[1]}, source: {source_name})")


def main() -> None:
    print("Generating CueDose demo assets...")
    generate_strips()
    generate_audio()
    generate_icons()
    # keep frontend demo audio in sync with backend seed assets
    print("Done.")


if __name__ == "__main__":
    main()
