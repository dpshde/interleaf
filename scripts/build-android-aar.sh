#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ANDROID_DIR="$ROOT_DIR/packages/android"
CRATES_MANIFEST="$ROOT_DIR/crates/Cargo.toml"
TARGET_DIR="${CARGO_TARGET_DIR:-$ROOT_DIR/crates/target}"
HEADERS_DIR="$ROOT_DIR/crates/interleaf-ffi/include"
JNI_C="$ANDROID_DIR/jni/interleaf_jni.c"
KOTLIN_SRC="$ANDROID_DIR/src/main/kotlin/bible/interleaf/InterleafCore.kt"
DIST_DIR="$ANDROID_DIR/dist"
API_LEVEL="${ANDROID_API_LEVEL:-24}"

CHECK_C_ONLY=0
CHECK_KOTLIN_ONLY=0
for arg in "$@"; do
  case "$arg" in
    --check-c) CHECK_C_ONLY=1 ;;
    --check-kotlin) CHECK_KOTLIN_ONLY=1 ;;
    *)
      echo "Unknown flag: $arg (supported: --check-c, --check-kotlin)" >&2
      exit 1
      ;;
  esac
done

# Lightweight Kotlin API compile check against android.jar (runs in ~2s on CI without NDK Rust cross-compile)
if [[ "$CHECK_KOTLIN_ONLY" -eq 1 ]]; then
  ANDROID_JAR="${ANDROID_JAR:-}"
  if [[ -z "$ANDROID_JAR" && -n "${ANDROID_HOME:-}" && -d "$ANDROID_HOME/platforms" ]]; then
    ANDROID_JAR="$(ls -1 "$ANDROID_HOME/platforms/"android-*/android.jar 2>/dev/null | sort -V | tail -n1 || true)"
  fi
  if [[ -z "$ANDROID_JAR" || ! -f "$ANDROID_JAR" ]] || ! command -v kotlinc >/dev/null 2>&1; then
    echo "Skipping Android Kotlin compile check (kotlinc or android.jar not installed)."
    exit 0
  fi
  TMP_KT="$(mktemp -d)"
  trap 'rm -rf "$TMP_KT"' EXIT
  kotlinc "$KOTLIN_SRC" -classpath "$ANDROID_JAR" -jvm-target 11 -d "$TMP_KT/classes.jar"
  echo "Android Kotlin compile check passed: $KOTLIN_SRC"
  exit 0
fi

# Lightweight C99 syntax + prototype verification (runs locally even without Android NDK)
if [[ "$CHECK_C_ONLY" -eq 1 ]]; then
  TMP_INC="$(mktemp -d)"
  trap 'rm -rf "$TMP_INC"' EXIT
  cat > "$TMP_INC/jni.h" <<'EOF'
#ifndef STUB_JNI_H
#define STUB_JNI_H
#include <stdint.h>
typedef int8_t jbyte;
typedef int32_t jsize;
typedef void *jobject;
typedef jobject jclass;
typedef jobject jbyteArray;
struct JNINativeInterface_;
typedef const struct JNINativeInterface_ *JNIEnv;
struct JNINativeInterface_ {
    jbyteArray (*NewByteArray)(JNIEnv *, jsize);
    void (*SetByteArrayRegion)(JNIEnv *, jbyteArray, jsize, jsize, const jbyte *);
    jsize (*GetArrayLength)(JNIEnv *, jbyteArray);
    void (*GetByteArrayRegion)(JNIEnv *, jbyteArray, jsize, jsize, jbyte *);
};
#define JNIEXPORT
#define JNICALL
#endif
EOF
  cc -std=c99 -fsyntax-only -Wall -Wextra -Werror \
    -I"$TMP_INC" -I"$HEADERS_DIR" "$JNI_C"
  echo "Android JNI C99 syntax & prototype check passed: $JNI_C"
  exit 0
fi

# Locate Android NDK
NDK_HOME="${ANDROID_NDK_HOME:-${ANDROID_NDK_ROOT:-}}"
if [[ -z "$NDK_HOME" && -n "${ANDROID_HOME:-}" && -d "$ANDROID_HOME/ndk" ]]; then
  NDK_HOME="$(ls -1d "$ANDROID_HOME/ndk/"* 2>/dev/null | sort -V | tail -n1 || true)"
fi
if [[ -z "$NDK_HOME" || ! -d "$NDK_HOME" ]]; then
  echo "Android NDK not found. Set ANDROID_NDK_HOME or ANDROID_HOME." >&2
  exit 1
fi

HOST_TAG=""
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) HOST_TAG="linux-x86_64" ;;
  Darwin-arm64|Darwin-x86_64) HOST_TAG="darwin-x86_64" ;;
  *)
    echo "Unsupported host for NDK toolchain: $(uname -s)-$(uname -m)" >&2
    exit 1
    ;;
esac
LLVM_BIN="$NDK_HOME/toolchains/llvm/prebuilt/$HOST_TAG/bin"
if [[ ! -d "$LLVM_BIN" ]]; then
  echo "NDK LLVM toolchain bin directory not found: $LLVM_BIN" >&2
  exit 1
fi

# Locate android.jar for compiling Kotlin against Android's built-in org.json
ANDROID_JAR="${ANDROID_JAR:-}"
if [[ -z "$ANDROID_JAR" && -n "${ANDROID_HOME:-}" && -d "$ANDROID_HOME/platforms" ]]; then
  ANDROID_JAR="$(ls -1 "$ANDROID_HOME/platforms/"android-*/android.jar 2>/dev/null | sort -V | tail -n1 || true)"
fi
if [[ -z "$ANDROID_JAR" || ! -f "$ANDROID_JAR" ]]; then
  echo "android.jar not found. Set ANDROID_HOME (with platforms/android-*) or ANDROID_JAR." >&2
  exit 1
fi

if ! command -v kotlinc >/dev/null 2>&1; then
  echo "kotlinc not found on PATH." >&2
  exit 1
fi

VERSION="$(sed -n 's|.*<version>\([^<]*\)</version>.*|\1|p' "$ANDROID_DIR/pom.xml" | head -n1)"
if [[ -z "$VERSION" ]]; then
  echo "Could not read version from $ANDROID_DIR/pom.xml" >&2
  exit 1
fi

TMP_STAGE="$(mktemp -d)"
trap 'rm -rf "$TMP_STAGE"' EXIT
mkdir -p "$TMP_STAGE/aar/META-INF" "$DIST_DIR"

REMAP_FLAGS="--remap-path-prefix=$(rustc --print sysroot)=/rustc --remap-path-prefix=$HOME=/home/build --remap-path-prefix=$ROOT_DIR=/interleaf"

build_abi() {
  local rust_target="$1"
  local abi="$2"
  local cc_prefix="$3"
  local clang_cc="$LLVM_BIN/${cc_prefix}${API_LEVEL}-clang"
  local ar_bin="$LLVM_BIN/llvm-ar"
  local strip_bin="$LLVM_BIN/llvm-strip"
  local nm_bin="$LLVM_BIN/llvm-nm"
  local abi_tdir="$TARGET_DIR/android-$abi"

  echo "Building interleaf-ffi staticlib for Android $abi ($rust_target, parallel target-dir)..."
  local env_target
  env_target="$(echo "$rust_target" | tr '[:lower:]-' '[:upper:]_')"
  env \
    "CARGO_TARGET_${env_target}_LINKER=$clang_cc" \
    "CARGO_TARGET_${env_target}_AR=$ar_bin" \
    CARGO_PROFILE_RELEASE_LTO=thin \
    CARGO_PROFILE_RELEASE_CODEGEN_UNITS=8 \
    RUSTFLAGS="${RUSTFLAGS:-} $REMAP_FLAGS -C force-unwind-tables=no" \
    cargo rustc --release --lib --crate-type staticlib --manifest-path "$CRATES_MANIFEST" -p interleaf-ffi \
      --target "$rust_target" --target-dir "$abi_tdir"

  local static_lib="$abi_tdir/$rust_target/release/libinterleaf_ffi.a"
  local out_dir="$TMP_STAGE/aar/jni/$abi"
  local out_so="$out_dir/libinterleaf_jni.so"
  mkdir -p "$out_dir"

  echo "Linking $out_so (16 KB page-aligned)..."
  "$clang_cc" -std=c99 -O2 -fPIC -shared \
    -Wall -Wextra -Werror \
    -I"$HEADERS_DIR" \
    "$JNI_C" "$static_lib" \
    -Wl,--gc-sections \
    -Wl,-z,max-page-size=16384 \
    -lm -ldl -llog \
    -o "$out_so"

  "$strip_bin" --strip-unneeded "$out_so"

  if LC_ALL=C grep -qF "/Users/" "$out_so" || { [[ -n "${HOME:-}" ]] && LC_ALL=C grep -qF "$HOME" "$out_so"; }; then
    echo "HOST PATH LEAK DETECTED in $out_so" >&2
    exit 1
  fi

  local jni_sym_count
  jni_sym_count="$("$nm_bin" -D --defined-only "$out_so" | grep -c ' Java_bible_interleaf_InterleafNative_' || true)"
  if [[ "$jni_sym_count" -lt 44 ]]; then
    echo "Expected >=44 exported JNI symbols in $out_so, found $jni_sym_count" >&2
    exit 1
  fi
  echo "Verified $out_so ($jni_sym_count JNI symbols, $(du -h "$out_so" | awk '{print $1}'))"
}

# Build all 3 Android ABIs + compile Kotlin classes.jar concurrently across all cores
pids=()
(build_abi "aarch64-linux-android" "arm64-v8a" "aarch64-linux-android") &
pids+=("$!")
(build_abi "armv7-linux-androideabi" "armeabi-v7a" "armv7a-linux-androideabi") &
pids+=("$!")
(build_abi "x86_64-linux-android" "x86_64" "x86_64-linux-android") &
pids+=("$!")
(
  echo "Compiling Kotlin API (InterleafCore.kt) against $ANDROID_JAR..."
  kotlinc "$KOTLIN_SRC" \
    -classpath "$ANDROID_JAR" \
    -jvm-target 11 \
    -d "$TMP_STAGE/aar/classes.jar"
) &
pids+=("$!")

build_failed=0
for pid in "${pids[@]}"; do
  if ! wait "$pid"; then
    build_failed=1
  fi
done
if [[ "$build_failed" -ne 0 ]]; then
  echo "One or more Android ABI or Kotlin builds failed." >&2
  exit 1
fi

cp "$ANDROID_DIR/src/main/AndroidManifest.xml" "$TMP_STAGE/aar/AndroidManifest.xml"
cp "$ANDROID_DIR/proguard.txt" "$TMP_STAGE/aar/proguard.txt"
cp "$ANDROID_DIR/LICENSE" "$TMP_STAGE/aar/META-INF/LICENSE"
: > "$TMP_STAGE/aar/R.txt"

AAR_PATH="$DIST_DIR/interleaf-android-${VERSION}.aar"
POM_PATH="$DIST_DIR/interleaf-android-${VERSION}.pom"
SOURCES_JAR="$DIST_DIR/interleaf-android-${VERSION}-sources.jar"
JAVADOC_JAR="$DIST_DIR/interleaf-android-${VERSION}-javadoc.jar"
rm -f "$AAR_PATH" "$AAR_PATH.sha256" "$POM_PATH" "$SOURCES_JAR" "$JAVADOC_JAR"
cp "$ANDROID_DIR/pom.xml" "$POM_PATH"

find "$TMP_STAGE/aar" -exec touch -t 202601010000 {} +
(cd "$TMP_STAGE/aar" && zip -X -q -r "$AAR_PATH" .)

# Companion -sources.jar and -javadoc.jar required by Maven Central Portal
mkdir -p "$TMP_STAGE/sources/bible/interleaf" "$TMP_STAGE/javadoc"
cp "$KOTLIN_SRC" "$TMP_STAGE/sources/bible/interleaf/InterleafCore.kt"
cp "$ANDROID_DIR/LICENSE" "$TMP_STAGE/sources/LICENSE"
cat > "$TMP_STAGE/javadoc/README.txt" <<EOF
Interleaf Android Core (${VERSION})
Zero-dependency Kotlin + JNI wrapper over the single-source Rust Interleaf (.leaf) engine.
API reference: https://interleaf.bible/docs/automate/build-a-client
Source: https://github.com/dpshde/interleaf/tree/v${VERSION}/packages/android
EOF
cp "$ANDROID_DIR/LICENSE" "$TMP_STAGE/javadoc/LICENSE"
find "$TMP_STAGE/sources" "$TMP_STAGE/javadoc" -exec touch -t 202601010000 {} +
(cd "$TMP_STAGE/sources" && zip -X -q -r "$SOURCES_JAR" .)
(cd "$TMP_STAGE/javadoc" && zip -X -q -r "$JAVADOC_JAR" .)

if command -v sha256sum >/dev/null 2>&1; then
  (cd "$DIST_DIR" && sha256sum "$(basename "$AAR_PATH")" > "$(basename "$AAR_PATH").sha256")
else
  (cd "$DIST_DIR" && shasum -a 256 "$(basename "$AAR_PATH")" > "$(basename "$AAR_PATH").sha256")
fi

echo "Built $AAR_PATH ($(du -h "$AAR_PATH" | awk '{print $1}'))"
echo "Built $SOURCES_JAR ($(du -h "$SOURCES_JAR" | awk '{print $1}'))"
echo "Built $JAVADOC_JAR ($(du -h "$JAVADOC_JAR" | awk '{print $1}'))"
cat "$AAR_PATH.sha256"
