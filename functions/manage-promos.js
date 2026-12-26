/* {
  "function-description": {
    "title": "Manage Promo Codes",
    "description": "Admin-only promo code management (list, create, update, toggle, delete, redemptions). Every call must carry the signed admin session issued by api/orders (login).",
    "public": true,
    "exported": false
  }
} */

import { route, json, readBody, error } from "../system/serverless";
import { requireSession } from "./lib-security.js";

// End of the given Cairo day (YYYY-MM-DD) as an ISO instant.
const cairoEnd = (day) => {
  for (const off of [2, 3]) {
    const t = Date.parse(day + "T23:59:59Z") - off * 3600e3;
    if (new Date(t).toLocaleString("sv-SE", { timeZone: "Africa/Cairo" }).startsWith(day + " 23:59")) return new Date(t).toISOString();
  }
  return new Date(Date.parse(day + "T23:59:59Z") - 2 * 3600e3).toISOString();
};
const cairoDay = (iso) => (iso ? new Date(iso).toLocaleDateString("en-CA", { timeZone: "Africa/Cairo" }) : null);
const optInt = (v, name, min) => {
  if (v === null || v === undefined || String(v).trim() === "") return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min) throw new Error(name + " must be a whole number of at least " + min + ".");
  return n;
};

function clean(b) {
  const code = String(b.code || "").trim().toUpperCase();
  if (!/^[A-Z0-9_-]{3,30}$/.test(code)) throw new Error("Code must be 3-30 letters, digits, - or _.");
  const type = String(b.type || "");
  if (type !== "percent" && type !== "free_shipping") throw new Error("Type must be percent or free_shipping.");
  let percent = null;
  if (type === "percent") {
    percent = Number(b.percent);
    if (!Number.isInteger(percent) || percent < 1 || percent > 100) throw new Error("Percent must be a whole number from 1 to 100.");
  }
  let expires_at = null;
  const ex = String(b.expires || "").trim();
  if (ex) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ex) || isNaN(Date.parse(ex))) throw new Error("Expiry must be a date (YYYY-MM-DD).");
    expires_at = cairoEnd(ex);
  }
  return { code, type, percent, min_order: optInt(b.min_order, "Minimum order", 0), max_uses: optInt(b.max_uses, "Max uses", 1), expires_at, once: !!b.once_per_customer, active: b.active === undefined ? true : !!b.active };
}

export default route({
  async POST(request, ctx) {
    const b = (await readBody(request)) || {};
    const bad = await requireSession(ctx, request, b);
    if (bad) return bad;
    const id = Number(b.id);
    try {
      if (b.action === "list") {
        const rows = await ctx.db.query("SELECT id, code, type, percent, min_order, expires_at, max_uses, once_per_customer, active, uses, created_at FROM promo_codes ORDER BY created_at DESC, id DESC LIMIT 500", []);
        return json({ ok: true, codes: rows.map((r) => ({ ...r, expires: cairoDay(r.expires_at), expired: !!(r.expires_at && Date.now() > Date.parse(r.expires_at)) })) });
      }
      if (b.action === "create") {
        const v = clean(b);
        try {
          await ctx.db.none("INSERT INTO promo_codes (code, type, percent, min_order, expires_at, max_uses, once_per_customer, active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [v.code, v.type, v.percent, v.min_order, v.expires_at, v.max_uses, v.once, v.active]);
        } catch (e) { if (e && e.code === "23505") return error("That code already exists.", 409); throw e; }
        return json({ ok: true });
      }
      if (b.action === "update") {
        if (!id) return error("Missing code.", 400);
        const v = clean(b);
        try {
          await ctx.db.none("UPDATE promo_codes SET code=$1, type=$2, percent=$3, min_order=$4, expires_at=$5, max_uses=$6, once_per_customer=$7, active=$8 WHERE id=$9", [v.code, v.type, v.percent, v.min_order, v.expires_at, v.max_uses, v.once, v.active, id]);
        } catch (e) { if (e && e.code === "23505") return error("That code already exists.", 409); throw e; }
        return json({ ok: true });
      }
      if (b.action === "toggle") {
        if (!id) return error("Missing code.", 400);
        await ctx.db.none("UPDATE promo_codes SET active = $1 WHERE id = $2", [!!b.active, id]);
        return json({ ok: true });
      }
      if (b.action === "delete") {
        if (!id) return error("Missing code.", 400);
        await ctx.db.none("DELETE FROM promo_redemptions WHERE code_id = $1", [id]);
        await ctx.db.none("DELETE FROM promo_codes WHERE id = $1", [id]);
        return json({ ok: true });
      }
      if (b.action === "redemptions") {
        if (!id) return error("Missing code.", 400);
        const rows = await ctx.db.query("SELECT id, phone, order_no, discount, created_at FROM promo_redemptions WHERE code_id = $1 ORDER BY created_at DESC, id DESC LIMIT 500", [id]);
        return json({ ok: true, redemptions: rows });
      }
    } catch (e) {
      if (e && /must be|Code must|Expiry/.test(String(e.message))) return error(String(e.message), 400);
      throw e;
    }
    return error("Unknown action.", 400);
  },
});
