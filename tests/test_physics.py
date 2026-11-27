"""Physics, PRNG parity, structural statics, fuzzing, and replay verification tests."""

from __future__ import annotations

import math
import random
import unittest

from server.game_physics import (
    CITY_BLOCK_TOWERS,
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
                    self.assertEqual(deb["vx"] > 0, delta > 0)
                    self.assertEqual(deb["angular_vel"] > 0, delta > 0)
                    self.assertEqual(deb["rot_axis"], "z")
                else:
                    self.assertAlmostEqual(placed["d"] + deb["d"], INITIAL_SIZE, places=9)
                    self.assertAlmostEqual(placed["w"], INITIAL_SIZE, places=9)
                    self.assertEqual(deb["vz"] > 0, delta > 0)
                    self.assertEqual(deb["angular_vel"] > 0, delta > 0)
                    self.assertEqual(deb["rot_axis"], "x")

    def test_slicing_fuzz_100_random_overhangs(self) -> None:
        rng = random.Random(20261127)
        for i in range(100):
            axis = "x" if i % 2 == 0 else "z"
            size = rng.uniform(1.2, INITIAL_SIZE)
            prev = {
                **make_foundation_slab(),
                "x": rng.uniform(-1.5, 1.5),
                "z": rng.uniform(-1.5, 1.5),
                "w": size if axis == "x" else INITIAL_SIZE,
                "d": size if axis == "z" else INITIAL_SIZE,
            }
            max_offset = size - MIN_FOOTPRINT - 0.05
            sign = 1.0 if i % 3 != 0 else -1.0
            delta = sign * rng.uniform(PERFECT_EPSILON + 0.05, max_offset)
            moving = {
                **prev,
                "x": prev["x"] + (delta if axis == "x" else 0.0),
                "z": prev["z"] + (delta if axis == "z" else 0.0),
                "y": prev["y"] + prev["h"],
            }
            res = evaluate_drop(prev, moving, self._spec(axis=axis), combo=0)
            self.assertEqual(res["outcome"], "sliced")
            placed = res["placed_slab"]
            deb = res["cut_debris"]
            if axis == "x":
                self.assertAlmostEqual(placed["w"] + deb["w"], size, places=9)
                self.assertEqual(deb["vx"] > 0, delta > 0)
            else:
                self.assertAlmostEqual(placed["d"] + deb["d"], size, places=9)
                self.assertEqual(deb["vz"] > 0, delta > 0)

    def test_perfect_snap_and_combo_expansion_capped(self) -> None:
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

        full = make_foundation_slab()
        moving_full = {**full, "y": full["h"]}
        res_full = evaluate_drop(full, moving_full, self._spec(axis="x"), combo=5)
        self.assertAlmostEqual(res_full["placed_slab"]["w"], INITIAL_SIZE, places=9)
        self.assertFalse(res_full["expanded"])

    def test_atrium_double_score_and_terrace_base_score(self) -> None:
        prev = make_foundation_slab()
        moving = {**prev, "y": prev["h"]}

        res_terrace = evaluate_drop(prev, moving, self._spec("x", "terrace", 5), combo=0)
        self.assertEqual(res_terrace["points"], 200)  # (150 + 50 * 1)

        res_atrium = evaluate_drop(prev, moving, self._spec("x", "atrium", 3), combo=0)
        self.assertEqual(res_atrium["points"], 300)  # (100 + 50 * 1) * 2

        # Sliced atrium still doubles base 100 -> 200
        moving_slice = {**moving, "x": 0.5}
        res_atrium_slice = evaluate_drop(prev, moving_slice, self._spec("x", "atrium", 3), combo=0)
        self.assertEqual(res_atrium_slice["points"], 200)

    def test_cantilever_holds_when_com_inside_support_and_shears_outside(self) -> None:
        prev = {**make_foundation_slab(), "w": 2.0}
        moving_inside = {**prev, "x": 0.8, "y": prev["h"]}
        res_hold = evaluate_drop(prev, moving_inside, self._spec("x", "cantilever", 4), combo=0)
        self.assertEqual(res_hold["outcome"], "cantilever_held")
        self.assertAlmostEqual(res_hold["placed_slab"]["w"], 2.0, places=9)
        self.assertIsNone(res_hold["cut_debris"])

        moving_outside = {**prev, "x": 1.3, "y": prev["h"]}
        res_shear = evaluate_drop(prev, moving_outside, self._spec("x", "cantilever", 4), combo=0)
        self.assertEqual(res_shear["outcome"], "sliced")
        self.assertAlmostEqual(res_shear["placed_slab"]["w"], 0.7, places=9)
        self.assertIsNotNone(res_shear["cut_debris"])

    def test_complete_miss_and_below_min_footprint(self) -> None:
        prev = make_foundation_slab()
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

    def test_verify_full_city_block_and_daily_completions(self) -> None:
        total_city_floors = sum(CITY_BLOCK_TOWERS)  # 8 + 12 + 16 = 36
        city_drops = [{"x": 0.0, "z": 0.0} for _ in range(total_city_floors)]
        probe_city = verify_run(
            {"seed": 555, "mode": "city_block", "claimed_score": 0, "drops": city_drops}
        )
        city_ok = verify_run(
            {
                "seed": 555,
                "mode": "city_block",
                "claimed_score": probe_city["server_score"],
                "drops": city_drops,
            }
        )
        self.assertTrue(city_ok["verified"])
        self.assertEqual(city_ok["floors_placed"], 36)
        self.assertEqual(city_ok["max_combo"], 16)

        daily_drops = [{"x": 0.0, "z": 0.0} for _ in range(20)]
        probe_daily = verify_run(
            {"seed": 888, "mode": "daily", "claimed_score": 0, "drops": daily_drops}
        )
        daily_ok = verify_run(
            {
                "seed": 888,
                "mode": "daily",
                "claimed_score": probe_daily["server_score"],
                "drops": daily_drops,
            }
        )
        self.assertTrue(daily_ok["verified"])
        self.assertEqual(daily_ok["floors_placed"], 20)
        self.assertGreater(daily_ok["server_score"], 500)

    def test_verify_run_rejects_invalid_and_non_finite_inputs(self) -> None:
        out_bounds = verify_run(
            {
                "seed": 42,
                "mode": "skyscraper",
                "claimed_score": 100,
                "drops": [{"x": 99.0, "z": 0.0}],
            }
        )
        self.assertFalse(out_bounds["verified"])
        self.assertIn("bounds", out_bounds["reason"])

        non_finite = verify_run(
            {
                "seed": 42,
                "mode": "skyscraper",
                "claimed_score": 0,
                "drops": [{"x": math.nan, "z": 0.0}],
            }
        )
        self.assertFalse(non_finite["verified"])
        self.assertIn("Non-finite", non_finite["reason"])

        bad_entry = verify_run(
            {
                "seed": 42,
                "mode": "skyscraper",
                "claimed_score": 0,
                "drops": ["bad"],
            }
        )
        self.assertFalse(bad_entry["verified"])

        with self.assertRaises(ValueError):
            verify_run({"seed": 42, "mode": "skyscraper", "claimed_score": -1, "drops": []})

        with self.assertRaises(ValueError):
            verify_run(
                {
                    "seed": 42,
                    "mode": "skyscraper",
                    "claimed_score": 0,
                    "drops": [{"x": 0.0, "z": 0.0}] * 501,
                }
            )


if __name__ == "__main__":
    unittest.main()
