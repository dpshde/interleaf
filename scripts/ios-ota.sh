#!/usr/bin/env bash
set -euo pipefail

# Build, Ad-Hoc sign, generate manifest.plist, and upload Interleaf.ipa to
# Cloudflare R2 (`https://interleaf.bible/ios/`) for wireless iPhone install via itms-services.
#
# Usage:
#   ./scripts/ios-ota.sh                # Full build + archive + sign + upload to Cloudflare R2 (/ios/)
#   ./scripts/ios-ota.sh --serve-only   # Upload previously built ios/build/ota/Interleaf.ipa to Cloudflare R2
#   ./scripts/ios-ota.sh --build-only   # Build signed IPA + manifest.plist without uploading
#
# Optional env overrides (put personal signing overrides in gitignored mise.local.toml):
#   IOS_TEAM_ID=467UZHSCC3
#   IOS_BUNDLE_ID=dev.dpshade.interleaf
#   IOS_EXPORT_METHOD=release-testing   # release-testing (Ad-Hoc) | debugging (Development)
#   IOS_PROFILE_SPECIFIER=""            # Optional manual Ad-Hoc profile name/UUID
#   ASC_KEY_PATH=""                     # Optional App Store Connect API .p8 key for headless signing
#   ASC_KEY_ID=""
#   ASC_ISSUER_ID=""
#   IOS_OTA_CF_URL="https://interleaf.bible/ios"
#   IOS_OTA_R2_BUCKET="interleaf-ota"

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
CF_URL="${IOS_OTA_CF_URL:-https://interleaf.bible/ios}"
R2_BUCKET="${IOS_OTA_R2_BUCKET:-interleaf-ota}"

BUILD_ONLY=0
SERVE_ONLY=0
for arg in "$@"; do
  case "$arg" in
    --build-only) BUILD_ONLY=1 ;;
    --serve-only) SERVE_ONLY=1 ;;
    --cf|--r2) ;; # R2 is now the sole default OTA publisher
    -h|--help)
      sed -n '3,21p' "$0"
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 1
      ;;
  esac
done

BASE_URL="${CF_URL%/}"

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
GIT_SHA_FULL="$(git -C "$ROOT_DIR" rev-parse HEAD 2>/dev/null || echo "$GIT_SHA")"
GIT_COMMIT_URL="https://github.com/dpshde/interleaf/commit/${GIT_SHA_FULL}"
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
INSTALL_NOTE="Open this page in iPhone Safari on a registered device. After tapping Install, return to your Home Screen to watch ${APP_TITLE} download."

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
    .meta a { color:inherit; text-decoration:none; border-bottom:1px solid var(--border); }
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
        <p class="meta">v${APP_VERSION} (${APP_BUILD}) · <a href="${GIT_COMMIT_URL}" target="_blank" rel="noopener">${GIT_SHA}</a> · ${IPA_SIZE}</p>
      </div>
    </div>
    <a class="cta" href="${ITMS_URL}">Install on iPhone</a>
    <p class="note">${INSTALL_NOTE}</p>
    <div class="links">
      <a href="${GIT_COMMIT_URL}" target="_blank" rel="noopener">${GIT_SHA}</a>
      <a href="./manifest.plist">manifest.plist</a>
      <a href="./Interleaf.ipa">Interleaf.ipa</a>
    </div>
  </main>
</body>
</html>
EOF

echo "==> Prepared OTA bundle in $OTA_DIR ($IPA_SIZE)"
echo "    Bundle ID : $APP_BUNDLE_ID"
echo "    Version   : $APP_VERSION ($APP_BUILD) [${GIT_SHA}]"
echo "    Manifest  : $MANIFEST_URL"

if [[ "$BUILD_ONLY" -eq 1 ]]; then
  echo "Done (--build-only). Run 'mise run ios:ota -- --serve-only' to upload to Cloudflare R2."
  exit 0
fi

# 6. Upload to Cloudflare R2 (sole canonical iOS OTA host at https://interleaf.bible/ios/)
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
echo "  Open in iPhone Safari (Cloudflare R2 HTTPS):"
echo "  ${BASE_URL}/"
echo ""
echo "  Commit : ${GIT_COMMIT_URL}"
echo "  Direct : ${ITMS_URL}"
echo "================================================================"
