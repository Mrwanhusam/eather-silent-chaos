/* {
  "function-description": {
    "title": "Send Order Email",
    "description": "Public intake from the storefront order/support forms. Orders are priced on the server from the catalogue (client sends id, size, qty), validated, saved to the database first, then the promo is redeemed, then the emails run. Per-IP rate limited in the database. Recipient fixed server-side (OWNER_EMAIL); Resend key from RESEND_API_KEY.",
    "public": true,
    "exported": false
  }
} */

import { route, json, readBody, error } from "../system/serverless";
import { CATALOGUE, SIZES, ZONES, PAYMENTS, rateLimited, receiptToken } from "./lib-security.js";
import { sendOrderTemplate } from "./lib-whatsapp.js";

const safeFetch = async (u, o) => { try { return await fetch(u, o); } catch (e) { return { ok: false, status: 0 }; } };
const genOrderNo = () => { let ds; try { ds = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()); } catch (e) { ds = new Date().toISOString().slice(0, 10); } return "EA-" + ds.slice(2).replace(/-/g, "") + "-" + Math.floor(1000 + Math.random() * 9000); };
// Prices, subtotal and shipping come only from the server catalogue; the client sends id, size, qty.
const validateOrder = (d) => {
  const items = [];
  const raw = Array.isArray(d.items) ? d.items : [];
  if (!raw.length || raw.length > 30) return { err: "Your cart is empty." };
  for (const l of raw) {
    const p = CATALOGUE[String(l && l.id)];
    const qty = Number(l && l.qty);
    if (!p) return { err: "One of the products is not available." };
    if (!SIZES.includes(String(l.size))) return { err: "Please choose a valid size." };
    if (!Number.isInteger(qty) || qty < 1 || qty > 20) return { err: "Quantity must be between 1 and 20." };
    const ex = items.find((i) => i.id === String(l.id) && i.size === String(l.size));
    if (ex) ex.qty += qty; else items.push({ id: String(l.id), name: p.n, size: String(l.size), qty, price: p.p });
  }
  if (items.some((i) => i.qty > 20)) return { err: "Quantity must be between 1 and 20." };
  const zone = String(d.zone || "");
  if (!Object.prototype.hasOwnProperty.call(ZONES, zone)) return { err: "Please choose a valid shipping zone." };
  const payment = String(d.payment || "");
  if (!PAYMENTS.includes(payment)) return { err: "Please choose a valid payment method." };
  const address = String(d.address || "").trim().slice(0, 400), city = String(d.city || "").trim().slice(0, 100);
  if (!address) return { err: "Please enter your address." };
  if (!city) return { err: "Please enter your city." };
  const phoneN = normPhone(d.phone);
  if (!phoneN) return { err: "Please enter a valid phone number." };
  const sub = items.reduce((a, i) => a + i.price * i.qty, 0);
  return { items, sub, ship: ZONES[zone], zone, payment, address, city, phoneN };
};

const SUPPORT = "support@eather.online";
const esc = (s) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
const normPhone = (p) => {
  let x = String(p || "").replace(/\D/g, "");
  if (x.startsWith("00")) x = x.slice(2);
  if (x.length === 11 && x.startsWith("0")) x = "20" + x.slice(1);
  return x.length >= 8 ? "+" + x : "";
};
const bi = (en, ar) => en + " / " + ar;
const NA = bi("This code is not available", "هذا الكود غير متاح");
const r2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const isOn = (v) => v === true || v === "true" || v === "t" || v === 1 || v === "1";
// Validates a code against the DB (same rules as api/promo).
async function checkPromo(ctx, codeRaw, sub, ship, phone) {
  const code = String(codeRaw || "").trim().toUpperCase().slice(0, 40);
  if (!code) return { err: NA };
  const rows = await ctx.db.query("SELECT * FROM promo_codes WHERE upper(code) = $1 LIMIT 1", [code]);
  const c = Array.isArray(rows) ? rows[0] : rows && rows.rows ? rows.rows[0] : null;
  if (!c) return { err: NA };
  if (!isOn(c.active)) return { err: NA };
  if (c.expires_at && Date.now() > Date.parse(c.expires_at)) return { err: bi("This promo code has expired.", "كود الخصم انتهت صلاحيته.") };
  if (c.max_uses != null && Number(c.uses) >= Number(c.max_uses)) return { err: bi("This promo code has been used up.", "كود الخصم استُنفد.") };
  if (c.min_order != null && sub < Number(c.min_order)) return { err: bi(`Minimum order ${c.min_order} EGP.`, `الحد الأدنى للطلب ${c.min_order} جنيه.`) };
  if (c.once_per_customer) {
    if (!phone) return { err: bi("A valid phone number is required for this code.", "رقم موبايل صحيح مطلوب للكود ده.") };
    const r = await ctx.db.one("SELECT id FROM promo_redemptions WHERE code_id = $1 AND once_key = $2", [c.id, phone]);
    if (r) return { err: bi("This promo code was already used with this phone number.", "تم استخدام الكود ده برقم الموبايل ده قبل كده.") };
  }
  let discount = 0, shipDisc = 0;
  if (c.type === "percent") discount = r2((sub * Number(c.percent)) / 100);
  else if (c.type === "free_shipping") shipDisc = ship;
  return { c, code, discount, shipDisc };
}
// Atomic redemption: unique (code_id, once_key) index blocks a second use by the same phone; guarded UPDATE enforces max_uses.
async function redeem(ctx, r, phone, orderNo) {
  const c = r.c;
  let red;
  try {
    red = await ctx.db.one("INSERT INTO promo_redemptions (code_id, code, phone, once_key, order_no, discount) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id", [c.id, r.code, phone || null, c.once_per_customer ? phone : null, String(orderNo || "").slice(0, 60) || null, r.discount + r.shipDisc]);
  } catch (e) {
    if (e && e.code === "23505") return { err: bi("This promo code was already used with this phone number.", "تم استخدام الكود ده برقم الموبايل ده قبل كده.") };
    throw e;
  }
  const up = await ctx.db.one("UPDATE promo_codes SET uses = uses + 1 WHERE id = $1 AND active = true AND (max_uses IS NULL OR uses < max_uses) RETURNING id", [c.id]);
  if (!up) {
    await ctx.db.none("DELETE FROM promo_redemptions WHERE id = $1", [red.id]);
    return { err: bi("This promo code has been used up.", "كود الخصم استُنفد.") };
  }
  return { id: red.id };
}
async function release(ctx, codeId, redId) {
  try {
    await ctx.db.none("DELETE FROM promo_redemptions WHERE id = $1", [redId]);
    await ctx.db.none("UPDATE promo_codes SET uses = uses - 1 WHERE id = $1 AND uses > 0", [codeId]);
  } catch (e) {}
}
const SITE_URL = "https://eather.online";
const H = "Helvetica Neue,Helvetica,Arial,sans-serif";
const F = "Tahoma,Arial,sans-serif";
const waDigits = (p) => { let x = String(p || "").replace(/\D/g, ""); if (x.startsWith("00")) x = x.slice(2); else if (x.startsWith("0") && x.length === 11) x = "20" + x.slice(1); return x; };
const cairo = () => { try { return new Date().toLocaleString("en-GB", { timeZone: "Africa/Cairo", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }) + " (Cairo)"; } catch (e) { return new Date().toISOString(); } };
const egp = (n) => Number(n || 0).toLocaleString("en", { maximumFractionDigits: 2 }) + " EGP";
const parseLines = (s) => String(s || "").split(";").filter(Boolean).map((l) => { const p = l.split("|"); return { name: (p[0] || "").trim(), size: (p[1] || "").trim(), qty: Number(p[2]) || 0, price: Number(p[3]) || 0 }; });
const payLabel = (p) => (p === "cod" ? "Cash on delivery" : p === "insta" ? "InstaPay" : p === "wallet" ? "E-wallet" : String(p || ""));
const itemsHtml = (items) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>${["Item", "Size", "Qty", "Price"].map((h, i) => `<td align="${i ? "right" : "left"}" style="padding:6px 0;border-bottom:1px solid #e8e8e8;font:600 11px/1 ${H};letter-spacing:2px;text-transform:uppercase;color:#8a8a8a">${h}</td>`).join("")}</tr>${items.map((i) => `<tr><td dir="auto" style="padding:8px 0;border-bottom:1px solid #eeeeee;font:14px/1.4 ${F};color:#222">${esc(i.name)}</td><td align="right" style="padding:8px 0;border-bottom:1px solid #eeeeee;font:14px ${F};color:#222">${esc(i.size)}</td><td align="right" style="padding:8px 0;border-bottom:1px solid #eeeeee;font:14px ${F};color:#222">${i.qty}</td><td align="right" style="padding:8px 0;border-bottom:1px solid #eeeeee;font:14px ${F};color:#222;white-space:nowrap">${egp(i.price * i.qty)}</td></tr>`).join("")}</table>`;
const totalsHtml = (o) => { const r = (a, b, bold) => `<tr><td style="padding:4px 0;font:${bold ? "700 17px" : "14px"} ${F};color:${bold ? "#111" : "#6b6b6b"}">${a}</td><td align="right" style="padding:4px 0;font:${bold ? "700 17px" : "14px"} ${F};color:${bold ? "#111" : "#6b6b6b"}">${b}</td></tr>`; return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="padding-top:8px">${r("Subtotal", egp(o.sub))}${r("Shipping", egp(o.ship))}${o.promoLine ? r(esc(o.promoLine), "-" + egp(o.discTotal)) : ""}${r("Total", egp(o.total), true)}</table>`; };
const box = (title, inner) => `<tr><td style="padding:7px 28px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#ffffff" style="border:1px solid #e4e4e4;border-radius:10px;border-collapse:separate;background:#ffffff;color:#222"><tr><td style="padding:22px"><div style="font:600 11px/1 ${H};letter-spacing:3px;text-transform:uppercase;color:#8a8a8a;padding-bottom:10px;border-bottom:1px solid #eeeeee;margin-bottom:10px">${title}</div>${inner}</td></tr></table></td></tr>`;
const shell = (sub, body, foot) => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;padding:0;background:#f6f6f5"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f6f6f5"><tr><td align="center" style="padding:24px 12px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background:#fff;color:#222"><tr><td align="center" style="background:#000;padding:24px"><div style="font:700 24px/1 ${H};letter-spacing:10px;color:#fff;padding-left:10px">EATHER</div><div style="font:11px/1 ${H};letter-spacing:4px;text-transform:uppercase;color:#bdbdbd;padding-top:10px">${sub}</div></td></tr>${body}<tr><td align="center" style="background:#f7f7f7;border-top:1px solid #eeeeee;padding:20px 28px;font:13px/1.7 ${F};color:#6b6b6b">${foot}<div style="font:700 11px/1 ${H};letter-spacing:3px;color:#000;padding-top:12px">EATHER — SILENT CHAOS</div></td></tr></table></td></tr></table></body></html>`;
const btn = (href, label, solid) => `<td style="padding:0 8px 8px 0"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" bgcolor="#ffffff" style="border:1px solid #dcdcdc;border-radius:8px;background:#ffffff"><a href="${href}" style="display:inline-block;padding:13px 20px;font:700 12px/1 ${H};letter-spacing:2px;text-transform:uppercase;color:#111111;text-decoration:none">${label}</a></td></tr></table></td>`;
const ownerOrder = (o) => {
  const wa = waDigits(o.phone);
  const kv = (l, v) => `<tr><td style="padding:5px 0;width:80px;vertical-align:top;font:11px/1.4 ${H};letter-spacing:2px;text-transform:uppercase;color:#666">${l}</td><td style="padding:5px 0;font:14px/1.5 ${F};word-break:break-word">${v}</td></tr>`;
  const cust = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${kv("Name", `<span dir="auto">${esc(o.name)}</span>`)}${kv("Email", `<a href="mailto:${esc(o.email)}" style="color:#000">${esc(o.email)}</a>`)}${kv("Phone", `<a href="tel:${esc(o.phone)}" style="color:#000">${esc(o.phone)}</a>`)}${kv("Address", `<span dir="auto">${esc(o.address)}</span>`)}${kv("City", `<span dir="auto">${esc(o.city)}</span>`)}${kv("Zone", esc(o.zone))}</table>`;
  const pay = `<span style="display:inline-block;background:#000;color:#fff;font:700 11px/1 ${H};letter-spacing:2px;text-transform:uppercase;padding:6px 10px">${esc(payLabel(o.payment))}</span>` + (o.payment !== "cod" ? `<div style="font:14px/1.7 ${F};padding-top:8px">Reference: <b>${esc(o.reference || "—")}</b>${o.shot ? `<br><a href="${esc(o.shot)}" style="color:#000">View screenshot</a>` : o.hasFile ? "<br>Transfer screenshot attached to this email." : ""}</div>` : "");
  const btns = btn(`mailto:${esc(o.email)}?subject=${encodeURIComponent("Re: Order " + o.order_id + " — EATHER")}`, "Reply to customer", true) + (o.phone ? btn(`tel:${esc(o.phone)}`, "Call") : "") + (wa ? btn(`https://wa.me/${wa}`, "WhatsApp customer") : "") + btn(`${SITE_URL}/admin.html`, "Open admin");
  const body = `<tr><td style="padding:24px 28px 8px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="#fafafa" style="border:1px solid #e4e4e4;border-radius:8px;border-collapse:separate;background:#fafafa"><tr><td style="padding:22px"><div style="font:600 11px/1 ${H};letter-spacing:3px;text-transform:uppercase;color:#8a8a8a">Order number</div><div style="font:700 30px/1.3 ${H};letter-spacing:3px">${esc(o.order_id)}</div><div style="font:13px/1.7 ${F};color:#666;padding-top:6px">${esc(o.received)}</div><div style="padding-top:8px">${pay}</div></td></tr></table></td></tr>`
    + box("Items", itemsHtml(o.items) + totalsHtml(o)) + box("Customer", cust)
    + `<tr><td style="padding:12px 28px 0"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>${btns}</tr></table></td></tr>`;
  return shell("New order", body, "Reply directly to this email to answer the customer.");
};
const ownerOrderText = (o) => { const wa = waDigits(o.phone); return `NEW ORDER ${o.order_id}\n${o.received}\nPayment: ${payLabel(o.payment)}${o.payment !== "cod" ? `\nReference: ${o.reference || "-"}${o.shot ? "\nScreenshot: " + o.shot : ""}` : ""}\n\nITEMS\n${o.items.map((i) => `${i.name} | ${i.size} | x${i.qty} | ${egp(i.price * i.qty)}`).join("\n")}\n\nSubtotal: ${egp(o.sub)}\nShipping: ${egp(o.ship)}\n${o.promoLine ? `${o.promoLine}: -${egp(o.discTotal)}\n` : ""}TOTAL: ${egp(o.total)}\n\nCUSTOMER\nName: ${o.name}\nEmail: ${o.email}\nPhone: ${o.phone}\nAddress: ${o.address}\nCity: ${o.city}\nZone: ${o.zone}\n\nReply: mailto:${o.email}\n${o.phone ? `Call: tel:${o.phone}\n` : ""}${wa ? `WhatsApp: https://wa.me/${wa}\n` : ""}Admin: ${SITE_URL}/admin.html`; };
const receiptUrl = async (ctx, o) => SITE_URL + "/receipt.html?" + new URLSearchParams({ id: o.order_id, t: await receiptToken(ctx, o.order_id) }).toString();
const customerOrder = (o) => {
  const next = "We confirm your order, then ship it. Exchanges are accepted within 14 days with the receipt and unworn items.";
  const payTxt = o.payment === "cod" ? `Pay ${o.total} EGP on delivery` : "We'll verify your transfer";
  const body = `<tr><td align="center" style="padding:32px 28px 12px;text-align:center"><h1 style="margin:0 0 6px;font:700 24px/1.3 ${F};color:#000;text-align:center">${o.name ? `Thank you, ${esc(o.name)}.` : "Thank you."}</h1><div style="margin:0 0 20px;font:13px/1.5 ${F};color:#6b6b6b;text-align:center">Your order is confirmed</div><table role="presentation" align="center" cellpadding="0" cellspacing="0" border="0" style="margin:0 auto"><tr><td align="center" bgcolor="#fafafa" style="border:1px solid #e4e4e4;border-radius:8px;background:#fafafa;padding:14px 28px;text-align:center"><div style="font:600 11px/1.4 ${F};letter-spacing:2px;text-transform:uppercase;color:#8a8a8a;padding-bottom:6px">ORDER NUMBER</div><div style="font:700 21px/1.3 ${F};letter-spacing:2px;color:#000;white-space:nowrap">${esc(o.order_id)}</div></td></tr></table></td></tr>`
    + box("Your order", itemsHtml(o.items) + totalsHtml(o))
    + box("Delivery address", `<div dir="auto" style="font:14px/1.7 ${F}">${esc(o.address)}<br>${esc(o.city)}${o.zone ? " · " + esc(o.zone) : ""}</div>`)
    + box("Payment", `<div style="font:14px/1.7 ${F}"><b>${esc(payLabel(o.payment))}</b><br>${esc(payTxt)}</div>`)
    + box("What happens next", `<div style="font:14px/1.7 ${F}">${next}</div>`)
    + `<tr><td align="center" style="padding:16px 28px 22px"><a href="${esc(o.receipt)}" style="display:inline-block;background:#000;color:#fff;padding:14px 34px;font:700 13px ${H};text-decoration:none">View receipt</a></td></tr>`;
  return shell("Order confirmation", body, `Questions? Write to support@eather.online<br>To make sure our replies reach your inbox, add support@eather.online to your contacts.`);
};
const customerOrderText = (o) => `${o.name ? `Thank you, ${o.name}.` : "Thank you."}\nYour order is confirmed.\n\nOrder number: ${o.order_id}\n\n${o.items.map((i) => `${i.name} | ${i.size} | x${i.qty} | ${egp(i.price * i.qty)}`).join("\n")}\n\nSubtotal: ${egp(o.sub)}\nShipping: ${egp(o.ship)}\n${o.promoLine ? `${o.promoLine}: -${egp(o.discTotal)}\n` : ""}Total: ${egp(o.total)}\n\nDelivery address:\n${o.address}\n${o.city}${o.zone ? " · " + o.zone : ""}\n\nPayment: ${payLabel(o.payment)} — ${o.payment === "cod" ? `Pay ${o.total} EGP on delivery` : "We'll verify your transfer"}\n\nWhat happens next: We confirm your order, then ship it. Exchanges are accepted within 14 days with the receipt and unworn items.\n\nView receipt: ${o.receipt}\n\nQuestions? support@eather.online\nTo make sure our replies reach your inbox, add support@eather.online to your contacts.\n\nEATHER — Silent Chaos`;


export default route({
  async POST(request, ctx) {
    const d = (await readBody(request)) || {};
    if (d.bot) return json({ ok: true });
    if (await rateLimited(ctx, request, "send", 8, 600)) return error("Too many requests. Please try again later.", 429);
    if (!ctx.env.RESEND_API_KEY && d["form-name"] !== "orders") return error("Email is not configured yet.", 500);

    const isOrder = d["form-name"] === "orders";
    const type = isOrder ? "New order" : "Support ticket";
    const name = String(d.name ?? "").trim().slice(0, 120);
    const email = String(d.email ?? "").trim().slice(0, 200);
    if (!name) return error("Please enter your name.", 400);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return error("Please enter a valid email address.", 400);
    if (JSON.stringify(d).length > 4500000) return error("Request too large.", 413);

    // ---- Server-side totals + promo (orders only) ----
    let redeemed = null;
    if (isOrder) {
      const v = validateOrder(d);
      if (v.err) return error(v.err, 400);
      const { items, sub, ship, zone, payment, address, city, phoneN } = v;
      const phoneRaw = String(d.phone || "").trim().slice(0, 40);
      const reference = String(d.reference || "").trim().slice(0, 100);
      let disc = 0, sd = 0, pr = null;
      const codeIn = String(d.promo || "").trim();
      if (codeIn) {
        try { pr = await checkPromo(ctx, codeIn, sub, ship, phoneN); } catch (e) { pr = { err: NA }; }
        if (pr.err) return error(pr.err, 400);
        disc = pr.discount; sd = pr.shipDisc;
        d.promo = pr.code;
      } else { d.promo = ""; }
      const total = r2(sub + ship - disc - sd);
      const lines = items.map((i) => `${i.name}|${i.size}|${i.qty}|${i.price}`).join(";");
      let orderNo = genOrderNo(); // always server-generated; client order_id is ignored
      // 1) Save the order FIRST. If this fails the order is not accepted (nothing else has happened yet).
      for (let a = 0; a < 8; a++) {
        try {
          await ctx.db.none("INSERT INTO eather_orders (order_no, name, email, phone, address, city, zone, payment, reference, promo, lines, subtotal, shipping, discount, total) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)", [orderNo, name, email, phoneRaw, address, city, zone, payment, reference || null, d.promo || null, lines, sub, ship, r2(disc + sd), total]);
          break;
        } catch (e) { if (e && e.code === "23505" && a < 7) { orderNo = genOrderNo(); continue; } throw e; }
      }
      // Store item ids for the customer edit page (separate, non-fatal write).
      try { await ctx.db.none("UPDATE eather_orders SET items_json = $1 WHERE order_no = $2", [JSON.stringify(items.map((i) => ({ id: i.id, size: i.size, qty: i.qty }))), orderNo]); } catch (_) {}
      // 2) Redeem the promo.
      if (pr) {
        let rd;
        try { rd = await redeem(ctx, pr, phoneN, orderNo); } catch (e) { rd = { err: NA }; }
        if (rd.err) {
          try { await ctx.db.none("UPDATE eather_orders SET status = 'Rejected' WHERE order_no = $1", [orderNo]); } catch (_) {}
          return error(rd.err, 400);
        }
        redeemed = { codeId: pr.c.id, redId: rd.id };
      }
      // Everything downstream (emails) uses the trusted values only.
      delete d.items;
      d.name = name; d.phone = phoneRaw; d.address = address; d.city = city; d.zone = zone; d.payment = payment;
      d.order_id = orderNo; d.lines = lines;
      d.order = items.map((i) => `${i.name} / ${i.size} x${i.qty}`).join("; ");
      d.subtotal = String(sub); d.shipping = String(ship);
      d.discount = String(r2(disc + sd)); d.promo_discount = String(disc); d.promo_free_shipping = String(sd);
      d.total = `${total} EGP`;
      var finalInfo = { total: d.total, promo: d.promo, discount: r2(disc + sd), order_id: orderNo, lines, subtotal: sub, shipping: ship };
      var ord = { order_id: orderNo, name, email, phone: phoneRaw, address, city, zone, payment, reference, shot: /^https:\/\//.test(String(d.screenshot || d.screenshot_url || "")) ? String(d.screenshot || d.screenshot_url) : "", hasFile: !!(d.file && d.file.data), lines, items, sub, ship, discTotal: r2(disc + sd), total, promo: d.promo, promoLine: disc + sd > 0 ? `Promo ${d.promo}` : "", received: cairo() };
      ord.receipt = await receiptUrl(ctx, ord);
      finalInfo.receipt = ord.receipt;
    }

    const rows = Object.entries(d)
      .filter(([k]) => !["bot", "form-name", "file"].includes(k))
      .map(([k, v]) => `<p><b>${esc(String(k).slice(0, 60))}:</b> ${esc(String(v ?? "").slice(0, 4000))}</p>`)
      .join("");


    const textRows = Object.entries(d)
      .filter(([k]) => !["bot", "form-name", "file"].includes(k))
      .map(([k, v]) => `${String(k).slice(0, 60)}: ${String(v ?? "").slice(0, 4000)}`)
      .join("\n");
    const body = {
      from: ctx.env.RESEND_FROM || "EATHER <support@eather.online>",
      to: [(ctx.env.OWNER_EMAIL || "").trim() || SUPPORT],
      reply_to: email,
      subject: `EATHER - ${type} from ${name}`.slice(0, 150),
      html: rows,
      text: `${type} from ${name}\n\n${textRows}`,
    };
    if (isOrder && typeof ord !== "undefined") {
      body.subject = `New order ${ord.order_id} — ${name} · ${ord.total} EGP`.replace(/[\r\n]+/g, " ").slice(0, 200);
      body.html = ownerOrder(ord);
      body.text = ownerOrderText(ord);
    }
    if (d.file && d.file.data) body.attachments = [{ filename: String(d.file.name || "file").slice(0, 120), content: d.file.data }];
    const r = await safeFetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${ctx.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!r.ok) {
      if (!isOrder) return error("Could not send the email.", 502);
      // The order is already saved: a failed email must never lose it.
      try { ctx.log.warn("owner order email not sent", { order: d.order_id, status: r.status }); } catch (_) {}
    }
    if (isOrder && typeof ord !== "undefined") {
      try {
        const cr = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: { Authorization: `Bearer ${ctx.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
          body: JSON.stringify({ from: ctx.env.RESEND_FROM || "EATHER <support@eather.online>", to: [email], reply_to: SUPPORT, headers: { "Auto-Submitted": "auto-replied" }, subject: `Your EATHER order ${ord.order_id} is confirmed`.replace(/[\r\n]+/g, " "), html: customerOrder(ord), text: customerOrderText(ord) }),
        });
        if (!cr.ok) ctx.log.warn("customer order email not sent", { status: cr.status });
      } catch (e) { try { ctx.log.warn("customer order email failed", { err: String((e && e.message) || e) }); } catch (_) {} }
    }
    if (isOrder && typeof ord !== "undefined") {
      try {
        const w = await sendOrderTemplate(ctx, ord);
        if (w && w.status !== "skipped") await ctx.db.none("UPDATE eather_orders SET wa_status = $1, wa_message_id = $2 WHERE order_no = $3", [w.status, w.id || null, ord.order_id]);
      } catch (e) { try { ctx.log.warn("whatsapp step failed", String((e && e.message) || e)); } catch (_) {} }
    }
    return json({ ok: true, ...(typeof finalInfo !== "undefined" ? finalInfo : {}) });
  },
});
