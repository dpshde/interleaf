#!/usr/bin/env bash
# Background iOS OTA archive + Ad-Hoc sign + Cloudflare R2 uploader.
# Invoked detached by `.githooks/pre-push` whenever pushing to `refs/heads/main` on macOS
# so `git push` returns immediately with zero stall while the IPA updates cleanly in the background.
#
# Safety & concurrency:
# - Uses an atomic lockdir + `.pending` queue so rapid consecutive pushes never run two
#   competing `xcodebuild` processes; the active worker picks up the newest pushed SHA.
# - Runs in a dedicated detached git worktree (`/tmp/interleaf-ios-ota-wt`) so your active
#   checkout, dirty files, and branch switches are never touched.
# - Reuses the primary repo's `crates/target`, `node_modules`, and gitignored `mise.local.toml`.
set -euo pipefail

TARGET_SHA="${1:-HEAD}"
COMMON_ROOT="${2:-}"
LOCK_DIR="/tmp/interleaf-ios-ota.lock"
PENDING_FILE="/tmp/interleaf-ios-ota.pending"
WT_DIR="/tmp/interleaf-ios-ota-wt"

# Resolve the shared primary repo root (works from main checkout, sibling worktrees, or /tmp snapshot)
if [[ -z "$COMMON_ROOT" ]]; then
  COMMON_GIT_DIR="$(git rev-parse --path-format=absolute --git-common-dir)"
  COMMON_ROOT="$(cd "$COMMON_GIT_DIR/.." && pwd)"
fi
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
cd "$COMMON_ROOT"
RESOLVED_SHA="$(git -C "$COMMON_ROOT" rev-parse "$TARGET_SHA")"

# Record newest target SHA first so an in-flight worker will pick it up
printf '%s\n' "$RESOLVED_SHA" > "$PENDING_FILE"

acquire_lock() {
  if mkdir "$LOCK_DIR" 2>/dev/null; then
    printf '%s\n' "$$" > "$LOCK_DIR/pid"
    return 0
  fi
  if [[ -f "$LOCK_DIR/pid" ]]; then
    local old_pid
    old_pid="$(cat "$LOCK_DIR/pid" 2>/dev/null || true)"
    if [[ -n "$old_pid" ]] && ! kill -0 "$old_pid" 2>/dev/null; then
      rm -rf "$LOCK_DIR"
      if mkdir "$LOCK_DIR" 2>/dev/null; then
        printf '%s\n' "$$" > "$LOCK_DIR/pid"
        return 0
      fi
    fi
  fi
  return 1
}

if ! acquire_lock; then
  echo "[ios-ota-bg] $(date -u '+%Y-%m-%dT%H:%M:%SZ') Queued ${RESOLVED_SHA:0:7} behind active iOS OTA build."
  exit 0
fi

cleanup() {
  git -C "$COMMON_ROOT" worktree remove --force "$WT_DIR" >/dev/null 2>&1 || rm -rf "$WT_DIR"
  rm -rf "$LOCK_DIR"
}
trap cleanup EXIT

while [[ -f "$PENDING_FILE" ]]; do
  SHA="$(cat "$PENDING_FILE" 2>/dev/null || true)"
  rm -f "$PENDING_FILE"
  [[ -n "$SHA" ]] || break

  echo "================================================================"
  echo "[ios-ota-bg] $(date -u '+%Y-%m-%dT%H:%M:%SZ') Starting iOS OTA build & R2 upload for ${SHA:0:7}"
  echo "================================================================"

  git -C "$COMMON_ROOT" worktree remove --force "$WT_DIR" >/dev/null 2>&1 || rm -rf "$WT_DIR"
  git -C "$COMMON_ROOT" worktree prune >/dev/null 2>&1 || true
  git -C "$COMMON_ROOT" worktree add --force --detach "$WT_DIR" "$SHA"

  # Reuse main repo's node_modules and gitignored mise.local.toml (signing/team overrides)
  if [[ -d "$COMMON_ROOT/node_modules" && ! -e "$WT_DIR/node_modules" ]]; then
    ln -s "$COMMON_ROOT/node_modules" "$WT_DIR/node_modules"
  fi
  if [[ -f "$COMMON_ROOT/mise.local.toml" && ! -e "$WT_DIR/mise.local.toml" ]]; then
    cp "$COMMON_ROOT/mise.local.toml" "$WT_DIR/mise.local.toml"
  fi

  # Reuse shared Cargo target dir so Rust FFI builds stay incremental and fast
  export CARGO_TARGET_DIR="$COMMON_ROOT/crates/target"

  if (cd "$WT_DIR" && mise trust --yes >/dev/null 2>&1 || true; cd "$WT_DIR" && mise run ios:ota); then
    echo "[ios-ota-bg] $(date -u '+%Y-%m-%dT%H:%M:%SZ') SUCCESS: Uploaded iOS OTA IPA for ${SHA:0:7}"
  else
    echo "[ios-ota-bg] $(date -u '+%Y-%m-%dT%H:%M:%SZ') ERROR: iOS OTA build/upload failed for ${SHA:0:7}" >&2
    if command -v osascript >/dev/null 2>&1; then
      osascript -e "display notification \"iOS OTA upload failed for ${SHA:0:7}. Check /tmp/interleaf-ios-ota.log\" with title \"Interleaf iOS OTA\"" >/dev/null 2>&1 || true
    fi
  fi
done
