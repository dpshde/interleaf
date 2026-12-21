#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
CRATES_MANIFEST="$ROOT_DIR/crates/Cargo.toml"
TARGET_DIR="${CARGO_TARGET_DIR:-$ROOT_DIR/crates/target}"
HEADERS_DIR="$ROOT_DIR/crates/interleaf-ffi/include"
OUT_XCFRAMEWORK="$ROOT_DIR/packages/swift/InterleafCore.xcframework"
DIST_DIR="$ROOT_DIR/packages/swift/dist"

MODE="release"
for arg in "$@"; do
  case "$arg" in
    --local) MODE="local" ;;
    --release) MODE="release" ;;
    *)
      echo "Unknown flag: $arg (supported: --local, --release)" >&2
      exit 1
      ;;
  esac
done

has_target() {
  rustup target list --installed 2>/dev/null | grep -qx "$1"
}

REMAP_FLAGS="--remap-path-prefix=$(rustc --print sysroot)=/rustc --remap-path-prefix=$HOME=/home/build --remap-path-prefix=$ROOT_DIR=/interleaf"

check_no_host_path_leak() {
  local bin="$1"
  if LC_ALL=C grep -qF "/Users/" "$bin" || { [[ -n "${HOME:-}" ]] && LC_ALL=C grep -qF "$HOME" "$bin"; }; then
    echo "HOST PATH LEAK DETECTED in $bin (re-run with --remap-path-prefix)" >&2
    exit 1
  fi
}

if [[ "$MODE" == "local" ]]; then
  HOST_ARCH="$(uname -m)"
  if [[ "$HOST_ARCH" == "arm64" ]]; then
    MAC_TARGET="aarch64-apple-darwin"
  else
    MAC_TARGET="x86_64-apple-darwin"
  fi
  MAC_TDIR="$TARGET_DIR/swift-$MAC_TARGET"
  echo "Building interleaf-ffi staticlib for $MAC_TARGET (fast local SwiftPM test XCFramework)..."
  CARGO_PROFILE_RELEASE_LTO=thin \
  CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16 \
  RUSTFLAGS="${RUSTFLAGS:-} $REMAP_FLAGS -C force-unwind-tables=no" \
    cargo rustc --release --manifest-path "$CRATES_MANIFEST" -p interleaf-ffi --lib --crate-type staticlib \
      --target "$MAC_TARGET" --target-dir "$MAC_TDIR"
  MAC_LIB="$MAC_TDIR/$MAC_TARGET/release/libinterleaf_ffi.a"
  check_no_host_path_leak "$MAC_LIB"
  rm -rf "$OUT_XCFRAMEWORK"
  xcodebuild -create-xcframework \
    -library "$MAC_LIB" -headers "$HEADERS_DIR" \
    -output "$OUT_XCFRAMEWORK"
  echo "Built local SwiftPM XCFramework: $OUT_XCFRAMEWORK"
  exit 0
fi

# Universal Apple Release XCFramework: parallelize all installed Apple slices with per-target --target-dir
TMP_STAGE="$(mktemp -d)"
trap 'rm -rf "$TMP_STAGE"' EXIT

TARGETS=("aarch64-apple-ios" "aarch64-apple-ios-sim" "aarch64-apple-darwin")
HAS_X86_IOS=0
HAS_X86_MAC=0
if has_target x86_64-apple-ios; then
  TARGETS+=("x86_64-apple-ios")
  HAS_X86_IOS=1
fi
if has_target x86_64-apple-darwin; then
  TARGETS+=("x86_64-apple-darwin")
  HAS_X86_MAC=1
fi

HOST_ARCH="$(uname -m)"
if [[ "$HOST_ARCH" == "arm64" ]]; then
  HOST_TARGET="aarch64-apple-darwin"
else
  HOST_TARGET="x86_64-apple-darwin"
fi

build_apple_target() {
  local target="$1"
  local tdir="$TARGET_DIR/swift-$target"
  if [[ "$target" == "$HOST_TARGET" ]]; then
    # Host macOS slice builds both staticlib (for XCFramework) and cdylib (reused by ffi:host / check:python).
    echo "Building interleaf-ffi for $target (release thin-LTO staticlib+cdylib, parallel target-dir)..."
    CARGO_PROFILE_RELEASE_LTO=thin \
    CARGO_PROFILE_RELEASE_CODEGEN_UNITS=4 \
    RUSTFLAGS="${RUSTFLAGS:-} $REMAP_FLAGS -C force-unwind-tables=no" \
      cargo build --release --manifest-path "$CRATES_MANIFEST" -p interleaf-ffi \
        --target "$target" --target-dir "$tdir"
  else
    # Non-host Apple slices only ship staticlib inside the XCFramework (skip unused cdylib link).
    echo "Building interleaf-ffi for $target (release thin-LTO staticlib, parallel target-dir)..."
    CARGO_PROFILE_RELEASE_LTO=thin \
    CARGO_PROFILE_RELEASE_CODEGEN_UNITS=4 \
    RUSTFLAGS="${RUSTFLAGS:-} $REMAP_FLAGS -C force-unwind-tables=no" \
      cargo rustc --release --manifest-path "$CRATES_MANIFEST" -p interleaf-ffi --lib --crate-type staticlib \
        --target "$target" --target-dir "$tdir"
  fi
  check_no_host_path_leak "$tdir/$target/release/libinterleaf_ffi.a"
}

pids=()
for target in "${TARGETS[@]}"; do
  (build_apple_target "$target") &
  pids+=("$!")
done

build_failed=0
for pid in "${pids[@]}"; do
  if ! wait "$pid"; then
    build_failed=1
  fi
done
if [[ "$build_failed" -ne 0 ]]; then
  echo "One or more Apple target builds failed." >&2
  exit 1
fi

IOS_LIB="$TARGET_DIR/swift-aarch64-apple-ios/aarch64-apple-ios/release/libinterleaf_ffi.a"

if [[ "$HAS_X86_IOS" -eq 1 ]]; then
  mkdir -p "$TMP_STAGE/ios-sim"
  lipo -create \
    "$TARGET_DIR/swift-aarch64-apple-ios-sim/aarch64-apple-ios-sim/release/libinterleaf_ffi.a" \
    "$TARGET_DIR/swift-x86_64-apple-ios/x86_64-apple-ios/release/libinterleaf_ffi.a" \
    -output "$TMP_STAGE/ios-sim/libinterleaf_ffi.a"
  SIM_LIB="$TMP_STAGE/ios-sim/libinterleaf_ffi.a"
else
  SIM_LIB="$TARGET_DIR/swift-aarch64-apple-ios-sim/aarch64-apple-ios-sim/release/libinterleaf_ffi.a"
fi

if [[ "$HAS_X86_MAC" -eq 1 ]]; then
  mkdir -p "$TMP_STAGE/macos"
  lipo -create \
    "$TARGET_DIR/swift-aarch64-apple-darwin/aarch64-apple-darwin/release/libinterleaf_ffi.a" \
    "$TARGET_DIR/swift-x86_64-apple-darwin/x86_64-apple-darwin/release/libinterleaf_ffi.a" \
    -output "$TMP_STAGE/macos/libinterleaf_ffi.a"
  MAC_LIB="$TMP_STAGE/macos/libinterleaf_ffi.a"
else
  MAC_LIB="$TARGET_DIR/swift-aarch64-apple-darwin/aarch64-apple-darwin/release/libinterleaf_ffi.a"
fi

rm -rf "$OUT_XCFRAMEWORK"
xcodebuild -create-xcframework \
  -library "$IOS_LIB" -headers "$HEADERS_DIR" \
  -library "$SIM_LIB" -headers "$HEADERS_DIR" \
  -library "$MAC_LIB" -headers "$HEADERS_DIR" \
  -output "$OUT_XCFRAMEWORK"

mkdir -p "$DIST_DIR"
ZIP_PATH="$DIST_DIR/InterleafCore.xcframework.zip"
rm -f "$ZIP_PATH" "$ZIP_PATH.sha256"

# Normalize timestamps before zipping for reproducible checksums
find "$OUT_XCFRAMEWORK" -exec touch -t 202601010000 {} +
(cd "$(dirname "$OUT_XCFRAMEWORK")" && zip -X -q -r "$ZIP_PATH" "$(basename "$OUT_XCFRAMEWORK")")

CHECKSUM="$(swift package compute-checksum "$ZIP_PATH")"
printf "%s  InterleafCore.xcframework.zip\n" "$CHECKSUM" > "$ZIP_PATH.sha256"

# Reuse the freshly compiled host macOS cdylib for `ffi:host` / `check:python`
# so local releases never compile `interleaf-ffi` twice for the same host target.
HOST_DYLIB="$TARGET_DIR/swift-$HOST_TARGET/$HOST_TARGET/release/libinterleaf_ffi.dylib"
if [[ -f "$HOST_DYLIB" ]]; then
  check_no_host_path_leak "$HOST_DYLIB"
  mkdir -p "$TARGET_DIR/release"
  cp "$HOST_DYLIB" "$TARGET_DIR/release/libinterleaf_ffi.dylib"
  date -u +"%Y-%m-%dT%H:%M:%SZ" > "$TARGET_DIR/release/.ffi-host.stamp"
fi

echo "Built $ZIP_PATH ($(du -h "$ZIP_PATH" | awk '{print $1}'))"
echo "SwiftPM checksum: $CHECKSUM"
