// Pure validation & encoding helpers for mini-public profile handles, avatar thumbnails, and opt-in nudge contacts.

export const HANDLE_RE = /^[a-z0-9][a-z0-9_-]{1,29}$/;
export const MAX_AVATAR_BYTES = 24 * 1024;
export const MIN_AVATAR_BYTES = 32;
const E164_RE = /^\+[1-9]\d{7,14}$/;
const NUDGE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const RESERVED_HANDLES = new Set([
  "admin", "account", "api", "about", "auth", "bible", "circle", "circles", "closer", "connect",
  "faq", "help", "link", "login", "logout", "me", "names", "oauth", "privacy", "profile", "profiles",
  "proofs", "root", "route", "schedule", "search", "selah", "settings", "share", "signin", "signout",
  "support", "timeline", "u", "unlock", "user", "users", "vault",
]);

export function cleanDisplayName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(/[\r\n\t]+/g, " ").trim();
  if (!cleaned || cleaned.length > 40) return null;
  return cleaned;
}

export function normalizeHandle(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const normalized = raw.trim().toLowerCase().replace(/^@+/, "");
  if (!HANDLE_RE.test(normalized) || RESERVED_HANDLES.has(normalized)) return null;
  return normalized;
}

export function normalizeNudgeContact(
  raw: unknown,
): { ok: true; contact: string | null; kind: "phone" | "email" | null } | { ok: false; error: string } {
  if (raw === null || raw === undefined) return { ok: true, contact: null, kind: null };
  if (typeof raw !== "string") return { ok: false, error: "Contact must be a phone number or email address" };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, contact: null, kind: null };
  if (trimmed.includes("@")) {
    const email = trimmed.toLowerCase();
    if (email.length > 254 || !NUDGE_EMAIL_RE.test(email)) {
      return { ok: false, error: "Enter a valid phone number (e.g. (555) 123-4567) or email address" };
    }
    return { ok: true, contact: email, kind: "email" };
  }
  const compact = trimmed.replace(/[\s().-]+/g, "");
  let normalized = compact;
  if (/^\d{10}$/.test(compact)) normalized = `+1${compact}`;
  else if (/^1\d{10}$/.test(compact)) normalized = `+${compact}`;
  if (!E164_RE.test(normalized)) {
    return { ok: false, error: "Enter a valid phone number (e.g. (555) 123-4567) or email address" };
  }
  return { ok: true, contact: normalized, kind: "phone" };
}

export function avatarUrlFor(handle: string | null | undefined, updatedAt: number | null | undefined): string | null {
  if (!handle || !updatedAt || updatedAt <= 0) return null;
  return `/u/${encodeURIComponent(handle)}/avatar?v=${updatedAt}`;
}

export function detectAvatarMime(bytes: Uint8Array): "image/webp" | "image/jpeg" | "image/png" | null {
  if (bytes.byteLength < 12) return null;
  if (
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  return null;
}

export function encodeBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.byteLength; i += 1) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin);
}

export function decodeBase64(b64: string): Uint8Array | null {
  try {
    const clean = b64.replace(/\s+/g, "");
    if (!clean || clean.length > Math.ceil((MAX_AVATAR_BYTES * 4) / 3) + 16) return null;
    const bin = atob(clean);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}
