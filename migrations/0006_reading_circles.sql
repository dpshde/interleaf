-- Opt-in nudge contact on users (E.164 phone e.g. +15551234567, or email address).
-- Strictly shared ONLY with authenticated fellow members of Reading Circles you join;
-- NEVER exposed on public /u/<handle> profiles.
ALTER TABLE users ADD COLUMN nudge_contact TEXT;

-- Plan-scoped Reading Circles for shared daily Bible reading progress.
-- Supports both built-in plans and any custom reading plan (via plan_json).
CREATE TABLE reading_circles (
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL,
  plan_name TEXT NOT NULL,
  plan_json TEXT,
  start_date TEXT NOT NULL,
  invite_code TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX reading_circles_invite_idx ON reading_circles (invite_code);
CREATE INDEX reading_circles_creator_idx ON reading_circles (created_by);

CREATE TABLE reading_circle_members (
  circle_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (circle_id, user_id)
);
CREATE INDEX reading_circle_members_user_idx ON reading_circle_members (user_id);

CREATE TABLE reading_circle_checks (
  circle_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  date TEXT NOT NULL,
  checked_at INTEGER NOT NULL,
  PRIMARY KEY (circle_id, user_id, date)
);
CREATE INDEX reading_circle_checks_circle_idx ON reading_circle_checks (circle_id, date);

-- Opt-in mini-public profiles (/u/<handle>): exposes display name, Proofs verses mastered
-- (projected from LibraryDO so public views never wake private DOs), and shared-circle
-- status strictly for authenticated viewers who share a circle with the profile owner.
CREATE TABLE user_profiles (
  user_id TEXT PRIMARY KEY,
  handle TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  is_public INTEGER NOT NULL DEFAULT 1,
  proofs_mastered_count INTEGER NOT NULL DEFAULT 0,
  proofs_updated_at INTEGER NOT NULL DEFAULT 0,
  plans_summary_json TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX user_profiles_handle_idx ON user_profiles (handle);

-- Small client-cropped 128x128 profile avatar thumbnails (<= 24 KB raw WebP/JPEG/PNG).
-- Kept in a separate table so circle/profile JSON queries never touch image bytes.
CREATE TABLE user_profile_avatars (
  user_id TEXT PRIMARY KEY,
  mime TEXT NOT NULL,
  data_b64 TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

