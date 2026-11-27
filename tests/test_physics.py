"""Physics, PRNG parity, structural statics, and replay verification tests."""

from __future__ import annotations

import unittest

from server.game_physics import (
    CONSTANTS,
    FLOOR_HEIGHT,
    INITIAL_SIZE,
    MAX_WIND_BIAS,
    MIN_FOOTPRINT,
    PERFECT_EPSILON,
    WIND_START_FLOOR,
    evaluate_drop,
    get_daily_challenge,
    get_floor_spec,
    make_foundation_slab,
    mulberry32,
    step_debris,
    verify_run,
)


class TestPRNGAndFloorSpecs(unittest.TestCase):
    def test_mulberry32_golden_vectors(self) -> None:
        # Exact 32-bit reference outputs matching JS Math.imul / >>> 0
        rng = mulberry32(42)
        seq = [round(rng(), 9) for _ in range(5)]
        self.assertEqual(seq, [0.601103752, 0.448290559, 0.852465793, 0.669734041, 0.174813899])

        rng2 = mulberry32(42)
        self.assertEqual([round(rng2(), 9) for _ in range(5)], seq)

    def test_wind_bounded_across_thousand_floors(self) -> None:
        for floor in range(1, 1001):
            spec = get_floor_spec(floor, seed=123456, mode="skyscraper")
            if floor < WIND_START_FLOOR:
                self.assertEqual(spec["wind_bias"], 0.0)
            else:
                self.assertGreaterEqual(spec["wind_bias"], -MAX_WIND_BIAS)
                self.assertLessEqual(spec["wind_bias"], MAX_WIND_BIAS)
            self.assertIn(spec["axis"], ("x", "z"))
            self.assertIn(spec["block_type"], ("standard", "terrace", "cantilever", "atrium"))

    def test_daily_challenge_determinism(self) -> None:
        c1 = get_daily_challenge("2026-11-27")
        c2 = get_daily_challenge("2026-11-27")
        c3 = get_daily_challenge("2026-11-28")
        self.assertEqual(c1, c2)
        self.assertNotEqual(c1["seed"], c3["seed"])
        with self.assertRaises(ValueError):
            get_daily_challenge("not-a-date")


class TestSlicingAndStatics(unittest.TestCase):
    def _spec(self, axis: str = "x", block_type: str = "standard", floor_index: int = 1):
        return {
            "floor_index": floor_index,
            "axis": axis,
            "block_type": block_type,
            "color": "#A5D4EC",
            "wind_bias": 0.0,
        }

    def test_slicing_volume_conservation_both_axes_and_signs(self) -> None:
        prev = make_foundation_slab()
        for axis in ("x", "z"):
            for delta in (0.75, -0.95):
                moving = {
                    "x": prev["x"] + (delta if axis == "x" else 0.0),
                    "z": prev["z"] + (delta if axis == "z" else 0.0),
                    "y": prev["y"] + prev["h"],
                    "w": prev["w"],
                    "d": prev["d"],
                    "h": FLOOR_HEIGHT,
                    "color": "#F3B3B3",
                }
                res = evaluate_drop(prev, moving, self._spec(axis=axis), combo=0)
                self.assertEqual(res["outcome"], "sliced")
                placed = res["placed_slab"]
                deb = res["cut_debris"]
                self.assertIsNotNone(placed)
                self.assertIsNotNone(deb)

                if axis == "x":
                    self.assertAlmostEqual(placed["w"] + deb["w"], INITIAL_SIZE, places=9)
                    self.assertAlmostEqual(placed["d"], INITIAL_SIZE, places=9)
                    # Cut debris pushed outward in direction of overhang, never inward
                    self.assertEqual(deb["vx"] > 0, delta > 0)
                    self.assertEqual(deb["angular_vel"] > 0, delta > 0)
                    self.assertEqual(deb["rot_axis"], "z")
                else:
                    self.assertAlmostEqual(placed["d"] + deb["d"], INITIAL_SIZE, places=9)
                    self.assertAlmostEqual(placed["w"], INITIAL_SIZE, places=9)
                    self.assertEqual(deb["vz"] > 0, delta > 0)
                    self.assertEqual(deb["angular_vel"] > 0, delta > 0)
                    self.assertEqual(deb["rot_axis"], "x")

    def test_perfect_snap_and_combo_expansion_capped(self) -> None:
        # Start with a narrowed slab (width 2.5) and hit 3 perfect drops
        prev = {**make_foundation_slab(), "w": 2.5}
        combo = 0
        for step in range(1, 4):
            moving = {
                "x": prev["x"] + PERFECT_EPSILON * 0.5,
                "z": prev["z"],
                "y": prev["y"] + prev["h"],
                "w": prev["w"],
                "d": prev["d"],
                "h": FLOOR_HEIGHT,
                "color": "#AEE0C7",
            }
            res = evaluate_drop(prev, moving, self._spec(axis="x", floor_index=step), combo)
            self.assertEqual(res["outcome"], "perfect")
            self.assertIsNone(res["cut_debris"])
            combo = res["combo"]
            prev = res["placed_slab"]
            self.assertAlmostEqual(prev["x"], 0.0, places=9)

        self.assertEqual(combo, 3)
        self.assertAlmostEqual(prev["w"], 2.5 + CONSTANTS["COMBO_EXPAND_AMOUNT"], places=9)

        # Ensure expansion never exceeds INITIAL_SIZE
        full = make_foundation_slab()
        moving_full = {**full, "y": full["h"]}
        res_full = evaluate_drop(full, moving_full, self._spec(axis="x"), combo=5)
        self.assertAlmostEqual(res_full["placed_slab"]["w"], INITIAL_SIZE, places=9)
        self.assertFalse(res_full["expanded"])

    def test_cantilever_holds_when_com_inside_support_and_shears_outside(self) -> None:
        prev = {**make_foundation_slab(), "w": 2.0}  # support interval [-1.0, 1.0]
        # Overhang by 0.8 -> center is 0.8 (inside [-1.0, 1.0]), overlap = 1.2 >= MIN_FOOTPRINT
        moving_inside = {**prev, "x": 0.8, "y": prev["h"]}
        res_hold = evaluate_drop(prev, moving_inside, self._spec("x", "cantilever", 4), combo=0)
        self.assertEqual(res_hold["outcome"], "cantilever_held")
        self.assertAlmostEqual(res_hold["placed_slab"]["w"], 2.0, places=9)
        self.assertIsNone(res_hold["cut_debris"])

        # Center at 1.3 -> outside [-1.0, 1.0], overlap = 0.7 >= MIN_FOOTPRINT -> shears cleanly
        moving_outside = {**prev, "x": 1.3, "y": prev["h"]}
        res_shear = evaluate_drop(prev, moving_outside, self._spec("x", "cantilever", 4), combo=0)
        self.assertEqual(res_shear["outcome"], "sliced")
        self.assertAlmostEqual(res_shear["placed_slab"]["w"], 0.7, places=9)
        self.assertIsNotNone(res_shear["cut_debris"])

    def test_complete_miss_and_below_min_footprint(self) -> None:
        prev = make_foundation_slab()
        # Overlap is INITIAL_SIZE - offset. For offset = 3.8, overlap = 0.2 < MIN_FOOTPRINT (0.35)
        moving = {**prev, "x": 3.8, "y": prev["h"]}
        res = evaluate_drop(prev, moving, self._spec("x", "standard", 1), combo=2)
        self.assertEqual(res["outcome"], "missed")
        self.assertIsNone(res["placed_slab"])
        self.assertIsNotNone(res["cut_debris"])
        self.assertEqual(res["points"], 0)
        self.assertEqual(res["combo"], 0)
        self.assertLess(res["overlap_size"], MIN_FOOTPRINT)

    def test_debris_gravity_and_ground_bounce_energy_dissipation(self) -> None:
        deb = {
            "x": 2.1,
            "z": 0.0,
            "y": 3.0,
            "w": 0.8,
            "d": 4.0,
            "h": FLOOR_HEIGHT,
            "vx": 2.0,
            "vy": -0.5,
            "vz": 0.0,
            "rot_axis": "z",
            "angle": 0.0,
            "angular_vel": 3.0,
            "color": "#F3B3B3",
            "bounces": 0,
        }
        prev_vx = deb["vx"]
        for _ in range(120):
            deb = step_debris(deb, 1.0 / 60.0)
        self.assertGreaterEqual(deb["y"], 0.0)
        self.assertGreaterEqual(deb["bounces"], 1)
        self.assertLess(deb["vx"], prev_vx)
        self.assertGreater(deb["x"], 2.1)


class TestReplayVerification(unittest.TestCase):
    def test_verify_run_deterministic_and_tamper_proof(self) -> None:
        seed = 777
        drops = [{"x": 0.0, "z": 0.0} for _ in range(6)]
        # Compute authoritative score with server engine
        probe = verify_run({"seed": seed, "mode": "skyscraper", "claimed_score": 0, "drops": drops})
        self.assertFalse(probe["verified"])
        auth_score = probe["server_score"]
        self.assertGreater(auth_score, 0)

        valid = verify_run(
            {"seed": seed, "mode": "skyscraper", "claimed_score": auth_score, "drops": drops}
        )
        self.assertTrue(valid["verified"])
        self.assertEqual(valid["floors_placed"], 6)
        self.assertEqual(valid["perfect_count"], 6)
        self.assertEqual(valid["max_combo"], 6)

        tampered = verify_run(
            {
                "seed": seed,
                "mode": "skyscraper",
                "claimed_score": auth_score + 100,
                "drops": drops,
            }
        )
        self.assertFalse(tampered["verified"])
        self.assertEqual(tampered["server_score"], auth_score)

    def test_verify_run_rejects_out_of_bounds_drop(self) -> None:
        res = verify_run(
            {
                "seed": 42,
                "mode": "skyscraper",
                "claimed_score": 100,
                "drops": [{"x": 99.0, "z": 0.0}],
            }
        )
        self.assertFalse(res["verified"])
        self.assertIn("bounds", res["reason"])


if __name__ == "__main__":
    unittest.main()
