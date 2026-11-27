"""Static, cross-language parity, documentation, and frontend integrity checks."""

from __future__ import annotations

import json
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web"


class TestFrontendIntegrity(unittest.TestCase):
    def test_html_asset_references_exist(self) -> None:
        html = (WEB / "index.html").read_text(encoding="utf-8")
        refs = re.findall(r'(?:src|href)="(/[^"]+)"', html)
        self.assertGreaterEqual(len(refs), 3)
        for ref in refs:
            rel = ref.lstrip("/")
            self.assertTrue((WEB / rel).is_file(), f"Missing referenced asset: {ref}")

        self.assertNotRegex(html, r"<style\b")
        self.assertEqual(len(re.findall(r"<script\b[^>]*>(?!\s*</script>)", html)), 0)

    def test_js_and_worker_constants_match_shared_json(self) -> None:
        shared = json.loads((ROOT / "shared" / "constants.json").read_text(encoding="utf-8"))
        js_src = (WEB / "js" / "physics.js").read_text(encoding="utf-8")

        m = re.search(r"export const DEFAULT_CONSTANTS = (\{.*?\n\});", js_src, re.DOTALL)
        self.assertIsNotNone(m, "Could not locate DEFAULT_CONSTANTS block in web/js/physics.js")
        raw_obj = m.group(1)
        json_like = re.sub(r"(\n\s*)([A-Za-z_][A-Za-z0-9_]*)\s*:", r'\1"\2":', raw_obj)
        json_like = re.sub(r",(\s*[}\]])", r"\1", json_like)
        parsed = json.loads(json_like)
        self.assertEqual(parsed, shared)

        worker_src = (ROOT / "deploy" / "cloudflare" / "worker.js").read_text(encoding="utf-8")
        mw = re.search(r"const CONSTANTS = (\{.*?\n\});", worker_src, re.DOTALL)
        self.assertIsNotNone(mw, "Could not locate CONSTANTS in deploy/cloudflare/worker.js")
        w_json_like = re.sub(r"(\n\s*)([A-Za-z_][A-Za-z0-9_]*)\s*:", r'\1"\2":', mw.group(1))
        w_json_like = re.sub(r",(\s*[}\]])", r"\1", w_json_like)
        worker_consts = json.loads(w_json_like)
        for key in (
            "INITIAL_SIZE",
            "FLOOR_HEIGHT",
            "MIN_FOOTPRINT",
            "PERFECT_EPSILON",
            "COMBO_EXPAND_THRESHOLD",
            "COMBO_EXPAND_AMOUNT",
            "SLIDE_BOUND",
            "CITY_BLOCK_TOWERS",
        ):
            self.assertEqual(worker_consts[key], shared[key])

    def test_prng_constants_parity_across_python_web_and_worker(self) -> None:
        py_src = (ROOT / "server" / "game_physics.py").read_text(encoding="utf-8").lower()
        js_src = (WEB / "js" / "prng.js").read_text(encoding="utf-8").lower()
        worker_src = (ROOT / "deploy" / "cloudflare" / "worker.js").read_text(encoding="utf-8").lower()
        for hex_const in ("0x6d2b79f5", "0x9e3779b1", "0x85ebca6b", "4294967296.0"):
            self.assertIn(hex_const, py_src)
            self.assertIn(hex_const, js_src)
            self.assertIn(hex_const, worker_src)

    def test_quantization_and_orthonormal_projection_present(self) -> None:
        main_js = (WEB / "js" / "main.js").read_text(encoding="utf-8")
        self.assertIn("Number(this.movingSlab.x.toFixed(6))", main_js)
        self.assertIn("this.movingSlab.x = dropX", main_js)

        renderer_js = (WEB / "js" / "renderer3d.js").read_text(encoding="utf-8")
        self.assertIn("const depth = -(rzTmp * cp + dy * sp);", renderer_js)
        self.assertIn("const toCam =", renderer_js)

    def test_neutral_light_gray_and_pastel_theme_present(self) -> None:
        css = (WEB / "css" / "styles.css").read_text(encoding="utf-8").lower()
        self.assertIn("#eceef0", css)
        shared = json.loads((ROOT / "shared" / "constants.json").read_text(encoding="utf-8"))
        self.assertEqual(shared["THEME"]["background"].lower(), "#eceef0")
        self.assertGreaterEqual(len(shared["THEME"]["pastels"]), 6)

    def test_keyboard_controls_documented_and_wired(self) -> None:
        html = (WEB / "index.html").read_text(encoding="utf-8")
        js = (WEB / "js" / "main.js").read_text(encoding="utf-8")

        for kbd in ("Space", "Enter", "Shift", "Q", "E", "P", "R", "H", "M", "Esc"):
            self.assertIn(kbd, html, f"Keyboard key {kbd} missing from written help guide")

        for handler_token in (
            '"ArrowLeft"',
            '"ArrowRight"',
            '"Shift"',
            '"Escape"',
            '"Enter"',
            '" "',
        ):
            self.assertIn(handler_token, js, f"Key handler {handler_token} missing in main.js")

    def test_readme_documentation_links_exist(self) -> None:
        readme = (ROOT / "README.md").read_text(encoding="utf-8")
        md_links = re.findall(r"\]\(([^)#]+)\)", readme)
        self.assertGreaterEqual(len(md_links), 5)
        for rel in md_links:
            if rel.startswith("http"):
                continue
            self.assertTrue((ROOT / rel).exists(), f"Broken README link: {rel}")

    def test_js_files_have_balanced_delimiters(self) -> None:
        js_files = list((WEB / "js").glob("*.js")) + [ROOT / "deploy" / "cloudflare" / "worker.js"]
        pairs = {"(": ")", "[": "]", "{": "}"}
        closing = {v: k for k, v in pairs.items()}
        for path in js_files:
            src = path.read_text(encoding="utf-8")
            stack: list[str] = []
            in_str: str | None = None
            in_line_comment = False
            in_block_comment = False
            i = 0
            while i < len(src):
                ch = src[i]
                nxt = src[i + 1] if i + 1 < len(src) else ""
                if in_line_comment:
                    if ch == "\n":
                        in_line_comment = False
                elif in_block_comment:
                    if ch == "*" and nxt == "/":
                        in_block_comment = False
                        i += 1
                elif in_str:
                    if ch == "\\":
                        i += 1
                    elif ch == in_str:
                        in_str = None
                else:
                    if ch == "/" and nxt == "/":
                        in_line_comment = True
                        i += 1
                    elif ch == "/" and nxt == "*":
                        in_block_comment = True
                        i += 1
                    elif ch in ('"', "'", "`"):
                        in_str = ch
                    elif ch in pairs:
                        stack.append(ch)
                    elif ch in closing:
                        self.assertTrue(stack, f"Unmatched {ch} in {path}")
                        top = stack.pop()
                        self.assertEqual(top, closing[ch], f"Mismatched {top}/{ch} in {path}")
                i += 1
            self.assertEqual(stack, [], f"Unclosed delimiters in {path}: {stack}")


if __name__ == "__main__":
    unittest.main()
