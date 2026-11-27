"""Zero-dependency final release builder for Pastel Skyline.

Packages three verified, upload-ready cloud distribution bundles into ``dist/``:
1. ``pastel-skyline-self-hosted`` (.tar.gz + directory): Python edge server + Docker + Caddy
2. ``pastel-skyline-cloudflare-worker`` (.zip + directory): Cloudflare Worker + Wrangler + public/
3. ``pastel-skyline-static-cdn`` (.zip + directory): Static SPA + shared constants + _headers

Generates ``dist/build-manifest.json`` and ``dist/SHA256SUMS.txt``.
"""

from __future__ import annotations

import argparse
import datetime as _dt
import hashlib
import json
import os
import shutil
import subprocess
import tarfile
import zipfile
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
APP_VERSION = "1.0.0"


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def _git_short_sha() -> str:
    try:
        out = subprocess.check_output(
            ["git", "rev-parse", "--short", "HEAD"],
            cwd=ROOT_DIR,
            stderr=subprocess.DEVNULL,
            text=True,
        ).strip()
        return out or "unknown"
    except Exception:
        return "unknown"


def _ignore_pycache(_dir: str, names: list[str]) -> set[str]:
    return {n for n in names if n == "__pycache__" or n.endswith((".pyc", ".pyo"))}


def _count_files(directory: Path) -> int:
    return sum(1 for p in directory.rglob("*") if p.is_file())


def _create_tar_gz(source_dir: Path, archive_path: Path) -> None:
    with tarfile.open(archive_path, "w:gz") as tf:
        for item in sorted(source_dir.rglob("*")):
            arcname = f"{source_dir.name}/{item.relative_to(source_dir).as_posix()}"
            tf.add(item, arcname=arcname, recursive=False)


def _create_zip(source_dir: Path, archive_path: Path) -> None:
    with zipfile.ZipFile(archive_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for item in sorted(source_dir.rglob("*")):
            if item.is_file():
                arcname = f"{source_dir.name}/{item.relative_to(source_dir).as_posix()}"
                zf.write(item, arcname=arcname)


def build_self_hosted(out_dir: Path) -> tuple[Path, Path]:
    """Assemble the self-hosted Python + Docker + Caddy bundle."""
    target = out_dir / "pastel-skyline-self-hosted"
    target.mkdir(parents=True, exist_ok=True)

    shutil.copytree(ROOT_DIR / "server", target / "server", ignore=_ignore_pycache)
    shutil.copytree(ROOT_DIR / "web", target / "web")
    shutil.copytree(ROOT_DIR / "shared", target / "shared")

    caddy_dst = target / "deploy" / "caddy"
    caddy_dst.mkdir(parents=True, exist_ok=True)
    shutil.copy2(ROOT_DIR / "deploy" / "caddy" / "Caddyfile", caddy_dst / "Caddyfile")

    for fname in ("Dockerfile", "docker-compose.yml", ".env.example", "README.md", "LICENSE"):
        shutil.copy2(ROOT_DIR / fname, target / fname)

    archive = out_dir / "pastel-skyline-self-hosted.tar.gz"
    _create_tar_gz(target, archive)
    return target, archive


def build_cloudflare_worker(out_dir: Path) -> tuple[Path, Path]:
    """Assemble a standalone, upload-ready Cloudflare Workers bundle."""
    target = out_dir / "pastel-skyline-cloudflare-worker"
    target.mkdir(parents=True, exist_ok=True)

    shutil.copy2(ROOT_DIR / "deploy" / "cloudflare" / "worker.js", target / "worker.js")
    public_dir = target / "public"
    shutil.copytree(ROOT_DIR / "web", public_dir)
    shutil.copytree(ROOT_DIR / "shared", public_dir / "shared")

    wrangler_toml = (
        'name = "pastel-skyline-edge"\n'
        'main = "worker.js"\n'
        'compatibility_date = "2026-01-01"\n\n'
        "[assets]\n"
        'directory = "./public"\n'
        'binding = "ASSETS"\n\n'
        "[vars]\n"
        'EDGE_NODE_ID = "cf-worker"\n'
    )
    (target / "wrangler.toml").write_text(wrangler_toml, encoding="utf-8")
    shutil.copy2(ROOT_DIR / "LICENSE", target / "LICENSE")

    archive = out_dir / "pastel-skyline-cloudflare-worker.zip"
    _create_zip(target, archive)
    return target, archive


def build_static_cdn(out_dir: Path) -> tuple[Path, Path]:
    """Assemble a pure static CDN bundle with edge caching & CSP _headers."""
    target = out_dir / "pastel-skyline-static-cdn"
    shutil.copytree(ROOT_DIR / "web", target)
    shutil.copytree(ROOT_DIR / "shared", target / "shared")
    shutil.copy2(ROOT_DIR / "LICENSE", target / "LICENSE")

    headers_txt = (
        "/*\n"
        "  X-Content-Type-Options: nosniff\n"
        "  Referrer-Policy: no-referrer\n"
        "  Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self'; "
        "img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; "
        "base-uri 'self'; frame-ancestors 'none'\n\n"
        "/index.html\n"
        "  Cache-Control: public, max-age=60, must-revalidate\n\n"
        "/css/*\n"
        "  Cache-Control: public, max-age=3600, stale-while-revalidate=86400\n\n"
        "/js/*\n"
        "  Cache-Control: public, max-age=3600, stale-while-revalidate=86400\n\n"
        "/shared/*\n"
        "  Cache-Control: public, max-age=300, stale-while-revalidate=3600\n"
    )
    (target / "_headers").write_text(headers_txt, encoding="utf-8")

    archive = out_dir / "pastel-skyline-static-cdn.zip"
    _create_zip(target, archive)
    return target, archive


def run_build(out_dir: Path) -> dict:
    """Build all cloud bundles and write manifest + SHA-256 checksums."""
    if out_dir.exists():
        shutil.rmtree(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    builders = {
        "self_hosted": build_self_hosted,
        "cloudflare_worker": build_cloudflare_worker,
        "static_cdn": build_static_cdn,
    }

    targets_meta: dict[str, dict] = {}
    checksum_lines: list[str] = []

    for name, fn in builders.items():
        folder, archive = fn(out_dir)
        digest = _sha256_file(archive)
        size_bytes = archive.stat().st_size
        checksum_lines.append(f"{digest}  {archive.name}")
        targets_meta[name] = {
            "directory": folder.name,
            "archive": archive.name,
            "files": _count_files(folder),
            "size_bytes": size_bytes,
            "sha256": digest,
        }

    manifest = {
        "name": "pastel-skyline",
        "version": APP_VERSION,
        "git_sha": _git_short_sha(),
        "built_at_utc": _dt.datetime.now(_dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "targets": targets_meta,
    }
    manifest_path = out_dir / "build-manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    manifest_digest = _sha256_file(manifest_path)
    checksum_lines.append(f"{manifest_digest}  {manifest_path.name}")

    sums_path = out_dir / "SHA256SUMS.txt"
    sums_path.write_text("\n".join(checksum_lines) + "\n", encoding="utf-8")
    return manifest


def main() -> None:
    parser = argparse.ArgumentParser(description="Build Pastel Skyline cloud release bundles")
    parser.add_argument(
        "--out",
        default=str(ROOT_DIR / "dist"),
        help="Output directory for release artifacts (default: ./dist)",
    )
    args = parser.parse_args()
    out_dir = Path(os.path.abspath(args.out))
    manifest = run_build(out_dir)
    print(f"Built Pastel Skyline v{manifest['version']} ({manifest['git_sha']}) -> {out_dir}")
    for key, info in manifest["targets"].items():
        print(
            f"  - {key}: {info['archive']} ({info['size_bytes']} bytes, "
            f"{info['files']} files, sha256={info['sha256'][:12]}...)"
        )


if __name__ == "__main__":
    main()
