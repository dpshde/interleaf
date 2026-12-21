#!/usr/bin/env sh
# Install the `interleaf` CLI & Bubbletea TUI (works offline with local .leaf files or remote /v1/leaf).
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/dpshde/interleaf/main/scripts/install.sh | sh
set -eu

REPO="${INTERLEAF_REPO:-dpshde/interleaf}"
VERSION="${INTERLEAF_VERSION:-latest}"
BIN_DIR="${INTERLEAF_BIN_DIR:-$HOME/.local/bin}"

detect_os() {
  case "$(uname -s)" in
    Darwin*) echo "darwin" ;;
    Linux*)  echo "linux" ;;
    *)
      echo "Unsupported OS: $(uname -s). Build from source with: CGO_ENABLED=0 go install github.com/${REPO}/cli/cmd/interleaf@latest" >&2
      exit 1
      ;;
  esac
}

detect_arch() {
  case "$(uname -m)" in
    arm64|aarch64) echo "arm64" ;;
    x86_64|amd64)  echo "amd64" ;;
    *)
      echo "Unsupported architecture: $(uname -m). Build from source with: CGO_ENABLED=0 go install github.com/${REPO}/cli/cmd/interleaf@latest" >&2
      exit 1
      ;;
  esac
}

OS="$(detect_os)"
ARCH="$(detect_arch)"
mkdir -p "$BIN_DIR"

ASSET="interleaf_${OS}_${ARCH}.tar.gz"
if [ "$VERSION" = "latest" ]; then
  BASE_URL="https://github.com/${REPO}/releases/latest/download"
else
  BASE_URL="https://github.com/${REPO}/releases/download/${VERSION}"
fi
DOWNLOAD_URL="${BASE_URL}/${ASSET}"
CHECKSUMS_URL="${BASE_URL}/checksums.txt"

verify_checksum() {
  file="$1"
  sums="$2"
  expected="$(awk -v name="$ASSET" '$2 == name || $2 == "*" name { print $1; exit }' "$sums")"
  if [ -z "$expected" ]; then
    echo "ERROR: No SHA-256 checksum entry found for ${ASSET} in checksums.txt." >&2
    return 1
  fi
  if command -v sha256sum >/dev/null 2>&1; then
    actual="$(sha256sum "$file" | awk '{ print $1 }')"
  elif command -v shasum >/dev/null 2>&1; then
    actual="$(shasum -a 256 "$file" | awk '{ print $1 }')"
  else
    echo "ERROR: Neither sha256sum nor shasum is installed; refusing to install unverified binary (set INTERLEAF_ALLOW_UNVERIFIED=1 to override)." >&2
    return 1
  fi
  if [ "$actual" != "$expected" ]; then
    echo "ERROR: Checksum mismatch for ${ASSET}: expected ${expected}, got ${actual}" >&2
    return 1
  fi
}

# Returns:
#   0 -> downloaded, verified, and installed
#   1 -> checksum verification failed (hard abort; never silently fall back)
#   2 -> release archive unavailable (caller may fall back to Go source build)
install_from_release() {
  TMP_DIR="$(mktemp -d)"
  trap 'rm -rf "$TMP_DIR"' EXIT INT TERM
  if ! curl -fsSL "$DOWNLOAD_URL" -o "${TMP_DIR}/${ASSET}" 2>/dev/null; then
    return 2
  fi
  if [ "${INTERLEAF_ALLOW_UNVERIFIED:-0}" != "1" ]; then
    if ! curl -fsSL "$CHECKSUMS_URL" -o "${TMP_DIR}/checksums.txt" 2>/dev/null; then
      echo "ERROR: Failed to download ${CHECKSUMS_URL}; refusing to install unverified binary (set INTERLEAF_ALLOW_UNVERIFIED=1 to override)." >&2
      return 1
    fi
    verify_checksum "${TMP_DIR}/${ASSET}" "${TMP_DIR}/checksums.txt" || return 1
  fi
  tar -xzf "${TMP_DIR}/${ASSET}" -C "$TMP_DIR"
  if [ -f "${TMP_DIR}/interleaf" ]; then
    install -m 755 "${TMP_DIR}/interleaf" "${BIN_DIR}/interleaf"
    return 0
  fi
  return 2
}

install_from_go() {
  if ! command -v go >/dev/null 2>&1; then
    return 1
  fi
  echo "Building interleaf from source via Go (CGO_ENABLED=0)..."
  CGO_ENABLED=0 GOBIN="$BIN_DIR" go install "github.com/${REPO}/cli/cmd/interleaf@latest"
}

if [ "${INTERLEAF_FROM_SOURCE:-0}" != "1" ]; then
  rc=0
  install_from_release || rc=$?
  if [ "$rc" -eq 0 ]; then
    echo "Installed interleaf (${OS}/${ARCH}) to ${BIN_DIR}/interleaf"
  elif [ "$rc" -eq 1 ]; then
    exit 1
  elif install_from_go; then
    echo "Installed interleaf from source to ${BIN_DIR}/interleaf"
  else
    echo "Could not download prebuilt release (${DOWNLOAD_URL}) and Go is not installed." >&2
    echo "Install mise (mise use -g packslip:${REPO}@latest), Nix/jdix (nix run github:${REPO}), or Go 1.21+ and retry." >&2
    exit 1
  fi
elif install_from_go; then
  echo "Installed interleaf from source to ${BIN_DIR}/interleaf"
else
  echo "INTERLEAF_FROM_SOURCE=1 requested, but Go is not installed." >&2
  exit 1
fi

case ":${PATH}:" in
  *":${BIN_DIR}:"*) ;;
  *)
    echo ""
    echo "Add ${BIN_DIR} to your PATH to run 'interleaf' from anywhere:"
    echo "  export PATH=\"${BIN_DIR}:\$PATH\""
    ;;
esac

echo ""
echo "Try it offline with any local .leaf file:"
echo "  interleaf study.leaf"
echo "Or connect to your remote /v1/leaf account:"
echo "  interleaf login"
