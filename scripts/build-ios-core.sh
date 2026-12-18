#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
CRATES_MANIFEST="$ROOT_DIR/crates/Cargo.toml"
HEADERS_DIR="$ROOT_DIR/crates/interleaf-ffi/include"
OUT_XCFRAMEWORK="$ROOT_DIR/ios/Frameworks/InterleafCore.xcframework"

echo "Building interleaf-ffi for iOS device (aarch64-apple-ios) and simulator (aarch64-apple-ios-sim)..."
cargo build --release --manifest-path "$CRATES_MANIFEST" -p interleaf-ffi --target aarch64-apple-ios
cargo build --release --manifest-path "$CRATES_MANIFEST" -p interleaf-ffi --target aarch64-apple-ios-sim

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
