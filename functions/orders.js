/* {
  "function-description": {
    "title": "Orders Bridge",
    "description": "Admin sign-in and the admin dashboard's backend (orders live in the database). Login checks ADMIN_PASSWORD (per-IP lockout in the database) and returns a short-lived signed session; every other action needs that session. POST only.",
    "public": true,
    "exported": false
  }
} */

import { route, readBody } from "../system/serverless";
import { safeEq, rlCount, rlHit, issueSession, requireSession, receiptToken } from "./lib-security.js";

const STATUSES = ["New", "Confirmed", "Paid", "Shipped", "Delivered", "Cancelled"];
const SITE_URL = "https://eather.online";
const fmtDate = (d) => { try { const t = new Date(d); return isNaN(t) ? "" : t.toISOString(); } catch (e) { return ""; } };

const out = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { "Content-Type": "application/json" } });

export default route({
  async POST(request, ctx) {
    let b;
    try { b = await readBody(request); } catch (e) { b = null; }
    if (!b || typeof b !== "object") return out({ error: "bad request" }, 400);

    if (b.action === "login") {
      const pw = String(ctx.env.ADMIN_PASSWORD || "").trim();
      if (!pw) return out({ error: "ADMIN_PASSWORD is not configured on the server.", config: true }, 500);
      if (!String(ctx.env.ADMIN_SESSION_SECRET || "")) return out({ error: "ADMIN_SESSION_SECRET is not configured on the server.", config: true }, 500);
      if ((await rlCount(ctx, request, "admin-login-fail", 900)) >= 8) return out({ error: "Too many failed attempts. Try again in 15 minutes.", auth: true }, 429);
      if (!safeEq(String(b.password || "").trim(), pw)) {
        await rlHit(ctx, request, "admin-login-fail");
        return out({ error: "Wrong password.", auth: true }, 401);
      }
      return out({ ok: true, session: await issueSession(ctx) });
    }

    if (!["list", "status", "delete"].includes(b.action)) return out({ error: "bad request" }, 400);
    const bad = await requireSession(ctx, request, b);
    if (bad) return bad;
    if (b.action === "list") {
      const rows = await ctx.db.many("SELECT id, order_no, name, phone, email, city, address, zone, payment, reference, lines, total, status, wa_status, created_at FROM eather_orders ORDER BY created_at DESC, id DESC LIMIT 1000");
      const orders = [];
      for (const o of rows) {
        let receipt = "";
        try { receipt = SITE_URL + "/receipt.html?" + new URLSearchParams({ id: o.order_no, t: await receiptToken(ctx, o.order_no) }).toString(); } catch (e) {}
        orders.push({ row: "db:" + o.id, date: fmtDate(o.created_at), id: o.order_no, name: o.name, phone: o.phone, email: o.email, city: o.city, address: o.address, zone: o.zone, items: o.lines, total: Number(o.total).toLocaleString("en", { maximumFractionDigits: 2 }) + " EGP", pay: o.payment, ref: o.reference || "", status: o.status || "New", wa: o.wa_status || "", receipt });
      }
      return out({ orders });
    }
    if (b.action === "status") {
      const st = String(b.status || "").trim();
      if (!STATUSES.includes(st)) return out({ error: "bad status" }, 400);
      const id = String(b.id || "").slice(0, 60);
      let hit = null;
      if (id) hit = await ctx.db.one("UPDATE eather_orders SET status = $1 WHERE order_no = $2 RETURNING id", [st, id]);
      if (!hit && /^db:\d+$/.test(String(b.row || ""))) hit = await ctx.db.one("UPDATE eather_orders SET status = $1 WHERE id = $2 RETURNING id", [st, Number(String(b.row).slice(3))]);
      if (!hit) return out({ ok: false, error: "not found" }, 404);
      return out({ ok: true });
    }
    // delete
    const did = String(b.id || "").slice(0, 60);
    let gone = null;
    if (/^db:\d+$/.test(String(b.row || ""))) gone = await ctx.db.one("DELETE FROM eather_orders WHERE id = $1 RETURNING id", [Number(String(b.row).slice(3))]);
    else if (did) gone = await ctx.db.one("DELETE FROM eather_orders WHERE order_no = $1 RETURNING id", [did]);
    if (!gone) return out({ ok: false, error: "Order not found." }, 404);
    return out({ ok: true });
  },
});
