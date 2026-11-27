# Testing & Quality Assurance Guide

**Pastel Skyline** uses Python's built-in `unittest` framework so the entire verification suite runs with zero external test dependencies locally and in GitHub Actions CI.

---

## Running Tests

Run the full suite:

```bash
make test
# or:
python3 -m unittest discover -s tests -v
```

Run tests + build + archive verification together:

```bash
make check
```

---

## Test Suite Breakdown

| Module | Focus | Key Invariants Verified |
|---|---|---|
| [tests/test_physics.py](../tests/test_physics.py) | Physics, PRNG & Replay Verifier | Mulberry32 golden vectors matching JS; 100-case randomized slicing fuzz verifying `kept + cut == orig` (`1e-9`); outward debris direction & torque sign; Perfect snap & `3×` combo expansion cap; Cantilever CoM statics; Atrium `2×` & Terrace `+150` scoring; ground bounce energy decay; wind bounds across 1,000 floors; full 3-tower City Block (`36` floors) & 20-floor Daily replay verification; malformed/tampered replay rejection |
| [tests/test_edge_server.py](../tests/test_edge_server.py) | HTTP Edge Server & Concurrency | `AssetCache` `MISS → HIT`; SHA-256 `ETag` & `304 Not Modified`; negotiated `gzip`; `Server-Timing`, `CSP`, `X-Edge-Node`; `HEAD` & `OPTIONS` (`204`); `/favicon.svg`; raw & percent-encoded (`%2e%2e`) path traversal rejection; `/api/health`; `/api/edge/info` forwarded geo headers; `/api/challenge/daily` `304` & `400`; `/api/verify-run` stateless HMAC equivalence across 2 independent servers; `>64 KB` body rejection; 20-thread concurrent load test |
| [tests/test_frontend_integrity.py](../tests/test_frontend_integrity.py) | Cross-Language & UI Integrity | HTML asset resolution & zero inline script/style CSP compliance; exact parity between `shared/constants.json`, `web/js/physics.js`, and `deploy/cloudflare/worker.js`; PRNG hex constant parity across Python, Web JS, and Worker JS; `#ECEEF0` + pastel theme tokens; `toFixed(6)` quantization in `main.js`; orthonormal projection markers in `renderer3d.js`; complete keyboard guide documentation & handler coverage; balanced JS delimiters; valid README doc links |
| [tests/test_build_artifacts.py](../tests/test_build_artifacts.py) | Final Release Packaging (`dist/`) | End-to-end execution of `scripts/build.py` into a temp directory; presence of all 3 target folders & `.tar.gz`/`.zip` archives; `build-manifest.json` schema; `SHA256SUMS.txt` byte-level verification; extracting `pastel-skyline-self-hosted.tar.gz`, booting the extracted `server.edge_server` on a live localhost socket, and asserting `200 OK` + valid HMAC verification |

---

## Continuous Integration

[ci.yml](../.github/workflows/ci.yml) runs on every push and pull request to `main`:
1. Executes `python3 -m unittest discover -s tests -v`.
2. Builds `dist/` via `python3 scripts/build.py`.
3. Verifies `sha256sum -c dist/SHA256SUMS.txt`.
4. Uploads `dist/` as a downloadable GitHub Actions release artifact (`pastel-skyline-dist`).
