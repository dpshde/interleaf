#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
CRATES_MANIFEST="$ROOT_DIR/crates/Cargo.toml"
TARGET_DIR="${CARGO_TARGET_DIR:-$ROOT_DIR/crates/target}"
HEADERS_DIR="$ROOT_DIR/crates/interleaf-ffi/include"
OUT_XCFRAMEWORK="$ROOT_DIR/ios/Frameworks/InterleafCore.xcframework"

SIM_ONLY=0
for arg in "$@"; do
  case "$arg" in
    --sim-only) SIM_ONLY=1 ;;
    *)
      echo "Unknown flag: $arg (supported: --sim-only)" >&2
      exit 1
      ;;
  esac
done

if [[ "$SIM_ONLY" -eq 1 ]]; then
  # Fast local Simulator build for `ios:test` / `ios:sim`:
  # Uses precompiled stable std + incremental dev profile (opt-level=1) + in-place XCFramework update (~2s).
  echo "Building interleaf-ffi for aarch64-apple-ios-sim (fast incremental simulator profile)..."
  CARGO_PROFILE_DEV_OPT_LEVEL=1 \
    CARGO_PROFILE_DEV_DEBUG=0 \
    cargo build --manifest-path "$CRATES_MANIFEST" -p interleaf-ffi --target aarch64-apple-ios-sim

  SIM_LIB="$TARGET_DIR/aarch64-apple-ios-sim/debug/libinterleaf_ffi.a"
  SIM_SLICE_DIR="$OUT_XCFRAMEWORK/ios-arm64-simulator"
  if [[ -d "$SIM_SLICE_DIR" && -f "$OUT_XCFRAMEWORK/Info.plist" ]]; then
    cp "$SIM_LIB" "$SIM_SLICE_DIR/libinterleaf_ffi.a"
    cp "$HEADERS_DIR/"* "$SIM_SLICE_DIR/Headers/"
    echo "Updated simulator slice in-place: $SIM_SLICE_DIR/libinterleaf_ffi.a"
  else
    mkdir -p "$(dirname "$OUT_XCFRAMEWORK")"
    rm -rf "$OUT_XCFRAMEWORK"
    xcodebuild -create-xcframework \
      -library "$SIM_LIB" -headers "$HEADERS_DIR" \
      -output "$OUT_XCFRAMEWORK"
    echo "Built simulator-only $OUT_XCFRAMEWORK"
  fi
  exit 0
fi

USE_NIGHTLY_BUILD_STD=0
if command -v rustup >/dev/null 2>&1 \
  && rustup component list --toolchain nightly --installed 2>/dev/null | grep -q '^rust-src'; then
  USE_NIGHTLY_BUILD_STD=1
fi

build_target() {
  local target="$1"
  local remap="--remap-path-prefix=$(rustc --print sysroot)=/rustc --remap-path-prefix=$HOME=/home/build --remap-path-prefix=$ROOT_DIR=/interleaf"
  if [[ "$USE_NIGHTLY_BUILD_STD" -eq 1 ]]; then
    echo "Building interleaf-ffi for $target (nightly -Z build-std + panic_immediate_abort + no unwind tables)..."
    RUSTFLAGS="${RUSTFLAGS:-} $remap -C force-unwind-tables=no" \
      cargo +nightly build --release \
        -Z build-std=std,panic_abort \
        -Z build-std-features=panic_immediate_abort \
        --manifest-path "$CRATES_MANIFEST" -p interleaf-ffi --target "$target"
  else
    echo "Building interleaf-ffi for $target (stable)..."
    RUSTFLAGS="${RUSTFLAGS:-} $remap -C force-unwind-tables=no" \
      cargo build --release --manifest-path "$CRATES_MANIFEST" -p interleaf-ffi --target "$target"
  fi
}

build_target aarch64-apple-ios
build_target aarch64-apple-ios-sim

IOS_LIB="$TARGET_DIR/aarch64-apple-ios/release/libinterleaf_ffi.a"
SIM_LIB="$TARGET_DIR/aarch64-apple-ios-sim/release/libinterleaf_ffi.a"

mkdir -p "$(dirname "$OUT_XCFRAMEWORK")"
rm -rf "$OUT_XCFRAMEWORK"

xcodebuild -create-xcframework \
  -library "$IOS_LIB" -headers "$HEADERS_DIR" \
  -library "$SIM_LIB" -headers "$HEADERS_DIR" \
  -output "$OUT_XCFRAMEWORK"

echo "Built $OUT_XCFRAMEWORK"
du -sh "$OUT_XCFRAMEWORK"
