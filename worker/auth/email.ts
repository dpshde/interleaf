/**
 * Branded 6-digit sign-in code emails for route.bible & Interleaf.
 * Table-based inline HTML for Gmail, Apple Mail, and Outlook.
 */

export const EMAIL_OTP_TTL_MS = 10 * 60_000;
export const EMAIL_OTP_TTL_MINUTES = EMAIL_OTP_TTL_MS / 60_000;
export const ROUTE_BIBLE_EMAIL_ICON_URL = "https://route.bible/apple-touch-icon.png";

const CODE_RE = /^\d{6}$/;
const FONT = "'Source Sans 3', 'Helvetica Neue', Helvetica, Arial, sans-serif";
const MONO = "ui-monospace, 'SF Mono', Menlo, Consolas, 'Liberation Mono', monospace";

export interface SignInCodeEmail {
  subject: string;
  text: string;
  html: string;
}

export interface SignInCodeEmailOptions {
  brand?: string;
  iconUrl?: string;
}

export function signInCodeEmail(
  code: string,
  opts: SignInCodeEmailOptions = {},
): SignInCodeEmail {
  if (!CODE_RE.test(code)) {
    throw new Error("sign-in code must be 6 digits");
  }
  const brand = opts.brand?.trim() || "Interleaf";
  const iconUrl = opts.iconUrl?.trim() || ROUTE_BIBLE_EMAIL_ICON_URL;
  const minutes = String(EMAIL_OTP_TTL_MINUTES);
  const subject = `${code} is your ${brand} code`;
  const text = [
    brand,
    "",
    `Your sign-in code is ${code}.`,
    "",
    `It expires in ${minutes} minutes.`,
    "",
    "If you didn't ask for this code, you can ignore this email.",
  ].join("\n");

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <title>${subject}</title>
  <style>
    :root { color-scheme: light dark; }
    @media (prefers-color-scheme: dark) {
      .page { background-color: #000000 !important; }
      .card { background-color: #08090c !important; border-color: #1c1f26 !important; }
      .ink { color: #f1f3f7 !important; }
      .muted { color: #a1a7b2 !important; }
      .codebox { background-color: #0e0f12 !important; border-color: #1c1f26 !important; }
      .rule { border-top-color: #1c1f26 !important; }
    }
  </style>
</head>
<body class="page" style="margin:0;padding:0;background-color:#f3f0eb;">
  <div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:#f3f0eb;">
    Expires in ${minutes} minutes.
  </div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="page" style="background-color:#f3f0eb;margin:0;padding:0;width:100%;">
    <tr>
      <td align="center" style="padding:32px 16px;">
        <table role="presentation" width="480" cellpadding="0" cellspacing="0" border="0" class="card" style="width:100%;max-width:480px;background-color:#faf9f6;border:1px solid #d8cfbf;border-radius:12px;">
          <tr>
            <td align="center" style="padding:40px 32px 28px;">
              <img src="${iconUrl}" width="60" height="60" alt="${brand}" style="display:block;width:60px;height:60px;border-radius:14px;border:1px solid rgba(23,20,18,0.12);outline:none;text-decoration:none;">
              <h1 class="ink" style="margin:16px 0 0;font-family:${FONT};font-size:22px;line-height:1.2;font-weight:700;letter-spacing:-0.03em;color:#241f19;">${brand}</h1>
              <p class="muted" style="margin:8px 0 0;font-family:${FONT};font-size:15px;line-height:1.4;font-weight:400;color:#6a6156;">Your sign-in code</p>
            </td>
          </tr>
          <tr>
            <td style="padding:0 32px 28px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="codebox" style="width:100%;background-color:#ebe8e3;border:1px solid #e8dfd1;border-radius:8px;">
                <tr>
                  <td align="center" style="padding:20px 16px;">
                    <span class="ink" style="font-family:${MONO};font-size:32px;line-height:1.2;font-weight:600;letter-spacing:0.28em;margin-right:-0.28em;color:#241f19;">${code}</span>
                  </td>
                </tr>
              </table>
              <p class="muted" style="margin:14px 0 0;font-family:${FONT};font-size:13px;line-height:1.4;color:#6a6156;text-align:center;">Expires in ${minutes} minutes.</p>
            </td>
          </tr>
          <tr>
            <td style="padding:0 32px 32px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td class="rule" style="border-top:1px solid #e8dfd1;font-size:0;line-height:0;height:1px;">&nbsp;</td>
                </tr>
              </table>
              <p class="muted" style="margin:16px 0 0;font-family:${FONT};font-size:12px;line-height:1.5;color:#6a6156;text-align:center;">If you didn't ask for this code, you can ignore this email.</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  return { subject, text, html };
}
