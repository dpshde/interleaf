#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DERIVED="$ROOT_DIR/ios/build"
APP_PATH="$DERIVED/Build/Products/Debug-iphonesimulator/Interleaf.app"
EXE_PATH="$APP_PATH/Interleaf"
BUNDLE_PATH="$APP_PATH/PlugIns/InterleafTests.xctest"

# Optional test filter (e.g. `mise run ios:test -- InterleafTests/testRefParsingAndExpansion`)
TEST_FILTER="${1:-}"

SIM_ID="$(xcrun simctl list devices booted -j | python3 -c 'import sys,json; d=json.load(sys.stdin)["devices"]; devs=[x["udid"] for v in d.values() for x in v if x.get("state")=="Booted"]; print(devs[0] if devs else "")')"
if [[ -z "$SIM_ID" ]]; then
  SIM_ID="$(xcrun simctl list devices available -j | python3 -c 'import sys,json; d=json.load(sys.stdin)["devices"]; devs=[x["udid"] for k,v in d.items() if "iOS" in k for x in v if "iPhone" in x["name"]]; print(devs[0] if devs else "")')"
  if [[ -z "$SIM_ID" ]]; then
    echo "ERROR: No available iOS Simulator found." >&2
    exit 1
  fi
  xcrun simctl boot "$SIM_ID"
fi

# 1. Incremental build-for-testing (skips Preview debug dylib, index store, and coverage overhead)
xcodebuild \
  -project "$ROOT_DIR/ios/Interleaf.xcodeproj" \
  -scheme Interleaf \
  -destination "platform=iOS Simulator,id=$SIM_ID" \
  -derivedDataPath "$DERIVED" \
  -enableCodeCoverage NO \
  ENABLE_DEBUG_DYLIB=NO \
  COMPILER_INDEX_STORE_ENABLE=NO \
  -quiet \
  build-for-testing

# 2. Fast direct Simulator XCTest execution via simctl spawn (avoids 30-45s installd/SpringBoard/testmanagerd overhead)
PLAT_PATH="$(xcrun --sdk iphonesimulator --show-sdk-platform-path)"
INJECT_DYLIB="$PLAT_PATH/Developer/usr/lib/libXCTestBundleInject.dylib"

if [[ -f "$INJECT_DYLIB" && -x "$EXE_PATH" && -d "$BUNDLE_PATH" ]]; then
  LOG_FILE="$(mktemp)"
  trap 'rm -f "$LOG_FILE"' EXIT

  SPAWN_ARGS=("$EXE_PATH")
  if [[ -n "$TEST_FILTER" ]]; then
    SPAWN_ARGS+=(-XCTest "$TEST_FILTER")
  fi

  set +e
  SIMCTL_CHILD_DYLD_FRAMEWORK_PATH="$APP_PATH/Frameworks:$PLAT_PATH/Developer/Library/Frameworks" \
  SIMCTL_CHILD_DYLD_LIBRARY_PATH="$APP_PATH/Frameworks:$PLAT_PATH/Developer/usr/lib" \
  SIMCTL_CHILD_DYLD_INSERT_LIBRARIES="$INJECT_DYLIB" \
  SIMCTL_CHILD_XCInjectBundleInto="$EXE_PATH" \
  SIMCTL_CHILD_XCTestBundlePath="$BUNDLE_PATH" \
    xcrun simctl spawn "$SIM_ID" "${SPAWN_ARGS[@]}" 2>&1 | tee "$LOG_FILE"
  RC="${PIPESTATUS[0]}"
  set -e

  if [[ "$RC" -ne 0 ]]; then
    exit "$RC"
  fi
  if ! grep -Eq "Test Suite '(All tests|Selected tests)' passed" "$LOG_FILE" \
    || ! grep -Eq "Executed [1-9][0-9]* tests?, with 0 failures" "$LOG_FILE"; then
    echo "ERROR: XCTest did not report passing tests (see output above)." >&2
    exit 1
  fi
  exit 0
fi

# Fallback if Apple ever relocates libXCTestBundleInject.dylib
EXTRA=()
if [[ -n "$TEST_FILTER" ]]; then
  EXTRA+=("-only-testing:InterleafTests/$TEST_FILTER")
fi
xcodebuild \
  -project "$ROOT_DIR/ios/Interleaf.xcodeproj" \
  -scheme Interleaf \
  -destination "platform=iOS Simulator,id=$SIM_ID" \
  -derivedDataPath "$DERIVED" \
  -parallel-testing-enabled NO \
  -enableCodeCoverage NO \
  "${EXTRA[@]}" \
  test-without-building
