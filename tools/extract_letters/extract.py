"""Extract 3D LED coordinates and web models from the letter STL + PNG map assets.

For each ``Letter_<X>_*`` directory in the input folder this script:

1. Loads the full unsplit reference STL (``3_full_unsplit_reference_25mm``) and
   registers every split print part (``1_split_stls_*``) onto it by matching
   hole centres, checking that the parts rebuild the full silhouette. Joint
   collars, splints, brackets and test strips are ignored.
2. Method 1 (mesh cross-section): slices the base plate and keeps the closed
   interior loops whose equivalent diameter is 11-13 mm. These are the LED holes.
3. Method 2 (PNG map): finds the numbered LED circles in the right panel of
   ``*_map.png``, fits the pixel->mm transform against the Method 1 holes,
   checks the hole count, and follows the drawn wire from the green #1 circle
   to recover the physical wiring order.
4. Raycasts onto the base web next to each hole to get the LED's resting Z.
5. Writes ``<X>.glb``, a preview PNG, a debug overlay and ``letters-manifest.json``.

It fails loudly if any letter has no LEDs, a hole-count mismatch, an unbroken
wire path that cannot be traced, or hop lengths outside the README's range.
"""

from __future__ import annotations

import argparse
import glob
import json
import math
import os
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path

import cv2
import numpy as np
import trimesh
from pydantic import BaseModel, Field
from scipy.optimize import linear_sum_assignment
from scipy.spatial import cKDTree
from shapely import affinity
from shapely.geometry import Point, Polygon
from shapely.ops import unary_union

HOLE_DIAMETER_RANGE = (11.0, 13.0)
BASE_SLICE_Z = 0.9  # mm, inside the 1.80 mm base plate
REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_OUT = REPO_ROOT / "web" / "public" / "assets" / "letters"
DEFAULT_DEBUG = Path(__file__).resolve().parent / "debug_overlays"


# --------------------------------------------------------------------------- manifest schema


class Dimensions(BaseModel):
    width: float
    height: float
    depth: float


class BoundingBox(BaseModel):
    min: list[float] = Field(min_length=3, max_length=3)
    max: list[float] = Field(min_length=3, max_length=3)


class Led(BaseModel):
    localIndex: int
    position: list[float] = Field(min_length=3, max_length=3)
    normal: list[float] = Field(min_length=3, max_length=3)
    contourGroup: str


class LetterEntry(BaseModel):
    id: str
    label: str
    glbPath: str
    previewPngPath: str
    dimensionsMm: Dimensions
    boundingBox: BoundingBox
    holeDiameterMm: float
    defaultEntryIndex: int
    defaultWiringDirection: str
    leds: list[Led]


class Manifest(BaseModel):
    version: str = "1.0.0"
    units: str = "mm"
    letters: dict[str, LetterEntry]


# --------------------------------------------------------------------------- helpers


@dataclass
class LetterResult:
    letter: str
    parts_merged: int
    parts_iou: float
    png_iou: float
    led_count: int
    expected_count: int
    method: str
    fit_rms_mm: float
    hop_min: float
    hop_max: float
    readme_hops: tuple[float, float] | None
    confidence: float
    problems: list[str] = field(default_factory=list)


def base_section(mesh: trimesh.Trimesh, z: float = BASE_SLICE_Z) -> list[Polygon]:
    """Return the base-plate cross-section polygons (with holes) in the mesh's own XY frame."""
    section = mesh.section(plane_origin=[0, 0, z], plane_normal=[0, 0, 1])
    if section is None:
        return []
    planar, to_3d = section.to_2D(to_2D=np.eye(4))
    if not np.allclose(to_3d[:2, :2], np.eye(2)):
        raise RuntimeError("section frame is not the mesh XY frame")
    return list(planar.polygons_full)


def split_holes(polys: list[Polygon]) -> tuple[np.ndarray, list[Polygon], float]:
    """Split interior loops into LED holes (centres) and letter counters."""
    centres, counters, diams = [], [], []
    for poly in polys:
        for ring in poly.interiors:
            loop = Polygon(ring)
            d = 2 * math.sqrt(loop.area / math.pi)
            if HOLE_DIAMETER_RANGE[0] <= d <= HOLE_DIAMETER_RANGE[1]:
                c = loop.centroid
                centres.append((c.x, c.y))
                diams.append(d)
            elif d > HOLE_DIAMETER_RANGE[1]:
                counters.append(loop)
    mean_d = float(np.mean(diams)) if diams else 0.0
    return np.array(centres, dtype=float).reshape(-1, 2), counters, mean_d


def silhouette(polys: list[Polygon]) -> Polygon:
    return unary_union([Polygon(p.exterior.coords, [i.coords for i in p.interiors
                                                    if Polygon(i).area > math.pi * 7 ** 2])
                        for p in polys])


def register_part(part_polys: list[Polygon], part_holes: np.ndarray, full_holes: np.ndarray,
                  full_sil: Polygon) -> tuple[np.ndarray, int, float] | None:
    """Place a split part on the full letter: rotation (multiple of 90 deg) + translation.

    Candidates must land every part hole on a full-letter hole; ties (parts with only one or
    two holes) are broken by how much of the part's outline falls inside the full silhouette.
    """
    tree = cKDTree(full_holes)
    candidates = []
    for k in range(4):
        rot = np.array([[math.cos(k * math.pi / 2), -math.sin(k * math.pi / 2)],
                        [math.sin(k * math.pi / 2), math.cos(k * math.pi / 2)]]).round()
        rp = part_holes @ rot.T
        for b in full_holes:
            t = b - rp[0]
            d, _ = tree.query(rp + t)
            hits = int((d < 0.5).sum())
            if hits == len(part_holes):
                candidates.append((np.vstack([np.hstack([rot, t[:, None]]), [0, 0, 1]]), hits))
    best = None
    for T, hits in candidates:
        placed = unary_union([transform_polygon(p, T) for p in part_polys])
        inside = placed.intersection(full_sil).area / max(placed.area, 1e-9)
        if best is None or inside > best[2]:
            best = (T, hits, inside)
    return best


def transform_polygon(poly: Polygon, T: np.ndarray) -> Polygon:
    def tf(coords):
        arr = np.asarray(coords)[:, :2]
        return (np.column_stack([arr, np.ones(len(arr))]) @ T.T)[:, :2]
    return Polygon(tf(poly.exterior.coords), [tf(r.coords) for r in poly.interiors])


# --------------------------------------------------------------------------- PNG map analysis


@dataclass
class MapCircles:
    centres: np.ndarray  # (n, 2) pixel coords
    radius: float
    kinds: list[str]  # "start" | "end" | "corner" | "pixel"
    panel: tuple[int, int, int, int]  # x0, y0, x1, y1


def find_map_circles(img: np.ndarray) -> MapCircles:
    h, w, _ = img.shape
    # The wiring panel is the dark rectangle on the right.
    dark = cv2.inRange(img, (18, 12, 8), (28, 22, 18))  # BGR around (13,17,23) RGB
    dark[:, : w // 2] = 0
    ys, xs = np.nonzero(dark)
    x0, x1, y0, y1 = xs.min(), xs.max(), ys.min(), ys.max()

    hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
    sat = cv2.inRange(hsv, (0, 150, 150), (180, 255, 255))
    panel_mask = np.zeros_like(sat)
    panel_mask[y0:y1, x0:x1] = 255
    sat &= panel_mask
    # Fill the white digits inside each marker, then drop thin lines and dashes.
    sat = cv2.morphologyEx(sat, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7)))
    filled = sat.copy()
    contours, _ = cv2.findContours(sat, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    cv2.drawContours(filled, contours, -1, 255, cv2.FILLED)
    opened = cv2.morphologyEx(filled, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (13, 13)))

    n, labels, stats, cents = cv2.connectedComponentsWithStats(opened)
    blobs = []
    for i in range(1, n):
        area = stats[i, cv2.CC_STAT_AREA]
        bw, bh = stats[i, cv2.CC_STAT_WIDTH], stats[i, cv2.CC_STAT_HEIGHT]
        if area < 150 or not (0.75 < bw / bh < 1.33):
            continue
        fill = area / (bw * bh)
        if fill < 0.6:
            continue
        blobs.append((i, area, cents[i]))
    if not blobs:
        raise RuntimeError("no LED markers found in map PNG")
    med = np.median([b[1] for b in blobs])
    blobs = [b for b in blobs if 0.6 * med < b[1] < 1.6 * med]
    radius = math.sqrt(med / math.pi)

    centres, kinds = [], []
    for i, _area, c in blobs:
        ring = (labels == i) & (cv2.inRange(hsv, (0, 150, 150), (180, 255, 255)) > 0)
        hues = hsv[..., 0][ring]
        hue = float(np.median(hues))
        if 45 <= hue <= 85:
            kind = "start"
        elif 95 <= hue <= 130:
            kind = "end"
        elif 12 <= hue <= 35:
            kind = "corner"
        else:
            kind = "pixel"
        centres.append(c)
        kinds.append(kind)
    return MapCircles(np.array(centres), radius, kinds, (x0, y0, x1, y1))


def fit_png_to_mm(px: np.ndarray, holes: np.ndarray) -> tuple[np.ndarray, np.ndarray, float]:
    """Fit x = a*u + b, y = c*v + d (c < 0: image Y is down). Returns params, px->hole idx, rms."""
    a = np.ptp(holes[:, 0]) / np.ptp(px[:, 0])
    c = -np.ptp(holes[:, 1]) / np.ptp(px[:, 1])
    b = holes[:, 0].min() - a * px[:, 0].min()
    d = holes[:, 1].max() - c * px[:, 1].min()
    params = np.array([a, b, c, d])
    for _ in range(5):
        mm = np.column_stack([params[0] * px[:, 0] + params[1], params[2] * px[:, 1] + params[3]])
        cost = np.linalg.norm(mm[:, None, :] - holes[None, :, :], axis=2)
        rows, cols = linear_sum_assignment(cost)
        A = np.column_stack([px[rows, 0], np.ones(len(rows))])
        params[0:2] = np.linalg.lstsq(A, holes[cols, 0], rcond=None)[0]
        A = np.column_stack([px[rows, 1], np.ones(len(rows))])
        params[2:4] = np.linalg.lstsq(A, holes[cols, 1], rcond=None)[0]
    mm = np.column_stack([params[0] * px[:, 0] + params[1], params[2] * px[:, 1] + params[3]])
    cost = np.linalg.norm(mm[:, None, :] - holes[None, :, :], axis=2)
    rows, cols = linear_sum_assignment(cost)
    match = np.full(len(px), -1)
    match[rows] = cols
    rms = float(np.sqrt(np.mean(cost[rows, cols] ** 2)))
    return params, match, rms


def wire_mask(img: np.ndarray) -> np.ndarray:
    hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
    blue = cv2.inRange(hsv, (88, 50, 120), (110, 200, 255))  # light-blue wire
    green = cv2.inRange(hsv, (45, 60, 120), (85, 220, 255))  # inner-loop wire (Q)
    yellow = cv2.inRange(hsv, (18, 120, 150), (35, 255, 255))  # dashed inline hops
    return cv2.dilate(blue | green | yellow, np.ones((3, 3), np.uint8))


def trace_wire_order(img: np.ndarray, mc: MapCircles) -> tuple[list[int], int]:
    """Follow the drawn wire; returns (marker indices in wiring order, links joined by fallback).

    Links whose wire is clearly visible are taken greedily, best first. Links hidden under
    marker halos or the legend are then filled by joining the nearest fragment ends.
    """
    mask = wire_mask(img)
    pts = mc.centres
    n = len(pts)
    # Tier 1 skips the marker halos entirely; tier 2 looks closer for very short hops.
    tiers = [(mc.radius + 3, 3), (mc.radius + 1, 2)]
    scores: list[tuple[int, float, int, int]] = []
    blocked = np.zeros((n, n), bool)
    for i in range(n):
        for j in range(i + 1, n):
            p, q = pts[i], pts[j]
            seg = q - p
            length = float(np.linalg.norm(seg))
            # Reject a segment that passes through another marker (collinear neighbours).
            t = np.clip(((pts - p) @ seg) / (length ** 2), 0, 1)
            dist = np.linalg.norm(pts - (p + t[:, None] * seg), axis=1)
            dist[[i, j]] = np.inf
            if (dist < mc.radius * 0.9).any():
                blocked[i, j] = blocked[j, i] = True
                continue
            samples = p + np.linspace(0, 1, max(int(length), 2))[:, None] * seg
            nearest = np.linalg.norm(samples[:, None, :] - pts[None, :, :], axis=2).min(axis=1)
            for tier, (excl, min_samples) in enumerate(tiers):
                sub = samples[nearest > excl]
                if len(sub) < min_samples:
                    continue
                u = sub[:, 0].round().astype(int)
                v = sub[:, 1].round().astype(int)
                frac = float((mask[v, u] > 0).mean())
                if frac > 0.3:
                    scores.append((tier, -frac, i, j))
                    break
    scores.sort()

    ends = [k for k, kind in enumerate(mc.kinds) if kind == "end"]
    starts = [k for k, kind in enumerate(mc.kinds) if kind == "start"]
    fixed_ends = set(ends) | (set(starts) if len(starts) == 1 else set())
    parent = list(range(n))

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    deg = [0] * n
    adj: list[list[int]] = [[] for _ in range(n)]
    edges = 0

    def can_link(i: int, j: int) -> bool:
        lim_i = 1 if i in fixed_ends else 2
        lim_j = 1 if j in fixed_ends else 2
        return deg[i] < lim_i and deg[j] < lim_j and find(i) != find(j) and not blocked[i, j]

    def link(i: int, j: int) -> None:
        nonlocal edges
        parent[find(i)] = find(j)
        deg[i] += 1
        deg[j] += 1
        adj[i].append(j)
        adj[j].append(i)
        edges += 1

    for _tier, _frac, i, j in scores:
        if edges == n - 1:
            break
        if can_link(i, j):
            link(i, j)
    fallback = 0
    while edges < n - 1:
        cands = [(float(np.linalg.norm(pts[i] - pts[j])), i, j)
                 for i in range(n) for j in range(i + 1, n) if can_link(i, j)]
        if not cands:
            raise RuntimeError(f"wire trace incomplete: {edges} of {n - 1} links found")
        _, i, j = min(cands)
        link(i, j)
        fallback += 1

    if len(ends) != 1:
        raise RuntimeError(f"expected one blue end marker, found {len(ends)}")
    path_ends = [k for k in range(n) if deg[k] == 1]
    start = [k for k in path_ends if k != ends[0]]
    if ends[0] not in path_ends or len(start) != 1:
        raise RuntimeError("end marker is not at an end of the traced wire")
    order, prev, cur = [start[0]], -1, start[0]
    while len(order) < n:
        nxt = [k for k in adj[cur] if k != prev][0]
        prev, cur = cur, nxt
        order.append(cur)
    return order, fallback


def png_letter_mask(img: np.ndarray, mc: MapCircles) -> np.ndarray:
    x0, y0, x1, y1 = mc.panel
    panel = img[y0:y1, x0:x1]
    hsv = cv2.cvtColor(panel, cv2.COLOR_BGR2HSV)
    letter = cv2.inRange(hsv, (0, 0, 70), (180, 60, 230))  # grey letter body + rims
    letter |= cv2.inRange(hsv, (0, 100, 100), (180, 255, 255))  # markers drawn on it
    letter = cv2.morphologyEx(letter, cv2.MORPH_CLOSE, np.ones((9, 9), np.uint8))
    # Fill each outline so filled and outline-only map styles compare alike.
    contours, _ = cv2.findContours(letter, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    big = [c for c in contours if cv2.contourArea(c) > 0.02 * letter.size]
    letter = np.zeros_like(letter)
    cv2.drawContours(letter, big, -1, 255, cv2.FILLED)
    full = np.zeros(img.shape[:2], np.uint8)
    full[y0:y1, x0:x1] = letter
    return full


def outline_iou_on_png(sil: Polygon, params: np.ndarray, mask: np.ndarray) -> float:
    a, b, c, d = params
    h, w = mask.shape
    raster = np.zeros((h, w), np.uint8)

    def to_px(coords):
        arr = np.asarray(coords)
        return np.column_stack([(arr[:, 0] - b) / a, (arr[:, 1] - d) / c]).round().astype(np.int32)

    geoms = getattr(sil, "geoms", [sil])
    for g in geoms:
        cv2.fillPoly(raster, [to_px(g.exterior.coords)], 255)
    xs, ys = np.nonzero(raster.T)
    roi = (slice(ys.min() - 5, ys.max() + 5), slice(xs.min() - 5, xs.max() + 5))
    r, m = raster[roi] > 0, mask[roi] > 0
    return float((r & m).sum() / max((r | m).sum(), 1))


# --------------------------------------------------------------------------- per letter


def readme_info(letter_dir: str) -> tuple[int | None, tuple[float, float] | None]:
    path = os.path.join(letter_dir, "README.txt")
    if not os.path.exists(path):
        return None, None
    text = open(path, encoding="utf-8", errors="replace").read()
    m = re.search(r"hop stays between ([\d.]+) mm and ([\d.]+) mm", text)
    hops = (float(m.group(1)), float(m.group(2))) if m else None
    return None, hops


def wiring_direction(points: np.ndarray) -> str:
    x, y = points[:, 0], points[:, 1]
    signed = 0.5 * np.sum(x * np.roll(y, -1) - np.roll(x, -1) * y)
    return "CCW" if signed > 0 else "CW"


def render_overlay(sil: Polygon, leds: np.ndarray, groups: list[str], title: str,
                   map_crop: np.ndarray | None, scale: float = 1.6) -> np.ndarray:
    """Draw the extracted numbered path over the mesh silhouette, beside the source map."""
    minx, miny, maxx, maxy = sil.bounds
    pad = 30
    W = int((maxx - minx) * scale) + 2 * pad
    H = int((maxy - miny) * scale) + 2 * pad + 40
    canvas = np.full((H, W, 3), 24, np.uint8)

    def px(x, y):
        return int((x - minx) * scale + pad), int(H - pad - (y - miny) * scale)

    for g in getattr(sil, "geoms", [sil]):
        cv2.fillPoly(canvas, [np.array([px(*p) for p in g.exterior.coords], np.int32)], (120, 120, 120))
        for ring in g.interiors:
            cv2.fillPoly(canvas, [np.array([px(*p) for p in ring.coords], np.int32)], (24, 24, 24))
    for k in range(len(leds) - 1):
        cv2.line(canvas, px(*leds[k]), px(*leds[k + 1]), (230, 200, 90), 2, cv2.LINE_AA)
    for k, (x, y) in enumerate(leds):
        color = (60, 200, 60) if k == 0 else (240, 140, 40) if k == len(leds) - 1 else \
            (60, 60, 230) if groups[k] == "outer" else (200, 60, 200)
        cv2.circle(canvas, px(x, y), 11, color, -1, cv2.LINE_AA)
        label = str(k)
        (tw, th), _ = cv2.getTextSize(label, cv2.FONT_HERSHEY_SIMPLEX, 0.38, 1)
        cx, cy = px(x, y)
        cv2.putText(canvas, label, (cx - tw // 2, cy + th // 2), cv2.FONT_HERSHEY_SIMPLEX, 0.38,
                    (255, 255, 255), 1, cv2.LINE_AA)
    cv2.putText(canvas, title, (10, 24), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (255, 255, 255), 1, cv2.LINE_AA)
    cv2.putText(canvas, "localIndex 0..N-1 (source map # = index + 1). red=outer magenta=inner",
                (10, H - 10), cv2.FONT_HERSHEY_SIMPLEX, 0.42, (200, 200, 200), 1, cv2.LINE_AA)
    if map_crop is not None:
        r = canvas.shape[0] / map_crop.shape[0]
        crop = cv2.resize(map_crop, (int(map_crop.shape[1] * r), canvas.shape[0]))
        canvas = np.hstack([canvas, crop])
    return canvas


def render_preview(sil: Polygon, leds: np.ndarray, size: int = 256) -> np.ndarray:
    minx, miny, maxx, maxy = sil.bounds
    scale = (size - 16) / max(maxx - minx, maxy - miny)
    ox = (size - (maxx - minx) * scale) / 2
    oy = (size - (maxy - miny) * scale) / 2
    img = np.zeros((size, size, 4), np.uint8)

    def px(x, y):
        return int(ox + (x - minx) * scale), int(size - oy - (y - miny) * scale)

    for g in getattr(sil, "geoms", [sil]):
        cv2.fillPoly(img, [np.array([px(*p) for p in g.exterior.coords], np.int32)], (70, 64, 60, 255))
        for ring in g.interiors:
            cv2.fillPoly(img, [np.array([px(*p) for p in ring.coords], np.int32)], (0, 0, 0, 0))
    for x, y in leds:
        cv2.circle(img, px(x, y), max(2, int(6 * scale)), (80, 200, 255, 255), -1, cv2.LINE_AA)
    return img


def process_letter(letter_dir: str, out_dir: Path, debug_dir: Path) -> tuple[LetterEntry, LetterResult]:
    name = os.path.basename(letter_dir)
    m = re.match(r"Letter_([A-Z])_.*?_(\d+)LED", name)
    if not m:
        raise RuntimeError(f"unexpected folder name {name}")
    letter, expected = m.group(1), int(m.group(2))
    problems: list[str] = []

    full_path = glob.glob(os.path.join(letter_dir, "3_full_unsplit_reference*", "*.stl"))
    if len(full_path) != 1:
        raise RuntimeError(f"{letter}: expected one full reference STL, found {full_path}")
    mesh = trimesh.load(full_path[0], process=True)
    mesh.merge_vertices()
    polys = base_section(mesh)
    holes, counters, hole_d = split_holes(polys)
    sil = silhouette(polys)

    # Register split print parts onto the full reference (collars/brackets are skipped).
    part_files = sorted(glob.glob(os.path.join(letter_dir, "1_split_stls*", "*.stl")))
    part_sils, part_hole_total = [], 0
    for pf in part_files:
        pm = trimesh.load(pf, process=True)
        pp = base_section(pm)
        ph, _, _ = split_holes(pp)
        part_hole_total += len(ph)
        if len(ph) == 0:
            problems.append(f"part {os.path.basename(pf)} has no holes")
            continue
        reg = register_part(pp, ph, holes, sil)
        if reg is None:
            problems.append(f"part {os.path.basename(pf)} could not be placed on the full letter")
            continue
        for p in pp:
            # Outer outline only (its holes are LED holes); buffer closes 0.2 mm dovetail gaps.
            part_sils.append(Polygon(transform_polygon(p, reg[0]).exterior.coords).buffer(0.6))
    parts_iou = 0.0
    if part_sils:
        merged = unary_union(part_sils)
        parts_iou = sil.intersection(merged).area / sil.union(merged).area
    notes: list[str] = []
    if part_hole_total != len(holes):
        notes.append(f"split parts hold {part_hole_total} of {len(holes)} holes")

    # Method 2: PNG map markers, transform fit, and wiring order.
    map_png = glob.glob(os.path.join(letter_dir, "*_map.png"))
    if len(map_png) != 1:
        raise RuntimeError(f"{letter}: expected one *_map.png, found {map_png}")
    img = cv2.imread(map_png[0])
    mc = find_map_circles(img)
    if len(holes) == 0:
        raise RuntimeError(f"{letter}: 0 LED holes found in STL")
    params, match, rms = fit_png_to_mm(mc.centres, holes)
    if (match < 0).any():
        raise RuntimeError(f"{letter}: PNG shows {len(mc.centres)} LEDs, STL has {len(holes)} holes")
    hidden = sorted(set(range(len(holes))) - set(match.tolist()))
    if hidden:
        # STL holes whose marker is covered (e.g. by the legend): add them at their projected spot.
        if len(hidden) > 3:
            raise RuntimeError(f"{letter}: {len(hidden)} STL holes have no PNG marker")
        a, b, c, d = params
        extra = np.array([[(holes[h, 0] - b) / a, (holes[h, 1] - d) / c] for h in hidden])
        mc = MapCircles(np.vstack([mc.centres, extra]), mc.radius, mc.kinds + ["pixel"] * len(hidden), mc.panel)
        match = np.concatenate([match, hidden])
        problems_note = f"{len(hidden)} marker(s) hidden in PNG, placed from STL"
    else:
        problems_note = ""
    order_px, fallback_links = trace_wire_order(img, mc)
    ordered = holes[match[order_px]]
    png_iou = outline_iou_on_png(sil, params, png_letter_mask(img, mc))

    # Centre on XY bbox; Z already has the rear face at 0 and the front lip at +Z.
    bmin, bmax = mesh.bounds
    centre = np.array([(bmin[0] + bmax[0]) / 2, (bmin[1] + bmax[1]) / 2, bmin[2]])
    mesh.apply_translation(-centre)
    ordered_c = ordered - centre[:2]
    sil_centered = affinity.translate(sil, -centre[0], -centre[1])
    counters_c = [affinity.translate(c, -centre[0], -centre[1]) for c in counters]

    # Raycast onto the base web just beside each hole for the LED's resting Z.
    origins = np.column_stack([ordered_c[:, 0] + hole_d / 2 + 2.5, ordered_c[:, 1],
                               np.full(len(ordered_c), bmax[2] - bmin[2] + 10)])
    dirs = np.tile([0.0, 0.0, -1.0], (len(origins), 1))
    locs, ray_idx, _ = mesh.ray.intersects_location(origins, dirs, multiple_hits=False)
    z = np.full(len(origins), np.nan)
    z[ray_idx] = locs[:, 2]
    if np.isnan(z).any():
        problems.append(f"{int(np.isnan(z).sum())} raycasts missed the base web")
        z = np.where(np.isnan(z), np.nanmedian(z), z)

    groups = []
    for x, y in ordered_c:
        p = Point(x, y)
        d_outer = min(g.exterior.distance(p) for g in getattr(sil_centered, "geoms", [sil_centered]))
        d_inner = min((c.exterior.distance(p) for c in counters_c), default=np.inf)
        groups.append("inner" if d_inner < d_outer else "outer")

    hops = np.linalg.norm(np.diff(ordered_c, axis=0), axis=1)
    _, readme_hops = readme_info(letter_dir)
    if readme_hops and (abs(hops.min() - readme_hops[0]) > 1.5 or abs(hops.max() - readme_hops[1]) > 1.5):
        problems.append(f"hop range {hops.min():.1f}-{hops.max():.1f} mm != README "
                        f"{readme_hops[0]}-{readme_hops[1]} mm")
    if len(holes) != expected:
        problems.append(f"folder says {expected} LEDs, found {len(holes)}")
    if parts_iou < 0.95:
        problems.append(f"split parts IoU {parts_iou:.3f} < 0.95")
    if png_iou < 0.9:
        problems.append(f"PNG silhouette IoU {png_iou:.3f} < 0.90")
    if rms > 2.0:
        problems.append(f"PNG->STL fit RMS {rms:.2f} mm")

    outer_pts = ordered_c[[g == "outer" for g in groups]]
    direction = wiring_direction(outer_pts if len(outer_pts) >= 3 else ordered_c)

    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "previews").mkdir(exist_ok=True)
    debug_dir.mkdir(parents=True, exist_ok=True)
    mesh.visual = trimesh.visual.ColorVisuals(mesh, face_colors=[40, 40, 44, 255])
    mesh.export(out_dir / f"{letter}.glb")
    cv2.imwrite(str(out_dir / "previews" / f"{letter}.png"), render_preview(sil_centered, ordered_c))
    x0, y0, x1, y1 = mc.panel
    overlay = render_overlay(sil_centered, ordered_c, groups,
                             f"{letter}: {len(ordered_c)} LEDs, {direction}, hops {hops.min():.1f}-{hops.max():.1f} mm",
                             img[y0:y1, x0:x1])
    cv2.imwrite(str(debug_dir / f"{letter}_verified.png"), overlay)

    dims = mesh.extents
    entry = LetterEntry(
        id=letter,
        label=f"Letter {letter}",
        glbPath=f"assets/letters/{letter}.glb",
        previewPngPath=f"assets/letters/previews/{letter}.png",
        dimensionsMm=Dimensions(width=round(dims[0], 2), height=round(dims[1], 2), depth=round(dims[2], 2)),
        boundingBox=BoundingBox(min=[round(v, 2) for v in mesh.bounds[0]],
                                max=[round(v, 2) for v in mesh.bounds[1]]),
        holeDiameterMm=round(hole_d, 2),
        defaultEntryIndex=0,
        defaultWiringDirection=direction,
        leds=[Led(localIndex=k, position=[round(float(x), 2), round(float(y), 2), round(float(zz), 2)],
                  normal=[0.0, 0.0, 1.0], contourGroup=g)
              for k, ((x, y), zz, g) in enumerate(zip(ordered_c, z, groups))],
    )
    confidence = 1.0 - 0.25 * len(problems) - min(rms / 4, 0.25) - 0.02 * fallback_links
    method = "stl-section+png-wire"
    if fallback_links:
        method += f" ({fallback_links} link(s) by nearest-end join)"
    if problems_note:
        method += f" ({problems_note})"
    for note in notes:
        method += f" ({note})"
    result = LetterResult(letter, len(part_files), parts_iou, png_iou, len(holes), expected,
                          method, rms, float(hops.min()), float(hops.max()),
                          readme_hops, max(confidence, 0.0), problems)
    return entry, result


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("input", help="folder holding the Letter_<X>_* directories")
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT)
    ap.add_argument("--debug", type=Path, default=DEFAULT_DEBUG)
    ap.add_argument("--only", help="comma-separated letters to process")
    args = ap.parse_args()

    dirs = sorted(glob.glob(os.path.join(args.input, "Letter_*")))
    if args.only:
        want = set(args.only.upper().split(","))
        dirs = [d for d in dirs if os.path.basename(d).split("_")[1] in want]
    if not dirs:
        print(f"no Letter_* folders in {args.input}", file=sys.stderr)
        return 2

    entries: dict[str, LetterEntry] = {}
    results: list[LetterResult] = []
    failed: list[str] = []
    for d in dirs:
        try:
            entry, res = process_letter(d, args.out, args.debug)
            entries[entry.id] = entry
            results.append(res)
        except Exception as exc:  # report every letter before failing
            failed.append(f"{os.path.basename(d)}: {exc}")

    header = f"{'letter':6} {'parts':>5} {'partIoU':>7} {'pngIoU':>6} {'leds':>4} {'exp':>4} " \
             f"{'fitRMS':>6} {'hops mm':>12} {'README':>12} {'conf':>5}  method / problems"
    print(header)
    print("-" * len(header))
    for r in results:
        rh = f"{r.readme_hops[0]:.1f}-{r.readme_hops[1]:.1f}" if r.readme_hops else "-"
        print(f"{r.letter:6} {r.parts_merged:5d} {r.parts_iou:7.3f} {r.png_iou:6.3f} {r.led_count:4d} "
              f"{r.expected_count:4d} {r.fit_rms_mm:6.2f} {r.hop_min:5.1f}-{r.hop_max:<6.1f} {rh:>12} "
              f"{r.confidence:5.2f}  {r.method}" + ("".join(f"\n{'':8}! {p}" for p in r.problems)))
    for f in failed:
        print(f"FAILED {f}")

    if args.only:
        manifest_path = args.out / "letters-manifest.json"
        if manifest_path.exists():
            existing = Manifest.model_validate_json(manifest_path.read_text())
            existing.letters.update(entries)
            entries = existing.letters
    manifest = Manifest(letters=dict(sorted(entries.items())))
    args.out.mkdir(parents=True, exist_ok=True)
    (args.out / "letters-manifest.json").write_text(json.dumps(manifest.model_dump(), indent=1) + "\n")
    total = sum(len(e.leds) for e in entries.values())
    print(f"\nwrote {len(entries)} letters / {total} LEDs to {args.out / 'letters-manifest.json'}")
    bad = failed or [r for r in results if r.problems]
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
