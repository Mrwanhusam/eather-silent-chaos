/* {
  "function-description": {
    "title": "Receipt",
    "description": "Returns one order's receipt data for receipt.html. The caller must present the order id and its signed token (issued in the customer's confirmation link); nothing is returned without a valid token.",
    "public": true,
    "exported": false
  }
} */

import { route, json, error } from "../system/serverless";
import { receiptTokenOk, rateLimited, normReceiptId } from "./lib-security.js";

export default route({
  async GET(request, ctx) {
    const u = new URL(request.url);
    const id = normReceiptId(u.searchParams.get("id") || "");
    const t = String(u.searchParams.get("t") || "");
    if (await rateLimited(ctx, request, "receipt", 60, 600)) return error("Too many requests.", 429);
    if (!id || !(await receiptTokenOk(ctx, id, t))) {
      try { ctx.log.warn("receipt 403", JSON.stringify({ id, rawTLen: t.length, secretPresent: !!String((ctx.env && ctx.env.ADMIN_SESSION_SECRET) || "") })); } catch (_) {}
      return error("Invalid receipt link.", 403);
    }
    const o = await ctx.db.one("SELECT order_no, name, phone, address, city, zone, payment, reference, promo, lines, subtotal, shipping, discount, total, created_at FROM eather_orders WHERE order_no = $1", [id]);
    if (!o) return error("Receipt not found.", 404);
    return json({
      id: o.order_no, name: o.name, phone: o.phone, addr: o.address, city: o.city, zone: o.zone,
      lines: o.lines, sub: Number(o.subtotal), ship: Number(o.shipping), disc: Number(o.discount), code: o.promo || "",
      total: Number(o.total).toLocaleString("en", { maximumFractionDigits: 2 }) + " EGP", pay: o.payment, ref: o.reference || "",
      date: new Date(o.created_at).toLocaleDateString("en-GB", { timeZone: "Africa/Cairo" }),
    }, { headers: { "Cache-Control": "no-store" } });
  },
});
