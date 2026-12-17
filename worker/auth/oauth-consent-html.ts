/**
 * Self-contained, zero-asset OAuth 2.1 + PKCE consent page served on
 * `GET /oauth/authorize` and `GET /connect` for native iOS, Workers previews,
 * local development, and MCP clients.
 */
import type { ClientMetadata } from "./clients";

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

const SCOPE_LABELS: Record<string, string> = {
  read: "Read your study file, highlights, notes, schedules, and Proofs progress",
  "leaf:read": "Read and query your personal .leaf study file",
  "leaf:propose": "Read your .leaf file and append clearly attributed proposals (cannot edit or delete your notes)",
  "leaf:write": "Update your Interleaf (.leaf) study file in real time",
  "highlights:write": "Add and remove verse highlights",
  "notes:write": "Create, edit, and organize study notes",
  "passages:write": "Save and remove passages",
  "schedules:write": "Sync reading plans and completed chapters",
  "srs:write": "Sync scripture memorization reviews",
};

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
}): Response {
  const themeAttr = input.theme ? ` data-theme="${input.theme}"` : "";
  const scopeItems = (input.scopes ?? [])
    .map((s) => `<li><strong>${escHtml(s)}</strong><span>${escHtml(SCOPE_LABELS[s] ?? s)}</span></li>`)
    .join("");

  const boot = safeJson({
    valid: input.valid,
    client_id: input.clientId ?? "",
    redirect_uri: input.redirectUri ?? "",
    scope: (input.scopes ?? ["read"]).join(" "),
    code_challenge: input.codeChallenge ?? "",
    code_challenge_method: input.codeChallengeMethod ?? "S256",
    state: input.state ?? "",
    appleClientId: input.appleClientId ?? null,
    googleConfigured: Boolean(input.googleConfigured),
    emailConfigured: Boolean(input.emailConfigured),
  });

  const html = `<!doctype html>
<html lang="en"${themeAttr}>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="color-scheme" content="light dark">
  <meta name="referrer" content="no-referrer">
  <title>Allow access · ${escHtml(input.brand)}</title>
  <style>
    :root {
      --bg: #f3f0eb; --surface: #faf9f6; --fg: #241f19; --muted: #6a6156;
      --line: #d8cfbf; --hover: #e8dfd2; --accent: #241f19; --accent-fg: #faf9f6;
      --err: #b8423e;
    }
    @media (prefers-color-scheme: dark) {
      :root:not([data-theme="light"]) {
        --bg: #000000; --surface: #0b0c10; --fg: #f1f3f7; --muted: #9aa0ac;
        --line: #23262f; --hover: #1e1e24; --accent: #f1f3f7; --accent-fg: #000000;
        --err: #e06c68;
      }
    }
    :root[data-theme="dark"] {
      --bg: #000000; --surface: #0b0c10; --fg: #f1f3f7; --muted: #9aa0ac;
      --line: #23262f; --hover: #1e1e24; --accent: #f1f3f7; --accent-fg: #000000;
      --err: #e06c68;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0; min-height: 100dvh; display: grid; place-items: center; padding: 24px 16px;
      background: var(--bg); color: var(--fg);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
    }
    .card {
      width: 100%; max-width: 420px; padding: 28px 24px;
      background: var(--surface); border: 1px solid var(--line); border-radius: 14px;
    }
    .eyebrow { margin: 0 0 6px; font-size: 12px; letter-spacing: 0.08em; text-transform: uppercase; color: var(--muted); }
    h1 { margin: 0 0 8px; font-size: 21px; font-weight: 600; line-height: 1.25; }
    .sub { margin: 0 0 18px; font-size: 14px; line-height: 1.45; color: var(--muted); }
    .scopes { list-style: none; margin: 0 0 20px; padding: 12px 14px; border: 1px solid var(--line); border-radius: 10px; display: grid; gap: 10px; }
    .scopes li { display: grid; gap: 2px; font-size: 13px; }
    .scopes strong { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
    .scopes span { color: var(--muted); }
    .stack { display: grid; gap: 10px; }
    .row { display: flex; gap: 10px; }
    button {
      width: 100%; min-height: 44px; padding: 10px 14px; border-radius: 9px;
      font: inherit; font-size: 14px; font-weight: 600; cursor: pointer;
      border: 1px solid var(--line); background: transparent; color: var(--fg);
    }
    button:hover { background: var(--hover); }
    button.primary { background: var(--accent); color: var(--accent-fg); border-color: var(--accent); }
    button.primary:hover { opacity: 0.92; background: var(--accent); }
    button:disabled { opacity: 0.5; cursor: default; }
    input {
      width: 100%; min-height: 44px; padding: 10px 12px; border-radius: 9px;
      border: 1px solid var(--line); background: var(--bg); color: var(--fg); font: inherit; font-size: 16px;
    }
    .err { margin: 12px 0 0; font-size: 13px; color: var(--err); min-height: 1.2em; }
    [hidden] { display: none !important; }
  </style>
</head>
<body>
  <main class="card">
    <p class="eyebrow">${escHtml(input.brand)} · Interleaf</p>
    ${
      !input.valid
        ? `<h1>This app can't connect</h1>
           <p class="sub">${escHtml(input.errorDetail ?? "Invalid OAuth 2.1 request parameters.")}</p>`
        : `<h1>${escHtml(input.client?.name ?? input.clientId ?? "App")} wants access</h1>
           <p class="sub">Connect to your personal <code>.leaf</code> study file on ${escHtml(input.brand)}.</p>
           <div id="step-signin" class="stack" hidden>
             <button type="button" id="btn-passkey" class="primary">Continue with Passkey</button>
             <button type="button" id="btn-google" hidden>Continue with Google</button>
             <button type="button" id="btn-email" hidden>Continue with Email</button>
             <form id="form-email-send" class="stack" hidden>
               <input id="in-email" type="email" autocomplete="email" placeholder="you@example.com" required>
               <button type="submit" class="primary">Send 6-digit code</button>
             </form>
             <form id="form-email-verify" class="stack" hidden>
               <input id="in-code" type="text" inputmode="numeric" maxlength="6" placeholder="123456" required>
               <button type="submit" class="primary">Verify code</button>
             </form>
           </div>
           <div id="step-consent" hidden>
             <p class="sub" id="signed-in-as"></p>
             <ul class="scopes">${scopeItems}</ul>
             <div class="row">
               <button type="button" id="btn-deny">Cancel</button>
               <button type="button" id="btn-approve" class="primary">Allow</button>
             </div>
           </div>
           <p class="err" id="err" role="alert"></p>`
    }
  </main>
  <script type="application/json" id="oauth-boot">${boot}</script>
  <script>
    (function () {
      var boot = JSON.parse(document.getElementById("oauth-boot").textContent || "{}");
      if (!boot.valid) return;
      var stepSignin = document.getElementById("step-signin");
      var stepConsent = document.getElementById("step-consent");
      var errEl = document.getElementById("err");
      var signedInAs = document.getElementById("signed-in-as");
      var btnGoogle = document.getElementById("btn-google");
      var btnEmail = document.getElementById("btn-email");
      var formSend = document.getElementById("form-email-send");
      var formVerify = document.getElementById("form-email-verify");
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
      function showConsent(user) {
        stepSignin.hidden = true;
        stepConsent.hidden = false;
        signedInAs.textContent = "Signed in as " + (user.email || user.name || user.id);
      }
      function checkMe() {
        return fetch("/auth/me", { credentials: "include", cache: "no-store" })
          .then(function (r) { return r.ok ? r.json() : null; })
          .then(function (d) {
            if (d && d.user) { showConsent(d.user); return; }
            stepSignin.hidden = false;
            stepConsent.hidden = true;
            if (boot.googleConfigured) btnGoogle.hidden = false;
            if (boot.emailConfigured) btnEmail.hidden = false;
          })
          .catch(function () { stepSignin.hidden = false; });
      }
      document.getElementById("btn-passkey").addEventListener("click", function () {
        showErr("");
        fetch("/auth/passkey/login/options", { method: "POST", credentials: "include" })
          .then(function (r) { return r.json(); })
          .then(function (opts) {
            if (opts.error) throw new Error(opts.error);
            var pk = opts.publicKey || opts;
            return navigator.credentials.get({ publicKey: { challenge: b64uToBuf(pk.challenge), rpId: pk.rpId, timeout: pk.timeout, userVerification: pk.userVerification } });
          })
          .then(function (cred) {
            if (!cred) throw new Error("Cancelled");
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
          .catch(function (e) { showErr(e && e.message ? e.message : "Passkey sign-in failed."); });
      });
      btnGoogle.addEventListener("click", function () {
        window.location.assign("/auth/google/start?return_to=" + encodeURIComponent(window.location.href));
      });
      btnEmail.addEventListener("click", function () {
        formSend.hidden = !formSend.hidden;
        formVerify.hidden = true;
      });
      formSend.addEventListener("submit", function (e) {
        e.preventDefault(); showErr("");
        pendingEmail = document.getElementById("in-email").value.trim();
        fetch("/auth/email/send", {
          method: "POST", credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: pendingEmail })
        }).then(function (r) { return r.json(); }).then(function (d) {
          if (d.error) throw new Error(d.error);
          formSend.hidden = true; formVerify.hidden = false;
        }).catch(function (e) { showErr(e.message || "Failed to send code."); });
      });
      formVerify.addEventListener("submit", function (e) {
        e.preventDefault(); showErr("");
        var code = document.getElementById("in-code").value.trim();
        fetch("/auth/email/verify", {
          method: "POST", credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ email: pendingEmail, code: code })
        }).then(function (r) { return r.json(); }).then(function (d) {
          if (d.error) throw new Error(d.error);
          showConsent(d.user);
        }).catch(function (e) { showErr(e.message || "Invalid code."); });
      });
      function decide(approve) {
        showErr("");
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
        }).catch(function (e) { showErr(e.message || "Authorization failed."); });
      }
      document.getElementById("btn-approve").addEventListener("click", function () { decide(true); });
      document.getElementById("btn-deny").addEventListener("click", function () { decide(false); });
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
