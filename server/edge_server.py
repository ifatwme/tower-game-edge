"""Zero-dependency self-hosted stateless edge server for Pastel Skyline.

Implements real edge primitives locally on standard-library Python:
- In-memory immutable/revalidated static asset cache with SHA-256 ETags
- HTTP 304 conditional responses (If-None-Match)
- Negotiated gzip compression (Vary: Accept-Encoding)
- Server-Timing, X-Edge-Cache (HIT/MISS), X-Edge-Node, X-Edge-Region headers
- Stateless deterministic Daily Challenge and HMAC-SHA256 Replay Verification
"""

from __future__ import annotations

import gzip
import hashlib
import hmac
import json
import mimetypes
import os
import threading
import time
from dataclasses import dataclass
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, unquote, urlparse

from server.game_physics import get_daily_challenge, verify_run

ROOT_DIR = Path(__file__).resolve().parent.parent
WEB_DIR = ROOT_DIR / "web"
SHARED_DIR = ROOT_DIR / "shared"

MAX_VERIFY_BODY_BYTES = 64 * 1024  # 64 KB guard against oversized payloads

_EXTRA_MIME_TYPES = {
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
}

_CSP_POLICY = (
    "default-src 'self'; "
    "script-src 'self'; "
    "style-src 'self'; "
    "img-src 'self' data:; "
    "connect-src 'self'; "
    "font-src 'self'; "
    "object-src 'none'; "
    "base-uri 'self'; "
    "frame-ancestors 'none'"
)


@dataclass(frozen=True)
class CachedAsset:
    """Immutable snapshot of a cached static asset."""

    raw: bytes
    gzipped: bytes
    etag: str
    content_type: str
    cache_control: str


class AssetCache:
    """Thread-safe in-memory edge cache for static web and shared files."""

    def __init__(self, web_dir: Path = WEB_DIR, shared_dir: Path = SHARED_DIR) -> None:
        self.web_dir = web_dir.resolve()
        self.shared_dir = shared_dir.resolve()
        self._lock = threading.Lock()
        self._entries: dict[str, CachedAsset] = {}
        self.hits = 0
        self.misses = 0

    def _resolve_target(self, url_path: str) -> tuple[Path, str] | None:
        clean_path = unquote(url_path.split("?", 1)[0].split("#", 1)[0])
        if clean_path == "/":
            clean_path = "/index.html"

        if clean_path == "/shared/constants.json":
            base_dir = self.shared_dir
            rel = "constants.json"
            cache_control = "public, max-age=300, stale-while-revalidate=3600"
        else:
            if ".." in clean_path.replace("\\", "/").split("/"):
                return None
            base_dir = self.web_dir
            rel = clean_path.lstrip("/")
            if clean_path.endswith(".html"):
                cache_control = "public, max-age=60, must-revalidate"
            else:
                cache_control = "public, max-age=3600, stale-while-revalidate=86400"

        candidate = (base_dir / rel).resolve()
        try:
            candidate.relative_to(base_dir)
        except ValueError:
            return None

        if not candidate.is_file():
            return None
        return candidate, cache_control

    def get(self, url_path: str) -> tuple[CachedAsset | None, str]:
        """Return ``(asset, cache_status)`` where cache_status is ``HIT`` or ``MISS``."""
        key = "/index.html" if url_path == "/" else url_path
        with self._lock:
            cached = self._entries.get(key)
            if cached is not None:
                self.hits += 1
                return cached, "HIT"

        resolved = self._resolve_target(url_path)
        if resolved is None:
            return None, "MISS"

        file_path, cache_control = resolved
        raw = file_path.read_bytes()
        digest = hashlib.sha256(raw).hexdigest()[:24]
        etag = f'"{digest}"'
        gzipped = gzip.compress(raw, compresslevel=6)
        suffix = file_path.suffix.lower()
        content_type = _EXTRA_MIME_TYPES.get(
            suffix,
            mimetypes.guess_type(file_path.name)[0] or "application/octet-stream",
        )
        asset = CachedAsset(
            raw=raw,
            gzipped=gzipped,
            etag=etag,
            content_type=content_type,
            cache_control=cache_control,
        )

        with self._lock:
            self._entries[key] = asset
            self.misses += 1
        return asset, "MISS"

    def stats(self) -> dict[str, int]:
        """Return cache telemetry counts."""
        with self._lock:
            return {
                "entries": len(self._entries),
                "hits": self.hits,
                "misses": self.misses,
            }


def sign_verification_result(result: dict[str, Any], secret: bytes) -> str:
    """Compute canonical HMAC-SHA256 hex digest over the verification payload."""
    canonical = json.dumps(
        {
            "verified": result["verified"],
            "server_score": result["server_score"],
            "claimed_score": result["claimed_score"],
            "floors_placed": result["floors_placed"],
            "perfect_count": result["perfect_count"],
            "max_combo": result["max_combo"],
        },
        separators=(",", ":"),
        sort_keys=True,
    ).encode("utf-8")
    return hmac.new(secret, canonical, hashlib.sha256).hexdigest()


class EdgeConfig:
    """Immutable stateless configuration for an edge server instance."""

    def __init__(
        self,
        node_id: str | None = None,
        region: str | None = None,
        hmac_secret: str | None = None,
        web_dir: Path = WEB_DIR,
        shared_dir: Path = SHARED_DIR,
    ) -> None:
        self.node_id = node_id or os.environ.get("EDGE_NODE_ID", "self-hosted-01")
        self.region = region or os.environ.get("EDGE_REGION", "local-lan")
        secret_str = hmac_secret or os.environ.get(
            "EDGE_HMAC_SECRET", "pastel-skyline-dev-stateless-hmac-key"
        )
        self.hmac_secret = secret_str.encode("utf-8")
        self.cache = AssetCache(web_dir=web_dir, shared_dir=shared_dir)
        self.started_at = time.time()


class EdgeHTTPServer(ThreadingHTTPServer):
    """Threaded HTTP server carrying stateless edge configuration."""

    daemon_threads = True
    allow_reuse_address = True

    def __init__(self, server_address: tuple[str, int], config: EdgeConfig) -> None:
        self.edge_config = config
        super().__init__(server_address, EdgeRequestHandler)


class EdgeRequestHandler(BaseHTTPRequestHandler):
    """HTTP/1.1 handler for static edge assets and stateless verification APIs."""

    server: EdgeHTTPServer
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        # Suppress noisy default stderr logging during tests unless EDGE_DEBUG=1
        if os.environ.get("EDGE_DEBUG") == "1":
            super().log_message(format, *args)

    def _accepts_gzip(self) -> bool:
        enc = self.headers.get("Accept-Encoding", "")
        return "gzip" in enc.lower()

    def _add_common_headers(
        self,
        *,
        content_type: str,
        content_length: int,
        cache_control: str,
        edge_cache: str,
        server_timing: str,
        etag: str | None = None,
        gzipped: bool = False,
        vary_encoding: bool = True,
    ) -> None:
        cfg = self.server.edge_config
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(content_length))
        self.send_header("Cache-Control", cache_control)
        self.send_header("X-Edge-Cache", edge_cache)
        self.send_header("X-Edge-Node", cfg.node_id)
        self.send_header("X-Edge-Region", cfg.region)
        self.send_header("Server-Timing", server_timing)
        self.send_header("Content-Security-Policy", _CSP_POLICY)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        if vary_encoding:
            self.send_header("Vary", "Accept-Encoding")
        if etag is not None:
            self.send_header("ETag", etag)
        if gzipped:
            self.send_header("Content-Encoding", "gzip")

    def _send_json(
        self,
        status: int,
        payload: dict[str, Any],
        *,
        cache_control: str = "no-store",
        edge_cache: str = "BYPASS",
        etag: str | None = None,
        t0: float | None = None,
        extra_timing: str | None = None,
    ) -> None:
        raw = json.dumps(payload, separators=(",", ":")).encode("utf-8")
        if etag is not None and self.headers.get("If-None-Match") == etag:
            dur_ms = (time.perf_counter() - (t0 or time.perf_counter())) * 1000.0
            timing = f"edge;dur={dur_ms:.2f}"
            self.send_response(HTTPStatus.NOT_MODIFIED)
            self._add_common_headers(
                content_type="application/json; charset=utf-8",
                content_length=0,
                cache_control=cache_control,
                edge_cache=edge_cache,
                server_timing=timing,
                etag=etag,
            )
            self.end_headers()
            return

        use_gzip = self._accepts_gzip() and len(raw) >= 128
        body = gzip.compress(raw, compresslevel=6) if use_gzip else raw
        dur_ms = (time.perf_counter() - (t0 or time.perf_counter())) * 1000.0
        timing = f"edge;dur={dur_ms:.2f}"
        if extra_timing:
            timing = f"{timing}, {extra_timing}"

        self.send_response(status)
        self._add_common_headers(
            content_type="application/json; charset=utf-8",
            content_length=len(body),
            cache_control=cache_control,
            edge_cache=edge_cache,
            server_timing=timing,
            etag=etag,
            gzipped=use_gzip,
        )
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _handle_static(self, path: str, t0: float) -> None:
        cfg = self.server.edge_config
        asset, cache_status = cfg.cache.get(path)
        if asset is None:
            self._send_json(
                HTTPStatus.NOT_FOUND,
                {"error": "Not found", "path": path},
                t0=t0,
            )
            return

        dur_ms = (time.perf_counter() - t0) * 1000.0
        timing = f"edge;dur={dur_ms:.2f}"

        if self.headers.get("If-None-Match") == asset.etag:
            self.send_response(HTTPStatus.NOT_MODIFIED)
            self._add_common_headers(
                content_type=asset.content_type,
                content_length=0,
                cache_control=asset.cache_control,
                edge_cache=cache_status,
                server_timing=timing,
                etag=asset.etag,
            )
            self.end_headers()
            return

        use_gzip = self._accepts_gzip()
        body = asset.gzipped if use_gzip else asset.raw
        self.send_response(HTTPStatus.OK)
        self._add_common_headers(
            content_type=asset.content_type,
            content_length=len(body),
            cache_control=asset.cache_control,
            edge_cache=cache_status,
            server_timing=timing,
            etag=asset.etag,
            gzipped=use_gzip,
        )
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def do_HEAD(self) -> None:
        self.do_GET()

    def do_OPTIONS(self) -> None:
        cfg = self.server.edge_config
        self.send_response(HTTPStatus.NO_CONTENT)
        self.send_header("Allow", "GET, HEAD, POST, OPTIONS")
        self.send_header("Cache-Control", "public, max-age=3600")
        self.send_header("X-Edge-Node", cfg.node_id)
        self.send_header("X-Edge-Region", cfg.region)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self) -> None:
        t0 = time.perf_counter()
        parsed = urlparse(self.path)
        path = parsed.path
        cfg = self.server.edge_config

        if path == "/api/health":
            self._send_json(
                HTTPStatus.OK,
                {
                    "status": "ok",
                    "node": cfg.node_id,
                    "region": cfg.region,
                    "stateless": True,
                },
                t0=t0,
            )
            return

        if path == "/api/edge/info":
            forwarded_for = self.headers.get("X-Forwarded-For", "").split(",")[0].strip()
            country = (
                self.headers.get("CF-IPCountry")
                or self.headers.get("X-Edge-Country")
                or "LOCAL"
            )
            self._send_json(
                HTTPStatus.OK,
                {
                    "node": cfg.node_id,
                    "region": cfg.region,
                    "runtime": "python-self-hosted-edge",
                    "stateless": True,
                    "uptime_seconds": round(time.time() - cfg.started_at, 2),
                    "cache": cfg.cache.stats(),
                    "client": {
                        "country": country,
                        "forwarded_ip": forwarded_for or self.client_address[0],
                    },
                    "timestamp": int(time.time()),
                },
                t0=t0,
            )
            return

        if path == "/api/challenge/daily":
            query = parse_qs(parsed.query)
            date_param = query.get("date", [None])[0]
            try:
                challenge = get_daily_challenge(date_param)
            except ValueError as exc:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)}, t0=t0)
                return

            payload = {
                **challenge,
                "edge_node": cfg.node_id,
                "edge_region": cfg.region,
            }
            raw = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
            etag = f'"daily-{hashlib.sha256(raw).hexdigest()[:16]}"'
            self._send_json(
                HTTPStatus.OK,
                payload,
                cache_control="public, max-age=3600, stale-while-revalidate=86400",
                edge_cache="HIT",
                etag=etag,
                t0=t0,
            )
            return

        if path.startswith("/api/"):
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Unknown API route"}, t0=t0)
            return

        self._handle_static(path, t0)

    def do_POST(self) -> None:
        t0 = time.perf_counter()
        parsed = urlparse(self.path)
        if parsed.path != "/api/verify-run":
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Unknown API route"}, t0=t0)
            return

        try:
            content_length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid Content-Length"}, t0=t0)
            return

        if content_length <= 0 or content_length > MAX_VERIFY_BODY_BYTES:
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"error": f"Body size must be between 1 and {MAX_VERIFY_BODY_BYTES} bytes"},
                t0=t0,
            )
            return

        raw_body = self.rfile.read(content_length)
        try:
            payload = json.loads(raw_body.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Malformed JSON payload"}, t0=t0)
            return

        verify_t0 = time.perf_counter()
        try:
            result = verify_run(payload)
        except ValueError as exc:
            self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)}, t0=t0)
            return
        verify_ms = (time.perf_counter() - verify_t0) * 1000.0

        cfg = self.server.edge_config
        signature = sign_verification_result(result, cfg.hmac_secret)
        response_payload = {
            **result,
            "signature": signature,
            "edge_node": cfg.node_id,
            "edge_region": cfg.region,
            "stateless": True,
        }
        self._send_json(
            HTTPStatus.OK,
            response_payload,
            t0=t0,
            extra_timing=f"verify;dur={verify_ms:.2f}",
        )


def create_server(
    host: str = "127.0.0.1",
    port: int = 8787,
    config: EdgeConfig | None = None,
) -> EdgeHTTPServer:
    """Create a configured ``EdgeHTTPServer`` ready to ``serve_forever()``."""
    return EdgeHTTPServer((host, port), config or EdgeConfig())


def main() -> None:
    host = os.environ.get("HOST", "0.0.0.0")
    port = int(os.environ.get("PORT", "8787"))
    server = create_server(host=host, port=port)
    cfg = server.edge_config
    print(
        f"Pastel Skyline Edge Server listening on http://{host}:{port} "
        f"(node={cfg.node_id}, region={cfg.region}, stateless=true)",
        flush=True,
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down edge server...", flush=True)
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
