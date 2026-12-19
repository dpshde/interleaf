/**
 * Editorial, self-contained OAuth 2.1 + PKCE sign-in & consent page served on
 * `GET /oauth/authorize` and `GET /connect` for Interleaf, native iOS,
 * Workers previews, local development, and MCP clients.
 *
 * Combines the trust model of Selah Vault's original `/connect` consent screen
 * (paired app marks with 3-dot link, flush hairline permission rows with
 * can/can't/expiry trust signals, passkey sign-in + registration, mobile
 * primary-first ordering) with route.bible's warm paper/obsidian palette,
 * Byte-0 SSR for already-signed-in sessions, and power-user `.leaf` details
 * tucked quietly behind an expandable disclosure.
 */
import type { ClientMetadata } from "./clients";

export interface OAuthInitialUser {
  id: string;
  name?: string | null;
  email?: string | null;
  avatarUrl?: string | null;
}

const GRANT_DAYS = 90;

function escHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function safeJson(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");
}

type ConsentIcon = "eye" | "bookmark" | "note" | "calendar" | "cards" | "lock" | "clock";

interface ConsentLine {
  ok: boolean;
  icon: ConsentIcon;
  text: string;
  mark?: "check" | "x" | "none";
}

const ICONS: Record<ConsentIcon | "check" | "x", string> = {
  eye: "M247.31,124.76c-.35-.79-8.82-19.58-27.65-38.41C194.57,61.26,162.88,48,128,48S61.43,61.26,36.34,86.35C17.51,105.18,9,124,8.69,124.76a8,8,0,0,0,0,6.5c.35.79,8.82,19.57,27.65,38.4C61.43,194.74,93.12,208,128,208s66.57-13.26,91.66-38.34c18.83-18.83,27.3-37.61,27.65-38.4A8,8,0,0,0,247.31,124.76ZM128,192c-30.78,0-57.67-11.19-79.93-33.25A133.47,133.47,0,0,1,25,128,133.33,133.33,0,0,1,48.07,97.25C70.33,75.19,97.22,64,128,64s57.67,11.19,79.93,33.25A133.46,133.46,0,0,1,231.05,128C223.84,141.46,192.43,192,128,192Zm0-112a48,48,0,1,0,48,48A48.05,48.05,0,0,0,128,80Zm0,80a32,32,0,1,1,32-32A32,32,0,0,1,128,160Z",
  bookmark:
    "M184,32H72A16,16,0,0,0,56,48V224a8,8,0,0,0,12.24,6.78L128,193.43l59.77,37.35A8,8,0,0,0,200,224V48A16,16,0,0,0,184,32Zm0,177.57-51.77-32.35a8,8,0,0,0-8.48,0L72,209.57V48H184Z",
  note: "M208,32H48A16,16,0,0,0,32,48V208a16,16,0,0,0,16,16H156.69A15.86,15.86,0,0,0,168,219.31L219.31,168A15.86,15.86,0,0,0,224,156.69V48A16,16,0,0,0,208,32ZM48,48H208V152H160a8,8,0,0,0-8,8v48H48Zm148.69,112L168,188.69V160Z",
  calendar:
    "M208,32H184V24a8,8,0,0,0-16,0v8H88V24a8,8,0,0,0-16,0v8H48A16,16,0,0,0,32,48V208a16,16,0,0,0,16,16H208a16,16,0,0,0,16-16V48A16,16,0,0,0,208,32ZM48,48H72v8a8,8,0,0,0,16,0V48h80v8a8,8,0,0,0,16,0V48h24V80H48ZM208,208H48V96H208V208Z",
  cards:
    "M216,40H72A16,16,0,0,0,56,56V72H40A16,16,0,0,0,24,88V200a16,16,0,0,0,16,16H184a16,16,0,0,0,16-16V184h16a16,16,0,0,0,16-16V56A16,16,0,0,0,216,40ZM184,200H40V88H184Zm32-32H200V88a16,16,0,0,0-16-16H72V56H216Z",
  lock: "M208,80H176V56a48,48,0,0,0-96,0V80H48A16,16,0,0,0,32,96V208a16,16,0,0,0,16,16H208a16,16,0,0,0,16-16V96A16,16,0,0,0,208,80ZM96,56a32,32,0,0,1,64,0V80H96ZM208,208H48V96H208V208Z",
  clock:
    "M128,24A104,104,0,1,0,232,128,104.11,104.11,0,0,0,128,24Zm0,192a88,88,0,1,1,88-88A88.1,88.1,0,0,1,128,216Zm64-88a8,8,0,0,1-8,8H128a8,8,0,0,1-8-8V72a8,8,0,0,1,16,0v48h48A8,8,0,0,1,192,128Z",
  check:
    "M229.66,77.66l-128,128a8,8,0,0,1-11.32,0l-56-56a8,8,0,0,1,11.32-11.32L96,188.69,218.34,66.34a8,8,0,0,1,11.32,11.32Z",
  x: "M205.66,194.34a8,8,0,0,1-11.32,11.32L128,139.31,61.66,205.66a8,8,0,0,1-11.32-11.32L116.69,128,50.34,61.66A8,8,0,0,1,61.66,50.34L128,116.69l66.34-66.35a8,8,0,0,1,11.32,11.32L139.31,128Z",
};

const ROUTE_BIBLE_MARK_SVG = `<svg viewBox="0 0 100 100" width="38" height="38" aria-hidden="true" focusable="false"><path d="M32.5 32.5 L45 45 L45 35 L55 35 L55 45 L67.5 32.5 L52.828 17.828 A4 4 0 0 0 47.172 17.828 Z" fill="#8FA37A"/><path d="M67.5 32.5 L55 45 L65 45 L65 55 L55 55 L67.5 67.5 L82.172 52.828 A4 4 0 0 0 82.172 47.172 Z" fill="#C9A24E"/><path d="M67.5 67.5 L55 55 L55 58 L57.111 72.247 A2.5 2.5 0 0 0 61.352 73.648 Z" fill="#4D3C22"/><path d="M32.5 67.5 L38.648 73.648 A2.5 2.5 0 0 0 42.889 72.247 L45 58 L45 55 Z" fill="#4D3C22"/><path d="M32.5 67.5 L45 55 L35 55 L35 45 L45 45 L32.5 32.5 L17.828 47.172 A4 4 0 0 0 17.828 52.828 Z" fill="#C9A24E"/></svg>`;

const INTERLEAF_MARK_SVG = `<svg viewBox="0 0 100 100" width="32" height="32" fill="none" aria-hidden="true" focusable="false"><g transform="translate(-0.34 0.15) rotate(14 50 50)"><path d="M 36 15 A 3 3 0 0 1 39 12 L 61 12 A 3 3 0 0 1 64 15 L 64 18.7 A 1.8 1.8 0 0 1 62.2 20.5 L 37.8 20.5 A 1.8 1.8 0 0 1 36 18.7 Z" fill="#1B1A18"/><defs><clipPath id="il-oauth-nib"><path d="M 35.947 25.383 A 2.2 2.2 0 0 1 37.989 24 L 62.011 24 A 2.2 2.2 0 0 1 64.053 25.383 L 72.84 47.35 A 3.6 3.6 0 0 1 72.591 50.527 L 51.891 85.322 A 2.2 2.2 0 0 1 48.109 85.322 L 27.409 50.527 A 3.6 3.6 0 0 1 27.16 47.35 Z"/></clipPath></defs><g clip-path="url(#il-oauth-nib)"><polygon points="15,20 50,20 50,69 15,63.5" fill="#C33D29"/><polygon points="50,20 85,20 85,63.5 50,69" fill="#942818"/><polygon points="15,63.5 50,69 85,63.5 50,92" fill="#C9A24E"/><polyline points="20,63.5 50,69 80,63.5" fill="none" stroke="#F8F6E7" stroke-width="3"/><g transform="translate(50 46.5) scale(0.75) translate(-50 -46.5)"><path d="M 51.5 30.5 C 56.2 37.5 59 43 58.8 49 C 58.6 54.8 54.6 58.4 50 59.4 C 44.8 58.4 40.8 54.4 41.2 48.5 C 41.4 45.5 42.4 43 43.8 41.2 C 43.8 44 45 45.2 45.6 45.4 C 45.2 41.2 47.6 35.5 51.5 30.5 Z" fill="#F8F6E7"/></g><polygon points="48.40,53.63 51.60,53.63 51.00,90 49.00,90" fill="#F8F6E7"/></g></g></svg>`;

function renderClientMark(client: ClientMetadata | undefined, clientName: string): string {
  const id = (client?.id ?? "").toLowerCase();
  const name = clientName.toLowerCase();
  if (id.includes("interleaf") || name.includes("interleaf")) {
    return `<span class="oauth-logo oauth-logo--client" aria-hidden="true">${INTERLEAF_MARK_SVG}</span>`;
  }
  if (id.includes("route.bible") || id.includes("route-bible") || name.includes("route.bible")) {
    return `<span class="oauth-logo oauth-logo--rb" aria-hidden="true">${ROUTE_BIBLE_MARK_SVG}</span>`;
  }
  const initial = (clientName.trim()[0] ?? "A").toUpperCase();
  return `<span class="oauth-logo oauth-logo--mono" aria-hidden="true">${escHtml(initial)}</span>`;
}

/**
 * Calm, plain-English consent lines modeled on Selah Vault's original `/connect`
 * trust design: concise grouped capabilities, explicit guardrail of what cannot
 * be touched, and transparent expiry/revocation.
 */
function buildConsentLines(scopes: readonly string[]): ConsentLine[] {
  const has = (s: string) => scopes.includes(s);
  const hasWrite = scopes.some((s) => s.endsWith(":write"));
  const hasPropose = has("leaf:propose");
  const hasRead = has("read") || has("leaf:read");
  const lines: ConsentLine[] = [];

  const hasStudyWrite = has("leaf:write") || has("highlights:write") || has("notes:write") || has("passages:write");

  if (!hasWrite && !hasPropose) {
    lines.push({
      ok: true,
      icon: "eye",
      text: "View your highlights, notes, reading plans, and Proofs",
      mark: "check",
    });
  } else if (!hasWrite && hasPropose) {
    lines.push({
      ok: true,
      icon: "eye",
      text: "Read your highlights, notes, and saved passages",
      mark: "check",
    });
    lines.push({
      ok: true,
      icon: "note",
      text: "Suggest new notes and links (kept separate until you approve)",
      mark: "check",
    });
  } else if (has("leaf:write") || (has("highlights:write") && has("notes:write"))) {
    lines.push({
      ok: true,
      icon: "bookmark",
      text: hasRead
        ? "View and sync your highlights, notes, and saved passages"
        : "Sync your highlights, notes, and saved passages",
      mark: "check",
    });
  } else {
    if (hasRead) {
      lines.push({
        ok: true,
        icon: "eye",
        text: "View your highlights, notes, plans, and study history",
        mark: "check",
      });
    }
    if (has("highlights:write")) {
      lines.push({ ok: true, icon: "bookmark", text: "Save and remove verse highlights", mark: "check" });
    }
    if (has("notes:write")) {
      lines.push({ ok: true, icon: "note", text: "Create and edit study notes", mark: "check" });
    }
    if (has("passages:write")) {
      lines.push({ ok: true, icon: "bookmark", text: "Save and remove passages", mark: "check" });
    }
  }

  if (has("schedules:write")) {
    lines.push({
      ok: true,
      icon: "calendar",
      text: "Save reading plans and daily progress",
      mark: "check",
    });
  }
  if (has("srs:write")) {
    lines.push({
      ok: true,
      icon: "cards",
      text: "Sync Proofs memorization progress",
      mark: "check",
    });
  }
  if (!hasStudyWrite && !has("schedules:write") && !has("srs:write") && hasWrite) {
    lines.push({ ok: true, icon: "eye", text: "Update your synced study data", mark: "check" });
  }

  lines.push({
    ok: false,
    icon: "lock",
    text: hasWrite
      ? "Cannot delete your account or change sign-in methods"
      : hasPropose
        ? "Cannot edit or delete your notes"
        : "Cannot change or delete anything",
    mark: "x",
  });
  lines.push({
    ok: true,
    icon: "clock",
    text: `Access expires in ${GRANT_DAYS} days · disconnect anytime`,
    mark: "none",
  });

  return lines;
}

function safeCancelUrl(redirectUri: string | undefined, state: string | undefined): string | null {
  if (!redirectUri) return null;
  try {
    const u = new URL(redirectUri);
    u.searchParams.set("error", "access_denied");
    if (state) u.searchParams.set("state", state);
    return u.toString();
  } catch {
    return null;
  }
}

function userDisplayLabel(user: OAuthInitialUser): string {
  if (user.name && user.name.trim() && user.name.trim() !== "Personal") return user.name.trim();
  if (user.email) return user.email;
  return user.name?.trim() || user.id;
}

function userDisplaySub(user: OAuthInitialUser): string {
  const label = userDisplayLabel(user);
  const email = user.email?.trim() || "";
  if (email && email.toLowerCase() !== label.toLowerCase()) return email;
  return "";
}

function userInitial(user: OAuthInitialUser): string {
  const src = (userDisplayLabel(user)[0] ?? "U").toUpperCase();
  return src;
}

function safeAvatarUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return null;
  if (trimmed.startsWith("/u/") || trimmed.startsWith("https://")) return trimmed;
  return null;
}

export function renderOAuthConsentHtml(input: {
  brand: string;
  valid: boolean;
  errorDetail?: string;
  client?: ClientMetadata;
  clientId?: string;
  redirectUri?: string;
  scopes?: string[];
  codeChallenge?: string;
  codeChallengeMethod?: string;
  state?: string;
  appleClientId?: string | null;
  googleConfigured?: boolean;
  emailConfigured?: boolean;
  theme?: "light" | "dark" | null;
  initialUser?: OAuthInitialUser | null;
}): Response {
  const themeAttr = input.theme ? ` data-theme="${input.theme}"` : "";
  const clientName = input.client?.name ?? input.clientId ?? "App";
  const scopes = input.scopes ?? ["read"];
  const initialUser = input.initialUser ?? null;
  const initialAvatarUrl = safeAvatarUrl(initialUser?.avatarUrl);
  const initialSub = initialUser ? userDisplaySub(initialUser) : "";
  const isSignedInAtBoot = Boolean(initialUser);
  const cancelHref = safeCancelUrl(input.redirectUri, input.state);

  let clientHost = "";
  if (input.client?.homepage) {
    try {
      clientHost = new URL(input.client.homepage).host;
    } catch {
      clientHost = "";
    }
  } else if (input.redirectUri) {
    try {
      clientHost = new URL(input.redirectUri).host;
    } catch {
      clientHost = "";
    }
  }

  const consentLines = buildConsentLines(scopes);
  const permsHtml = consentLines
    .map((line) => {
      const markHtml =
        line.mark === "none"
          ? ""
          : `<svg class="oauth-mark" viewBox="0 0 256 256" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="${ICONS[line.mark ?? "check"]}"/></svg>`;
      return `<li data-ok="${line.ok}">
        <svg class="oauth-ico" viewBox="0 0 256 256" width="17" height="17" fill="currentColor" aria-hidden="true"><path d="${ICONS[line.icon]}"/></svg>
        <span>${escHtml(line.text)}</span>
        ${markHtml}
      </li>`;
    })
    .join("");

  const scopePillsHtml = scopes.map((s) => `<code>${escHtml(s)}</code>`).join("");
  const showSingleBrand =
    clientName.toLowerCase() === input.brand.toLowerCase() ||
    (input.client?.id ?? "").toLowerCase() === "route.bible";

  const lockupHtml = showSingleBrand
    ? `<div class="oauth-logos" aria-hidden="true">
        <span class="oauth-logo oauth-logo--rb">${ROUTE_BIBLE_MARK_SVG}</span>
      </div>`
    : `<div class="oauth-logos" aria-hidden="true">
        ${renderClientMark(input.client, clientName)}
        <span class="oauth-link"><span></span><span></span><span></span></span>
        <span class="oauth-logo oauth-logo--rb">${ROUTE_BIBLE_MARK_SVG}</span>
      </div>`;

  const boot = safeJson({
    valid: input.valid,
    brand: input.brand,
    clientName,
    client_id: input.clientId ?? "",
    redirect_uri: input.redirectUri ?? "",
    scope: scopes.join(" "),
    code_challenge: input.codeChallenge ?? "",
    code_challenge_method: input.codeChallengeMethod ?? "S256",
    state: input.state ?? "",
    appleClientId: input.appleClientId ?? null,
    googleConfigured: Boolean(input.googleConfigured),
    emailConfigured: Boolean(input.emailConfigured),
    initialUser,
  });

  const html = `<!doctype html>
<html lang="en"${themeAttr}>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="color-scheme" content="light dark">
  <link rel="icon" type="image/svg+xml" href="/favicon.svg?v=9i">
  <link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png?v=9i">
  <link rel="shortcut icon" href="/favicon.ico?v=9i">
  <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png?v=9i">
  <meta name="referrer" content="no-referrer">
  <title>${input.valid ? `Connect ${escHtml(clientName)}` : "Connection error"} · ${escHtml(input.brand)}</title>
  <style>
    @font-face {
      font-family: "Newsreader";
      src: url("/fonts/Newsreader-Variable.woff2") format("woff2");
      font-weight: 400 600;
      font-style: normal;
      font-display: swap;
    }
    @font-face {
      font-family: "Source Sans 3";
      src: url("/fonts/SourceSans3-Variable.woff2") format("woff2");
      font-weight: 400 600;
      font-style: normal;
      font-display: swap;
    }
    :root {
      --bg: #fdfcf9;
      --surface: #f7f4ea;
      --surface-soft: #f4f4f2;
      --fg: #18181a;
      --fg-2: #575654;
      --muted: #7d7c78;
      --line: rgba(24, 24, 26, 0.14);
      --line-soft: rgba(24, 24, 26, 0.1);
      --hover: #ebebea;
      --cta-bg: #c33d29;
      --cta-hover: #a32e1d;
      --cta-fg: #fdfcf9;
      --accent: #c33d29;
      --ok: #1d6840;
      --err: #b42318;
      --tile-rb: #f8f6e7;
      --shadow: 0 1px 2px rgba(24, 24, 26, 0.04), 0 12px 32px rgba(24, 24, 26, 0.05);
      --font-serif: "Newsreader", Georgia, "Times New Roman", serif;
      --font-sans: "Source Sans 3", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
      --font-mono: ui-monospace, "SF Mono", SFMono-Regular, Menlo, monospace;
    }
    @media (prefers-color-scheme: dark) {
      :root:not([data-theme="light"]) {
        --bg: #1b1a18;
        --surface: #23211e;
        --surface-soft: #2c2925;
        --fg: #f2ede2;
        --fg-2: #a8a094;
        --muted: #787167;
        --line: rgba(242, 237, 226, 0.18);
        --line-soft: rgba(242, 237, 226, 0.12);
        --hover: #2c2925;
        --cta-bg: #f07867;
        --cta-hover: #f49284;
        --cta-fg: #1b1a18;
        --accent: #f07867;
        --ok: #6cd09a;
        --err: #f07b73;
        --tile-rb: #f8f6e7;
        --shadow: 0 0 0 1px rgba(242, 237, 226, 0.08);
      }
    }
    :root[data-theme="dark"] {
      --bg: #1b1a18;
      --surface: #23211e;
      --surface-soft: #2c2925;
      --fg: #f2ede2;
      --fg-2: #a8a094;
      --muted: #787167;
      --line: rgba(242, 237, 226, 0.18);
      --line-soft: rgba(242, 237, 226, 0.12);
      --hover: #2c2925;
      --cta-bg: #f07867;
      --cta-hover: #f49284;
      --cta-fg: #1b1a18;
      --accent: #f07867;
      --ok: #6cd09a;
      --err: #f07b73;
      --tile-rb: #f8f6e7;
      --shadow: 0 0 0 1px rgba(242, 237, 226, 0.08);
    }

    *, *::before, *::after { box-sizing: border-box; }
    [hidden] { display: none !important; }

    html, body {
      margin: 0;
      min-height: 100dvh;
      background: var(--bg);
      color: var(--fg);
      font-family: var(--font-sans);
      -webkit-font-smoothing: antialiased;
      text-rendering: optimizeLegibility;
    }

    body {
      display: flex;
      flex-direction: column;
      padding: max(16px, env(safe-area-inset-top)) max(16px, env(safe-area-inset-right))
               max(24px, env(safe-area-inset-bottom)) max(16px, env(safe-area-inset-left));
    }

    .topbar {
      width: min(44rem, 100%);
      margin: 0 auto;
      display: flex;
      align-items: center;
      justify-content: space-between;
      min-height: 44px;
    }

    .wordmark {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      color: var(--fg);
      text-decoration: none;
      font-size: 13.5px;
      font-weight: 600;
      letter-spacing: -0.01em;
    }
    .wordmark-mark {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 24px;
      height: 24px;
      border-radius: 6px;
      background: var(--tile-rb);
      border: 1px solid var(--line-soft);
    }
    .wordmark-mark svg { width: 18px; height: 18px; display: block; }
    .wordmark-sep { color: var(--muted); font-weight: 400; }
    .wordmark-sub { color: var(--muted); font-weight: 500; }

    .theme-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 36px;
      height: 36px;
      padding: 0;
      border: 1px solid transparent;
      border-radius: 8px;
      background: transparent;
      color: var(--muted);
      cursor: pointer;
      transition: background-color 140ms ease, color 140ms ease, border-color 140ms ease;
    }
    .theme-btn:hover { background: var(--hover); color: var(--fg); border-color: var(--line-soft); }
    .theme-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .theme-btn .ico-sun { display: none; }
    .theme-btn .ico-moon { display: block; }
    @media (prefers-color-scheme: dark) {
      :root:not([data-theme="light"]) .theme-btn .ico-sun { display: block; }
      :root:not([data-theme="light"]) .theme-btn .ico-moon { display: none; }
    }
    :root[data-theme="dark"] .theme-btn .ico-sun { display: block; }
    :root[data-theme="dark"] .theme-btn .ico-moon { display: none; }

    .stage {
      flex: 1 1 auto;
      display: grid;
      place-items: center;
      padding: 18px 0 32px;
    }

    .sheet {
      width: 100%;
      max-width: 416px;
      padding: 32px 28px 24px;
      background: var(--surface);
      border: 1px solid var(--line);
      border-radius: 16px;
      box-shadow: var(--shadow);
    }

    .oauth-logos {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 12px;
      margin-bottom: 20px;
    }
    .oauth-logo {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 48px;
      height: 48px;
      border-radius: 12px;
      border: 1px solid var(--line);
      background: var(--surface-soft);
      color: var(--fg);
      flex: none;
    }
    .oauth-logo--client { background: #F8F6E7; }
    .oauth-logo--rb { background: var(--tile-rb); }
    .oauth-logo--mono {
      font-family: var(--font-serif);
      font-size: 22px;
      font-weight: 500;
    }
    .oauth-link {
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }
    .oauth-link span {
      width: 4px;
      height: 4px;
      border-radius: 50%;
      background: var(--muted);
      opacity: 0.55;
    }

    .head {
      text-align: center;
      margin-bottom: 22px;
    }
    .eyebrow {
      margin: 0 0 6px;
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.09em;
      text-transform: uppercase;
      color: var(--accent);
    }
    h1 {
      margin: 0 0 8px;
      font-family: var(--font-serif);
      font-size: 29px;
      font-weight: 400;
      line-height: 1.15;
      letter-spacing: -0.02em;
      text-wrap: balance;
    }
    .lede {
      margin: 0;
      font-size: 14px;
      line-height: 1.5;
      color: var(--fg-2);
    }
    .oauth-origin {
      margin: 8px 0 0;
      font-size: 12px;
      color: var(--muted);
      overflow-wrap: anywhere;
    }

    .stack { display: grid; gap: 10px; }
    .oauth-actions { display: grid; grid-template-columns: 1fr 1.35fr; gap: 10px; }

    .btn {
      width: 100%;
      min-height: 44px;
      padding: 0 16px;
      border-radius: 10px;
      border: 1px solid var(--line);
      background: transparent;
      color: var(--fg);
      font-family: var(--font-sans);
      font-size: 14px;
      font-weight: 600;
      letter-spacing: -0.005em;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 9px;
      white-space: nowrap;
      text-decoration: none;
      cursor: pointer;
      touch-action: manipulation;
      transition: background-color 130ms ease, border-color 130ms ease, color 130ms ease, opacity 130ms ease;
    }
    .btn:hover { background: var(--hover); border-color: var(--line); }
    .btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    .btn:disabled { opacity: 0.55; cursor: default; }
    .btn--primary {
      background: var(--cta-bg);
      border-color: transparent;
      color: var(--cta-fg);
    }
    .btn--primary:hover { background: var(--cta-hover); border-color: transparent; color: var(--cta-fg); }

    .inline-form {
      display: grid;
      gap: 10px;
      padding: 14px;
      border: 1px solid var(--line-soft);
      border-radius: 12px;
      background: var(--surface-soft);
    }
    .field { display: grid; gap: 6px; }
    .field label {
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--muted);
    }
    .field-note {
      margin: 0;
      font-size: 13px;
      line-height: 1.45;
      color: var(--fg-2);
    }
    input {
      width: 100%;
      min-height: 44px;
      padding: 0 12px;
      border-radius: 9px;
      border: 1px solid var(--line);
      background: var(--surface);
      color: var(--fg);
      font-family: var(--font-sans);
      font-size: 15px;
      outline: none;
      transition: border-color 130ms ease, box-shadow 130ms ease;
    }
    input:focus {
      border-color: var(--accent);
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 18%, transparent);
    }
    input.otp-input {
      font-family: var(--font-mono);
      font-size: 20px;
      font-weight: 600;
      letter-spacing: 0.28em;
      text-align: center;
    }

    .signin-sub-row {
      display: flex;
      justify-content: center;
      padding-top: 2px;
    }
    .text-link {
      border: 0;
      background: transparent;
      padding: 4px 8px;
      border-radius: 6px;
      font: inherit;
      font-size: 12.5px;
      font-weight: 600;
      color: var(--fg-2);
      cursor: pointer;
    }
    .text-link:hover { color: var(--fg); background: var(--hover); }

    .oauth-account {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 10px 12px;
      margin-bottom: 16px;
      border: 1px solid var(--line-soft);
      border-radius: 10px;
      background: var(--surface-soft);
    }
    .oauth-account-main {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
    }
    .oauth-avatar {
      width: 34px;
      height: 34px;
      border-radius: 50%;
      background: color-mix(in srgb, var(--accent) 16%, var(--surface));
      border: 1px solid color-mix(in srgb, var(--accent) 32%, var(--line));
      color: var(--accent);
      font-size: 13px;
      font-weight: 600;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      overflow: hidden;
      flex: none;
    }
    .oauth-avatar.has-photo {
      border-color: var(--line);
      background: var(--surface);
    }
    .oauth-avatar img {
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
      border-radius: 50%;
    }
    .oauth-account-meta { display: grid; min-width: 0; }
    .oauth-account-label { font-size: 11px; color: var(--muted); line-height: 1.2; }
    .oauth-account-val {
      font-size: 13.5px;
      font-weight: 600;
      color: var(--fg);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .oauth-account-sub {
      font-size: 11.5px;
      color: var(--muted);
      line-height: 1.25;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .oauth-step {
      margin: 0 0 8px;
      font-size: 12.5px;
      font-weight: 500;
      color: var(--muted);
    }

    /* Architectural hairline permission list (matches original /connect craft) */
    .oauth-perms {
      list-style: none;
      margin: 0 0 18px;
      padding: 0;
      border-top: 1px solid var(--line-soft);
    }
    .oauth-perms li {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 10px 2px;
      border-bottom: 1px solid var(--line-soft);
      font-size: 13.5px;
      line-height: 1.35;
      color: var(--fg);
    }
    .oauth-perms li[data-ok="false"] { color: var(--fg-2); }
    .oauth-ico { flex: none; color: var(--fg-2); }
    .oauth-perms li[data-ok="true"] .oauth-ico { color: var(--accent); }
    .oauth-mark { margin-left: auto; flex: none; color: var(--ok); }
    .oauth-perms li[data-ok="false"] .oauth-mark { color: var(--muted); }

    /* Quiet power-user disclosure (.leaf file & raw scopes) */
    .tech-details {
      margin-top: 14px;
      padding-top: 12px;
      border-top: 1px solid var(--line-soft);
    }
    .tech-details summary {
      font-size: 12px;
      color: var(--muted);
      cursor: pointer;
      list-style: none;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      user-select: none;
    }
    .tech-details summary::-webkit-details-marker { display: none; }
    .tech-details summary:hover { color: var(--fg); }
    .tech-details[open] .chev { transform: rotate(180deg); }
    .chev { transition: transform 140ms ease; flex: none; }
    .tech-body {
      margin-top: 10px;
      display: grid;
      gap: 8px;
      font-size: 12px;
      line-height: 1.5;
      color: var(--muted);
    }
    .tech-body p { margin: 0; }
    .tech-body code {
      padding: 1px 5px;
      border-radius: 5px;
      border: 1px solid var(--line-soft);
      background: var(--surface-soft);
      font-family: var(--font-mono);
      font-size: 11px;
      color: var(--fg-2);
    }
    .scope-pills {
      display: flex;
      flex-wrap: wrap;
      gap: 5px;
    }

    .err {
      margin: 12px 0 0;
      font-size: 13px;
      line-height: 1.4;
      color: var(--err);
      text-align: center;
    }
    .err:empty { display: none; }

    .oauth-foot {
      margin: 16px 0 0;
      padding-top: 14px;
      border-top: 1px solid var(--line-soft);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      font-size: 12px;
      color: var(--muted);
    }
    .oauth-foot a {
      color: var(--muted);
      text-decoration: underline;
      text-underline-offset: 2px;
    }
    .oauth-foot a:hover { color: var(--fg); }

    @media (max-width: 480px) {
      .sheet { padding: 26px 20px 22px; border-radius: 14px; }
      h1 { font-size: 26px; }
      .oauth-actions { grid-template-columns: 1fr; }
      .oauth-actions #btn-approve { order: -1; }
    }
  </style>
</head>
<body>
  <header class="topbar">
    <a class="wordmark" href="https://route.bible/account">
      <span class="wordmark-mark" aria-hidden="true">${ROUTE_BIBLE_MARK_SVG}</span>
      <span>${escHtml(input.brand)}</span>
      <span class="wordmark-sep" aria-hidden="true">/</span>
      <span class="wordmark-sub">Account</span>
    </a>
    <button type="button" class="theme-btn" id="btn-theme" aria-label="Switch color theme" title="Switch color theme">
      <svg class="ico-sun" viewBox="0 0 256 256" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M120,40V16a8,8,0,0,1,16,0V40a8,8,0,0,1-16,0Zm72,88a64,64,0,1,1-64-64A64.07,64.07,0,0,1,192,128Zm-16,0a48,48,0,1,0-48,48A48.05,48.05,0,0,0,176,128ZM58.34,69.66A8,8,0,0,0,69.66,58.34l-16-16A8,8,0,0,0,42.34,53.66Zm0,116.68-16,16a8,8,0,0,0,11.32,11.32l16-16a8,8,0,0,0-11.32-11.32ZM192,72a8,8,0,0,0,5.66-2.34l16-16a8,8,0,0,0-11.32-11.32l-16,16A8,8,0,0,0,192,72Zm5.66,114.34a8,8,0,0,0-11.32,11.32l16,16a8,8,0,0,0,11.32-11.32ZM48,128a8,8,0,0,0-8-8H16a8,8,0,0,0,0,16H40A8,8,0,0,0,48,128Zm80,80a8,8,0,0,0-8,8v24a8,8,0,0,0,16,0V216A8,8,0,0,0,128,208Zm112-88H216a8,8,0,0,0,0,16h24a8,8,0,0,0,0-16Z"/></svg>
      <svg class="ico-moon" viewBox="0 0 256 256" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M233.54,142.23a8,8,0,0,0-8-2,88.08,88.08,0,0,1-109.8-109.8,8,8,0,0,0-10-10,104.84,104.84,0,0,0-52.91,37A104,104,0,0,0,136,224a103.09,103.09,0,0,0,62.52-20.88,104.84,104.84,0,0,0,37-52.91A8,8,0,0,0,233.54,142.23ZM188.9,190.34A88,88,0,0,1,65.66,67.11a89,89,0,0,1,31.4-26A106,106,0,0,0,96,56,104.11,104.11,0,0,0,200,160a106,106,0,0,0,14.92-1.06A89,89,0,0,1,188.9,190.34Z"/></svg>
    </button>
  </header>

  <div class="stage">
    <main class="sheet">
      ${lockupHtml}
      ${
        !input.valid
          ? `<div class="head">
               <p class="eyebrow">Connection error</p>
               <h1>This app can't connect</h1>
               <p class="lede">${escHtml(input.errorDetail ?? "The sign-in request is incomplete or this app isn't allowed to connect.")}</p>
             </div>
             <div class="stack">
               <a class="btn btn--primary" href="https://route.bible/account">Return to ${escHtml(input.brand)}</a>
             </div>
             <p class="oauth-foot"><span>Nothing was shared.</span></p>`
          : `<div class="head">
               <p class="eyebrow" id="page-eyebrow">${isSignedInAtBoot ? "Allow access" : "Sign in to continue"}</p>
               <h1 id="page-title">${isSignedInAtBoot ? `Allow ${escHtml(clientName)}` : `Connect ${escHtml(clientName)}`}</h1>
               <p class="lede">Keep your highlights, notes, and reading plans in sync with ${escHtml(input.brand)}.</p>
               ${clientHost ? `<p class="oauth-origin">${escHtml(clientName)} · ${escHtml(clientHost)}</p>` : ""}
             </div>

             <section id="step-signin" class="stack"${isSignedInAtBoot ? " hidden" : ""}>
               <button type="button" id="btn-passkey" class="btn btn--primary">
                 <svg viewBox="0 0 256 256" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M216.57,39.43A80,80,0,0,0,83.91,120.78L28.69,176A15.86,15.86,0,0,0,24,187.31V216a16,16,0,0,0,16,16H72a8,8,0,0,0,8-8V208H96a8,8,0,0,0,8-8V184h16a8,8,0,0,0,5.66-2.34l9.56-9.57A79.73,79.73,0,0,0,160,176h.1A80,80,0,0,0,216.57,39.43ZM224,98.1c-1.09,34.09-29.75,61.86-63.89,61.9H160a63.7,63.7,0,0,1-23.65-4.51,8,8,0,0,0-8.84,1.68L116.69,168H96a8,8,0,0,0-8,8v16H72a8,8,0,0,0-8,8v16H40V187.31l58.83-58.82a8,8,0,0,1,1.68-8.84A63.72,63.72,0,0,1,96,95.92c0-34.14,27.81-62.8,61.9-63.89A64,64,0,0,1,224,98.1ZM192,76a12,12,0,1,1-12-12A12,12,0,0,1,192,76Z"/></svg>
                 <span>Continue with Passkey</span>
               </button>
               <button type="button" id="btn-apple" class="btn"${input.appleClientId ? "" : " hidden"}>
                 <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M16.37 12.63c.02 2.27 1.99 3.03 2.01 3.04-.02.05-.31 1.08-1.04 2.14-.63.92-1.29 1.84-2.32 1.86-1.01.02-1.34-.6-2.5-.6-1.16 0-1.53.58-2.48.62-1 .04-1.76-1-2.4-1.91-1.3-1.88-2.3-5.31-.96-7.64.66-1.16 1.85-1.89 3.14-1.91.98-.02 1.91.66 2.5.66.6 0 1.72-.82 2.9-.7.49.02 1.88.2 2.77 1.5-.07.05-1.65.96-1.62 2.94ZM14.47 7.11c.53-.64.88-1.53.79-2.42-.76.03-1.68.51-2.22 1.15-.49.56-.92 1.47-.8 2.34.85.07 1.71-.43 2.23-1.07Z"/></svg>
                 <span>Sign in with Apple</span>
               </button>
               <button type="button" id="btn-google" class="btn"${input.googleConfigured ? "" : " hidden"}>
                 <svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" aria-hidden="true"><path d="M21.35 11.1h-9.18v2.98h5.27c-.23 1.48-1.72 4.34-5.27 4.34-3.17 0-5.76-2.63-5.76-5.87s2.59-5.87 5.76-5.87c1.81 0 3.02.77 3.71 1.43l2.53-2.44C16.79 4.15 14.69 3.25 12.17 3.25 7.1 3.25 3 7.35 3 12.42s4.1 9.17 9.17 9.17c5.29 0 8.8-3.72 8.8-8.95 0-.6-.06-1.06-.15-1.54Z"/></svg>
                 <span>Continue with Google</span>
               </button>
               <button type="button" id="btn-email" class="btn" aria-expanded="false" aria-controls="form-email-send"${input.emailConfigured ? "" : " hidden"}>
                 <svg viewBox="0 0 256 256" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M224,48H32a8,8,0,0,0-8,8V192a16,16,0,0,0,16,16H216a16,16,0,0,0,16-16V56A8,8,0,0,0,224,48Zm-96,85.15L52.57,64H203.43ZM98.71,128,40,181.81V74.19Zm11.84,10.85,12,11.05a8,8,0,0,0,10.82,0l12-11.05,58,53.15H52.57ZM157.29,128,216,74.18V181.82Z"/></svg>
                 <span>Continue with Email</span>
               </button>

               <form id="form-email-send" class="inline-form" hidden>
                 <div class="field">
                   <label for="in-email">Email address</label>
                   <input id="in-email" type="email" autocomplete="email" placeholder="you@example.com" required>
                 </div>
                 <button type="submit" id="btn-email-send" class="btn btn--primary">Send 6-digit code</button>
               </form>

               <form id="form-email-verify" class="inline-form" hidden>
                 <p class="field-note" id="email-sent-note"></p>
                 <div class="field">
                   <label for="in-code">6-digit code</label>
                   <input id="in-code" class="otp-input" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="000000" required>
                 </div>
                 <button type="submit" id="btn-email-verify" class="btn btn--primary">Verify &amp; continue</button>
                 <button type="button" id="btn-email-back" class="text-link">Use a different email</button>
               </form>

               <div class="signin-sub-row">
                 <button type="button" id="btn-passkey-register" class="text-link">New here? Create a passkey</button>
               </div>
             </section>

             <section id="step-consent"${isSignedInAtBoot ? "" : " hidden"}>
               <div class="oauth-account">
                 <div class="oauth-account-main">
                   <span class="oauth-avatar${initialAvatarUrl ? " has-photo" : ""}" id="user-avatar" aria-hidden="true">${
                     initialAvatarUrl
                       ? `<img src="${escHtml(initialAvatarUrl)}" alt="" decoding="async">`
                       : initialUser
                         ? escHtml(userInitial(initialUser))
                         : "U"
                   }</span>
                   <div class="oauth-account-meta">
                     <span class="oauth-account-label">Signed in as</span>
                     <span class="oauth-account-val" id="signed-in-as">${initialUser ? escHtml(userDisplayLabel(initialUser)) : ""}</span>
                     <span class="oauth-account-sub" id="signed-in-email"${initialSub ? "" : " hidden"}>${escHtml(initialSub)}</span>
                   </div>
                 </div>
                 <button type="button" id="btn-switch" class="text-link">Switch</button>
               </div>

               <p class="oauth-step">This will allow ${escHtml(clientName)} to:</p>
               <ul class="oauth-perms">${permsHtml}</ul>

               <div class="oauth-actions">
                 <button type="button" id="btn-deny" class="btn">Cancel</button>
                 <button type="button" id="btn-approve" class="btn btn--primary">Allow ${escHtml(clientName)}</button>
               </div>
             </section>

             <p class="err" id="err" role="alert"></p>

             <details class="tech-details">
               <summary>
                 <span>Technical details</span>
                 <svg class="chev" viewBox="0 0 256 256" width="12" height="12" fill="currentColor" aria-hidden="true"><path d="M213.66,101.66l-80,80a8,8,0,0,1-11.32,0l-80-80A8,8,0,0,1,53.66,90.34L128,164.69l74.34-74.35a8,8,0,0,1,11.32,11.32Z"/></svg>
               </summary>
               <div class="tech-body">
                 <p>Your study data syncs to your portable <code>study.leaf</code> file on ${escHtml(input.brand)}, exportable anytime from Account.</p>
                 <div class="scope-pills">${scopePillsHtml}</div>
               </div>
             </details>

             <footer class="oauth-foot">
               <span>You'll return to ${escHtml(clientName)}. Only allow apps you trust.</span>
               ${cancelHref ? `<a id="foot-cancel" href="${escHtml(cancelHref)}"${isSignedInAtBoot ? " hidden" : ""}>Cancel</a>` : ""}
             </footer>`
      }
    </main>
  </div>

  <script type="application/json" id="oauth-boot">${boot}</script>
  <script>
    (function () {
      var btnTheme = document.getElementById("btn-theme");
      if (btnTheme) {
        btnTheme.addEventListener("click", function () {
          var root = document.documentElement;
          var cur = root.getAttribute("data-theme");
          var isDark = cur === "dark" || (!cur && window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
          var next = isDark ? "light" : "dark";
          root.setAttribute("data-theme", next);
          try {
            var host = window.location.hostname;
            var dom = host === "route.bible" || host.endsWith(".route.bible") ? "; Domain=.route.bible" : "";
            document.cookie = "rb_theme=" + next + "; Path=/; Max-Age=31536000; SameSite=Lax" + dom;
          } catch (e) {}
        });
      }

      var boot = JSON.parse(document.getElementById("oauth-boot").textContent || "{}");
      if (!boot.valid) return;

      var eyebrowEl = document.getElementById("page-eyebrow");
      var titleEl = document.getElementById("page-title");
      var stepSignin = document.getElementById("step-signin");
      var stepConsent = document.getElementById("step-consent");
      var errEl = document.getElementById("err");
      var signedInAs = document.getElementById("signed-in-as");
      var signedInEmail = document.getElementById("signed-in-email");
      var userAvatar = document.getElementById("user-avatar");
      var btnPasskey = document.getElementById("btn-passkey");
      var btnPasskeyReg = document.getElementById("btn-passkey-register");
      var btnApple = document.getElementById("btn-apple");
      var btnGoogle = document.getElementById("btn-google");
      var btnEmail = document.getElementById("btn-email");
      var btnSwitch = document.getElementById("btn-switch");
      var btnApprove = document.getElementById("btn-approve");
      var btnDeny = document.getElementById("btn-deny");
      var formSend = document.getElementById("form-email-send");
      var formVerify = document.getElementById("form-email-verify");
      var inEmail = document.getElementById("in-email");
      var inCode = document.getElementById("in-code");
      var btnEmailSend = document.getElementById("btn-email-send");
      var btnEmailVerify = document.getElementById("btn-email-verify");
      var btnEmailBack = document.getElementById("btn-email-back");
      var emailSentNote = document.getElementById("email-sent-note");
      var footCancel = document.getElementById("foot-cancel");
      var pendingEmail = "";

      function showErr(m) { errEl.textContent = m || ""; }
      function b64uToBuf(s) {
        var b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
        var a = new Uint8Array(b.length);
        for (var i = 0; i < b.length; i++) a[i] = b.charCodeAt(i);
        return a;
      }
      function bufToB64u(buf) {
        var a = new Uint8Array(buf), s = "";
        for (var i = 0; i < a.length; i++) s += String.fromCharCode(a[i]);
        return btoa(s).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "");
      }
      function showSignIn() {
        showErr("");
        eyebrowEl.textContent = "Sign in to continue";
        titleEl.textContent = "Connect " + boot.clientName;
        stepSignin.hidden = false;
        stepConsent.hidden = true;
        if (footCancel) footCancel.hidden = false;
        if (boot.appleClientId) btnApple.hidden = false;
        if (boot.googleConfigured) btnGoogle.hidden = false;
        if (boot.emailConfigured) btnEmail.hidden = false;
      }
      function renderUserAvatar(user, label) {
        var initial = ((label.trim()[0]) || "U").toUpperCase();
        var src = typeof user.avatarUrl === "string" ? user.avatarUrl.trim() : "";
        var validSrc = src && (src.indexOf("/u/") === 0 || src.indexOf("https://") === 0) ? src : "";
        if (!validSrc) {
          userAvatar.classList.remove("has-photo");
          userAvatar.textContent = initial;
          return;
        }
        var existing = userAvatar.querySelector("img");
        if (existing && existing.getAttribute("src") === validSrc && existing.complete && existing.naturalWidth > 0) {
          userAvatar.classList.add("has-photo");
          return;
        }
        userAvatar.textContent = "";
        userAvatar.classList.add("has-photo");
        var img = document.createElement("img");
        img.src = validSrc;
        img.alt = "";
        img.decoding = "async";
        img.addEventListener("error", function () {
          userAvatar.classList.remove("has-photo");
          userAvatar.textContent = initial;
        });
        userAvatar.appendChild(img);
      }
      function applyUserIdentity(user) {
        var label = (user.name && user.name.trim() && user.name.trim() !== "Personal")
          ? user.name.trim()
          : (user.email || user.name || user.id || "");
        signedInAs.textContent = label;
        if (signedInEmail) {
          var email = (user.email || "").trim();
          var showEmail = Boolean(email && email.toLowerCase() !== label.toLowerCase());
          signedInEmail.textContent = showEmail ? email : "";
          signedInEmail.hidden = !showEmail;
        }
        renderUserAvatar(user, label);
      }
      function showConsent(user, skipProfileFetch) {
        showErr("");
        eyebrowEl.textContent = "Allow access";
        titleEl.textContent = "Allow " + boot.clientName;
        stepSignin.hidden = true;
        stepConsent.hidden = false;
        if (footCancel) footCancel.hidden = true;
        applyUserIdentity(user);
        if (!skipProfileFetch && !user.avatarUrl) {
          fetch("/auth/me?profile=1", { credentials: "include", cache: "no-store" })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (d) {
              if (d && d.user && !stepConsent.hidden) applyUserIdentity(d.user);
            })
            .catch(function () {});
        }
      }
      function checkMe() {
        if (boot.initialUser) { showConsent(boot.initialUser, true); return; }
        fetch("/auth/me?profile=1", { credentials: "include", cache: "no-store" })
          .then(function (r) { return r.ok ? r.json() : null; })
          .then(function (d) {
            if (d && d.user) { showConsent(d.user, true); return; }
            showSignIn();
          })
          .catch(function () { showSignIn(); });
      }

      btnPasskey.addEventListener("click", function () {
        showErr("");
        btnPasskey.disabled = true;
        fetch("/auth/passkey/login/options", { method: "POST", credentials: "include" })
          .then(function (r) { return r.json(); })
          .then(function (opts) {
            if (opts.error) throw new Error(opts.error);
            var pk = opts.publicKey || opts;
            return navigator.credentials.get({
              publicKey: {
                challenge: b64uToBuf(pk.challenge),
                rpId: pk.rpId,
                timeout: pk.timeout,
                userVerification: pk.userVerification
              }
            });
          })
          .then(function (cred) {
            if (!cred) throw new Error("Sign-in cancelled.");
            return fetch("/auth/passkey/login/verify", {
              method: "POST", credentials: "include",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                id: cred.id, rawId: bufToB64u(cred.rawId), type: cred.type,
                response: {
                  clientDataJSON: bufToB64u(cred.response.clientDataJSON),
                  authenticatorData: bufToB64u(cred.response.authenticatorData),
                  signature: bufToB64u(cred.response.signature),
                  userHandle: cred.response.userHandle ? bufToB64u(cred.response.userHandle) : null
                }
              })
            }).then(function (r) { return r.json(); });
          })
          .then(function (d) { if (d.error) throw new Error(d.error); showConsent(d.user); })
          .catch(function (e) { showErr(e && e.message ? e.message : "Passkey sign-in failed."); })
          .finally(function () { btnPasskey.disabled = false; });
      });

      btnPasskeyReg.addEventListener("click", function () {
        showErr("");
        btnPasskeyReg.disabled = true;
        fetch("/auth/passkey/register/options", {
          method: "POST", credentials: "include",
          headers: { "content-type": "application/json" },
          body: "{}"
        })
          .then(function (r) { return r.json(); })
          .then(function (opts) {
            if (opts.error) throw new Error(opts.error);
            var pk = opts.publicKey || opts;
            return navigator.credentials.create({
              publicKey: {
                challenge: b64uToBuf(pk.challenge),
                rp: pk.rp,
                user: {
                  id: b64uToBuf(pk.user.id),
                  name: pk.user.name,
                  displayName: pk.user.displayName
                },
                pubKeyCredParams: pk.pubKeyCredParams,
                timeout: pk.timeout,
                attestation: pk.attestation,
                authenticatorSelection: pk.authenticatorSelection,
                excludeCredentials: (pk.excludeCredentials || []).map(function (c) {
                  return { id: b64uToBuf(c.id), type: c.type };
                })
              }
            });
          })
          .then(function (cred) {
            if (!cred) throw new Error("Passkey setup cancelled.");
            return fetch("/auth/passkey/register/verify", {
              method: "POST", credentials: "include",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                id: cred.id, rawId: bufToB64u(cred.rawId), type: cred.type,
                response: {
                  clientDataJSON: bufToB64u(cred.response.clientDataJSON),
                  attestationObject: bufToB64u(cred.response.attestationObject)
                }
              })
            }).then(function (r) { return r.json(); });
          })
          .then(function (d) { if (d.error) throw new Error(d.error); showConsent(d.user); })
          .catch(function (e) { showErr(e && e.message ? e.message : "Couldn't create passkey."); })
          .finally(function () { btnPasskeyReg.disabled = false; });
      });

      function loadAppleSdk() {
        if (window.AppleID && window.AppleID.auth) return Promise.resolve();
        return new Promise(function (resolve, reject) {
          var s = document.createElement("script");
          s.src = "https://appleid.cdn-apple.com/appleauth/static/jsapi/appleid/1/en_US/appleid.auth.js";
          s.onload = function () { resolve(); };
          s.onerror = function () { reject(new Error("Couldn't load Sign in with Apple.")); };
          document.head.appendChild(s);
        });
      }
      btnApple.addEventListener("click", function () {
        if (!boot.appleClientId) return;
        showErr("");
        btnApple.disabled = true;
        loadAppleSdk()
          .then(function () {
            window.AppleID.auth.init({
              clientId: boot.appleClientId,
              scope: "name email",
              redirectURI: window.location.origin + "/auth/apple",
              usePopup: true
            });
            return window.AppleID.auth.signIn();
          })
          .then(function (resp) {
            var idToken = resp && resp.authorization && resp.authorization.id_token;
            if (!idToken) throw new Error("Apple did not return an identity token.");
            var u = resp && resp.user && resp.user.name;
            var name = u ? [u.firstName, u.lastName].filter(Boolean).join(" ").trim() : "";
            return fetch("/auth/apple", {
              method: "POST", credentials: "include",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(name ? { id_token: idToken, name: name } : { id_token: idToken })
            }).then(function (r) { return r.json(); });
          })
          .then(function (d) { if (d.error) throw new Error(d.error); showConsent(d.user); })
          .catch(function (e) {
            if (e && e.error === "popup_closed_by_user") return;
            showErr(e && e.message ? e.message : "Apple sign-in failed.");
          })
          .finally(function () { btnApple.disabled = false; });
      });

      btnGoogle.addEventListener("click", function () {
        window.location.assign("/auth/google/start?return_to=" + encodeURIComponent(window.location.href));
      });

      btnEmail.addEventListener("click", function () {
        var opening = formSend.hidden && formVerify.hidden;
        formSend.hidden = !opening;
        formVerify.hidden = true;
        btnEmail.setAttribute("aria-expanded", opening ? "true" : "false");
        if (opening) inEmail.focus();
      });

      btnEmailBack.addEventListener("click", function () {
        showErr("");
        formVerify.hidden = true;
        formSend.hidden = false;
        inEmail.focus();
      });

      formSend.addEventListener("submit", function (e) {
        e.preventDefault(); showErr("");
        pendingEmail = inEmail.value.trim();
        btnEmailSend.disabled = true;
        btnEmailSend.textContent = "Sending code…";
        fetch("/auth/email/send", {
          method: "POST", credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: pendingEmail })
        }).then(function (r) { return r.json(); }).then(function (d) {
          if (d.error) throw new Error(d.error);
          formSend.hidden = true;
          formVerify.hidden = false;
          emailSentNote.textContent = "We sent a 6-digit code to " + pendingEmail + ".";
          inCode.value = "";
          inCode.focus();
        }).catch(function (e) {
          showErr(e && e.message ? e.message : "Failed to send code.");
        }).finally(function () {
          btnEmailSend.disabled = false;
          btnEmailSend.textContent = "Send 6-digit code";
        });
      });

      formVerify.addEventListener("submit", function (e) {
        e.preventDefault(); showErr("");
        var code = inCode.value.trim();
        btnEmailVerify.disabled = true;
        btnEmailVerify.textContent = "Verifying…";
        fetch("/auth/email/verify", {
          method: "POST", credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: pendingEmail, code: code })
        }).then(function (r) { return r.json(); }).then(function (d) {
          if (d.error) throw new Error(d.error);
          showConsent(d.user);
        }).catch(function (e) {
          showErr(e && e.message ? e.message : "Invalid code.");
        }).finally(function () {
          btnEmailVerify.disabled = false;
          btnEmailVerify.textContent = "Verify & continue";
        });
      });

      btnSwitch.addEventListener("click", function () {
        btnSwitch.disabled = true;
        fetch("/auth/logout", { method: "POST", credentials: "include" })
          .catch(function () {})
          .finally(function () {
            btnSwitch.disabled = false;
            boot.initialUser = null;
            showSignIn();
          });
      });

      function decide(approve) {
        showErr("");
        btnApprove.disabled = true;
        btnDeny.disabled = true;
        if (approve) btnApprove.textContent = "Connecting…";
        fetch("/oauth/authorize", {
          method: "POST", credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            client_id: boot.client_id,
            redirect_uri: boot.redirect_uri,
            scope: boot.scope,
            code_challenge: boot.code_challenge,
            code_challenge_method: boot.code_challenge_method,
            state: boot.state,
            approve: approve
          })
        }).then(function (r) { return r.json(); }).then(function (d) {
          if (d.error) throw new Error(d.error);
          if (d.redirect_to) window.location.assign(d.redirect_to);
        }).catch(function (e) {
          showErr(e && e.message ? e.message : "Authorization failed.");
          btnApprove.disabled = false;
          btnDeny.disabled = false;
          btnApprove.textContent = "Allow " + boot.clientName;
        });
      }

      btnApprove.addEventListener("click", function () { decide(true); });
      btnDeny.addEventListener("click", function () { decide(false); });
      checkMe();
    })();
  </script>
</body>
</html>`;

  return new Response(html, {
    status: input.valid ? 200 : 400,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-frame-options": "DENY",
    },
  });
}
