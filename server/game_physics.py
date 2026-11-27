"""Stateless 3D city-block stacking physics, deterministic PRNG, and replay verifier.

This module is the authoritative server-side counterpart to ``web/js/physics.js``
and ``web/js/prng.js``. Every parameter is loaded from ``shared/constants.json``
so client simulation and edge replay verification stay bit-identical.
"""

from __future__ import annotations

import datetime as _dt
import hashlib
import json
import math
from pathlib import Path
from typing import Any

CONSTANTS_PATH = Path(__file__).resolve().parent.parent / "shared" / "constants.json"

with CONSTANTS_PATH.open("r", encoding="utf-8") as _fh:
    CONSTANTS: dict[str, Any] = json.load(_fh)

INITIAL_SIZE: float = float(CONSTANTS["INITIAL_SIZE"])
FLOOR_HEIGHT: float = float(CONSTANTS["FLOOR_HEIGHT"])
MIN_FOOTPRINT: float = float(CONSTANTS["MIN_FOOTPRINT"])
PERFECT_EPSILON: float = float(CONSTANTS["PERFECT_EPSILON"])
COMBO_EXPAND_THRESHOLD: int = int(CONSTANTS["COMBO_EXPAND_THRESHOLD"])
COMBO_EXPAND_AMOUNT: float = float(CONSTANTS["COMBO_EXPAND_AMOUNT"])
BASE_SLIDE_SPEED: float = float(CONSTANTS["BASE_SLIDE_SPEED"])
SPEED_PER_FLOOR: float = float(CONSTANTS["SPEED_PER_FLOOR"])
MAX_SLIDE_SPEED: float = float(CONSTANTS["MAX_SLIDE_SPEED"])
SLIDE_BOUND: float = float(CONSTANTS["SLIDE_BOUND"])
GRAVITY: float = float(CONSTANTS["GRAVITY"])
DEBRIS_RESTITUTION: float = float(CONSTANTS["DEBRIS_RESTITUTION"])
FIXED_DT: float = float(CONSTANTS["FIXED_DT"])
NUDGE_DISTANCE: float = float(CONSTANTS["NUDGE_DISTANCE"])
NUDGE_MAX_CHARGES: int = int(CONSTANTS["NUDGE_MAX_CHARGES"])
WIND_START_FLOOR: int = int(CONSTANTS["WIND_START_FLOOR"])
MAX_WIND_BIAS: float = float(CONSTANTS["MAX_WIND_BIAS"])
CITY_BLOCK_TOWERS: list[int] = [int(x) for x in CONSTANTS["CITY_BLOCK_TOWERS"]]
PASTELS: list[str] = list(CONSTANTS["THEME"]["pastels"])

VALID_MODES = ("skyscraper", "city_block", "daily")

_DISTRICT_ADJECTIVES = (
    "Alabaster",
    "Breeze",
    "Celadon",
    "Dusk",
    "Eaves",
    "Frost",
    "Gable",
    "Harbor",
    "Ivory",
    "Jasmine",
    "Kestrel",
    "Linen",
    "Meadow",
    "Nectar",
    "Opal",
    "Porcelain",
)
_DISTRICT_NOUNS = (
    "Arcade",
    "Boulevard",
    "Commons",
    "Courtyard",
    "Esplanade",
    "Gardens",
    "Heights",
    "Pavilion",
    "Promenade",
    "Quarter",
    "Terrace",
    "Ward",
)


def _imul32(a: int, b: int) -> int:
    """Emulate JavaScript ``Math.imul`` with 32-bit signed/unsigned wrap."""
    return ((a & 0xFFFFFFFF) * (b & 0xFFFFFFFF)) & 0xFFFFFFFF


def mulberry32(seed: int):
    """Return a deterministic 32-bit PRNG callable yielding floats in [0, 1).

    Matches ``web/js/prng.js`` bit-for-bit across Python and JavaScript.
    """
    state = [seed & 0xFFFFFFFF]

    def _next() -> float:
        state[0] = (state[0] + 0x6D2B79F5) & 0xFFFFFFFF
        t = state[0]
        t = _imul32(t ^ (t >> 15), t | 1)
        t = (t ^ ((t + _imul32(t ^ (t >> 7), t | 61)) & 0xFFFFFFFF)) & 0xFFFFFFFF
        return ((t ^ (t >> 14)) & 0xFFFFFFFF) / 4294967296.0

    return _next


def _floor_rng(seed: int, floor_index: int, tower_index: int = 0):
    """Derive a per-floor deterministic RNG without coupling floor order."""
    mixed = (
        (seed & 0xFFFFFFFF)
        ^ _imul32(floor_index + 1, 0x9E3779B1)
        ^ _imul32(tower_index + 1, 0x85EBCA6B)
    ) & 0xFFFFFFFF
    return mulberry32(mixed)


def get_floor_spec(
    floor_index: int,
    seed: int,
    mode: str = "skyscraper",
    tower_index: int = 0,
) -> dict[str, Any]:
    """Compute deterministic architectural and kinematic parameters for a floor."""
    if floor_index < 1:
        raise ValueError("floor_index must be >= 1")
    if mode not in VALID_MODES:
        raise ValueError(f"Unsupported mode: {mode}")

    rng = _floor_rng(seed, floor_index, tower_index)
    r_type = rng()
    r_wind = rng()
    r_color = rng()

    axis = "x" if (floor_index % 2 == 1) else "z"
    base_speed = min(MAX_SLIDE_SPEED, BASE_SLIDE_SPEED + floor_index * SPEED_PER_FLOOR)

    if floor_index % 5 == 0:
        block_type = "terrace"
        speed_mult = 1.0
    elif floor_index >= 4 and r_type < 0.16:
        block_type = "cantilever"
        speed_mult = 1.04
    elif floor_index >= 3 and r_type < 0.34:
        block_type = "atrium"
        speed_mult = 1.12
    else:
        block_type = "standard"
        speed_mult = 1.0

    wind_bias = 0.0
    if floor_index >= WIND_START_FLOOR:
        altitude_factor = min(1.0, (floor_index - WIND_START_FLOOR + 1) / 14.0)
        signed = (r_wind * 2.0) - 1.0
        wind_bias = max(-MAX_WIND_BIAS, min(MAX_WIND_BIAS, signed * MAX_WIND_BIAS * altitude_factor))

    color_index = (floor_index + tower_index * 2 + int(r_color * 2.0)) % len(PASTELS)
    color = PASTELS[color_index]

    return {
        "floor_index": floor_index,
        "tower_index": tower_index,
        "axis": axis,
        "base_speed": round(base_speed * speed_mult, 6),
        "wind_bias": round(wind_bias, 6),
        "block_type": block_type,
        "color": color,
        "start_sign": 1 if (floor_index % 4 in (1, 2)) else -1,
    }


def make_foundation_slab(tower_index: int = 0) -> dict[str, Any]:
    """Create the grounded plinth/foundation slab at floor 0."""
    return {
        "x": 0.0,
        "z": 0.0,
        "y": 0.0,
        "w": INITIAL_SIZE,
        "d": INITIAL_SIZE,
        "h": FLOOR_HEIGHT,
        "floor_index": 0,
        "tower_index": tower_index,
        "block_type": "foundation",
        "color": "#DCE0E6",
    }


def evaluate_drop(
    prev_slab: dict[str, Any],
    moving_slab: dict[str, Any],
    floor_spec: dict[str, Any],
    combo: int,
) -> dict[str, Any]:
    """Evaluate a 3D AABB slab drop onto ``prev_slab`` with exact volume conservation.

    Returns ``outcome`` in ``{"perfect", "cantilever_held", "sliced", "missed"}``,
    updated ``combo``, ``points``, ``expanded``, ``placed_slab``, and ``cut_debris``.
    """
    axis = floor_spec["axis"]
    block_type = floor_spec["block_type"]

    if axis == "x":
        curr_center = float(moving_slab["x"])
        prev_center = float(prev_slab["x"])
        curr_size = float(moving_slab["w"])
        prev_size = float(prev_slab["w"])
    else:
        curr_center = float(moving_slab["z"])
        prev_center = float(prev_slab["z"])
        curr_size = float(moving_slab["d"])
        prev_size = float(prev_slab["d"])

    curr_min = curr_center - curr_size / 2.0
    curr_max = curr_center + curr_size / 2.0
    prev_min = prev_center - prev_size / 2.0
    prev_max = prev_center + prev_size / 2.0

    delta = curr_center - prev_center
    overlap_min = max(curr_min, prev_min)
    overlap_max = min(curr_max, prev_max)
    overlap_size = overlap_max - overlap_min

    y_pos = float(prev_slab["y"]) + float(prev_slab["h"])
    base_h = float(moving_slab.get("h", FLOOR_HEIGHT))
    color = moving_slab.get("color", floor_spec.get("color", PASTELS[0]))
    floor_index = int(floor_spec["floor_index"])

    score_mult = 2 if block_type == "atrium" else 1
    base_points = 150 if block_type == "terrace" else 100

    # 1. Perfect Alignment Snap (+ combo growth / cantilever expansion)
    if abs(delta) <= PERFECT_EPSILON:
        new_combo = combo + 1
        expanded = False
        final_size = curr_size
        if new_combo >= COMBO_EXPAND_THRESHOLD and curr_size < INITIAL_SIZE - 1e-9:
            final_size = min(INITIAL_SIZE, curr_size + COMBO_EXPAND_AMOUNT)
            expanded = final_size > curr_size + 1e-9

        placed = {
            "x": prev_center if axis == "x" else float(prev_slab["x"]),
            "z": prev_center if axis == "z" else float(prev_slab["z"]),
            "y": y_pos,
            "w": final_size if axis == "x" else float(prev_slab["w"]),
            "d": final_size if axis == "z" else float(prev_slab["d"]),
            "h": base_h,
            "floor_index": floor_index,
            "block_type": block_type,
            "color": color,
        }
        points = (base_points + 50 * new_combo) * score_mult
        return {
            "outcome": "perfect",
            "combo": new_combo,
            "expanded": expanded,
            "points": int(points),
            "placed_slab": placed,
            "cut_debris": None,
            "overlap_size": prev_size,
            "delta": delta,
        }

    # 2. Cantilever Truss: holds overhanging volume intact when Center of Mass lies inside support
    if (
        block_type == "cantilever"
        and prev_min <= curr_center <= prev_max
        and overlap_size >= MIN_FOOTPRINT
    ):
        placed = {
            "x": curr_center if axis == "x" else float(prev_slab["x"]),
            "z": curr_center if axis == "z" else float(prev_slab["z"]),
            "y": y_pos,
            "w": curr_size if axis == "x" else float(prev_slab["w"]),
            "d": curr_size if axis == "z" else float(prev_slab["d"]),
            "h": base_h,
            "floor_index": floor_index,
            "block_type": block_type,
            "color": color,
        }
        points = (base_points + 40) * score_mult
        return {
            "outcome": "cantilever_held",
            "combo": 0,
            "expanded": False,
            "points": int(points),
            "placed_slab": placed,
            "cut_debris": None,
            "overlap_size": overlap_size,
            "delta": delta,
        }

    # 3. Structural Failure / Complete Miss
    if overlap_size < MIN_FOOTPRINT:
        sign = 1.0 if delta >= 0.0 else -1.0
        overhang_ratio = min(1.5, abs(delta) / max(curr_size, 1e-6))
        vx = sign * (1.1 + 1.8 * overhang_ratio) if axis == "x" else 0.0
        vz = sign * (1.1 + 1.8 * overhang_ratio) if axis == "z" else 0.0
        debris = {
            "x": float(moving_slab["x"]),
            "z": float(moving_slab["z"]),
            "y": y_pos,
            "w": float(moving_slab["w"]),
            "d": float(moving_slab["d"]),
            "h": base_h,
            "vx": vx,
            "vy": -0.6,
            "vz": vz,
            "rot_axis": "z" if axis == "x" else "x",
            "angle": 0.0,
            "angular_vel": sign * (1.5 + 3.0 * overhang_ratio),
            "color": color,
            "block_type": block_type,
            "bounces": 0,
        }
        return {
            "outcome": "missed",
            "combo": 0,
            "expanded": False,
            "points": 0,
            "placed_slab": None,
            "cut_debris": debris,
            "overlap_size": max(0.0, overlap_size),
            "delta": delta,
        }

    # 4. Clean Planar Slice with exact volume conservation (kept_size + cut_size == curr_size)
    kept_size = overlap_size
    kept_center = (overlap_min + overlap_max) / 2.0
    cut_size = curr_size - kept_size
    sign = 1.0 if delta > 0.0 else -1.0
    cut_center = (curr_max - cut_size / 2.0) if sign > 0.0 else (curr_min + cut_size / 2.0)

    placed = {
        "x": kept_center if axis == "x" else float(prev_slab["x"]),
        "z": kept_center if axis == "z" else float(prev_slab["z"]),
        "y": y_pos,
        "w": kept_size if axis == "x" else float(prev_slab["w"]),
        "d": kept_size if axis == "z" else float(prev_slab["d"]),
        "h": base_h,
        "floor_index": floor_index,
        "block_type": block_type,
        "color": color,
    }

    overhang_ratio = cut_size / max(curr_size, 1e-6)
    outward_speed = sign * (1.2 + 2.4 * overhang_ratio)
    angular_speed = sign * (1.8 + 4.2 * overhang_ratio)

    cut_debris = {
        "x": cut_center if axis == "x" else float(prev_slab["x"]),
        "z": cut_center if axis == "z" else float(prev_slab["z"]),
        "y": y_pos,
        "w": cut_size if axis == "x" else float(prev_slab["w"]),
        "d": cut_size if axis == "z" else float(prev_slab["d"]),
        "h": base_h,
        "vx": outward_speed if axis == "x" else 0.0,
        "vy": -0.5,
        "vz": outward_speed if axis == "z" else 0.0,
        "rot_axis": "z" if axis == "x" else "x",
        "angle": 0.0,
        "angular_vel": angular_speed,
        "color": color,
        "block_type": block_type,
        "bounces": 0,
    }

    points = base_points * score_mult
    return {
        "outcome": "sliced",
        "combo": 0,
        "expanded": False,
        "points": int(points),
        "placed_slab": placed,
        "cut_debris": cut_debris,
        "overlap_size": overlap_size,
        "delta": delta,
    }


def step_debris(debris: dict[str, Any], dt: float = FIXED_DT) -> dict[str, Any]:
    """Advance a falling sliced slab by ``dt`` seconds under gravity and ground bounce."""
    vy = float(debris["vy"]) - GRAVITY * dt
    y = float(debris["y"]) + vy * dt
    x = float(debris["x"]) + float(debris["vx"]) * dt
    z = float(debris["z"]) + float(debris["vz"]) * dt
    angle = float(debris["angle"]) + float(debris["angular_vel"]) * dt
    vx = float(debris["vx"])
    vz = float(debris["vz"])
    angular_vel = float(debris["angular_vel"])
    bounces = int(debris.get("bounces", 0))

    if y <= 0.0:
        y = 0.0
        if vy < 0.0:
            vy = -vy * DEBRIS_RESTITUTION
            vx *= 0.72
            vz *= 0.72
            angular_vel *= 0.68
            bounces += 1
            if abs(vy) < 0.45:
                vy = 0.0
                vx *= 0.5
                vz *= 0.5
                angular_vel *= 0.5

    return {
        **debris,
        "x": x,
        "y": y,
        "z": z,
        "vx": vx,
        "vy": vy,
        "vz": vz,
        "angle": angle,
        "angular_vel": angular_vel,
        "bounces": bounces,
    }


def get_daily_challenge(date_str: str | None = None) -> dict[str, Any]:
    """Deterministically derive the Daily Edge Challenge from UTC date."""
    if date_str is None:
        today = _dt.datetime.now(_dt.timezone.utc).date()
        date_str = today.isoformat()
    else:
        try:
            _dt.date.fromisoformat(date_str)
        except ValueError as exc:
            raise ValueError("date must follow YYYY-MM-DD") from exc

    digest = hashlib.sha256(f"pastel-skyline-daily:{date_str}".encode("utf-8")).digest()
    seed = int.from_bytes(digest[:4], "big") & 0x7FFFFFFF
    if seed == 0:
        seed = 104729

    adj = _DISTRICT_ADJECTIVES[digest[4] % len(_DISTRICT_ADJECTIVES)]
    noun = _DISTRICT_NOUNS[digest[5] % len(_DISTRICT_NOUNS)]
    wind_profiles = ("Calm Morning", "Coastal Gusts", "Crosswind Ridge")
    wind_profile = wind_profiles[digest[6] % len(wind_profiles)]

    return {
        "date": date_str,
        "seed": seed,
        "mode": "daily",
        "district_name": f"{adj} {noun}",
        "wind_profile": wind_profile,
        "target_floors": 20,
    }


def verify_run(payload: dict[str, Any]) -> dict[str, Any]:
    """Statelessly replay a submitted run and verify claimed score & structural legality."""
    if not isinstance(payload, dict):
        raise ValueError("Payload must be a JSON object")

    seed = payload.get("seed")
    mode = payload.get("mode", "skyscraper")
    claimed_score = payload.get("claimed_score", 0)
    drops = payload.get("drops")

    if not isinstance(seed, int) or isinstance(seed, bool) or seed < 0:
        raise ValueError("seed must be a non-negative integer")
    if mode not in VALID_MODES:
        raise ValueError(f"mode must be one of {VALID_MODES}")
    if not isinstance(claimed_score, int) or isinstance(claimed_score, bool) or claimed_score < 0:
        raise ValueError("claimed_score must be a non-negative integer")
    if not isinstance(drops, list) or len(drops) > 500:
        raise ValueError("drops must be a list of at most 500 entries")

    server_score = 0
    combo = 0
    max_combo = 0
    perfect_count = 0
    floors_placed = 0

    if mode == "city_block":
        tower_targets = list(CITY_BLOCK_TOWERS)
    elif mode == "daily":
        tower_targets = [20]
    else:
        tower_targets = [1000]

    current_tower = 0
    tower_floor = 0
    prev_slab = make_foundation_slab(0)

    for idx, drop in enumerate(drops):
        if not isinstance(drop, dict):
            return {
                "verified": False,
                "server_score": server_score,
                "claimed_score": claimed_score,
                "floors_placed": floors_placed,
                "perfect_count": perfect_count,
                "max_combo": max_combo,
                "reason": f"Invalid drop entry at index {idx}",
            }

        try:
            dx = float(drop["x"])
            dz = float(drop["z"])
        except (KeyError, TypeError, ValueError):
            return {
                "verified": False,
                "server_score": server_score,
                "claimed_score": claimed_score,
                "floors_placed": floors_placed,
                "perfect_count": perfect_count,
                "max_combo": max_combo,
                "reason": f"Missing or non-numeric coordinates at drop {idx}",
            }

        if not (math.isfinite(dx) and math.isfinite(dz)):
            return {
                "verified": False,
                "server_score": server_score,
                "claimed_score": claimed_score,
                "floors_placed": floors_placed,
                "perfect_count": perfect_count,
                "max_combo": max_combo,
                "reason": f"Non-finite coordinates at drop {idx}",
            }

        if abs(dx) > SLIDE_BOUND + 0.5 or abs(dz) > SLIDE_BOUND + 0.5:
            return {
                "verified": False,
                "server_score": server_score,
                "claimed_score": claimed_score,
                "floors_placed": floors_placed,
                "perfect_count": perfect_count,
                "max_combo": max_combo,
                "reason": f"Drop {idx} exceeds physical slide rail bounds",
            }

        tower_floor += 1
        spec = get_floor_spec(tower_floor, seed, mode=mode, tower_index=current_tower)
        axis = spec["axis"]

        # On the non-sliding axis, the piece tracks the previous slab center
        moving_slab = {
            "x": dx if axis == "x" else float(prev_slab["x"]),
            "z": dz if axis == "z" else float(prev_slab["z"]),
            "y": float(prev_slab["y"]) + float(prev_slab["h"]),
            "w": float(prev_slab["w"]),
            "d": float(prev_slab["d"]),
            "h": FLOOR_HEIGHT,
            "color": spec["color"],
        }

        res = evaluate_drop(prev_slab, moving_slab, spec, combo)
        if res["outcome"] == "missed":
            break

        combo = res["combo"]
        max_combo = max(max_combo, combo)
        if res["outcome"] == "perfect":
            perfect_count += 1
        server_score += res["points"]
        floors_placed += 1
        prev_slab = res["placed_slab"]

        if mode == "city_block" and tower_floor >= tower_targets[current_tower]:
            server_score += 300
            if current_tower + 1 < len(tower_targets):
                current_tower += 1
                tower_floor = 0
                combo = 0
                prev_slab = make_foundation_slab(current_tower)
            else:
                break
        elif mode == "daily" and tower_floor >= tower_targets[0]:
            server_score += 500
            break

    verified = server_score == claimed_score
    reason = "Replay verified identically" if verified else (
        f"Score mismatch: server computed {server_score}, client claimed {claimed_score}"
    )

    return {
        "verified": verified,
        "server_score": server_score,
        "claimed_score": claimed_score,
        "floors_placed": floors_placed,
        "perfect_count": perfect_count,
        "max_combo": max_combo,
        "reason": reason,
    }
