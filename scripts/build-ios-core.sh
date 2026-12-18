#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
CRATES_MANIFEST="$ROOT_DIR/crates/Cargo.toml"
HEADERS_DIR="$ROOT_DIR/crates/interleaf-ffi/include"
OUT_XCFRAMEWORK="$ROOT_DIR/ios/Frameworks/InterleafCore.xcframework"

USE_NIGHTLY_BUILD_STD=0
if command -v rustup >/dev/null 2>&1 \
  && rustup component list --toolchain nightly --installed 2>/dev/null | grep -q '^rust-src'; then
  USE_NIGHTLY_BUILD_STD=1
fi

build_target() {
  local target="$1"
  if [[ "$USE_NIGHTLY_BUILD_STD" -eq 1 ]]; then
    echo "Building interleaf-ffi for $target (nightly -Z build-std + panic_immediate_abort + no unwind tables)..."
    RUSTFLAGS="${RUSTFLAGS:-} -C force-unwind-tables=no" \
      cargo +nightly build --release \
        -Z build-std=std,panic_abort \
        -Z build-std-features=panic_immediate_abort \
        --manifest-path "$CRATES_MANIFEST" -p interleaf-ffi --target "$target"
  else
    echo "Building interleaf-ffi for $target (stable)..."
    RUSTFLAGS="${RUSTFLAGS:-} -C force-unwind-tables=no" \
      cargo build --release --manifest-path "$CRATES_MANIFEST" -p interleaf-ffi --target "$target"
  fi
}

build_target aarch64-apple-ios
build_target aarch64-apple-ios-sim

IOS_LIB="$ROOT_DIR/crates/target/aarch64-apple-ios/release/libinterleaf_ffi.a"
SIM_LIB="$ROOT_DIR/crates/target/aarch64-apple-ios-sim/release/libinterleaf_ffi.a"

mkdir -p "$(dirname "$OUT_XCFRAMEWORK")"
rm -rf "$OUT_XCFRAMEWORK"

xcodebuild -create-xcframework \
  -library "$IOS_LIB" -headers "$HEADERS_DIR" \
  -library "$SIM_LIB" -headers "$HEADERS_DIR" \
  -output "$OUT_XCFRAMEWORK"

echo "Built $OUT_XCFRAMEWORK"
du -sh "$OUT_XCFRAMEWORK"
