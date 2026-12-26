/* {
  "function-description": {
    "title": "WhatsApp Webhook",
    "description": "Meta WhatsApp Cloud API webhook. GET answers the verification handshake (WHATSAPP_VERIFY_TOKEN). POST verifies X-Hub-Signature-256 (WHATSAPP_APP_SECRET) and handles the Confirm / Cancel quick-reply buttons: Confirm sets the order Confirmed, Cancel sets it Cancelled only while New/Pending, then replies on WhatsApp and emails the owner. Idempotent and rate limited.",
    "public": true,
    "exported": false
  }
} */

import { route, error } from "../system/serverless";
import { rateLimited, safeEq } from "./lib-security.js";
import { sendText, emailOwner, waPhone } from "./lib-whatsapp.js";

const hex = (buf) => Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
async function sigOk(secret, raw, header) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const want = "sha256=" + hex(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(raw)));
  return safeEq(want, String(header || ""));
}

async function handle(ctx, msg) {
  let payload = "";
  if (msg.type === "button" && msg.button) payload = String(msg.button.payload || "");
  else if (msg.type === "interactive" && msg.interactive && msg.interactive.button_reply) payload = String(msg.interactive.button_reply.id || "");
  const m = /^(CONFIRM|CANCEL):([A-Z0-9-]{6,60})$/.exec(payload);
  let action = m ? m[1] : "", orderNo = m ? m[2] : "";
  const ctxId = msg.context && msg.context.id ? String(msg.context.id) : "";
  let o = null;
  if (orderNo) o = await ctx.db.one("SELECT order_no, name, phone, status, total FROM eather_orders WHERE order_no = $1", [orderNo]);
  if (!o && ctxId) o = await ctx.db.one("SELECT order_no, name, phone, status, total FROM eather_orders WHERE wa_message_id = $1", [ctxId]);
  if (!o) return;
  if (!action) {
    const t = String((msg.button && msg.button.text) || "").trim().toLowerCase();
    action = t === "confirm" ? "CONFIRM" : t === "cancel" ? "CANCEL" : "";
  }
  if (!action) return;
  const from = waPhone(msg.from), own = waPhone(o.phone);
  if (from && own && from !== own) return; // only the customer's own number may act
  const to = msg.from || o.phone;
  const no = o.order_no;
  if (action === "CONFIRM") {
    const up = await ctx.db.one("UPDATE eather_orders SET status = 'Confirmed', wa_status = 'confirmed' WHERE order_no = $1 AND status IN ('New','Pending') RETURNING order_no", [no]);
    if (up) {
      await sendText(ctx, to, `Thank you! Your EATHER order ${no} is confirmed. We will prepare it for shipping.`);
      await emailOwner(ctx, `Order ${no} confirmed by customer (WhatsApp)`, `${o.name} confirmed order ${no} (${o.total} EGP) via WhatsApp.`);
    }
    return;
  }
  const up = await ctx.db.one("UPDATE eather_orders SET status = 'Cancelled', wa_status = 'cancelled' WHERE order_no = $1 AND status IN ('New','Pending') RETURNING order_no", [no]);
  if (up) {
    await sendText(ctx, to, `Your EATHER order ${no} has been cancelled. We hope to see you again.`);
    await emailOwner(ctx, `Order ${no} cancelled by customer (WhatsApp)`, `${o.name} cancelled order ${no} (${o.total} EGP) via WhatsApp.`);
  } else if (o.status !== "Cancelled") {
    await sendText(ctx, to, `Order ${no} can no longer be cancelled online. Please contact support@eather.online.`);
  }
}

export default route({
  async GET(request, ctx) {
    const u = new URL(request.url);
    const tok = String(ctx.env.WHATSAPP_VERIFY_TOKEN || "");
    if (tok && u.searchParams.get("hub.mode") === "subscribe" && safeEq(u.searchParams.get("hub.verify_token") || "", tok)) {
      return new Response(String(u.searchParams.get("hub.challenge") || ""), { status: 200, headers: { "Content-Type": "text/plain" } });
    }
    return error("Forbidden", 403);
  },
  async POST(request, ctx) {
    if (await rateLimited(ctx, request, "wa-hook", 600, 600)) return error("Too many requests.", 429);
    const raw = await request.text();
    const secret = String(ctx.env.WHATSAPP_APP_SECRET || "");
    if (secret && !(await sigOk(secret, raw, request.headers.get("x-hub-signature-256")))) return error("Bad signature", 403);
    let b = null;
    try { b = JSON.parse(raw); } catch (_) { return new Response("ok", { status: 200 }); }
    try {
      for (const en of (b && b.entry) || []) for (const ch of en.changes || []) for (const msg of (ch.value && ch.value.messages) || []) {
        try { await handle(ctx, msg); } catch (e) { try { ctx.log.warn("wa message failed", String((e && e.message) || e)); } catch (_) {} }
      }
    } catch (_) {}
    return new Response("ok", { status: 200 });
  },
});
