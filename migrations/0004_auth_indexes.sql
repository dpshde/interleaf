-- Production auth directory hardening indexes.
CREATE INDEX IF NOT EXISTS auth_challenges_secret_idx ON auth_challenges (kind, secret_hash);
CREATE INDEX IF NOT EXISTS auth_challenges_expires_idx ON auth_challenges (expires_at);
CREATE INDEX IF NOT EXISTS oauth_codes_expires_idx ON oauth_codes (expires_at);
CREATE INDEX IF NOT EXISTS rate_limits_window_idx ON rate_limits (window_start);
