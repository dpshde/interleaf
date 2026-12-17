#!/usr/bin/env sh
# Install the Interleaf `leaf` CLI & Bubbletea TUI (works offline with local .leaf files or remote /v1/leaf).
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/dpshde/interleaf/main/scripts/install-leaf.sh | sh
set -eu

REPO="${INTERLEAF_REPO:-dpshde/interleaf}"
VERSION="${INTERLEAF_VERSION:-latest}"
BIN_DIR="${INTERLEAF_BIN_DIR:-$HOME/.local/bin}"

detect_os() {
  case "$(uname -s)" in
    Darwin*) echo "darwin" ;;
    Linux*)  echo "linux" ;;
    *)
      echo "Unsupported OS: $(uname -s). Build from source with: CGO_ENABLED=0 go install github.com/${REPO}/cli/cmd/leaf@latest" >&2
      exit 1
      ;;
  esac
}

detect_arch() {
  case "$(uname -m)" in
    arm64|aarch64) echo "arm64" ;;
    x86_64|amd64)  echo "amd64" ;;
    *)
      echo "Unsupported architecture: $(uname -m). Build from source with: CGO_ENABLED=0 go install github.com/${REPO}/cli/cmd/leaf@latest" >&2
      exit 1
      ;;
  esac
}

OS="$(detect_os)"
ARCH="$(detect_arch)"
mkdir -p "$BIN_DIR"

ASSET="leaf_${OS}_${ARCH}.tar.gz"
if [ "$VERSION" = "latest" ]; then
  DOWNLOAD_URL="https://github.com/${REPO}/releases/latest/download/${ASSET}"
else
  DOWNLOAD_URL="https://github.com/${REPO}/releases/download/${VERSION}/${ASSET}"
fi

install_from_release() {
  TMP_DIR="$(mktemp -d)"
  trap 'rm -rf "$TMP_DIR"' EXIT INT TERM
  if curl -fsSL "$DOWNLOAD_URL" -o "${TMP_DIR}/${ASSET}" 2>/dev/null; then
    tar -xzf "${TMP_DIR}/${ASSET}" -C "$TMP_DIR"
    if [ -f "${TMP_DIR}/leaf" ]; then
      install -m 755 "${TMP_DIR}/leaf" "${BIN_DIR}/leaf"
      return 0
    fi
  fi
  return 1
}

install_from_go() {
  if ! command -v go >/dev/null 2>&1; then
    return 1
  fi
  echo "Building leaf from source via Go (CGO_ENABLED=0)..."
  CGO_ENABLED=0 GOBIN="$BIN_DIR" go install "github.com/${REPO}/cli/cmd/leaf@latest"
}

if [ "${INTERLEAF_FROM_SOURCE:-0}" != "1" ] && install_from_release; then
  echo "Installed leaf (${OS}/${ARCH}) to ${BIN_DIR}/leaf"
elif install_from_go; then
  echo "Installed leaf from source to ${BIN_DIR}/leaf"
else
  echo "Could not download prebuilt release (${DOWNLOAD_URL}) and Go is not installed." >&2
  echo "Install Go 1.21+ or mise (mise use -g go:github.com/${REPO}/cli/cmd/leaf@latest) and retry." >&2
  exit 1
fi

case ":${PATH}:" in
  *":${BIN_DIR}:"*) ;;
  *)
    echo ""
    echo "Add ${BIN_DIR} to your PATH to run 'leaf' from anywhere:"
    echo "  export PATH=\"${BIN_DIR}:\$PATH\""
    ;;
esac

echo ""
echo "Try it offline with any local .leaf file:"
echo "  leaf study.leaf"
echo "Or connect to your remote /v1/leaf account:"
echo "  leaf login"
