import { route, json, readBody, error } from "../lib/http.js";
import { sessionOk } from "./lib-security.js";

const SITE = "https://eather.online";
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const AR_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

const buildHtml = ({ name, ticket_no, message }) => {
  const rtl = AR_RE.test(message);
  const dir = rtl ? "rtl" : "ltr", al = rtl ? "right" : "left", F = rtl ? "Tahoma,Arial,sans-serif" : "Arial,Helvetica,sans-serif";
  return `<!DOCTYPE html><html dir="${dir}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>EATHER Support</title></head><body style="margin:0;background:#f2f2f2"><table width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;margin:0 auto;background:#fff;font:15px/1.7 ${F};color:#000;text-align:${al}" dir="${dir}"><tr><td align="center" style="background:#000;color:#fff;padding:26px;font:700 26px Arial,sans-serif;letter-spacing:8px" dir="ltr">EATHER<br><span style="font:11px Arial,sans-serif;letter-spacing:4px;color:#bbb">SILENT CHAOS</span></td></tr><tr><td style="padding:28px 28px 8px;color:#555">${rtl ? "أهلاً" : "Hi"} ${esc(name)}${rtl ? "،" : ","}</td></tr><tr><td style="padding:8px 28px 18px;font-size:15px;color:#000">${esc(message).replace(/\r?\n/g, "<br>")}</td></tr><tr><td style="padding:0 28px 18px"><div style="border:2px solid #000;padding:12px;text-align:center;font-size:12px;color:#555">${rtl ? "رقم التذكرة" : "Ticket number"}<br><b dir="ltr" style="font-size:20px;letter-spacing:3px;color:#000">${esc(ticket_no)}</b></div></td></tr><tr><td style="padding:0 28px 22px">${rtl ? "مع تحياتنا،" : "Best regards,"}<br><b>EATHER Support</b></td></tr><tr><td align="center" style="padding:0 28px 26px"><a href="${SITE}/" style="display:inline-block;background:#000;color:#fff;padding:14px 34px;font-weight:700;text-decoration:none">${rtl ? "زور EATHER" : "Visit EATHER"}</a></td></tr><tr><td align="center" style="background:#f7f7f7;padding:18px 28px;font-size:13px;color:#555">${rtl ? "ممكن ترد على الإيميل ده مباشرة." : "You can reply directly to this email."}<br><a href="${SITE}" style="color:#555">eather.online</a></td></tr></table></body></html>`;
};

export default route({
  async POST(request, ctx) {
    const b = (await readBody(request)) || {};
    const tok = request.headers.get("x-admin-session") || b.session || "";
    if (!(await sessionOk(ctx, tok))) return error("Session expired. Sign in again.", 401);

    const ticket_no = String(b.ticket_no || "").trim().slice(0, 60);
    const message = String(b.message || "").trim().slice(0, 5000);
    if (!ticket_no) return error("Missing ticket.", 400);
    if (message.length < 2) return error("Write a message first.", 400);
    const subject = String(b.subject || "").replace(/[\r\n]+/g, " ").trim().slice(0, 200) || `Re: Your EATHER ticket ${ticket_no}`;

    const rows = await ctx.db.many("SELECT id, ticket_no, name, email, status, notes FROM eather_tickets WHERE ticket_no = $1 LIMIT 1", [ticket_no]);
    if (!rows.length) return error("Ticket not found.", 404);
    const t = rows[0];
    if (!t.email) return error("This ticket has no customer email.", 400);

    const key = String(ctx.env.RESEND_API_KEY || "").trim();
    if (!key) return error("Email is not configured (RESEND_API_KEY).", 500);
    const from = String(ctx.env.RESEND_FROM || "").trim() || "EATHER Support <support@eather.online>";
    const replyTo = String(ctx.env.OWNER_EMAIL || "").trim() || "support@eather.online";
    const name = t.name || "there";
    const text = `Hi ${name},\n\n${message}\n\nTicket number: ${t.ticket_no}\n\nBest regards,\nEATHER Support\n${SITE}`;

    let r, j = {};
    try {
      r = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from, to: [t.email], reply_to: replyTo, subject, html: buildHtml({ name, ticket_no: t.ticket_no, message }), text }),
      });
      j = await r.json().catch(() => ({}));
    } catch (e) { return error("Could not reach the email service.", 502); }
    if (!r.ok) return error(`Email failed: ${String(j.message || j.error || r.status).slice(0, 200)}`, 502);

    try {
      const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
      const notes = (`${t.notes || ""}\n[${stamp} UTC] Replied by email:\n${message}`).trim().slice(0, 4000);
      await ctx.db.none("UPDATE eather_tickets SET notes = $1, status = CASE WHEN status = 'Closed' THEN status ELSE 'Replied' END WHERE id = $2", [notes, t.id]);
    } catch (e) {}
    return json({ ok: true });
  },
});