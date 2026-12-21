#!/usr/bin/env bash
set -euo pipefail

# Unified iOS archive, sign, export, and publish pipeline powered by `asc` + Cloudflare R2.
#
# Usage:
#   ./scripts/ios-ship.sh ota [--build-only] [--upload-only]
#   ./scripts/ios-ship.sh testflight [--build-only] [--app <APP_ID>] [--group <GROUP_ID>]
#
# Env configuration (set in env or gitignored mise.local.toml; see .env.example):
#   IOS_TEAM_ID="<YOUR_APPLE_TEAM_ID>"                   # Required for signed archive/export
#   IOS_BUNDLE_ID="bible.interleaf.app"                  # Bundle identifier matching your ASC App ID
#   IOS_PROFILE_SPECIFIER="Interleaf AdHoc"              # Ad-Hoc OTA profile name
#   IOS_TESTFLIGHT_PROFILE_SPECIFIER="Interleaf App Store" # App Store / TestFlight profile name
#   IOS_OTA_CF_URL="https://<your-domain>/ios"           # Required for OTA manifest URLs
#   IOS_OTA_R2_BUCKET="<your-r2-bucket>"                 # Required for OTA R2 uploads
#   ASC_APP_ID=""                                        # Optional ASC app ID for TestFlight

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
IOS_DIR="$ROOT_DIR/ios"
PROJ="$IOS_DIR/Interleaf.xcodeproj"
SCHEME="Interleaf"

CHANNEL="ota"
if [[ $# -gt 0 && "$1" != -* ]]; then
  CHANNEL="$1"
  shift
fi

TEAM_ID="${IOS_TEAM_ID:-}"
BUNDLE_ID="${IOS_BUNDLE_ID:-bible.interleaf.app}"
R2_BUCKET="${IOS_OTA_R2_BUCKET:-}"
BASE_URL="${IOS_OTA_CF_URL:-}"
BASE_URL="${BASE_URL%/}"
APP_ID="${ASC_APP_ID:-}"
GROUP_ID=""
BUILD_ONLY=0
UPLOAD_ONLY=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --build-only) BUILD_ONLY=1; shift ;;
    --upload-only|--serve-only) UPLOAD_ONLY=1; shift ;;
    --cf|--r2) shift ;;
    --app) APP_ID="${2:?--app requires an ASC app ID}"; shift 2 ;;
    --group) GROUP_ID="${2:?--group requires a TestFlight group ID}"; shift 2 ;;
    -h|--help)
      sed -n '3,18p' "$0"
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

case "$CHANNEL" in
  ota)
    PROFILE_TYPE="IOS_APP_ADHOC"
    PROFILE_NAME="${IOS_PROFILE_SPECIFIER:-Interleaf AdHoc}"
    EXPORT_METHOD="release-testing"
    OUT_DIR="$IOS_DIR/build/ota"
    ;;
  testflight)
    PROFILE_TYPE="IOS_APP_STORE"
    PROFILE_NAME="${IOS_TESTFLIGHT_PROFILE_SPECIFIER:-Interleaf App Store}"
    EXPORT_METHOD="app-store-connect"
    OUT_DIR="$IOS_DIR/build/testflight"
    ;;
  *)
    echo "Unknown channel: ${CHANNEL} (expected: ota | testflight)" >&2
    exit 1
    ;;
esac

if ! command -v asc >/dev/null 2>&1; then
  echo "Error: 'asc' CLI not found in PATH." >&2
  exit 1
fi

ARCHIVE_PATH="$OUT_DIR/Interleaf.xcarchive"
IPA_PATH="$OUT_DIR/Interleaf.ipa"
EXPORT_PLIST="$OUT_DIR/ExportOptions.plist"
mkdir -p "$OUT_DIR"

# 1. Deterministic version + git commit provenance (fail loudly if version derivation breaks)
DERIVED_VERSION="${IOS_MARKETING_VERSION:-$(node "$ROOT_DIR/scripts/version.mjs" --semver)}"
DERIVED_BUILD="${IOS_BUILD_NUMBER:-$(node "$ROOT_DIR/scripts/version.mjs" --build)}"
GIT_SHA="$(node "$ROOT_DIR/scripts/version.mjs" --sha)"
GIT_FULL_SHA="$(git -C "$ROOT_DIR" rev-parse HEAD)"
if [[ -z "$DERIVED_VERSION" || -z "$DERIVED_BUILD" || -z "$GIT_SHA" ]]; then
  echo "Error: Failed to derive deterministic version/build/sha from scripts/version.mjs." >&2
  exit 1
fi
GIT_REMOTE_URL="$(git -C "$ROOT_DIR" remote get-url origin 2>/dev/null || true)"
COMMIT_URL="$(python3 -c '
import re, sys
remote, sha = sys.argv[1], sys.argv[2]
if not remote or not sha or sha == "unknown":
    sys.exit(0)
m = re.match(r"^(?:git@([^:]+):|https?://([^/]+)/)(.+?)(?:\.git)?$", remote.strip())
if m:
    print(f"https://{m.group(1) or m.group(2)}/{m.group(3)}/commit/{sha}")
' "$GIT_REMOTE_URL" "$GIT_FULL_SHA")"

# 2. Resolve ASC app ID (TestFlight) and ensure remote-safe build number
if [[ "$CHANNEL" == "testflight" && "$BUILD_ONLY" -eq 0 ]]; then
  if [[ -z "$APP_ID" ]]; then
    APP_ID="$(asc apps list --bundle-id "$BUNDLE_ID" --output json | python3 -c 'import json,sys; d=json.load(sys.stdin).get("data",[]); print(d[0]["id"] if d else "")')"
  fi
  if [[ -n "$APP_ID" ]]; then
    REMOTE_NEXT="$(asc builds next-build-number --app "$APP_ID" --platform IOS --output json | python3 -c 'import json,sys; print(json.load(sys.stdin).get("nextBuildNumber",""))')"
    if [[ -n "$REMOTE_NEXT" && "$REMOTE_NEXT" =~ ^[0-9]+$ && "$REMOTE_NEXT" -gt "$DERIVED_BUILD" ]]; then
      DERIVED_BUILD="$REMOTE_NEXT"
    fi
  fi
fi

# 3. Ensure active provisioning profile is installed locally via asc
ensure_profile() {
  local profile_id
  profile_id="$(asc profiles list --profile-type "$PROFILE_TYPE" --paginate --output json | python3 -c '
import json, sys
target = sys.argv[1]
for p in json.load(sys.stdin).get("data", []):
    attrs = p.get("attributes", {})
    if attrs.get("name") == target and attrs.get("profileState") == "ACTIVE":
        print(p["id"])
        break
' "$PROFILE_NAME")"

  if [[ -z "$profile_id" && "$PROFILE_TYPE" == "IOS_APP_STORE" ]]; then
    echo "==> Creating ${PROFILE_TYPE} profile '${PROFILE_NAME}' for ${BUNDLE_ID}..."
    local bundle_asc_id cert_id
    bundle_asc_id="$(asc bundle-ids list --paginate --output json | python3 -c '
import json, sys
target = sys.argv[1]
for b in json.load(sys.stdin).get("data", []):
    if b.get("attributes", {}).get("identifier") == target:
        print(b["id"])
        break
' "$BUNDLE_ID")"
    cert_id="$(asc certificates list --certificate-type DISTRIBUTION --output json | python3 -c '
import json, sys
data = json.load(sys.stdin).get("data", [])
if data:
    print(data[0]["id"])
')"
    if [[ -z "$bundle_asc_id" || -z "$cert_id" ]]; then
      echo "Error: Missing registered bundle ID (${BUNDLE_ID}) or DISTRIBUTION certificate in ASC." >&2
      exit 1
    fi
    profile_id="$(asc profiles create \
      --name "$PROFILE_NAME" \
      --profile-type "$PROFILE_TYPE" \
      --bundle "$bundle_asc_id" \
      --certificate "$cert_id" \
      --output json | python3 -c 'import json,sys; print(json.load(sys.stdin)["data"]["id"])')"
  fi

  if [[ -z "$profile_id" ]]; then
    echo "Error: Active ${PROFILE_TYPE} profile '${PROFILE_NAME}' not found in App Store Connect." >&2
    exit 1
  fi

  asc profiles local install --id "$profile_id" --force >/dev/null
  echo "==> Provisioning profile ready: ${PROFILE_NAME} (${profile_id})"
}

# 4. Archive & export signed IPA with asc
if [[ "$UPLOAD_ONLY" -eq 0 ]]; then
  if [[ -z "$TEAM_ID" ]]; then
    echo "Error: IOS_TEAM_ID is required to archive/sign iOS builds. Set IOS_TEAM_ID in env or gitignored mise.local.toml." >&2
    exit 1
  fi
  if [[ ! -d "$IOS_DIR/Frameworks/InterleafCore.xcframework/ios-arm64" ]]; then
    echo "==> Building Rust InterleafCore.xcframework..."
    "$ROOT_DIR/scripts/build-ios-core.sh"
  fi
  if [[ ! -f "$PROJ/project.pbxproj" ]]; then
    python3 "$ROOT_DIR/scripts/generate-ios-xcodeproj.py"
  fi

  ensure_profile

  echo "==> Archiving Interleaf v${DERIVED_VERSION} (${DERIVED_BUILD}) [${GIT_SHA}] (${CHANNEL})..."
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
    --output json >/dev/null

  cat > "$EXPORT_PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key>
  <string>${EXPORT_METHOD}</string>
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

  echo "==> Exporting signed IPA (${EXPORT_METHOD})..."
  asc xcode export \
    --archive-path "$ARCHIVE_PATH" \
    --export-options "$EXPORT_PLIST" \
    --ipa-path "$IPA_PATH" \
    --overwrite \
    --output json >/dev/null
fi

if [[ ! -f "$IPA_PATH" ]]; then
  echo "Error: ${IPA_PATH} does not exist. Run without --upload-only first." >&2
  exit 1
fi

IPA_SIZE="$(du -h "$IPA_PATH" | awk '{print $1}')"
BUILD_TIMESTAMP="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
echo "==> Signed ${CHANNEL} IPA ready: ${IPA_PATH} (v${DERIVED_VERSION} (${DERIVED_BUILD}) · ${GIT_SHA} · ${IPA_SIZE})"

# 5. Channel publish: TestFlight
if [[ "$CHANNEL" == "testflight" ]]; then
  if [[ "$BUILD_ONLY" -eq 1 ]]; then
    exit 0
  fi
  if [[ -z "$APP_ID" ]]; then
    echo "Error: No App Store Connect app record found for '${BUNDLE_ID}'." >&2
    echo "Create it once via:" >&2
    echo "  asc web apps create --name \"Interleaf\" --bundle-id \"${BUNDLE_ID}\" --sku \"interleaf-ios\" --apple-id \"<YOUR_APPLE_ID>\"" >&2
    exit 1
  fi
  if [[ -n "$GROUP_ID" ]]; then
    echo "==> Publishing to TestFlight (app: ${APP_ID}, group: ${GROUP_ID})..."
    asc publish testflight --app "$APP_ID" --ipa "$IPA_PATH" --group "$GROUP_ID" --wait
    exit 0
  fi

  DEFAULT_GROUP_NAME="${IOS_TESTFLIGHT_GROUP:-Dev}"
  GROUP_LOOKUP="$(asc testflight groups list --app "$APP_ID" --output json | python3 -c '
import json, sys
target = sys.argv[1].strip().lower()
groups = json.load(sys.stdin).get("data", [])
matches = [g for g in groups if str(g.get("attributes", {}).get("name", "")).strip().lower() == target]
# Prefer internal group with automatic build distribution (`hasAccessToAllBuilds`), then any internal match.
matches.sort(key=lambda g: (
    bool(g.get("attributes", {}).get("isInternalGroup")),
    bool(g.get("attributes", {}).get("hasAccessToAllBuilds")),
), reverse=True)
if matches:
    g = matches[0]
    attrs = g.get("attributes", {})
    mode = "auto" if (attrs.get("isInternalGroup") and attrs.get("hasAccessToAllBuilds")) else "manual"
    gid = g.get("id", "")
    gname = attrs.get("name", target)
    print(f"{mode}|{gid}|{gname}")
' "$DEFAULT_GROUP_NAME")"

  GROUP_MODE="${GROUP_LOOKUP%%|*}"
  GROUP_REST="${GROUP_LOOKUP#*|}"
  RESOLVED_GROUP_ID="${GROUP_REST%%|*}"
  RESOLVED_GROUP_NAME="${GROUP_REST#*|}"

  if [[ "$GROUP_MODE" == "manual" && -n "$RESOLVED_GROUP_ID" ]]; then
    echo "==> Publishing to TestFlight (app: ${APP_ID}, group: ${RESOLVED_GROUP_NAME} [${RESOLVED_GROUP_ID}])..."
    asc publish testflight --app "$APP_ID" --ipa "$IPA_PATH" --group "$RESOLVED_GROUP_ID" --wait
  else
    if [[ "$GROUP_MODE" == "auto" && -n "$RESOLVED_GROUP_ID" ]]; then
      echo "==> Uploading to TestFlight (app: ${APP_ID}, auto-distributed to internal group '${RESOLVED_GROUP_NAME}' [${RESOLVED_GROUP_ID}])..."
    else
      echo "==> Uploading to TestFlight (app: ${APP_ID})..."
    fi
    asc builds upload --app "$APP_ID" --ipa "$IPA_PATH" --version "$DERIVED_VERSION" --build-number "$DERIVED_BUILD" --wait
  fi
  exit 0
fi

# 6. Channel publish: Ad-Hoc OTA on Cloudflare R2 (/ios/)
if [[ -z "$BASE_URL" ]]; then
  echo "Error: IOS_OTA_CF_URL is required for OTA manifest generation. Set IOS_OTA_CF_URL in env or gitignored mise.local.toml." >&2
  exit 1
fi
if [[ "$BUILD_ONLY" -eq 0 && -z "$R2_BUCKET" ]]; then
  echo "Error: IOS_OTA_R2_BUCKET is required to upload OTA artifacts to R2 (or pass --build-only)." >&2
  exit 1
fi
MANIFEST_URL="${BASE_URL}/manifest.plist"
IPA_URL="${BASE_URL}/Interleaf.ipa"
ITMS_URL="itms-services://?action=download-manifest&url=${MANIFEST_URL}"

if [[ -f "$ROOT_DIR/assets/pwa/icon-512.png" ]]; then
  cp "$ROOT_DIR/assets/pwa/icon-512.png" "$OUT_DIR/icon-512.png"
  sips -z 57 57 "$ROOT_DIR/assets/pwa/icon-512.png" --out "$OUT_DIR/icon-57.png" >/dev/null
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
        <string>Interleaf</string>
      </dict>
    </dict>
  </array>
</dict>
</plist>
EOF

cat > "$OUT_DIR/version.json" <<EOF
{
  "version": "${DERIVED_VERSION}",
  "build": ${DERIVED_BUILD},
  "sha": "${GIT_SHA}",
  "fullSha": "${GIT_FULL_SHA}",
  "size": "${IPA_SIZE}",
  "updatedAt": "${BUILD_TIMESTAMP}",
  "ipaUrl": "${IPA_URL}",
  "manifestUrl": "${MANIFEST_URL}",
  "commitUrl": "${COMMIT_URL}"
}
EOF

if [[ -n "$COMMIT_URL" ]]; then
  COMMIT_META_HTML="<a class=\"commit\" href=\"${COMMIT_URL}\">${GIT_SHA}</a>"
else
  COMMIT_META_HTML="${GIT_SHA}"
fi

cat > "$OUT_DIR/index.html" <<EOF
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="robots" content="noindex, nofollow" />
  <title>Install Interleaf for iOS</title>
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
    .meta a { color:var(--ink); text-decoration:none; border-bottom:1px solid var(--border); }
    .meta a:hover { color:var(--accent); border-bottom-color:var(--accent); }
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
      <img class="icon" src="./icon-512.png" alt="Interleaf icon" />
      <div>
        <h1>Interleaf</h1>
        <p class="meta">v${DERIVED_VERSION} (${DERIVED_BUILD}) · ${COMMIT_META_HTML} · ${IPA_SIZE}</p>
      </div>
    </div>
    <a class="cta" href="${ITMS_URL}">Install on iPhone</a>
    <p class="note">Open this page in iPhone Safari on a registered device. After tapping Install, return to your Home Screen to watch Interleaf download.</p>
    <div class="links">
      <a href="./manifest.plist">manifest.plist</a>
      <a href="./Interleaf.ipa">Interleaf.ipa</a>
      <a href="./version.json">version.json</a>
    </div>
  </main>
</body>
</html>
EOF

if [[ "$BUILD_ONLY" -eq 1 ]]; then
  echo "Done (--build-only). Run 'mise run ios:ota -- --upload-only' to upload to Cloudflare R2."
  exit 0
fi

echo "==> Uploading OTA bundle to Cloudflare R2 bucket '${R2_BUCKET}'..."
upload_r2() {
  local key="$1" mime="$2"
  if [[ -f "$OUT_DIR/$key" ]]; then
    bunx cf r2 objects put "$key" --bucket-name "$R2_BUCKET" --file "$OUT_DIR/$key" --content-type "$mime" >/dev/null
  fi
}
upload_r2 "Interleaf.ipa" "application/octet-stream"
upload_r2 "manifest.plist" "application/xml; charset=utf-8"
upload_r2 "index.html" "text/html; charset=utf-8"
upload_r2 "version.json" "application/json; charset=utf-8"
upload_r2 "icon-512.png" "image/png"
upload_r2 "icon-57.png" "image/png"

echo "==> Verifying live Cloudflare OTA endpoints..."
CURL_RESOLVE=()
CF_HOST="$(python3 -c 'import sys,urllib.parse; print(urllib.parse.urlparse(sys.argv[1]).hostname or "")' "$BASE_URL")"
if [[ -n "$CF_HOST" ]] && ! curl -fsSI --max-time 5 "${BASE_URL}/manifest.plist" >/dev/null 2>&1; then
  EDGE_IP="$(dig +short @1.1.1.1 "$CF_HOST" 2>/dev/null | head -n 1 || true)"
  if [[ -n "$EDGE_IP" ]]; then
    CURL_RESOLVE=(--resolve "${CF_HOST}:443:${EDGE_IP}")
  fi
fi
curl -fsSI --max-time 10 ${CURL_RESOLVE[@]+"${CURL_RESOLVE[@]}"} "${BASE_URL}/manifest.plist" >/dev/null
curl -fsSI --max-time 10 ${CURL_RESOLVE[@]+"${CURL_RESOLVE[@]}"} "${BASE_URL}/Interleaf.ipa" >/dev/null
curl -fsSI --max-time 10 ${CURL_RESOLVE[@]+"${CURL_RESOLVE[@]}"} "${BASE_URL}/index.html" >/dev/null

echo ""
echo "================================================================"
echo "  Install page : ${BASE_URL}/"
echo "  Commit       : ${GIT_SHA} (build ${DERIVED_BUILD})"
echo "  itms-services: ${ITMS_URL}"
echo "================================================================"
