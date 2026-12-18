#!/usr/bin/env bash
set -euo pipefail

# Build, Ad-Hoc sign, generate manifest.plist, and expose Interleaf.ipa over
# Tailscale HTTPS (`tailscale serve`) or Cloudflare R2 (`--cf`) for wireless iPhone install via itms-services.
# Supports serving locally, pushing to a remote macOS/Linux Tailscale host via Rex, or uploading to Cloudflare R2.
#
# Usage:
#   ./scripts/ios-ota.sh                    # Full build + archive + sign + Tailscale HTTPS serve
#   ./scripts/ios-ota.sh --cf               # Full build + archive + sign + upload to Cloudflare R2 (/ios/)
#   ./scripts/ios-ota.sh --cf --serve-only  # Upload previously built ios/build/ota/Interleaf.ipa to Cloudflare R2
#   ./scripts/ios-ota.sh --build-only       # Build signed IPA + manifest.plist without serving
#   ./scripts/ios-ota.sh --serve-only       # Serve previously built ios/build/ota/ over Tailscale HTTPS
#
# Optional env overrides (put personal host/profile overrides in gitignored mise.local.toml):
#   IOS_TEAM_ID=467UZHSCC3
#   IOS_BUNDLE_ID=dev.dpshade.interleaf
#   IOS_EXPORT_METHOD=release-testing   # release-testing (Ad-Hoc) | debugging (Development)
#   IOS_PROFILE_SPECIFIER=""            # Optional manual Ad-Hoc profile name/UUID
#   ASC_KEY_PATH=""                     # Optional App Store Connect API .p8 key for headless signing
#   ASC_KEY_ID=""
#   ASC_ISSUER_ID=""
#   IOS_OTA_CF_URL="https://interleaf.bible/ios" # Public base URL when using --cf
#   IOS_OTA_R2_BUCKET="interleaf-ota"   # Cloudflare R2 bucket name when using --cf
#   IOS_OTA_HOST=""                     # Tailscale DNS hostname (auto-detected if omitted)
#   IOS_OTA_LOCAL_PORT=8448
#   IOS_OTA_HTTPS_PORT=8448             # Exposed as https://<host>.ts.net:8448/ (avoids colliding with :443)
#   IOS_OTA_REX_SERVER=""               # Optional Rex host label/URL to publish & serve OTA remotely
#   IOS_OTA_REX_SESSION=""              # Optional Rex session ID on remote host (auto-selected if omitted)
#   IOS_OTA_REMOTE_DIR="interleaf-ota"  # Remote home-relative directory when IOS_OTA_REX_SERVER is set

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
IOS_DIR="$ROOT_DIR/ios"
PROJ="$IOS_DIR/Interleaf.xcodeproj"
SCHEME="Interleaf"
BUILD_DIR="$IOS_DIR/build"
ARCHIVE_PATH="$BUILD_DIR/Interleaf.xcarchive"
EXPORT_DIR="$BUILD_DIR/export"
OTA_DIR="$BUILD_DIR/ota"

TEAM_ID="${IOS_TEAM_ID:-467UZHSCC3}"
BUNDLE_ID="${IOS_BUNDLE_ID:-dev.dpshade.interleaf}"
EXPORT_METHOD="${IOS_EXPORT_METHOD:-release-testing}"
LOCAL_PORT="${IOS_OTA_LOCAL_PORT:-8448}"
HTTPS_PORT="${IOS_OTA_HTTPS_PORT:-8448}"
REX_SERVER="${IOS_OTA_REX_SERVER:-}"
REX_SESSION="${IOS_OTA_REX_SESSION:-}"
REMOTE_DIR="${IOS_OTA_REMOTE_DIR:-interleaf-ota}"
CF_URL="${IOS_OTA_CF_URL:-https://interleaf.bible/ios}"
R2_BUCKET="${IOS_OTA_R2_BUCKET:-interleaf-ota}"

BUILD_ONLY=0
SERVE_ONLY=0
CF_PUBLISH=0
for arg in "$@"; do
  case "$arg" in
    --build-only) BUILD_ONLY=1 ;;
    --serve-only) SERVE_ONLY=1 ;;
    --cf|--r2) CF_PUBLISH=1 ;;
    -h|--help)
      sed -n '3,30p' "$0"
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 1
      ;;
  esac
done

resolve_rex_session() {
  if [[ -n "$REX_SESSION" ]]; then
    return 0
  fi
  if ! command -v rex >/dev/null 2>&1; then
    echo "Error: IOS_OTA_REX_SERVER is set but 'rex' CLI was not found in PATH." >&2
    exit 1
  fi
  local ls_json
  ls_json="$(rex -S "$REX_SERVER" ls --json)"
  REX_SESSION="$(python3 -c 'import sys,json; s=json.loads(sys.argv[1]).get("sessions",[]); print(s[0]["session_id"] if s else "")' "$ls_json")"
  if [[ -z "$REX_SESSION" ]]; then
    local new_json
    new_json="$(rex -S "$REX_SERVER" new "interleaf-ota" --json)"
    REX_SESSION="$(python3 -c 'import sys,json; print(json.loads(sys.argv[1])["session_id"])' "$new_json")"
  fi
}

run_remote_rex() {
  local label="$1"
  local cmd="$2"
  local out bid
  out="$(rex -S "$REX_SERVER" run -s "$REX_SESSION" --label "$label" --keep-open --focus=false --json --wait -- sh -c "$cmd")"
  bid="$(python3 -c 'import sys,json; print(json.loads(sys.argv[1])["block_ids"][0])' "$out")"
  rex -S "$REX_SERVER" capture -s "$REX_SESSION" -b "$bid" --trim --unwrap
  rex -S "$REX_SERVER" block close -s "$REX_SESSION" "$bid" >/dev/null 2>&1 || true
}

# 1. Resolve public base URL (Cloudflare R2 or Tailscale HTTPS)
if [[ "$CF_PUBLISH" -eq 1 ]]; then
  BASE_URL="${CF_URL%/}"
else
  TS_HOST="${IOS_OTA_HOST:-}"
  if [[ -z "$TS_HOST" ]]; then
    if [[ -n "$REX_SERVER" ]]; then
      resolve_rex_session
      TS_HOST="$(run_remote_rex "ota-host" 'tailscale status --json 2>/dev/null | python3 -c "import sys,json; d=json.load(sys.stdin); print((d.get(\"Self\",{}).get(\"DNSName\") or \"\").rstrip(\".\"))"' | tail -n 1 | tr -d '\r')"
      if [[ -z "$TS_HOST" ]]; then
        echo "Error: Could not detect Tailscale DNSName on remote Rex host ($REX_SERVER). Set IOS_OTA_HOST explicitly." >&2
        exit 1
      fi
    else
      if ! command -v tailscale >/dev/null 2>&1; then
        echo "Error: tailscale CLI not found. Install Tailscale and enable HTTPS certs in Tailscale admin." >&2
        exit 1
      fi
      TS_JSON="$(tailscale status --json 2>/dev/null || true)"
      TS_STATE="$(python3 -c 'import sys,json; d=json.loads(sys.argv[1] or "{}"); print(d.get("BackendState",""))' "$TS_JSON" 2>/dev/null || true)"
      TS_HOST="$(python3 -c 'import sys,json; d=json.loads(sys.argv[1] or "{}"); print((d.get("Self",{}).get("DNSName") or "").rstrip("."))' "$TS_JSON" 2>/dev/null || true)"
      if [[ "$SERVE_ONLY" -eq 1 || "$BUILD_ONLY" -eq 0 ]]; then
        if [[ "$TS_STATE" != "Running" ]]; then
          echo "Error: Tailscale is not running (state: ${TS_STATE:-unknown})." >&2
          echo "Start Tailscale (menu bar or 'tailscale up'), or set IOS_OTA_REX_SERVER in mise.local.toml to serve via a remote Rex host." >&2
          exit 1
        fi
      fi
      if [[ -z "$TS_HOST" ]]; then
        TS_HOST="your-mac.your-tailnet.ts.net"
      fi
    fi
  fi

  if [[ "$HTTPS_PORT" == "443" ]]; then
    BASE_URL="https://${TS_HOST}"
  else
    BASE_URL="https://${TS_HOST}:${HTTPS_PORT}"
  fi
fi

mkdir -p "$OTA_DIR"

# 2. Build, archive, and Ad-Hoc sign IPA unless --serve-only
if [[ "$SERVE_ONLY" -eq 0 ]]; then
  if [[ ! -d "$IOS_DIR/Frameworks/InterleafCore.xcframework" ]]; then
    echo "==> Building Rust InterleafCore.xcframework..."
    "$ROOT_DIR/scripts/build-ios-core.sh"
  fi

  if [[ ! -f "$PROJ/project.pbxproj" ]]; then
    echo "==> Generating Xcode project..."
    python3 "$ROOT_DIR/scripts/generate-ios-xcodeproj.py"
  fi

  AUTH_ARGS=()
  if [[ -n "${ASC_KEY_PATH:-}" && -n "${ASC_KEY_ID:-}" && -n "${ASC_ISSUER_ID:-}" ]]; then
    AUTH_ARGS+=(-authenticationKeyPath "$ASC_KEY_PATH" -authenticationKeyID "$ASC_KEY_ID" -authenticationKeyIssuerID "$ASC_ISSUER_ID")
  fi

  SIGN_ARGS=(DEVELOPMENT_TEAM="$TEAM_ID" PRODUCT_BUNDLE_IDENTIFIER="$BUNDLE_ID")
  PROV_ARGS=(-allowProvisioningUpdates)
  if [[ -n "${IOS_PROFILE_SPECIFIER:-}" ]]; then
    SIGN_ARGS+=(CODE_SIGN_STYLE=Manual PROVISIONING_PROFILE_SPECIFIER="$IOS_PROFILE_SPECIFIER" CODE_SIGN_IDENTITY="Apple Distribution")
    PROV_ARGS=()
  fi

  DERIVED_VERSION="${IOS_MARKETING_VERSION:-$(node "$ROOT_DIR/scripts/version.mjs" --semver 2>/dev/null || echo "0.1.0")}"
  DERIVED_BUILD="${IOS_BUILD_NUMBER:-$(node "$ROOT_DIR/scripts/version.mjs" --build 2>/dev/null || git -C "$ROOT_DIR" rev-list --count HEAD 2>/dev/null || echo "1")}"
  GIT_SHA="$(node "$ROOT_DIR/scripts/version.mjs" --sha 2>/dev/null || git -C "$ROOT_DIR" rev-parse --short HEAD 2>/dev/null || echo "unknown")"

  echo "==> Archiving Interleaf v${DERIVED_VERSION} (${DERIVED_BUILD}) [${GIT_SHA}] for iOS (team: $TEAM_ID, bundle: $BUNDLE_ID)..."
  rm -rf "$ARCHIVE_PATH" "$EXPORT_DIR"
  xcodebuild \
    -project "$PROJ" \
    -scheme "$SCHEME" \
    -configuration Release \
    -destination "generic/platform=iOS" \
    -archivePath "$ARCHIVE_PATH" \
    MARKETING_VERSION="$DERIVED_VERSION" \
    CURRENT_PROJECT_VERSION="$DERIVED_BUILD" \
    ${SIGN_ARGS[@]+"${SIGN_ARGS[@]}"} \
    ${AUTH_ARGS[@]+"${AUTH_ARGS[@]}"} \
    ${PROV_ARGS[@]+"${PROV_ARGS[@]}"} \
    archive

  EXPORT_PLIST="$BUILD_DIR/ExportOptions.plist"
  if [[ -n "${IOS_PROFILE_SPECIFIER:-}" ]]; then
    cat > "$EXPORT_PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key>
  <string>${EXPORT_METHOD}</string>
  <key>signingStyle</key>
  <string>manual</string>
  <key>signingCertificate</key>
  <string>Apple Distribution</string>
  <key>provisioningProfiles</key>
  <dict>
    <key>${BUNDLE_ID}</key>
    <string>${IOS_PROFILE_SPECIFIER}</string>
  </dict>
  <key>teamID</key>
  <string>${TEAM_ID}</string>
  <key>compileBitcode</key>
  <false/>
  <key>stripSwiftSymbols</key>
  <true/>
</dict>
</plist>
EOF
  else
    cat > "$EXPORT_PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key>
  <string>${EXPORT_METHOD}</string>
  <key>signingStyle</key>
  <string>automatic</string>
  <key>teamID</key>
  <string>${TEAM_ID}</string>
  <key>compileBitcode</key>
  <false/>
  <key>stripSwiftSymbols</key>
  <true/>
</dict>
</plist>
EOF
  fi

  echo "==> Exporting signed IPA (${EXPORT_METHOD})..."
  xcodebuild \
    -exportArchive \
    -archivePath "$ARCHIVE_PATH" \
    -exportPath "$EXPORT_DIR" \
    -exportOptionsPlist "$EXPORT_PLIST" \
    ${AUTH_ARGS[@]+"${AUTH_ARGS[@]}"} \
    ${PROV_ARGS[@]+"${PROV_ARGS[@]}"}

  IPA_SRC="$(find "$EXPORT_DIR" -maxdepth 1 -name '*.ipa' | head -n 1)"
  if [[ -z "$IPA_SRC" || ! -f "$IPA_SRC" ]]; then
    echo "Error: Exported .ipa not found in $EXPORT_DIR" >&2
    exit 1
  fi
  cp "$IPA_SRC" "$OTA_DIR/Interleaf.ipa"
fi

if [[ ! -f "$OTA_DIR/Interleaf.ipa" ]]; then
  echo "Error: $OTA_DIR/Interleaf.ipa does not exist. Run without --serve-only first." >&2
  exit 1
fi

# 3. Read version metadata from archive (or fallback to deterministic git version)
DERIVED_VERSION="${DERIVED_VERSION:-${IOS_MARKETING_VERSION:-$(node "$ROOT_DIR/scripts/version.mjs" --semver 2>/dev/null || echo "0.1.0")}}"
DERIVED_BUILD="${DERIVED_BUILD:-${IOS_BUILD_NUMBER:-$(node "$ROOT_DIR/scripts/version.mjs" --build 2>/dev/null || git -C "$ROOT_DIR" rev-list --count HEAD 2>/dev/null || echo "1")}}"
GIT_SHA="${GIT_SHA:-$(node "$ROOT_DIR/scripts/version.mjs" --sha 2>/dev/null || git -C "$ROOT_DIR" rev-parse --short HEAD 2>/dev/null || echo "unknown")}"
INFO_PLIST="$ARCHIVE_PATH/Products/Applications/Interleaf.app/Info.plist"
if [[ ! -f "$INFO_PLIST" ]]; then
  INFO_PLIST="$IOS_DIR/Interleaf/Info.plist"
fi
APP_BUNDLE_ID="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$INFO_PLIST" 2>/dev/null || echo "$BUNDLE_ID")"
if [[ "$APP_BUNDLE_ID" == *'$('* ]]; then APP_BUNDLE_ID="$BUNDLE_ID"; fi
APP_VERSION="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$INFO_PLIST" 2>/dev/null || echo "$DERIVED_VERSION")"
if [[ -z "$APP_VERSION" || "$APP_VERSION" == *'$('* ]]; then APP_VERSION="$DERIVED_VERSION"; fi
APP_BUILD="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$INFO_PLIST" 2>/dev/null || echo "$DERIVED_BUILD")"
if [[ -z "$APP_BUILD" || "$APP_BUILD" == *'$('* ]]; then APP_BUILD="$DERIVED_BUILD"; fi
APP_TITLE="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleDisplayName' "$INFO_PLIST" 2>/dev/null || echo "Interleaf")"
IPA_SIZE="$(du -h "$OTA_DIR/Interleaf.ipa" | awk '{print $1}')"

# Copy icons for iOS OTA manifest
if [[ -f "$ROOT_DIR/assets/pwa/icon-512.png" ]]; then
  cp "$ROOT_DIR/assets/pwa/icon-512.png" "$OTA_DIR/icon-512.png"
  sips -z 57 57 "$ROOT_DIR/assets/pwa/icon-512.png" --out "$OTA_DIR/icon-57.png" >/dev/null 2>&1 || true
fi

# 4. Generate manifest.plist for iOS itms-services OTA install
MANIFEST_URL="${BASE_URL}/manifest.plist"
IPA_URL="${BASE_URL}/Interleaf.ipa"
ITMS_URL="itms-services://?action=download-manifest&url=${MANIFEST_URL}"

cat > "$OTA_DIR/manifest.plist" <<EOF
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
        <string>${APP_BUNDLE_ID}</string>
        <key>bundle-version</key>
        <string>${APP_VERSION}</string>
        <key>kind</key>
        <string>software</string>
        <key>title</key>
        <string>${APP_TITLE}</string>
      </dict>
    </dict>
  </array>
</dict>
</plist>
EOF

# 5. Generate clean Interleaf-styled iPhone Safari install page
if [[ "$CF_PUBLISH" -eq 1 ]]; then
  INSTALL_NOTE="Open this page in iPhone Safari on a registered device. After tapping Install, return to your Home Screen to watch ${APP_TITLE} download."
else
  INSTALL_NOTE="Open this page in iPhone Safari while Tailscale is active. After tapping Install, return to your Home Screen to watch ${APP_TITLE} download."
fi

cat > "$OTA_DIR/index.html" <<EOF
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="robots" content="noindex, nofollow" />
  <title>Install ${APP_TITLE} for iOS</title>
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
    .meta { margin:4px 0 0; font-family:ui-monospace, SFMono-Regular, monospace; font-size:12px; color:var(--soft); }
    .cta { display:flex; align-items:center; justify-content:center; width:100%; height:48px; margin:20px 0 14px; border-radius:10px; background:var(--accent); color:var(--bg); text-decoration:none; font-size:16px; font-weight:600; }
    .note { margin:0; font-size:13px; line-height:1.5; color:var(--soft); }
    .links { margin-top:16px; padding-top:12px; border-top:1px solid var(--border); display:flex; gap:14px; font-family:ui-monospace, monospace; font-size:12px; }
    .links a { color:var(--soft); text-decoration:none; }
  </style>
</head>
<body>
  <main>
    <div class="head">
      <img class="icon" src="./icon-512.png" alt="Interleaf icon" />
      <div>
        <h1>${APP_TITLE}</h1>
        <p class="meta">v${APP_VERSION} (${APP_BUILD}) · ${GIT_SHA} · ${IPA_SIZE}</p>
      </div>
    </div>
    <a class="cta" href="${ITMS_URL}">Install on iPhone</a>
    <p class="note">${INSTALL_NOTE}</p>
    <div class="links">
      <a href="./manifest.plist">manifest.plist</a>
      <a href="./Interleaf.ipa">Interleaf.ipa</a>
    </div>
  </main>
</body>
</html>
EOF

echo "==> Prepared OTA bundle in $OTA_DIR ($IPA_SIZE)"
echo "    Bundle ID : $APP_BUNDLE_ID"
echo "    Version   : $APP_VERSION ($APP_BUILD)"
echo "    Manifest  : $MANIFEST_URL"

if [[ "$BUILD_ONLY" -eq 1 ]]; then
  echo "Done (--build-only). Run 'mise run ios:ota -- --cf --serve-only' (Cloudflare R2) or 'mise run ios:ota -- --serve-only' (Tailscale)."
  exit 0
fi

# 6. Publish to Cloudflare R2 (`--cf`) or serve over Tailscale HTTPS
if [[ "$CF_PUBLISH" -eq 1 ]]; then
  echo "==> Uploading OTA bundle to Cloudflare R2 bucket '${R2_BUCKET}'..."
  upload_r2() {
    local key="$1"
    local mime="$2"
    if [[ -f "$OTA_DIR/$key" ]]; then
      bunx cf r2 objects put "$key" --bucket-name "$R2_BUCKET" --file "$OTA_DIR/$key" --content-type "$mime" >/dev/null
    fi
  }
  upload_r2 "Interleaf.ipa" "application/octet-stream"
  upload_r2 "manifest.plist" "application/xml; charset=utf-8"
  upload_r2 "index.html" "text/html; charset=utf-8"
  upload_r2 "icon-512.png" "image/png"
  upload_r2 "icon-57.png" "image/png"

  echo "==> Verifying live Cloudflare OTA endpoints..."
  curl -fsSI --max-time 10 "${BASE_URL}/manifest.plist" >/dev/null
  curl -fsSI --max-time 10 "${BASE_URL}/Interleaf.ipa" >/dev/null

  echo ""
  echo "================================================================"
  echo "  Open in iPhone Safari (Cloudflare HTTPS — no Tailscale needed):"
  echo "  ${BASE_URL}/"
  echo ""
  echo "  Direct itms-services install URL:"
  echo "  ${ITMS_URL}"
  echo "================================================================"
  exit 0
fi
if [[ -n "$REX_SERVER" ]]; then
  resolve_rex_session
  echo "==> Publishing OTA bundle to remote Rex host ($REX_SERVER -> ~/${REMOTE_DIR})..."
  run_remote_rex "ota-prep" "mkdir -p \"\$HOME/${REMOTE_DIR}\"" >/dev/null
  OTA_FILES=("$OTA_DIR/Interleaf.ipa" "$OTA_DIR/manifest.plist" "$OTA_DIR/index.html")
  [[ -f "$OTA_DIR/icon-512.png" ]] && OTA_FILES+=("$OTA_DIR/icon-512.png")
  [[ -f "$OTA_DIR/icon-57.png" ]] && OTA_FILES+=("$OTA_DIR/icon-57.png")
  rex -S "$REX_SERVER" cp -s "$REX_SESSION" "${OTA_FILES[@]}" ":${REMOTE_DIR}/"

  # Start HTTP server in a non-focused Rex tab if port is not already listening
  REMOTE_LISTENING="$(run_remote_rex "ota-port-check" "python3 -c 'import socket,sys; s=socket.socket(); sys.exit(0 if s.connect_ex((\"127.0.0.1\", ${LOCAL_PORT}))==0 else 1)' && echo up || echo down" | tail -n 1 | tr -d '\r')"
  if [[ "$REMOTE_LISTENING" != "up" ]]; then
    echo "==> Starting OTA HTTP server tab on remote Rex host (127.0.0.1:${LOCAL_PORT})..."
    rex -S "$REX_SERVER" window new "Interleaf OTA" -s "$REX_SESSION" --focus=false --json -- \
      python3 -c "
import functools, http.server, mimetypes, os
ota_dir = os.path.expanduser('~/${REMOTE_DIR}')
mimetypes.add_type('application/octet-stream', '.ipa')
mimetypes.add_type('application/xml', '.plist')
handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=ota_dir)
print(f'Serving {ota_dir} on http://127.0.0.1:${LOCAL_PORT}', flush=True)
http.server.ThreadingHTTPServer(('127.0.0.1', ${LOCAL_PORT}), handler).serve_forever()
" >/dev/null
    sleep 0.5
  fi

  echo "==> Ensuring Tailscale HTTPS serve on remote host (${BASE_URL})..."
  run_remote_rex "ota-serve" "tailscale serve --bg --https='${HTTPS_PORT}' 'http://127.0.0.1:${LOCAL_PORT}'" >/dev/null

  echo "==> Verifying live OTA endpoints..."
  curl -fsSI --max-time 10 "${BASE_URL}/manifest.plist" >/dev/null
  curl -fsSI --max-time 10 "${BASE_URL}/Interleaf.ipa" >/dev/null

  echo ""
  echo "================================================================"
  echo "  Open in iPhone Safari (with Tailscale active):"
  echo "  ${BASE_URL}/"
  echo ""
  echo "  Direct itms-services install URL:"
  echo "  ${ITMS_URL}"
  echo "================================================================"
  exit 0
fi

SERVER_PID=""
cleanup() {
  echo ""
  echo "==> Stopping Tailscale serve and local HTTP server..."
  tailscale serve --https="$HTTPS_PORT" off >/dev/null 2>&1 || true
  if [[ -n "$SERVER_PID" ]]; then
    kill "$SERVER_PID" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT INT TERM

python3 - "$OTA_DIR" "$LOCAL_PORT" <<'PY' &
import functools, http.server, mimetypes, sys
ota_dir, port = sys.argv[1], int(sys.argv[2])
mimetypes.add_type("application/octet-stream", ".ipa")
mimetypes.add_type("application/xml", ".plist")
handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=ota_dir)
http.server.ThreadingHTTPServer(("127.0.0.1", port), handler).serve_forever()
PY
SERVER_PID=$!

sleep 0.4
echo "==> Exposing over Tailscale HTTPS..."
tailscale serve --bg --https="$HTTPS_PORT" "http://127.0.0.1:${LOCAL_PORT}"

echo ""
echo "================================================================"
echo "  Open in iPhone Safari (with Tailscale active):"
echo "  ${BASE_URL}/"
echo ""
echo "  Direct itms-services install URL:"
echo "  ${ITMS_URL}"
echo "================================================================"
echo "Press Ctrl+C to stop serving."
wait "$SERVER_PID"
