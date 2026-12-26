/* {
  "function-description": {
    "title": "WhatsApp Helpers",
    "description": "Shared module (no data served): Meta WhatsApp Cloud API sending of the order template and plain text, Egyptian phone normalizing, owner email notice. Skips silently when env vars are missing and never throws.",
    "public": false,
    "exported": false
  }
} */

import { json } from "../system/serverless";
import { editToken } from "./lib-security.js";

export default async () => json({ error: "Not found" }, { status: 404 });

/*
  META TEMPLATE TO CREATE (WhatsApp Manager > Message templates), category UTILITY:
    Name:     value of WHATSAPP_TEMPLATE (e.g. eather_order_confirm)
    Language: value of WHATSAPP_LANG (default en)
    Body:
      Hi {{1}}, thank you for your EATHER order {{2}}.

      Your order: {{3}}
      Total: {{4}}

      Please confirm your order, or edit / cancel it using the buttons below.
    Body samples: {{1}} Ahmed, {{2}} EA-261225-1234, {{3}} Hoodie M x1, {{4}} 1,200 EGP
    Buttons, in THIS order:
      1. Quick reply  - "Confirm"
      2. Quick reply  - "Cancel"
      3. Visit website (Dynamic) - "Edit" - URL: https://eather.online/order-edit.html?{{1}}
         sample for {{1}}: id=EA-261225-1234&t=sample
*/

export const waPhone = (p) => {
  let x = String(p || "").replace(/\D/g, "");
  if (x.startsWith("00")) x = x.slice(2);
  if (x.length === 11 && x.startsWith("01")) x = "20" + x.slice(1);
  else if (x.length === 10 && x.startsWith("1")) x = "20" + x;
  return x.length >= 10 && x.length <= 15 ? x : "";
};
export const waConfigured = (ctx) => !!(String(ctx.env.WHATSAPP_TOKEN || "").trim() && String(ctx.env.WHATSAPP_PHONE_ID || "").trim());
const egp = (n) => Number(n || 0).toLocaleString("en", { maximumFractionDigits: 2 }) + " EGP";
const oneLine = (s, n) => String(s || "").replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim().slice(0, n);
export const itemsSummary = (items) => oneLine(items.map((i) => `${i.name} ${i.size} x${i.qty}`).join(", "), 600);

async function post(ctx, payload) {
  if (!waConfigured(ctx)) { try { ctx.log.info("whatsapp skipped: not configured"); } catch (_) {} return { status: "skipped" }; }
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 4500);
  try {
    const r = await fetch(`https://graph.facebook.com/v20.0/${encodeURIComponent(String(ctx.env.WHATSAPP_PHONE_ID).trim())}/messages`, {
      method: "POST", signal: ac.signal,
      headers: { Authorization: `Bearer ${String(ctx.env.WHATSAPP_TOKEN).trim()}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", ...payload }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { try { ctx.log.warn("whatsapp send failed", JSON.stringify({ status: r.status, err: j && j.error && j.error.message })); } catch (_) {} return { status: "failed" }; }
    return { status: "sent", id: (j.messages && j.messages[0] && j.messages[0].id) || null };
  } catch (e) {
    try { ctx.log.warn("whatsapp send error", String((e && e.message) || e)); } catch (_) {}
    return { status: "failed" };
  } finally { clearTimeout(timer); }
}

// Sends the approved order template. o: { order_id, name, phone, items:[{name,size,qty}], total }
export async function sendOrderTemplate(ctx, o) {
  try {
    const tpl = String(ctx.env.WHATSAPP_TEMPLATE || "").trim();
    const to = waPhone(o.phone);
    if (!tpl || !to) { try { ctx.log.info("whatsapp skipped: no template or phone"); } catch (_) {} return { status: "skipped" }; }
    const suffix = "id=" + encodeURIComponent(o.order_id) + "&t=" + (await editToken(ctx, o.order_id));
    const txt = (s) => ({ type: "text", text: s });
    return await post(ctx, {
      to, type: "template",
      template: {
        name: tpl, language: { code: String(ctx.env.WHATSAPP_LANG || "en").trim() || "en" },
        components: [
          { type: "body", parameters: [txt(oneLine(o.name, 60) || "there"), txt(o.order_id), txt(itemsSummary(o.items) || "-"), txt(egp(o.total))] },
          { type: "button", sub_type: "quick_reply", index: "0", parameters: [{ type: "payload", payload: "CONFIRM:" + o.order_id }] },
          { type: "button", sub_type: "quick_reply", index: "1", parameters: [{ type: "payload", payload: "CANCEL:" + o.order_id }] },
          { type: "button", sub_type: "url", index: "2", parameters: [txt(suffix)] },
        ],
      },
    });
  } catch (e) { return { status: "failed" }; }
}

// Plain text (valid inside the 24h window after the customer replied; best effort otherwise).
export async function sendText(ctx, phone, body) {
  try {
    const to = waPhone(phone);
    if (!to) return { status: "skipped" };
    return await post(ctx, { to, type: "text", text: { body: String(body).slice(0, 3800), preview_url: false } });
  } catch (e) { return { status: "failed" }; }
}

export async function emailOwner(ctx, subject, text) {
  try {
    if (!ctx.env.RESEND_API_KEY) return false;
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${ctx.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: ctx.env.RESEND_FROM || "EATHER <support@eather.online>", to: [(ctx.env.OWNER_EMAIL || "").trim() || "support@eather.online"], subject: String(subject).replace(/[\r\n]+/g, " ").slice(0, 200), text }),
    });
    return r.ok;
  } catch (e) { return false; }
}
