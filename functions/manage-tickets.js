/* {
  "function-description": {
    "title": "Manage Tickets",
    "description": "Admin-only ticket list and update (status, internal note). Every call must carry the signed admin session (or the ADMIN_TICKETS_KEY, checked server-side with lockout).",
    "public": true,
    "exported": false
  }
} */

import { route, json, readBody, error } from "../system/serverless";
import { sessionOk, rlCount, rlHit } from "./lib-security.js";

const STATUSES = ["Open", "Replied", "Closed"];
const safeEq = (a, b) => { a = String(a); b = String(b); let d = a.length ^ b.length; for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0); return d === 0; };
const secret = (ctx) => String(ctx.env.ADMIN_TICKETS_KEY || "").trim();
const ok = (ctx, key) => typeof key === "string" && safeEq(key.trim(), secret(ctx));

export default route({
  async POST(request, ctx) {
    const b = (await readBody(request)) || {};
    const tok = request.headers.get("x-admin-session") || b.session || "";
    if (!(await sessionOk(ctx, tok))) {
      // Fallback: ADMIN_TICKETS_KEY (server-side only), with per-IP lockout.
      if (!secret(ctx)) return error("Session expired. Sign in again.", 401);
      if ((await rlCount(ctx, request, "tickets-key-fail", 900)) >= 8) return error("Too many failed attempts. Try again in 15 minutes.", 429);
      if (!ok(ctx, b.key)) { await rlHit(ctx, request, "tickets-key-fail"); return error("Wrong or missing key.", 401); }
    }
    if (b.action === "list") {
      const rows = await ctx.db.many("SELECT id, ticket_no, name, email, phone, order_no, topic, message, status, notes, created_at FROM eather_tickets ORDER BY created_at DESC, id DESC LIMIT 500", []);
      return json({ ok: true, tickets: rows });
    }
    if (b.action === "update") {
      const id = Number(b.id);
      if (!id) return error("Missing ticket.", 400);
      if (b.status !== undefined) {
        if (!STATUSES.includes(b.status)) return error("Bad status.", 400);
        await ctx.db.none("UPDATE eather_tickets SET status = $1 WHERE id = $2", [b.status, id]);
      }
      if (b.notes !== undefined) {
        await ctx.db.none("UPDATE eather_tickets SET notes = $1 WHERE id = $2", [String(b.notes).slice(0, 4000), id]);
      }
      return json({ ok: true });
    }
    if (b.action === "delete") {
      const id = Number(b.id);
      if (!id) return error("Missing ticket.", 400);
      const t = await ctx.db.many("SELECT status FROM eather_tickets WHERE id = $1", [id]);
      if (!t.length) return error("Ticket not found.", 404);
      if (t[0].status !== "Closed") return error("Only closed tickets can be deleted.", 400);
      await ctx.db.none("DELETE FROM eather_tickets WHERE id = $1 AND status = 'Closed'", [id]);
      return json({ ok: true });
    }
    if (b.action === "delete_closed") {
      await ctx.db.none("DELETE FROM eather_tickets WHERE status = 'Closed'", []);
      return json({ ok: true });
    }
    return error("Unknown action.", 400);
  },
});
