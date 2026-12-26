/* {
  "function-description": {
    "title": "Promo Codes",
    "description": "Validates one promo code (entered by the customer) against the promo_codes table and returns the discount. Never lists codes.",
    "public": true,
    "exported": false
  }
} */

import { route, json, readBody } from "../system/serverless";
import { rateLimited } from "./lib-security.js";

const normPhone = (p) => {
  let d = String(p || "").replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.length === 11 && d.startsWith("0")) d = "20" + d.slice(1);
  return d.length >= 8 ? "+" + d : "";
};
const bi = (en, ar) => en + " / " + ar;
const NA = bi("This code is not available", "هذا الكود غير متاح");
const r2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const isOn = (v) => v === true || v === "true" || v === "t" || v === 1 || v === "1";

async function check(ctx, codeRaw, sub, ship, phoneRaw) {
  const code = String(codeRaw || "").trim().toUpperCase().slice(0, 40);
  if (!code) return { err: bi("Please enter a promo code.", "من فضلك اكتب كود الخصم.") };
  const rows = await ctx.db.query("SELECT * FROM promo_codes WHERE upper(code) = $1 LIMIT 1", [code]);
  const c = Array.isArray(rows) ? rows[0] : rows && rows.rows ? rows.rows[0] : null;
  if (!c) return { err: NA };
  if (!isOn(c.active)) return { err: NA };
  if (c.expires_at && Date.now() > Date.parse(c.expires_at)) return { err: bi("This promo code has expired.", "كود الخصم انتهت صلاحيته.") };
  if (c.max_uses != null && Number(c.uses) >= Number(c.max_uses)) return { err: bi("This promo code has been used up.", "كود الخصم استُنفد.") };
  if (c.min_order != null && sub < Number(c.min_order)) return { err: bi(`Minimum order ${c.min_order} EGP.`, `الحد الأدنى للطلب ${c.min_order} جنيه.`) };
  const phone = normPhone(phoneRaw);
  if (c.once_per_customer && phone) {
    const r = await ctx.db.one("SELECT id FROM promo_redemptions WHERE code_id = $1 AND once_key = $2", [c.id, phone]);
    if (r) return { err: bi("This promo code was already used with this phone number.", "تم استخدام الكود ده برقم الموبايل ده قبل كده.") };
  }
  let discount = 0, shipping_discount = 0;
  if (c.type === "percent") discount = r2((sub * Number(c.percent)) / 100);
  else if (c.type === "free_shipping") shipping_discount = ship;
  return { c, code, discount, shipping_discount };
}

export default route({
  async POST(request, ctx) {
    if (await rateLimited(ctx, request, "promo", 30, 600)) return json({ ok: false, message: bi("Too many attempts. Please try again later.", "محاولات كتير. حاول تاني بعد شوية.") }, { status: 429 });
    let b;
    try { b = (await readBody(request)) || {}; } catch (e) { console.log("promo: bad body", String(e)); return json({ ok: false, message: NA, problem: NA }, { status: 400 }); }
    if (b.action && b.action !== "validate") return json({ ok: false, message: "Unknown action." }, { status: 400 });
    const sub = Math.max(0, Number(b.subtotal) || 0), ship = Math.max(0, Number(b.shipping) || 0);
    let r;
    try {
      r = await Promise.race([check(ctx, b.code, sub, ship, b.phone), new Promise((_, rej) => setTimeout(() => rej(new Error("db timeout")), 6000))]);
    } catch (e) {
      console.log("promo: check failed", String(e && e.message || e));
      return json({ ok: false, message: bi("Couldn't check the code, try again", "تعذّر التحقق من الكود، حاول مرة تانية"), error: "server" }, { status: 500 });
    }
    console.log("promo: code", String(b.code || "").slice(0, 40), r.err ? "rejected: " + r.err : "ok");
    if (r.err) return json({ ok: false, message: r.err, problem: r.err }, { status: 400 });
    const { c } = r;
    const note = c.once_per_customer && !normPhone(b.phone) ? " (one use per phone number)" : "";
    return json({
      ok: true,
      code: r.code,
      type: c.type,
      percent: c.percent == null ? null : Number(c.percent),
      min_order: c.min_order == null ? null : Number(c.min_order),
      discount: r.discount,
      shipping_discount: r.shipping_discount,
      new_total: r2(sub + ship - r.discount - r.shipping_discount),
      message: (c.type === "free_shipping" ? "Free shipping applied." : `${Number(c.percent)}% off applied.`) + note,
    });
  },
});
