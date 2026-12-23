-- Bound SSH public key fingerprints for zero-secret returning `ssh` sessions into Interleaf `.leaf` & Spaces.
-- Stores only public key SHA-256 fingerprints and display metadata (zero plaintext bearer secrets at rest).
CREATE TABLE IF NOT EXISTS ssh_keys (
  fp TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);
CREATE INDEX IF NOT EXISTS ssh_keys_user_idx ON ssh_keys (user_id);
