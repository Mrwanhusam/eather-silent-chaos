/* {
  "function-description": {
    "title": "Order Edit",
    "description": "Customer self-service edit of an order, reached with a signed 48h link (HMAC over edit:orderNo) and only while the order is New/Pending. GET returns the order, catalogue and zones; POST re-prices everything server-side (catalogue, shipping zones, promo re-validated), saves, emails the owner and sends a WhatsApp update. Rate limited.",
    "public": true,
    "exported": false
  }
} */

import { route, json, readBody, error } from "../system/serverless";
import { CATALOGUE, SIZES, ZONES, rateLimited, editTokenOk, normReceiptId } from "./lib-security.js";
import { sendText, emailOwner, waPhone } from "./lib-whatsapp.js";

const OPEN = ["New", "Pending"];
const r2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const egp = (n) => Number(n || 0).toLocaleString("en", { maximumFractionDigits: 2 }) + " EGP";
const parseLines = (s) => String(s || "").split(";").filter(Boolean).map((l) => { const p = l.split("|"); return { name: p[0] || "", size: p[1] || "", qty: Number(p[2]) || 0, price: Number(p[3]) || 0 }; });

async function load(ctx, id) {
  return ctx.db.one("SELECT order_no, name, phone, address, city, zone, payment, promo, lines, items_json, subtotal, shipping, discount, total, status FROM eather_orders WHERE order_no = $1", [id]);
}

export default route({
  async GET(request, ctx) {
    const u = new URL(request.url);
    const id = normReceiptId(u.searchParams.get("id") || "");
    if (await rateLimited(ctx, request, "order-edit", 60, 600)) return error("Too many requests.", 429);
    if (!id || !(await editTokenOk(ctx, id, u.searchParams.get("t")))) return error("This edit link is invalid or has expired.", 403);
    const o = await load(ctx, id);
    if (!o) return error("Order not found.", 404);
    let items = null;
    try { items = o.items_json ? JSON.parse(o.items_json) : null; } catch (_) {}
    return json({
      id: o.order_no, status: o.status, editable: OPEN.includes(o.status) && Array.isArray(items) && items.length > 0,
      name: o.name, phone: o.phone, address: o.address, city: o.city, zone: o.zone, promo: o.promo || "",
      items: items || [], lines: parseLines(o.lines), sub: Number(o.subtotal), ship: Number(o.shipping), disc: Number(o.discount), total: Number(o.total),
      catalogue: Object.entries(CATALOGUE).map(([k, v]) => ({ id: k, name: v.n, price: v.p })), sizes: SIZES, zones: ZONES,
    });
  },
  async POST(request, ctx) {
    const d = (await readBody(request)) || {};
    const id = normReceiptId(d.id || "");
    if (await rateLimited(ctx, request, "order-edit-save", 20, 600)) return error("Too many requests.", 429);
    if (!id || !(await editTokenOk(ctx, id, d.t))) return error("This edit link is invalid or has expired.", 403);
    const o = await load(ctx, id);
    if (!o) return error("Order not found.", 404);
    if (!OPEN.includes(o.status)) return error("This order can no longer be edited.", 409);
    // Items: only id, size, qty from the client; names and prices from the server catalogue.
    const raw = Array.isArray(d.items) ? d.items : [];
    if (!raw.length || raw.length > 30) return error("Your order needs at least one item.", 400);
    const items = [];
    for (const l of raw) {
      const p = CATALOGUE[String(l && l.id)], qty = Number(l && l.qty);
      if (!p) return error("One of the products is not available.", 400);
      if (!SIZES.includes(String(l.size))) return error("Please choose a valid size.", 400);
      if (!Number.isInteger(qty) || qty < 1 || qty > 20) return error("Quantity must be between 1 and 20.", 400);
      const ex = items.find((i) => i.id === String(l.id) && i.size === String(l.size));
      if (ex) ex.qty += qty; else items.push({ id: String(l.id), name: p.n, size: String(l.size), qty, price: p.p });
    }
    if (items.some((i) => i.qty > 20)) return error("Quantity must be between 1 and 20.", 400);
    const zone = String(d.zone || "");
    if (!Object.prototype.hasOwnProperty.call(ZONES, zone)) return error("Please choose a valid shipping zone.", 400);
    const address = String(d.address || "").trim().slice(0, 400), city = String(d.city || "").trim().slice(0, 100);
    if (!address) return error("Please enter your address.", 400);
    if (!city) return error("Please enter your city.", 400);
    const phone = String(d.phone || "").trim().slice(0, 40);
    if (!waPhone(phone)) return error("Please enter a valid phone number.", 400);
    const sub = items.reduce((a, i) => a + i.price * i.qty, 0), ship = ZONES[zone];
    // Re-validate the promo that was already redeemed on this order.
    let disc = 0, sd = 0;
    if (o.promo) {
      let c = null;
      try { c = await ctx.db.one("SELECT * FROM promo_codes WHERE upper(code) = $1 LIMIT 1", [String(o.promo).toUpperCase()]); } catch (_) {}
      if (c && (c.min_order == null || sub >= Number(c.min_order))) {
        if (c.type === "percent") disc = r2((sub * Number(c.percent)) / 100);
        else if (c.type === "free_shipping") sd = ship;
      }
    }
    const total = r2(sub + ship - disc - sd);
    const lines = items.map((i) => `${i.name}|${i.size}|${i.qty}|${i.price}`).join(";");
    const idsJson = JSON.stringify(items.map((i) => ({ id: i.id, size: i.size, qty: i.qty })));
    const up = await ctx.db.one("UPDATE eather_orders SET lines = $1, items_json = $2, subtotal = $3, shipping = $4, discount = $5, total = $6, address = $7, city = $8, zone = $9, phone = $10, wa_status = 'edited', edited_at = now() WHERE order_no = $11 AND status IN ('New','Pending') RETURNING order_no", [lines, idsJson, sub, ship, r2(disc + sd), total, address, city, zone, phone, id]);
    if (!up) return error("This order can no longer be edited.", 409);
    if (o.promo) { try { await ctx.db.none("UPDATE promo_redemptions SET discount = $1 WHERE order_no = $2", [Math.round(disc + sd), id]); } catch (_) {} }
    const summary = items.map((i) => `${i.name} ${i.size} x${i.qty}`).join(", ");
    await emailOwner(ctx, `Order ${id} edited by customer`, `${o.name} edited order ${id}.\n\nItems: ${summary}\nSubtotal: ${egp(sub)}\nShipping: ${egp(ship)}\nDiscount: -${egp(disc + sd)}\nTOTAL: ${egp(total)}\n\nPhone: ${phone}\nAddress: ${address}\nCity: ${city}\nZone: ${zone}\n\nAdmin: https://eather.online/admin.html`);
    await sendText(ctx, phone, `Your EATHER order ${id} was updated.\n\n${summary}\nShipping: ${egp(ship)}\nTotal: ${egp(total)}\n\nDeliver to: ${address}, ${city}`);
    return json({ ok: true, id, sub, ship, disc: r2(disc + sd), total });
  },
});
