#!/usr/bin/env bash
set -euo pipefail

# Archive, Ad-Hoc sign, export, and publish Interleaf RAW (alternative minimal iOS app) via `asc` + Cloudflare R2.
#
# Usage:
#   ./scripts/ios-raw-ship.sh ota [--build-only] [--upload-only]
#
# Env configuration (set in env or gitignored mise.local.toml; see .env.example):
#   IOS_TEAM_ID="<YOUR_APPLE_TEAM_ID>"
#   IOS_RAW_BUNDLE_ID="${IOS_BUNDLE_ID}.raw"           # Distinct co-installable bundle ID
#   IOS_RAW_PROFILE_SPECIFIER="Interleaf RAW AdHoc"    # Ad-Hoc OTA profile name
#   IOS_OTA_CF_URL="https://<your-domain>/ios"         # Serves /ios/raw/
#   IOS_OTA_R2_BUCKET="<your-r2-bucket>"               # Uploads under raw/* prefix

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
IOS_RAW_DIR="$ROOT_DIR/ios-raw"
PROJ="$IOS_RAW_DIR/InterleafRaw.xcodeproj"
SCHEME="InterleafRaw"

CHANNEL="ota"
if [[ $# -gt 0 && "$1" != -* ]]; then
  CHANNEL="$1"
  shift
fi

TEAM_ID="${IOS_TEAM_ID:-}"
BASE_BUNDLE="${IOS_BUNDLE_ID:-bible.interleaf.app}"
BUNDLE_ID="${IOS_RAW_BUNDLE_ID:-${BASE_BUNDLE}.raw}"
R2_BUCKET="${IOS_OTA_R2_BUCKET:-}"
ROOT_OTA_URL="${IOS_OTA_CF_URL:-}"
ROOT_OTA_URL="${ROOT_OTA_URL%/}"
BASE_URL="${IOS_RAW_OTA_CF_URL:-${ROOT_OTA_URL:+${ROOT_OTA_URL}/raw}}"
BASE_URL="${BASE_URL%/}"
PROFILE_NAME="${IOS_RAW_PROFILE_SPECIFIER:-Interleaf RAW AdHoc}"
BUILD_ONLY=0
UPLOAD_ONLY=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --build-only) BUILD_ONLY=1; shift ;;
    --upload-only) UPLOAD_ONLY=1; shift ;;
    -h|--help) sed -n '3,16p' "$0"; exit 0 ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
  esac
done

if [[ "$CHANNEL" != "ota" ]]; then
  echo "Unknown channel: ${CHANNEL} (expected: ota)" >&2
  exit 1
fi

if ! command -v asc >/dev/null 2>&1; then
  echo "Error: 'asc' CLI not found in PATH." >&2
  exit 1
fi

OUT_DIR="$IOS_RAW_DIR/build/ota"
ARCHIVE_PATH="$OUT_DIR/InterleafRaw.xcarchive"
IPA_PATH="$OUT_DIR/InterleafRaw.ipa"
EXPORT_PLIST="$OUT_DIR/ExportOptions.plist"
mkdir -p "$OUT_DIR"

DERIVED_VERSION="${IOS_MARKETING_VERSION:-$(node "$ROOT_DIR/scripts/version.mjs" --semver)}"
DERIVED_BUILD="${IOS_BUILD_NUMBER:-$(node "$ROOT_DIR/scripts/version.mjs" --build)}"
GIT_SHA="$(node "$ROOT_DIR/scripts/version.mjs" --sha)"
GIT_FULL_SHA="$(git -C "$ROOT_DIR" rev-parse HEAD)"

ensure_adhoc_profile() {
  local device_ids profile_id existing_devices
  device_ids="$(asc devices list --paginate --output json | python3 -c '
import json, sys
ids = sorted([
    d["id"] for d in json.load(sys.stdin).get("data", [])
    if d.get("attributes", {}).get("platform") == "IOS"
    and d.get("attributes", {}).get("status") == "ENABLED"
    and d.get("attributes", {}).get("deviceClass") in ("IPHONE", "IPAD")
])
print(",".join(ids))
')"
  if [[ -z "$device_ids" ]]; then
    echo "Error: No enabled iOS devices found in ASC." >&2
    exit 1
  fi

  profile_id="$(asc profiles list --profile-type IOS_APP_ADHOC --paginate --output json | python3 -c '
import json, sys
target = sys.argv[1]
for p in json.load(sys.stdin).get("data", []):
    attrs = p.get("attributes", {})
    if attrs.get("name") == target and attrs.get("profileState") == "ACTIVE":
        print(p["id"])
        break
' "$PROFILE_NAME")"

  if [[ -n "$profile_id" ]]; then
    existing_devices="$(asc profiles links devices --id "$profile_id" --output json | python3 -c '
import json, sys
ids = sorted([d["id"] for d in json.load(sys.stdin).get("data", [])])
print(",".join(ids))
')"
    if [[ "$existing_devices" != "$device_ids" ]]; then
      echo "==> Regenerating '${PROFILE_NAME}' to include newly registered ASC iOS devices..."
      asc profiles delete --id "$profile_id" --confirm >/dev/null
      profile_id=""
    fi
  fi

  if [[ -z "$profile_id" ]]; then
    echo "==> Provisioning bundle ID '${BUNDLE_ID}' and Ad-Hoc profile '${PROFILE_NAME}' via asc..."
    local bundle_asc_id cert_id
    bundle_asc_id="$(asc bundle-ids list --paginate --output json | python3 -c '
import json, sys
target = sys.argv[1]
for b in json.load(sys.stdin).get("data", []):
    if b.get("attributes", {}).get("identifier") == target:
        print(b["id"])
        break
' "$BUNDLE_ID")"
    if [[ -z "$bundle_asc_id" ]]; then
      bundle_asc_id="$(asc bundle-ids create --identifier "$BUNDLE_ID" --name "Interleaf RAW" --platform IOS --output json | python3 -c 'import json,sys; print(json.load(sys.stdin)["data"]["id"])')"
    fi
    cert_id="$(asc certificates list --certificate-type DISTRIBUTION --output json | python3 -c '
import json, sys
data = json.load(sys.stdin).get("data", [])
if data:
    print(data[0]["id"])
')"
    if [[ -z "$bundle_asc_id" || -z "$cert_id" ]]; then
      echo "Error: Missing bundle ID or DISTRIBUTION certificate in ASC." >&2
      exit 1
    fi
    profile_id="$(asc profiles create \
      --name "$PROFILE_NAME" \
      --profile-type IOS_APP_ADHOC \
      --bundle "$bundle_asc_id" \
      --certificate "$cert_id" \
      --device "$device_ids" \
      --output json | python3 -c 'import json,sys; print(json.load(sys.stdin)["data"]["id"])')"
  fi

  asc profiles local install --id "$profile_id" --force >/dev/null
  echo "==> Provisioning profile ready: ${PROFILE_NAME} (${profile_id})"
}

if [[ "$UPLOAD_ONLY" -eq 0 ]]; then
  if [[ -z "$TEAM_ID" ]]; then
    echo "Error: IOS_TEAM_ID is required to archive/sign iOS builds." >&2
    exit 1
  fi
  if [[ ! -d "$ROOT_DIR/ios/Frameworks/InterleafCore.xcframework/ios-arm64" ]]; then
    echo "==> Building Rust InterleafCore.xcframework..."
    "$ROOT_DIR/scripts/build-ios-core.sh"
  fi
  python3 "$ROOT_DIR/scripts/generate-ios-raw-xcodeproj.py"
  ensure_adhoc_profile

  IOS_SDK_VER="$(xcrun --sdk iphoneos --show-sdk-version 2>/dev/null || echo "0.0")"
  DUO_SDK_FLAGS=()
  if python3 -c 'import sys; v=tuple(int(x) for x in sys.argv[1].split(".")[:2]); sys.exit(0 if v >= (27, 1) else 1)' "$IOS_SDK_VER"; then
    echo "==> Detected iPhoneOS ${IOS_SDK_VER} SDK: enabling native iOS 27.1 iPhone Duo edge-to-edge & ReservedRegion APIs."
    DUO_SDK_FLAGS=(--xcodebuild-flag='SWIFT_ACTIVE_COMPILATION_CONDITIONS=$(inherited) IOS27_DUO_SDK')
  else
    echo "WARN: Building with iPhoneOS ${IOS_SDK_VER} SDK (< 27.1). iPhone Duo inner screen will stay in letterbox compatibility mode until built with Xcode 27.1+ (iOS 27.1 SDK)." >&2
  fi

  echo "==> Archiving Interleaf RAW v${DERIVED_VERSION} (${DERIVED_BUILD}) [${GIT_SHA}]..."
  asc xcode archive \
    --project "$PROJ" \
    --scheme "$SCHEME" \
    --configuration Release \
    --archive-path "$ARCHIVE_PATH" \
    --overwrite \
    --xcodebuild-flag=-destination \
    --xcodebuild-flag=generic/platform=iOS \
    --xcodebuild-flag=MARKETING_VERSION="$DERIVED_VERSION" \
    --xcodebuild-flag=CURRENT_PROJECT_VERSION="$DERIVED_BUILD" \
    --xcodebuild-flag=DEVELOPMENT_TEAM="$TEAM_ID" \
    --xcodebuild-flag=PRODUCT_BUNDLE_IDENTIFIER="$BUNDLE_ID" \
    --xcodebuild-flag=CODE_SIGN_STYLE=Manual \
    --xcodebuild-flag=CODE_SIGN_IDENTITY="Apple Distribution" \
    --xcodebuild-flag=PROVISIONING_PROFILE_SPECIFIER="$PROFILE_NAME" \
    "${DUO_SDK_FLAGS[@]}" \
    --output json >/dev/null

  cat > "$EXPORT_PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key>
  <string>release-testing</string>
  <key>destination</key>
  <string>export</string>
  <key>signingStyle</key>
  <string>manual</string>
  <key>signingCertificate</key>
  <string>Apple Distribution</string>
  <key>provisioningProfiles</key>
  <dict>
    <key>${BUNDLE_ID}</key>
    <string>${PROFILE_NAME}</string>
  </dict>
  <key>teamID</key>
  <string>${TEAM_ID}</string>
  <key>stripSwiftSymbols</key>
  <true/>
</dict>
</plist>
EOF

  echo "==> Exporting signed IPA (release-testing)..."
  asc xcode export \
    --archive-path "$ARCHIVE_PATH" \
    --export-options "$EXPORT_PLIST" \
    --ipa-path "$IPA_PATH" \
    --overwrite \
    --output json >/dev/null
fi

if [[ ! -f "$IPA_PATH" ]]; then
  echo "Error: ${IPA_PATH} does not exist." >&2
  exit 1
fi

IPA_SIZE="$(du -h "$IPA_PATH" | awk '{print $1}')"
IPA_SDK="$(unzip -p "$IPA_PATH" "Payload/InterleafRaw.app/Info.plist" 2>/dev/null | plutil -extract DTSDKName raw - 2>/dev/null || echo "unknown")"
BUILD_TIMESTAMP="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
echo "==> Signed OTA IPA ready: ${IPA_PATH} (v${DERIVED_VERSION} (${DERIVED_BUILD}) ${GIT_SHA} ${IPA_SIZE} sdk=${IPA_SDK})"

if [[ -z "$BASE_URL" ]]; then
  echo "Error: IOS_OTA_CF_URL (or IOS_RAW_OTA_CF_URL) is required for OTA manifest generation." >&2
  exit 1
fi
if [[ "$BUILD_ONLY" -eq 0 && -z "$R2_BUCKET" ]]; then
  echo "Error: IOS_OTA_R2_BUCKET is required to upload OTA artifacts to R2." >&2
  exit 1
fi

MANIFEST_URL="${BASE_URL}/manifest.plist"
IPA_URL="${BASE_URL}/InterleafRaw.ipa"
ITMS_URL="itms-services://?action=download-manifest&url=${MANIFEST_URL}"

SRC_ICON="$IOS_RAW_DIR/InterleafRaw/Resources/Assets.xcassets/AppIcon.appiconset/AppIcon-1024.png"
if [[ -f "$SRC_ICON" ]]; then
  sips -z 512 512 "$SRC_ICON" --out "$OUT_DIR/icon-512.png" >/dev/null
  sips -z 57 57 "$SRC_ICON" --out "$OUT_DIR/icon-57.png" >/dev/null
fi

cat > "$OUT_DIR/manifest.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>items</key>
  <array>
    <dict>
      <key>assets</key>
      <array>
        <dict>
          <key>kind</key>
          <string>software-package</string>
          <key>url</key>
          <string>${IPA_URL}</string>
        </dict>
        <dict>
          <key>kind</key>
          <string>display-image</string>
          <key>url</key>
          <string>${BASE_URL}/icon-57.png</string>
        </dict>
        <dict>
          <key>kind</key>
          <string>full-size-image</string>
          <key>url</key>
          <string>${BASE_URL}/icon-512.png</string>
        </dict>
      </array>
      <key>metadata</key>
      <dict>
        <key>bundle-identifier</key>
        <string>${BUNDLE_ID}</string>
        <key>bundle-version</key>
        <string>${DERIVED_VERSION}</string>
        <key>kind</key>
        <string>software</string>
        <key>title</key>
        <string>Interleaf RAW</string>
      </dict>
    </dict>
  </array>
</dict>
</plist>
EOF

cat > "$OUT_DIR/version.json" <<EOF
{
  "app": "Interleaf RAW",
  "bundleId": "${BUNDLE_ID}",
  "version": "${DERIVED_VERSION}",
  "build": ${DERIVED_BUILD},
  "sha": "${GIT_SHA}",
  "fullSha": "${GIT_FULL_SHA}",
  "sdk": "${IPA_SDK}",
  "size": "${IPA_SIZE}",
  "updatedAt": "${BUILD_TIMESTAMP}",
  "ipaUrl": "${IPA_URL}",
  "manifestUrl": "${MANIFEST_URL}"
}
EOF

cat > "$OUT_DIR/index.html" <<EOF
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="robots" content="noindex, nofollow" />
  <title>Install Interleaf RAW for iOS</title>
  <style>
    :root { color-scheme: light dark; --bg:#FAF8F1; --subtle:#F2EDE2; --ink:#1A1A1A; --soft:#5C5851; --accent:#C33D29; --border:rgba(26,26,26,0.14); }
    @media (prefers-color-scheme: dark) {
      :root { --bg:#1B1A18; --subtle:#23211E; --ink:#F2EDE2; --soft:#A8A094; --accent:#F07867; --border:rgba(242,237,226,0.14); }
    }
    * { box-sizing: border-box; }
    body { margin:0; min-height:100dvh; display:grid; place-items:center; padding:24px; background:var(--bg); color:var(--ink); font-family:-apple-system, BlinkMacSystemFont, sans-serif; }
    main { width:100%; max-width:380px; padding:28px 24px; border:1px solid var(--border); border-radius:14px; background:var(--subtle); }
    .head { display:flex; align-items:center; gap:14px; margin-bottom:18px; }
    .icon { width:56px; height:56px; border-radius:13px; border:1px solid var(--border); }
    h1 { margin:0; font-family:Georgia, serif; font-size:24px; font-weight:600; letter-spacing:-0.02em; }
    .meta { margin:4px 0 0; font-family:ui-monospace, SFMono-Regular, monospace; font-size:12px; color:var(--soft); font-variant-numeric: tabular-nums; }
    .cta { display:flex; align-items:center; justify-content:center; width:100%; height:48px; margin:20px 0 14px; border-radius:10px; background:var(--accent); color:var(--bg); text-decoration:none; font-size:16px; font-weight:600; }
    .note { margin:0; font-size:13px; line-height:1.5; color:var(--soft); }
    .links { margin-top:16px; padding-top:12px; border-top:1px solid var(--border); display:flex; gap:14px; font-family:ui-monospace, monospace; font-size:12px; }
    .links a { color:var(--soft); text-decoration:none; }
    .links a:hover { color:var(--ink); }
  </style>
</head>
<body>
  <main data-commit="${GIT_FULL_SHA}" data-build="${DERIVED_BUILD}">
    <div class="head">
      <img class="icon" src="./icon-512.png" alt="Interleaf RAW icon" />
      <div>
        <h1>Interleaf RAW</h1>
        <p class="meta">v${DERIVED_VERSION} (${DERIVED_BUILD}) ${GIT_SHA} ${IPA_SIZE}</p>
      </div>
    </div>
    <a class="cta" href="${ITMS_URL}">Install Interleaf RAW</a>
    <p class="note">Simple side-by-side .leaf reader &amp; RAW editor with API-key sync and iPhone Duo support. Installs alongside Interleaf without replacing it.</p>
    <div class="links">
      <a href="./manifest.plist">manifest.plist</a>
      <a href="./InterleafRaw.ipa">InterleafRaw.ipa</a>
      <a href="./version.json">version.json</a>
      <a href="../">Full Interleaf</a>
    </div>
  </main>
</body>
</html>
EOF

if [[ "$BUILD_ONLY" -eq 1 ]]; then
  echo "Done (--build-only)."
  exit 0
fi

echo "==> Uploading Interleaf RAW OTA bundle to R2 bucket '${R2_BUCKET}' (raw/*)..."
upload_r2() {
  local name="$1" mime="$2"
  if [[ -f "$OUT_DIR/$name" ]]; then
    bunx cf r2 objects put "raw/$name" --bucket-name "$R2_BUCKET" --file "$OUT_DIR/$name" --content-type "$mime" >/dev/null
  fi
}
upload_r2 "InterleafRaw.ipa" "application/octet-stream"
upload_r2 "manifest.plist" "application/xml; charset=utf-8"
upload_r2 "index.html" "text/html; charset=utf-8"
upload_r2 "version.json" "application/json; charset=utf-8"
upload_r2 "icon-512.png" "image/png"
upload_r2 "icon-57.png" "image/png"

echo ""
echo "================================================================"
echo "  Install page : ${BASE_URL}/"
echo "  Bundle ID    : ${BUNDLE_ID}"
echo "  Commit       : ${GIT_SHA} (build ${DERIVED_BUILD})"
echo "  itms-services: ${ITMS_URL}"
echo "================================================================"
