"""Cut the Logbook's ink plate into the pieces its film moves, and paint its light. Rebuild with Python, Pillow, NumPy.

The plate (ui/src/art/bitacora-costa.png) is one drawing. Warping it whole bent the strokes like rubber, and a strip
of whole exposures stepped by percentages lost its registration by a pixel between cels. So the film (ui/src/art/
CoastFilm.tsx) now moves pieces that never change shape: each stroke of the swell is lifted off the plate as it was
painted and rides its own small orbit; the grass has its eight leans; the gull, its eight wing poses, painted here.
Everything is kept as the amount of ink alone (black with alpha), so one printing serves the day's paper and the
night's, in whatever ink the page has.

The lighthouse's light is painted here too, with the swell's own dry brush, on a sheet of its own (costa-luz.webp)
that the film prints in the light's colour: each beam a few times over, its flare, the lit glass. And a presentation's
sheets (ui/src/art/SheetCoast.tsx) print the same pieces far larger, from two plates with a pencil's grain at that size.

  python3 scripts/art/paint-coast.py           writes the pieces, the light and ui/src/art/coast-plate.ts
  python3 scripts/art/paint-coast.py --check   only verifies that the pieces put back together are the plate
"""
from math import cos, sin, tau
from pathlib import Path
import sys

import numpy as np
from PIL import Image, ImageFilter

ART = Path(__file__).resolve().parents[2] / "ui/src/art"
WIDTH, HEIGHT = 1000, 334
# The lantern room's middle on the plate: where the light is.
LANTERN = (849.5, 91.5)
GRASS_POSES = 8
GULL_POSES = 8
GULL_BOX = (48, 30)
# Where the gull was painted on the plate: the film's bird starts there.
GULL_HOME = (764, 95)
# The light (8 Dec 2026: the smooth beams a computer draws looked out of place in a drawing). Each beam is painted this
# many times, so the film, turning the lamp a drawing at a time, never shows the same one twice running; the flare too.
LIGHT_DRAWINGS = 4
FLARE_DRAWINGS = 3
# How much larger the plate and its pieces are drawn again for a sheet seen over the whole screen.
FINE = 3
# How long each beam is painted (plate units): the film draws it out as far as the head of the Logbook lets it go.
SEA_BEAM, LAND_BEAM = 1300, 240


def ease(value):
    value = np.clip(value, 0, 1)
    return value * value * (3 - 2 * value)


def ink_of(rgba):
    """How much ink a pixel holds: what it takes from white paper. Light opaque paint holds little."""
    lum = 0.299 * rgba[:, :, 0] + 0.587 * rgba[:, :, 1] + 0.114 * rgba[:, :, 2]
    return rgba[:, :, 3] * (1 - lum)


def components(mask):
    """Label the separate strokes (8-neighbours): runs of a row joined to the runs they touch above."""
    height, width = mask.shape
    labels = np.zeros((height, width), np.int32)
    parent = [0]

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    for y in range(height):
        row = mask[y]
        x = 0
        while x < width:
            if not row[x]:
                x += 1
                continue
            start = x
            while x < width and row[x]:
                x += 1
            label = len(parent)
            parent.append(label)
            labels[y, start:x] = label
            if y:
                for above in np.unique(labels[y - 1, max(0, start - 1):min(width, x + 1)]):
                    if above:
                        a, b = find(label), find(int(above))
                        if a != b:
                            parent[max(a, b)] = min(a, b)
    roots = np.array([find(i) for i in range(len(parent))])
    return roots[labels]


def grow(owner, ink, steps=5):
    """Each stroke takes the faint edge of its own bristles: the pale pixels nearest to it, a ring at a time."""
    for _ in range(steps):
        free = (owner == 0) & (ink > 0)
        if not free.any():
            break
        grown = np.asarray(Image.fromarray(owner.astype(np.int32)).filter(ImageFilter.MaxFilter(3)))
        owner = np.where(free & (grown > 0), grown, owner)
    return owner


def warp(pixels, u, v):
    """Bilinear resampling of one channel."""
    height, width = pixels.shape
    u, v = np.clip(u, 0, width - 1), np.clip(v, 0, height - 1)
    x0, y0 = u.astype(int), v.astype(int)
    x1, y1 = np.minimum(x0 + 1, width - 1), np.minimum(y0 + 1, height - 1)
    fx, fy = u - x0, v - y0
    return ((1 - fy) * ((1 - fx) * pixels[y0, x0] + fx * pixels[y0, x1])
            + fy * ((1 - fx) * pixels[y1, x0] + fx * pixels[y1, x1]))


def tooth(shape, seed):
    """The dry brush: a soft grain that takes a little ink away, the same for the same seed."""
    rng = np.random.default_rng(seed)
    grain = rng.random((shape[0] // 2 + 2, shape[1] // 2 + 2)).astype(np.float32)
    grain = np.asarray(Image.fromarray(np.uint8(grain * 255)).resize((shape[1], shape[0]), Image.Resampling.BILINEAR), dtype=np.float32) / 255
    return 0.72 + 0.28 * grain


def gull_pose(lift, seed):
    """
    A gull seen from the shore: two wings from one small body. `lift` is how high the tips are (1 up, -1 down). Each
    wing leaves the shoulder, bends at the wrist and thins to its tip, stamped as a brush would lay it.
    """
    scale = 4
    box_w, box_h = GULL_BOX[0] * scale, GULL_BOX[1] * scale
    y, x = np.indices((box_h, box_w), dtype=np.float32)
    cx, cy = box_w / 2, box_h / 2 + 2 * scale
    amount = np.zeros((box_h, box_w), np.float32)

    def stamp(px, py, radius, strength):
        d = np.hypot(x - px, y - py)
        np.maximum(amount, strength * np.clip(1.2 - d / radius, 0, 1), out=amount)

    span, steps = 14.5 * scale, 44
    for side in (-1, 1):
        # The far wing is a touch shorter: the bird is turned a little from us.
        reach = span * (0.93 if side < 0 else 1)
        for i in range(steps + 1):
            t = i / steps
            # Raised, the wing climbs to the wrist and falls back towards the tip: the «M» of a gull. Lowered, it
            # goes down all the way, the tip lowest. A little arch of its own in both.
            up = max(lift, 0) * (3.4 * t * (1 - t) + 0.38 * t)
            down = min(lift, 0) * (1.15 * t ** 1.5 - 0.15 * t)
            rise = (up + down + 0.1 * sin(tau * t / 2)) * 9.5 * scale
            px = cx + side * reach * (t ** 0.92) * (1 - 0.1 * abs(lift) * t)
            py = cy - rise
            radius = scale * (1.75 - 1.25 * t ** 0.8)
            stamp(px, py, max(radius, 0.42 * scale), 0.96 - 0.25 * t)
    # The body: a short dark seed between the shoulders.
    body = np.clip(1.15 - np.hypot((x - cx) / (2.6 * scale), (y - cy - 0.3 * scale) / (1.7 * scale)), 0, 1)
    np.maximum(amount, body, out=amount)
    amount = np.clip(amount * 1.25, 0, 1) ** 0.85 * tooth(amount.shape, seed)
    small = Image.fromarray(np.uint8(np.clip(amount, 0, 1) * 255)).resize(GULL_BOX, Image.Resampling.LANCZOS)
    return np.asarray(small, dtype=np.float32) / 255


def grain(shape, cell, seed, stretch=1):
    """A soft unevenness in [0, 1]: random values `cell` pixels apart (`stretch` times farther along a row), smoothed."""
    rng = np.random.default_rng(seed)
    rows = max(2, int(shape[0] / cell) + 2)
    cols = max(2, int(shape[1] / (cell * stretch)) + 2)
    coarse = Image.fromarray(np.uint8(rng.random((rows, cols)) * 255))
    return np.asarray(coarse.resize((shape[1], shape[0]), Image.Resampling.BICUBIC), dtype=np.float32) / 255


def beam(length, seed, spread, strokes=7):
    """
    One beam, pointing left from the lamp at the cel's right: strokes of pastel pulled out from the lamp, fanned a
    little, each thin where it starts and wider as it goes, wavering as a hand does, lifting off the paper towards its
    end and running dry in streaks, over a little of the same pastel rubbed between them, with the paper's tooth through
    all of it. Returns the pigment and where the lamp is.
    """
    pad = 8
    half = np.radians(spread)
    width = int(length + 2 * pad)
    height = 2 * int(length * np.tan(half) * 1.2 + 10 + pad)
    lamp = (width - pad, height / 2)
    y, x = np.indices((height, width), dtype=np.float32)
    u, v = lamp[0] - x, y - lamp[1]
    bite = 0.6 + 0.4 * grain((height, width), 1.4, seed)
    fade = np.clip(1 - u / length, 0, 1) ** 1.6 * np.clip(u / 14, 0, 1)
    inside = np.clip(1 - (v / (2 + 0.9 * u * np.tan(half))) ** 2, 0, 1)
    amount = 0.16 * fade * inside * (0.35 + 0.65 * grain((height, width), 4, seed + 3, 26)) * bite
    rng = np.random.default_rng(seed)
    for j in range(strokes):
        f = 2 * j / (strokes - 1) - 1
        phi = half * (0.85 * f + rng.uniform(-0.1, 0.1))
        reach = length * (0.97 - 0.4 * abs(f) ** 1.3) * rng.uniform(0.82, 1.0)
        along = u * np.cos(phi) - v * np.sin(phi)
        across = u * np.sin(phi) + v * np.cos(phi)
        t = np.clip(along / reach, 0, 1)
        wobble = (grain(t.shape, 70, seed + 70 + j) - 0.5) * 2.2 * t
        w = 1.2 + (rng.uniform(5.0, 8.5) - 1.2) * t ** 0.7
        body = np.clip(1 - (np.abs(across - wobble) / w) ** 2, 0, 1) ** 1.2
        lift = (1 - t) ** 1.3 * np.clip(along / 9, 0, 1) * (along <= reach)
        bristles = (2 * grain(t.shape, 5, seed + 31 + j, 14) + grain(t.shape, 2.5, seed + 48 + j, 14)) / 3
        dry = np.clip((bristles - 0.3 * t) * 1.9 - 0.2, 0, 1)
        np.maximum(amount, rng.uniform(0.6, 0.85) * body * lift * dry * bite, out=amount)
    return amount, lamp


def flare(seed, rays=12):
    """
    The light looking at us: short strokes out from the glass all round it, over a little pastel rubbed about the
    lantern; none down into the tower, which stands in front of its own light.
    """
    r = 52
    y, x = np.indices((2 * r + 1, 2 * r + 1), dtype=np.float32)
    dx, dy = x - r, y - r
    bite = 0.65 + 0.35 * grain(dx.shape, 1.3, seed)
    rub = 0.34 * np.clip(1 - np.hypot(dx, dy * 1.25) / 40, 0, 1) ** 1.4 * (0.5 + 0.5 * grain(dx.shape, 3, seed + 2))
    amount = rub * bite * np.clip((16 - dy) / 8, 0, 1)
    rng = np.random.default_rng(seed)
    start = rng.uniform(0, tau)
    for j in range(rays):
        a = start + tau * j / rays + rng.uniform(-0.18, 0.18)
        if 0.95 < a % tau < 2.2:
            continue
        r0, reach = rng.uniform(17, 21), rng.uniform(11, 27)
        along = dx * cos(a) + dy * sin(a) - r0
        across = -dx * sin(a) + dy * cos(a)
        t = np.clip(along / reach, 0, 1)
        line = np.clip(1 - np.abs(across) / (1.35 * (1 - 0.6 * t) + 0.35), 0, 1)
        press = (1 - t) ** 1.1 * (along >= 0) * (along <= reach)
        np.maximum(amount, rng.uniform(0.7, 0.95) * line * press * bite, out=amount)
    return amount, (float(r), float(r))


def glass(seed):
    """The lantern's glass, lit: a dab of pastel in its panes, behind the ink of their bars."""
    height, width = 30, 44
    y, x = np.indices((height, width), dtype=np.float32)
    d = np.hypot((x - width / 2) / 15, (y - height / 2) / 9.5)
    return np.clip(1.25 - d, 0, 1) ** 0.9 * tooth((height, width), seed), (width / 2, height / 2 - 0.5)


def light():
    """The light's cels, each trimmed to its pigment, with where the lamp is in it (the film sets that on the lantern)."""
    def trimmed(amount, lamp):
        amount = np.rint(np.clip(amount, 0, 1) * 255) / 255
        ys, xs = np.nonzero(amount > 0)
        x0, y0, x1, y1 = xs.min(), ys.min(), xs.max() + 1, ys.max() + 1
        return {"ink": amount[y0:y1, x0:x1], "ax": round(float(lamp[0] - x0), 1), "ay": round(float(lamp[1] - y0), 1)}

    def turned(amount, lamp):
        # Inland the beam points the other way.
        return amount[:, ::-1], (amount.shape[1] - 1 - lamp[0], lamp[1])

    return {
        "sea": [trimmed(*beam(SEA_BEAM, 100 + i, 3.5)) for i in range(LIGHT_DRAWINGS)],
        "land": [trimmed(*turned(*beam(LAND_BEAM, 200 + i, 4.5))) for i in range(LIGHT_DRAWINGS)],
        "flare": [trimmed(*flare(500 + i)) for i in range(FLARE_DRAWINGS)],
        "glass": trimmed(*glass(7)),
    }


def cut():
    plate = np.asarray(Image.open(ART / "bitacora-costa.png").convert("RGBA"), dtype=np.float32) / 255
    assert plate.shape[:2] == (HEIGHT, WIDTH), "The registration points refer to the original ink plate."
    ink = ink_of(plate)
    y, x = np.indices(ink.shape, dtype=np.float32)

    labels = components(ink > 0.06)
    ids, areas = np.unique(labels[labels > 0], return_counts=True)
    land = int(ids[np.argmax(areas)])
    strokes, gull = [], None
    for label, area in zip(ids, areas):
        if label == land or area < 25:
            continue
        ys, xs = np.nonzero(labels == label)
        if ys.min() >= 225:
            strokes.append(int(label))
        elif 740 <= xs.min() and xs.max() <= 790 and 80 <= ys.min() and ys.max() <= 110:
            gull = int(label)
    assert len(strokes) == 7 and gull, f"Expected the seven strokes of the swell and the gull, found {len(strokes)}."

    kept = np.isin(labels, strokes + [land, gull])
    owner = grow(np.where(kept, labels, 0), ink)
    # Far strokes first: the film paints them in this order, the near water last.
    strokes.sort(key=lambda label: float(y[owner == label].mean()))

    # The grass leans from its roots: the blades above the rock's edge, feathered where they meet it.
    grass = ease((x - 890) / 12) * ease((190 - .12 * (x - 903) - y) / 12) * (owner == land)
    grass_ink = ink * grass
    moving = np.isin(owner, strokes + [gull])
    firm = np.where(moving, 0, ink) - grass_ink

    pieces = []
    for label in strokes:
        ys, xs = np.nonzero(owner == label)
        x0, y0, x1, y1 = xs.min(), ys.min(), xs.max() + 1, ys.max() + 1
        pieces.append({"x": int(x0), "y": int(y0), "ink": np.where(owner == label, ink, 0)[y0:y1, x0:x1]})

    tip = np.clip((188 - .1 * (x - 907) - y) / 38, 0, 1)
    leans = []
    for pose in range(GRASS_POSES):
        turn = tau * pose / GRASS_POSES
        # The longest blades lean farthest and a little later along the tuft; the roots stay where they are.
        u = x - tip ** 1.45 * 6.5 * (sin(turn) + 0.22 * tip * (np.sin(turn + (x - 914) / 30) - np.sin((x - 914) / 30)))
        v = y - tip * 1.1 * (1 - cos(turn)) / 2
        leans.append(warp(grass_ink, u, v))
    ys, xs = np.nonzero(np.maximum.reduce(leans) > 0.004)
    gx0, gy0, gx1, gy1 = xs.min(), ys.min(), xs.max() + 1, ys.max() + 1
    leans = [lean[gy0:gy1, gx0:gx1] for lean in leans]

    # A wingbeat: the tips fall fast and rise slowly. Pose 0 is the glide the bird rests in.
    lifts = (0.34, 0.78, 1.0, 0.62, -0.1, -0.72, -0.92, -0.38)
    wings = [gull_pose(lift, 40 + i) for i, lift in enumerate(lifts)]

    # One sheet: the strokes down the left, then the grass's leans and the gull's poses in two rows.
    pad = 2
    strokes_w = max(p["ink"].shape[1] for p in pieces)
    grass_w, grass_h = int(gx1 - gx0), int(gy1 - gy0)
    sheet_w = max(strokes_w, GRASS_POSES * (grass_w + pad), GULL_POSES * (GULL_BOX[0] + pad)) + pad
    cursor = pad
    for piece in pieces:
        piece["sx"], piece["sy"] = pad, cursor
        cursor += piece["ink"].shape[0] + pad
    grass_y = cursor
    gull_y = grass_y + grass_h + pad
    sheet = np.zeros((gull_y + GULL_BOX[1] + pad, sheet_w), np.float32)
    for piece in pieces:
        h, w = piece["ink"].shape
        sheet[piece["sy"]:piece["sy"] + h, piece["sx"]:piece["sx"] + w] = piece["ink"]
    for pose, lean in enumerate(leans):
        sx = pad + pose * (grass_w + pad)
        sheet[grass_y:grass_y + grass_h, sx:sx + grass_w] = lean
    for pose, wing in enumerate(wings):
        sx = pad + pose * (GULL_BOX[0] + pad)
        sheet[gull_y:gull_y + GULL_BOX[1], sx:sx + GULL_BOX[0]] = wing

    # Put back together at rest, the pieces are the plate (the gull aside: the film paints its own).
    whole = firm.copy()
    for piece in pieces:
        h, w = piece["ink"].shape
        whole[piece["y"]:piece["y"] + h, piece["x"]:piece["x"] + w] += piece["ink"]
    whole[gy0:gy1, gx0:gx1] += leans[0]
    away = ~((x >= 740) & (x <= 790) & (y >= 80) & (y <= 110))
    drift = float(np.abs(whole - ink)[away].max())
    assert drift < 0.012, f"The pieces at rest differ from the plate by {drift:.4f}."

    meta = {
        "strokes": [{"x": p["x"], "y": p["y"], "w": int(p["ink"].shape[1]), "h": int(p["ink"].shape[0]), "sx": p["sx"], "sy": p["sy"]} for p in pieces],
        "grass": {"x": int(gx0), "y": int(gy0), "w": grass_w, "h": grass_h, "sx": pad, "sy": int(grass_y), "step": grass_w + pad},
        "gull": {"w": GULL_BOX[0], "h": GULL_BOX[1], "sx": pad, "sy": int(gull_y), "step": GULL_BOX[0] + pad},
    }
    return firm, sheet, meta, drift


def light_sheet():
    """The light's own sheet: the beams out to sea down the left, then the ones inland, the flares and the glass in a row."""
    cels = light()
    pad = 2
    cursor = pad
    for cel in cels["sea"]:
        cel["sx"], cel["sy"] = pad, cursor
        cursor += cel["ink"].shape[0] + pad
    row = cels["land"] + cels["flare"] + [cels["glass"]]
    x = pad
    for cel in row:
        cel["sx"], cel["sy"] = x, cursor
        x += cel["ink"].shape[1] + pad
    width = max(max(cel["ink"].shape[1] for cel in cels["sea"]) + 2 * pad, x)
    sheet = np.zeros((cursor + max(cel["ink"].shape[0] for cel in row) + pad, width), np.float32)
    for cel in cels["sea"] + row:
        h, w = cel["ink"].shape
        sheet[cel["sy"]:cel["sy"] + h, cel["sx"]:cel["sx"] + w] = cel["ink"]

    def place(cel):
        h, w = cel["ink"].shape
        return {"sx": cel["sx"], "sy": cel["sy"], "w": w, "h": h, "ax": cel["ax"], "ay": cel["ay"]}

    meta = {kind: [place(cel) for cel in cels[kind]] for kind in ("sea", "land", "flare")}
    meta["glass"] = place(cels["glass"])
    return sheet, meta


def printed(amount):
    """Ink alone: black, as much of it as the plate holds."""
    alpha = np.uint8(np.rint(np.clip(amount, 0, 1) * 255))
    rgba = np.zeros(alpha.shape + (4,), np.uint8)
    rgba[:, :, 3] = alpha
    return Image.fromarray(rgba)


def finer(amount, seed):
    """
    The same ink drawn FINE times as large, for a sheet of a presentation that fills a screen: its edges crisper, and in
    what is neither paper nor full ink, the grain a pencil leaves on the paper's tooth at that size.
    """
    height, width = amount.shape
    plate = Image.fromarray(np.uint8(np.rint(np.clip(amount, 0, 1) * 255)))

    def soft(ink, radius):
        blurred = Image.fromarray(np.uint8(np.clip(ink, 0, 1) * 255)).filter(ImageFilter.GaussianBlur(radius))
        return np.asarray(blurred, dtype=np.float32) / 255

    large = np.asarray(plate.resize((width * FINE, height * FINE), Image.Resampling.BICUBIC), dtype=np.float32) / 255
    large = soft(large, 1.1)
    crisp = np.clip(large + 1.4 * (large - soft(large, 2.6)) + 0.5 * (large - soft(large, 6)), 0, 1)
    paper = 0.55 * grain(large.shape, 2.1, seed) + 0.3 * grain(large.shape, 3.7, seed + 1) + 0.15 * grain(large.shape, 7.5, seed + 2)
    level = np.empty(paper.size, np.float32)
    level[np.argsort(paper, axis=None)] = np.linspace(-0.5, 0.5, paper.size)
    ink = np.clip(crisp + 1.5 * level.reshape(paper.shape) * crisp * (1 - crisp), 0, 1)
    return ink * np.clip((large - 0.004) / 0.026, 0, 1)


def record(meta):
    def row(o):
        return "{ " + ", ".join(f"{k}: {v:g}" if isinstance(v, float) else f"{k}: {v}" for k, v in o.items()) + " }"

    light = meta["light"]

    lines = [
        "// Written by scripts/art/paint-coast.py from the Logbook's ink plate: where each piece of the film was painted",
        "// (x, y on the plate of 1000 x 334) and where it is on the sheet of pieces (sx, sy). Do not edit by hand.",
        "export const COAST_PLATE = {",
        f"  width: {WIDTH},",
        f"  height: {HEIGHT},",
        f"  lantern: [{LANTERN[0]}, {LANTERN[1]}],",
        f"  gullHome: [{GULL_HOME[0]}, {GULL_HOME[1]}],",
        "  // The swell, far strokes first.",
        "  strokes: [",
        *[f"    {row(s)}," for s in meta["strokes"]],
        "  ],",
        f"  // The grass's {GRASS_POSES} leans, side by side.",
        f"  grass: {{ {', '.join(f'{k}: {v}' for k, v in meta['grass'].items())}, poses: {GRASS_POSES} }},",
        f"  // The gull's {GULL_POSES} wing poses, side by side; pose 0 is its glide.",
        f"  gull: {{ {', '.join(f'{k}: {v}' for k, v in meta['gull'].items())}, poses: {GULL_POSES} }},",
        "  // The light, on its own sheet (costa-luz.webp), printed in the light's colour: the beam out to sea and the one",
        f"  // inland, each painted {LIGHT_DRAWINGS} times; the flare, {FLARE_DRAWINGS}; the lit glass. (ax, ay) is where the lamp is in each.",
        "  light: {",
        *[line for kind in ("sea", "land", "flare") for line in (f"    {kind}: [", *[f"      {row(c)}," for c in light[kind]], "    ],")],
        f"    glass: {row(light['glass'])},",
        "  },",
        "} as const",
        "",
    ]
    return "\n".join(lines)


if __name__ == "__main__":
    firm, sheet, meta, drift = cut()
    glow, meta["light"] = light_sheet()
    if "--check" in sys.argv:
        on_disk = (ART / "coast-plate.ts").read_text()
        assert on_disk == record(meta), "ui/src/art/coast-plate.ts is not what the plate gives: run paint-coast.py."
        print(f"The pieces at rest are the plate (largest difference {drift:.4f}).")
    else:
        printed(firm).save(ART / "costa-firme.webp", lossless=True, method=6)
        printed(sheet).save(ART / "costa-piezas.webp", lossless=True, method=6)
        printed(glow).save(ART / "costa-luz.webp", lossless=True, method=6)
        for name, ink in (("firme", firm), ("piezas", sheet)):
            printed(finer(ink, 7)).save(ART / f"costa-{name}-fina.webp", quality=1, alpha_quality=50, method=6)
        (ART / "coast-plate.ts").write_text(record(meta))
        print(f"firm {firm.shape[1]}x{firm.shape[0]}, pieces {sheet.shape[1]}x{sheet.shape[0]}, light {glow.shape[1]}x{glow.shape[0]}, drift {drift:.4f}")
