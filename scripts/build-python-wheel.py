#!/usr/bin/env python3
"""Pure-stdlib PEP 427 wheel builder for the zero-dependency `interleaf` Python package.

Produces universal `py3-none-<platform>` wheels wrapping `libinterleaf_ffi.{dylib,so}` /
`interleaf_ffi.dll` via `ctypes` (compatible with Python 3.9–3.15+ and PyPy with zero
external build or runtime dependencies).
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import platform
import re
import subprocess
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PKG_DIR = ROOT / "packages" / "python"
FIXED_ZIP_TIME = (2026, 1, 1, 0, 0, 0)


def read_pyproject_version() -> str:
    text = (PKG_DIR / "pyproject.toml").read_text(encoding="utf-8")
    m = re.search(r'^version\s*=\s*"([^"]+)"', text, flags=re.MULTILINE)
    if not m:
        raise RuntimeError("Could not parse version from packages/python/pyproject.toml")
    return m.group(1)


def detect_linux_glibc_version(lib_path: Path) -> tuple[int, int]:
    """Inspect ELF version requirements so the PEP 600 manylinux tag is always truthful."""
    try:
        proc = subprocess.run(
            ["readelf", "-V", str(lib_path)],
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode == 0:
            versions = [
                (int(maj), int(min_))
                for maj, min_ in re.findall(r"Name:\s+GLIBC_(\d+)\.(\d+)", proc.stdout)
            ]
            if versions:
                return max((2, 17), max(versions))
    except OSError:
        pass
    return (2, 17)


def default_plat_tag(lib_path: Path | None = None) -> str:
    machine = platform.machine().lower()
    if sys.platform == "darwin":
        if machine in ("arm64", "aarch64"):
            return "macosx_11_0_arm64"
        return "macosx_10_15_x86_64"
    if sys.platform == "win32":
        if machine in ("arm64", "aarch64"):
            return "win_arm64"
        return "win_amd64"
    arch = "aarch64" if machine in ("aarch64", "arm64") else "x86_64"
    maj, min_ = detect_linux_glibc_version(lib_path) if lib_path and lib_path.is_file() else (2, 17)
    return f"manylinux_{maj}_{min_}_{arch}"


def default_native_lib() -> Path:
    target_release = ROOT / "crates" / "target" / "release"
    if sys.platform == "darwin":
        return target_release / "libinterleaf_ffi.dylib"
    if sys.platform == "win32":
        return target_release / "interleaf_ffi.dll"
    return target_release / "libinterleaf_ffi.so"


def build_metadata(version: str, readme: str) -> bytes:
    lines = [
        "Metadata-Version: 2.4",
        "Name: interleaf-core",
        f"Version: {version}",
        "Summary: Zero-dependency native Python bindings for the single-source Rust Interleaf (.leaf) Scripture study engine.",
        "Author: Dylan Shade",
        "License-Expression: MIT",
        "License-File: LICENSE",
        "Requires-Python: >=3.9",
        "Keywords: bible,scripture,interleaf,leaf,annotations,v11n,rust,ffi",
        "Project-URL: Homepage, https://interleaf.bible",
        "Project-URL: Documentation, https://interleaf.bible/docs/automate/build-a-client",
        "Project-URL: Repository, https://github.com/dpshde/interleaf",
        "Project-URL: Issues, https://github.com/dpshde/interleaf/issues",
        "Classifier: Development Status :: 4 - Beta",
        "Classifier: Intended Audience :: Developers",
        "Classifier: License :: OSI Approved :: MIT License",
        "Classifier: Operating System :: MacOS",
        "Classifier: Operating System :: Microsoft :: Windows",
        "Classifier: Operating System :: POSIX :: Linux",
        "Classifier: Programming Language :: Python :: 3",
        "Classifier: Programming Language :: Python :: 3.9",
        "Classifier: Programming Language :: Python :: 3.10",
        "Classifier: Programming Language :: Python :: 3.11",
        "Classifier: Programming Language :: Python :: 3.12",
        "Classifier: Programming Language :: Python :: 3.13",
        "Classifier: Programming Language :: Python :: 3.14",
        "Classifier: Programming Language :: Python :: Implementation :: CPython",
        "Classifier: Programming Language :: Python :: Implementation :: PyPy",
        "Classifier: Programming Language :: Rust",
        "Classifier: Typing :: Typed",
        "Description-Content-Type: text/markdown",
        "",
        readme,
    ]
    return "\n".join(lines).encode("utf-8")


def record_entry(arcname: str, data: bytes) -> str:
    digest = base64.urlsafe_b64encode(hashlib.sha256(data).digest()).rstrip(b"=").decode("ascii")
    return f"{arcname},sha256={digest},{len(data)}"


def write_zip_member(zf: zipfile.ZipFile, arcname: str, data: bytes, mode: int = 0o644) -> str:
    zi = zipfile.ZipInfo(filename=arcname, date_time=FIXED_ZIP_TIME)
    zi.compress_type = zipfile.ZIP_DEFLATED
    zi.external_attr = (mode & 0xFFFF) << 16
    zf.writestr(zi, data, compress_type=zipfile.ZIP_DEFLATED)
    return record_entry(arcname, data)


def assert_no_host_path_leaks(lib_path: Path, data: bytes) -> None:
    forbidden: list[bytes] = [b"/Users/"]
    home = str(Path.home())
    if home and len(home) > 4:
        forbidden.append(home.encode("utf-8", errors="ignore"))
    for needle in forbidden:
        if needle in data:
            raise RuntimeError(
                f"HOST PATH LEAK DETECTED in {lib_path.name}: found {needle!r}. "
                "Compile with RUSTFLAGS=\"--remap-path-prefix=$(rustc --print sysroot)=/rustc --remap-path-prefix=$HOME=/home/build\"."
            )


def build_wheel(lib_path: Path, plat_tag: str, out_dir: Path) -> Path:
    if not lib_path.is_file():
        raise FileNotFoundError(
            f"Native library not found: {lib_path}\n"
            "Build it first with: cargo build --release --manifest-path crates/Cargo.toml -p interleaf-ffi"
        )

    version = read_pyproject_version()
    out_dir.mkdir(parents=True, exist_ok=True)
    wheel_name = f"interleaf_core-{version}-py3-none-{plat_tag}.whl"
    wheel_path = out_dir / wheel_name
    dist_info = f"interleaf_core-{version}.dist-info"

    init_bytes = (PKG_DIR / "interleaf_core" / "__init__.py").read_bytes()
    typed_bytes = (PKG_DIR / "interleaf_core" / "py.typed").read_bytes()
    readme_text = (PKG_DIR / "README.md").read_text(encoding="utf-8")
    license_bytes = (PKG_DIR / "LICENSE").read_bytes()
    lib_bytes = lib_path.read_bytes()
    assert_no_host_path_leaks(lib_path, lib_bytes)

    metadata_bytes = build_metadata(version, readme_text)
    wheel_meta_bytes = (
        "Wheel-Version: 1.0\n"
        "Generator: interleaf-build-python-wheel\n"
        "Root-Is-Purelib: false\n"
        f"Tag: py3-none-{plat_tag}\n"
    ).encode("utf-8")

    records: list[str] = []
    with zipfile.ZipFile(wheel_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        records.append(write_zip_member(zf, "interleaf_core/__init__.py", init_bytes, 0o644))
        records.append(write_zip_member(zf, "interleaf_core/py.typed", typed_bytes, 0o644))
        records.append(write_zip_member(zf, f"interleaf_core/_native/{lib_path.name}", lib_bytes, 0o755))
        records.append(write_zip_member(zf, f"{dist_info}/METADATA", metadata_bytes, 0o644))
        records.append(write_zip_member(zf, f"{dist_info}/WHEEL", wheel_meta_bytes, 0o644))
        records.append(write_zip_member(zf, f"{dist_info}/licenses/LICENSE", license_bytes, 0o644))

        record_arcname = f"{dist_info}/RECORD"
        records.append(f"{record_arcname},,")
        write_zip_member(zf, record_arcname, ("\n".join(records) + "\n").encode("utf-8"), 0o644)

    return wheel_path


def main() -> int:
    parser = argparse.ArgumentParser(description="Build universal PEP 427 wheel for interleaf")
    parser.add_argument("--lib", type=Path, default=default_native_lib(), help="Path to libinterleaf_ffi.{dylib,so,dll}")
    parser.add_argument("--plat-tag", default=None, help="PEP 425/600 platform tag (auto-detected if omitted)")
    parser.add_argument("--out-dir", type=Path, default=PKG_DIR / "dist", help="Output directory for .whl")
    args = parser.parse_args()

    plat_tag = args.plat_tag or default_plat_tag(args.lib)
    wheel_path = build_wheel(args.lib, plat_tag, args.out_dir)
    size_kb = wheel_path.stat().st_size / 1024.0
    print(f"Built {wheel_path} ({size_kb:.1f} KB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
