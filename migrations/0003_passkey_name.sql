-- Optional display name for a passkey (user-renameable; defaulted from the User-Agent on create).
ALTER TABLE passkeys ADD COLUMN name TEXT;
