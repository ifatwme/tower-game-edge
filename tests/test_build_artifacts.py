"""End-to-end tests for the cloud release build pipeline (scripts/build.py)."""

from __future__ import annotations

import hashlib
import json
import os
import socket
import subprocess
import sys
import tarfile
import tempfile
import time
import unittest
import urllib.request
import zipfile
from pathlib import Path

from scripts.build import run_build
from server.game_physics import verify_run


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


class TestBuildArtifacts(unittest.TestCase):
    def test_release_build_archives_checksums_and_bootable_self_hosted_bundle(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            out_dir = Path(tmp) / "dist"
            manifest = run_build(out_dir)

            self.assertEqual(manifest["name"], "pastel-skyline")
            self.assertIn("self_hosted", manifest["targets"])
            self.assertIn("cloudflare_worker", manifest["targets"])
            self.assertIn("static_cdn", manifest["targets"])

            # Verify SHA256SUMS.txt matches every built file on disk
            sums_lines = (out_dir / "SHA256SUMS.txt").read_text(encoding="utf-8").strip().splitlines()
            self.assertEqual(len(sums_lines), 4)
            for line in sums_lines:
                expected_hex, filename = line.split("  ", 1)
                target_file = out_dir / filename
                self.assertTrue(target_file.is_file(), f"Missing checksum target: {filename}")
                self.assertEqual(_sha256(target_file), expected_hex)

            # Verify Cloudflare Worker zip includes public/shared/constants.json and worker.js
            cf_zip = out_dir / "pastel-skyline-cloudflare-worker.zip"
            with zipfile.ZipFile(cf_zip, "r") as zf:
                names = set(zf.namelist())
                self.assertIn("pastel-skyline-cloudflare-worker/worker.js", names)
                self.assertIn("pastel-skyline-cloudflare-worker/wrangler.toml", names)
                self.assertIn("pastel-skyline-cloudflare-worker/public/index.html", names)
                self.assertIn(
                    "pastel-skyline-cloudflare-worker/public/shared/constants.json", names
                )

            # Verify Static CDN zip includes _headers and constants.json
            cdn_zip = out_dir / "pastel-skyline-static-cdn.zip"
            with zipfile.ZipFile(cdn_zip, "r") as zf:
                names = set(zf.namelist())
                self.assertIn("pastel-skyline-static-cdn/_headers", names)
                self.assertIn("pastel-skyline-static-cdn/shared/constants.json", names)

            # Extract self-hosted tar.gz and boot the extracted edge server live
            extract_dir = Path(tmp) / "extracted"
            extract_dir.mkdir()
            tar_path = out_dir / "pastel-skyline-self-hosted.tar.gz"
            with tarfile.open(tar_path, "r:gz") as tf:
                tf.extractall(extract_dir, filter="data")

            bundle_root = extract_dir / "pastel-skyline-self-hosted"
            self.assertTrue((bundle_root / "Dockerfile").is_file())
            self.assertTrue((bundle_root / "server" / "edge_server.py").is_file())

            with socket.socket() as s:
                s.bind(("127.0.0.1", 0))
                port = s.getsockname()[1]

            env = {
                **os.environ,
                "HOST": "127.0.0.1",
                "PORT": str(port),
                "EDGE_NODE_ID": "dist-smoke",
                "EDGE_REGION": "ci-check",
            }
            proc = subprocess.Popen(
                [sys.executable, "-m", "server.edge_server"],
                cwd=bundle_root,
                env=env,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
            )
            try:
                base = f"http://127.0.0.1:{port}"
                ready = False
                for _ in range(30):
                    try:
                        with urllib.request.urlopen(f"{base}/api/health", timeout=1) as r:
                            if r.status == 200:
                                ready = True
                                break
                    except Exception:
                        time.sleep(0.1)
                self.assertTrue(ready, "Extracted self-hosted bundle failed to start")

                with urllib.request.urlopen(f"{base}/", timeout=2) as r:
                    self.assertEqual(r.status, 200)
                    self.assertIn(b"Pastel Skyline", r.read())

                with urllib.request.urlopen(f"{base}/shared/constants.json", timeout=2) as r:
                    self.assertEqual(r.status, 200)
                    consts = json.loads(r.read())
                    self.assertEqual(consts["THEME"]["background"], "#ECEEF0")

                drops = [{"x": 0.0, "z": 0.0}, {"x": 0.0, "z": 0.0}]
                auth = verify_run({"seed": 5, "mode": "daily", "claimed_score": 0, "drops": drops})[
                    "server_score"
                ]
                req = urllib.request.Request(
                    f"{base}/api/verify-run",
                    data=json.dumps(
                        {"seed": 5, "mode": "daily", "claimed_score": auth, "drops": drops}
                    ).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urllib.request.urlopen(req, timeout=2) as r:
                    res = json.loads(r.read())
                    self.assertTrue(res["verified"])
                    self.assertEqual(res["edge_node"], "dist-smoke")
            finally:
                proc.terminate()
                proc.wait(timeout=5)


if __name__ == "__main__":
    unittest.main()
