/* {
  "function-description": {
    "title": "Security Helpers",
    "description": "Shared module imported by the other functions (server-side catalogue and zones, database rate limiting, signed admin session and receipt tokens). It serves no data itself.",
    "public": false,
    "exported": false
  }
} */

import { json } from "../system/serverless";

export default async () => json({ error: "Not found" }, { status: 404 });

// ---- Server-side catalogue. KEEP IN SYNC with products.js (id, name, price u). ----
export const CATALOGUE = {
  1: { n: "TEST", p: 1 },
  2: { n: "TEST", p: 1 },
  3: { n: "Test", p: 1 },
  4: { n: "TEST", p: 1 },
  5: { n: "TEST", p: 1 },
  6: { n: "TEST", p: 1 },
  7: { n: "TEST", p: 1 },
  8: { n: "TEST", p: 1 },
};
export const SIZES = ["S", "M", "L", "XL", "XXL"];
export const ZONES = { "Cairo & Giza": 60, "Alexandria & Delta": 75, "Canal & Upper Egypt": 95, "Other governorates": 110 };
export const PAYMENTS = ["cod", "insta", "wallet"];

export const safeEq = (a, b) => { a = String(a); b = String(b); let d = a.length ^ b.length; for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0); return d === 0; };
export const clientIp = (request) => (request.headers.get("x-forwarded-for") || request.headers.get("x-real-ip") || "anon").split(",")[0].trim().slice(0, 64) || "anon";

// ---- Persistent per-IP rate limit (database). Fails open if the table is unavailable. ----
export async function rlCount(ctx, request, bucket, windowSec) {
  try {
    const since = new Date(Date.now() - windowSec * 1000).toISOString();
    const r = await ctx.db.one("SELECT count(*) AS n FROM eather_rate_limits WHERE bucket = $1 AND ip = $2 AND created_at > $3::timestamptz", [bucket, clientIp(request), since]);
    return Number((r && r.n) || 0);
  } catch (e) { try { ctx.log.warn("rate limit read failed", String((e && e.message) || e)); } catch (_) {} return 0; }
}
export async function rlHit(ctx, request, bucket) {
  try {
    await ctx.db.none("INSERT INTO eather_rate_limits (bucket, ip) VALUES ($1, $2)", [bucket, clientIp(request)]);
    if (Math.random() < 0.02) await ctx.db.none("DELETE FROM eather_rate_limits WHERE created_at < $1::timestamptz", [new Date(Date.now() - 86400e3).toISOString()]);
  } catch (e) { try { ctx.log.warn("rate limit write failed", String((e && e.message) || e)); } catch (_) {} }
}
// Counts this request and returns true when the IP is over `max` in `windowSec`.
export async function rateLimited(ctx, request, bucket, max, windowSec) {
  const n = await rlCount(ctx, request, bucket, windowSec);
  if (n >= max) return true;
  await rlHit(ctx, request, bucket);
  return false;
}

// ---- Signed tokens (HMAC-SHA256 with ADMIN_SESSION_SECRET) ----
const enc = new TextEncoder();
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
async function sign(ctx, msg) {
  const secret = String(ctx.env.ADMIN_SESSION_SECRET || "");
  if (!secret) throw new Error("ADMIN_SESSION_SECRET is not configured");
  const k = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64u(await crypto.subtle.sign("HMAC", k, enc.encode(msg)));
}
export async function receiptToken(ctx, orderNo) { return (await sign(ctx, "receipt:" + orderNo)).slice(0, 32); }
const safeDecode = (s) => { s = String(s == null ? "" : s); try { return decodeURIComponent(s); } catch (_) { return s; } };
export const normReceiptId = (v) => safeDecode(v).trim().toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 60);
export const normReceiptToken = (v) => { let s = safeDecode(v).trim().replace(/\+/g, "-").replace(/\//g, "_").replace(/=+/g, "").replace(/[^A-Za-z0-9_-]/g, ""); if (s.length > 32) s = s.slice(0, 32); return s; };
export async function receiptTokenOk(ctx, orderNo, t) {
  const id = normReceiptId(orderNo), nt = normReceiptToken(t);
  try {
    if (nt.length !== 32) throw new Error("token length");
    return safeEq(await receiptToken(ctx, id), nt);
  } catch (e) {
    try { ctx.log.warn("receipt token check failed", JSON.stringify({ id, rawTLen: String(t == null ? "" : t).length, normTLen: nt.length, secretPresent: !!String((ctx.env && ctx.env.ADMIN_SESSION_SECRET) || ""), reason: String((e && e.message) || e) })); } catch (_) {}
    return false;
  }
}
// Edit-page link signature: expiry timestamp joined to an HMAC over edit:orderNo:expiry, valid 48h.
export async function editToken(ctx, orderNo, ttlSec = 48 * 3600) {
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  return exp + "." + (await sign(ctx, "edit:" + orderNo + ":" + exp)).slice(0, 32);
}
export async function editTokenOk(ctx, orderNo, t) {
  try {
    const m = /^(\d{9,12})\.([A-Za-z0-9_-]{32})$/.exec(String(t || "").trim());
    if (!m || Number(m[1]) < Math.floor(Date.now() / 1000)) return false;
    return safeEq((await sign(ctx, "edit:" + normReceiptId(orderNo) + ":" + m[1])).slice(0, 32), m[2]);
  } catch (e) { return false; }
}
export async function issueSession(ctx, ttlSec = 8 * 3600) {
  const p = "admin." + (Math.floor(Date.now() / 1000) + ttlSec);
  return p + "." + (await sign(ctx, p));
}
export async function sessionOk(ctx, tok) {
  try {
    const m = /^(admin\.(\d+))\.([A-Za-z0-9_-]+)$/.exec(String(tok || ""));
    if (!m || Number(m[2]) < Math.floor(Date.now() / 1000)) return false;
    return safeEq(await sign(ctx, m[1]), m[3]);
  } catch (e) { return false; }
}
// Returns an error Response when the request carries no valid admin session, else null.
export async function requireSession(ctx, request, body) {
  const tok = request.headers.get("x-admin-session") || (body && body.session) || "";
  if (await sessionOk(ctx, tok)) return null;
  return json({ error: "Session expired. Sign in again.", auth: true }, { status: 401 });
}
