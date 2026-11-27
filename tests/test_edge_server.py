"""Integration & concurrency tests for the self-hosted stateless edge HTTP server."""

from __future__ import annotations

import concurrent.futures
import gzip
import json
import threading
import unittest
import urllib.request

from server.edge_server import MAX_VERIFY_BODY_BYTES, EdgeConfig, create_server
from server.game_physics import verify_run


class _NoErrorRedirectHandler(urllib.request.HTTPErrorProcessor):
    def http_response(self, request, response):
        return response

    https_response = http_response


class TestEdgeServer(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.cfg_a = EdgeConfig(
            node_id="test-edge-a",
            region="lab-west",
            hmac_secret="shared-stateless-secret-123",
        )
        cls.server_a = create_server("127.0.0.1", 0, cls.cfg_a)
        cls.port_a = cls.server_a.server_address[1]
        cls.thread_a = threading.Thread(target=cls.server_a.serve_forever, daemon=True)
        cls.thread_a.start()

        cls.cfg_b = EdgeConfig(
            node_id="test-edge-b",
            region="lab-east",
            hmac_secret="shared-stateless-secret-123",
        )
        cls.server_b = create_server("127.0.0.1", 0, cls.cfg_b)
        cls.port_b = cls.server_b.server_address[1]
        cls.thread_b = threading.Thread(target=cls.server_b.serve_forever, daemon=True)
        cls.thread_b.start()

        cls.opener = urllib.request.build_opener(_NoErrorRedirectHandler)

    @classmethod
    def tearDownClass(cls) -> None:
        cls.server_a.shutdown()
        cls.server_a.server_close()
        cls.server_b.shutdown()
        cls.server_b.server_close()

    def _req(self, port: int, path: str, method: str = "GET", headers=None, data: bytes | None = None):
        url = f"http://127.0.0.1:{port}{path}"
        req = urllib.request.Request(url, data=data, method=method, headers=headers or {})
        with self.opener.open(req, timeout=5) as resp:
            return resp.status, dict(resp.headers), resp.read()

    def test_static_caching_etag_304_gzip_and_security_headers(self) -> None:
        status1, hdr1, body1 = self._req(self.port_a, "/js/prng.js")
        self.assertEqual(status1, 200)
        self.assertEqual(hdr1.get("X-Edge-Cache"), "MISS")
        self.assertEqual(hdr1.get("X-Edge-Node"), "test-edge-a")
        self.assertIn("edge;dur=", hdr1.get("Server-Timing", ""))
        self.assertIn("default-src 'self'", hdr1.get("Content-Security-Policy", ""))
        self.assertEqual(hdr1.get("X-Content-Type-Options"), "nosniff")
        etag = hdr1.get("ETag")
        self.assertIsNotNone(etag)
        self.assertIn(b"mulberry32", body1)

        status2, hdr2, body2 = self._req(
            self.port_a, "/js/prng.js", headers={"Accept-Encoding": "gzip"}
        )
        self.assertEqual(status2, 200)
        self.assertEqual(hdr2.get("X-Edge-Cache"), "HIT")
        self.assertEqual(hdr2.get("Content-Encoding"), "gzip")
        self.assertIn(b"mulberry32", gzip.decompress(body2))

        status3, _, body3 = self._req(
            self.port_a, "/js/prng.js", headers={"If-None-Match": etag}
        )
        self.assertEqual(status3, 304)
        self.assertEqual(body3, b"")

    def test_head_options_and_favicon(self) -> None:
        s_head, h_head, b_head = self._req(self.port_a, "/index.html", method="HEAD")
        self.assertEqual(s_head, 200)
        self.assertEqual(b_head, b"")
        self.assertGreater(int(h_head.get("Content-Length", "0")), 0)

        s_opt, h_opt, b_opt = self._req(self.port_a, "/api/verify-run", method="OPTIONS")
        self.assertEqual(s_opt, 204)
        self.assertEqual(b_opt, b"")
        self.assertIn("POST", h_opt.get("Allow", ""))

        s_fav, h_fav, b_fav = self._req(self.port_a, "/favicon.svg")
        self.assertEqual(s_fav, 200)
        self.assertEqual(h_fav.get("Content-Type"), "image/svg+xml")
        self.assertIn(b"<svg", b_fav)

    def test_path_traversal_and_percent_encoded_blocked(self) -> None:
        for bad_path in ("/../server/edge_server.py", "/%2e%2e/server/edge_server.py"):
            status, _, _ = self._req(self.port_a, bad_path)
            self.assertIn(status, (403, 404))

    def test_health_and_edge_info_forwarded_headers(self) -> None:
        s1, _, b1 = self._req(self.port_a, "/api/health")
        self.assertEqual(s1, 200)
        self.assertEqual(
            json.loads(b1),
            {
                "status": "ok",
                "node": "test-edge-a",
                "region": "lab-west",
                "stateless": True,
            },
        )

        s2, _, b2 = self._req(
            self.port_a,
            "/api/edge/info",
            headers={"X-Forwarded-For": "203.0.113.42, 10.0.0.1", "CF-IPCountry": "DE"},
        )
        self.assertEqual(s2, 200)
        info = json.loads(b2)
        self.assertEqual(info["node"], "test-edge-a")
        self.assertTrue(info["stateless"])
        self.assertEqual(info["client"]["country"], "DE")
        self.assertEqual(info["client"]["forwarded_ip"], "203.0.113.42")
        self.assertIn("cache", info)

    def test_daily_challenge_determinism_304_and_bad_date(self) -> None:
        s1, h1, b1 = self._req(self.port_a, "/api/challenge/daily?date=2026-11-27")
        s2, _, b2 = self._req(self.port_b, "/api/challenge/daily?date=2026-11-27")
        self.assertEqual(s1, 200)
        self.assertEqual(s2, 200)
        d1 = json.loads(b1)
        d2 = json.loads(b2)
        self.assertEqual(d1["seed"], d2["seed"])
        self.assertEqual(d1["district_name"], d2["district_name"])

        etag = h1.get("ETag")
        self.assertIsNotNone(etag)
        s_304, _, b_304 = self._req(
            self.port_a, "/api/challenge/daily?date=2026-11-27", headers={"If-None-Match": etag}
        )
        self.assertEqual(s_304, 304)
        self.assertEqual(b_304, b"")

        s_bad, _, _ = self._req(self.port_a, "/api/challenge/daily?date=bad-date")
        self.assertEqual(s_bad, 400)

    def test_verify_run_stateless_equivalence_and_error_cases(self) -> None:
        drops = [{"x": 0.0, "z": 0.0}, {"x": 0.1, "z": 0.0}, {"x": 0.0, "z": 0.05}]
        expected = verify_run({"seed": 99, "mode": "daily", "claimed_score": 0, "drops": drops})
        score = expected["server_score"]

        payload = json.dumps(
            {"seed": 99, "mode": "daily", "claimed_score": score, "drops": drops}
        ).encode("utf-8")

        sa, ha, ba = self._req(
            self.port_a,
            "/api/verify-run",
            method="POST",
            headers={"Content-Type": "application/json"},
            data=payload,
        )
        sb, _, bb = self._req(
            self.port_b,
            "/api/verify-run",
            method="POST",
            headers={"Content-Type": "application/json"},
            data=payload,
        )
        self.assertEqual(sa, 200)
        self.assertEqual(sb, 200)
        self.assertIn("verify;dur=", ha.get("Server-Timing", ""))
        ra = json.loads(ba)
        rb = json.loads(bb)
        self.assertTrue(ra["verified"])
        self.assertTrue(rb["verified"])
        self.assertEqual(ra["signature"], rb["signature"])

        tampered = json.dumps(
            {"seed": 99, "mode": "daily", "claimed_score": score + 500, "drops": drops}
        ).encode("utf-8")
        st, _, bt = self._req(
            self.port_a,
            "/api/verify-run",
            method="POST",
            headers={"Content-Type": "application/json"},
            data=tampered,
        )
        self.assertEqual(st, 200)
        self.assertFalse(json.loads(bt)["verified"])

        sm, _, _ = self._req(
            self.port_a,
            "/api/verify-run",
            method="POST",
            headers={"Content-Type": "application/json"},
            data=b"{not-json",
        )
        self.assertEqual(sm, 400)

        oversized = b"{" + b" " * (MAX_VERIFY_BODY_BYTES + 10) + b"}"
        so, _, _ = self._req(
            self.port_a,
            "/api/verify-run",
            method="POST",
            headers={"Content-Type": "application/json"},
            data=oversized,
        )
        self.assertEqual(so, 400)

        su, _, _ = self._req(self.port_a, "/api/unknown-endpoint")
        self.assertEqual(su, 404)

    def test_concurrent_requests_thread_safety(self) -> None:
        drops = [{"x": 0.0, "z": 0.0}, {"x": 0.0, "z": 0.0}]
        auth = verify_run({"seed": 12, "mode": "daily", "claimed_score": 0, "drops": drops})[
            "server_score"
        ]
        body = json.dumps(
            {"seed": 12, "mode": "daily", "claimed_score": auth, "drops": drops}
        ).encode("utf-8")

        def _worker(idx: int) -> bool:
            if idx % 2 == 0:
                status, _, _ = self._req(self.port_a, "/shared/constants.json")
                return status == 200
            status, _, resp_bytes = self._req(
                self.port_a,
                "/api/verify-run",
                method="POST",
                headers={"Content-Type": "application/json"},
                data=body,
            )
            return status == 200 and json.loads(resp_bytes)["verified"] is True

        with concurrent.futures.ThreadPoolExecutor(max_workers=20) as pool:
            results = list(pool.map(_worker, range(40)))
        self.assertTrue(all(results))


if __name__ == "__main__":
    unittest.main()
