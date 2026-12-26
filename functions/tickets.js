/* {
  "function-description": {
    "title": "Submit Ticket",
    "description": "Public support intake: validates the form, saves a ticket in eather_tickets, emails the owner (if OWNER_EMAIL is set) and sends the customer a confirmation with the ticket number.",
    "public": true,
    "exported": false,
    "accepts": { "name": "required", "email": "required", "phone": "required", "order_no": "optional", "topic": "required", "message": "required" }
  }
} */

import { route, json, readBody, error } from "../system/serverless";
import { rateLimited } from "./lib-security.js";

const TOPICS = ["Order", "Sizing", "Shipping", "Exchange/Return", "Other"];
const SUPPORT = "support@eather.online";
// Sends through Resend directly (RESEND_API_KEY; optional RESEND_FROM once a domain is verified in Resend).
// Returns { ok, error } — Resend's own refusal message is kept in `error`.
const mailer = (ctx) => async ({ to, subject, html, text, reply_to, headers }) => {
  const key = (ctx.env.RESEND_API_KEY || "").trim();
  if (!key) return { ok: false, error: "RESEND_API_KEY is not set" };
  const from = (ctx.env.RESEND_FROM || "").trim() || "EATHER <support@eather.online>";
  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: [to], subject, html, text, ...(reply_to ? { reply_to } : {}), ...(headers ? { headers } : {}) }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return { ok: false, error: `Resend ${r.status}: ${j.message || j.error || JSON.stringify(j)}`.slice(0, 300) };
    return { ok: true };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
};
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const AR_RE = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const SITE_URL = "https://eather.online";
const SITE = SITE_URL;
const CONF = {
  en: { dir: "ltr", al: "left", F: "Arial,Helvetica,sans-serif", title: "We received your message", hi: (n) => `Hi ${n},`, h: "We received your message.", intro: "Thank you for contacting EATHER. Please keep your ticket number handy if you write to us again.", tk: "Ticket number", yours: "Your message", topic: "Topic", order: "Order", msg: "Message", fu: "Your answers", next: "What happens next", nextT: "Our team will read your message and reply to you by email as soon as possible. You can reply to this email to add any details, such as your order number or size.", btn: "Visit EATHER", q: "Questions? Write to", pages: "The Shipping and FAQ pages on our website may also help.", add: "To make sure our replies reach your inbox, add support@eather.online to your contacts.", addr: false },
  ar: { dir: "rtl", al: "right", F: "Tahoma,Arial,sans-serif", title: "استلمنا رسالتك", hi: (n) => `أهلاً ${n}،`, h: "استلمنا رسالتك.", intro: "شكرًا لتواصلك مع EATHER. احتفظ برقم التذكرة لو كلمتنا تاني.", tk: "رقم التذكرة", yours: "رسالتك", topic: "الموضوع", order: "رقم الطلب", msg: "الرسالة", fu: "ردودك", next: "الخطوة الجاية", nextT: "فريقنا هيقرأ رسالتك ويرد عليك على الإيميل في أسرع وقت. تقدر ترد على الإيميل ده عشان تضيف أي تفاصيل، زي رقم الطلب أو المقاس.", btn: "زور EATHER", q: "عندك سؤال؟ اكتب لنا على", pages: "وممكن تلاقي إجابات كمان في صفحتي الشحن والأسئلة الشائعة على موقعنا.", add: "عشان ردودنا توصلك في الإنبوكس، ضيف إيميلنا لجهات الاتصال:", addr: true },
};
const fuLines = (followups) => followups.map((f) => `${f.question}\n${f.answer}`).join("\n\n");
const buildConfHtml = (k, { name, ticket_no, topic, order_no, message, followups = [] }) => {
  const L = CONF[k], p = "padding:0 28px 14px;";
  const det = [[L.topic, esc(topic)], ...(order_no ? [[L.order, esc(order_no)]] : []), [L.msg, esc(message).replace(/\n/g, "<br>")], ...(followups.length ? [[L.fu, followups.map((f) => `<b>${esc(f.question)}</b><br>${esc(f.answer)}`).join("<br><br>")]] : [])].map(([a, v]) => `<b>${a}:</b> ${v}`).join("<br>");
  return `<!DOCTYPE html><html lang="${k}" dir="${L.dir}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${L.title}</title></head><body style="margin:0;background:#f2f2f2"><table width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;margin:0 auto;background:#fff;font:15px/1.7 ${L.F};color:#000;text-align:${L.al}" dir="${L.dir}"><tr><td align="center" style="background:#000;color:#fff;padding:26px;font:700 26px Arial,sans-serif;letter-spacing:8px" dir="ltr">EATHER<br><span style="font:11px Arial,sans-serif;letter-spacing:4px;color:#bbb">SILENT CHAOS</span></td></tr><tr><td style="padding:28px 28px 8px;color:#555">${L.hi(esc(name))}<h1 style="margin:6px 0 10px;font-size:24px;color:#000">${L.h}</h1><span style="color:#000">${L.intro}</span></td></tr><tr><td style="${p}padding-top:12px"><div style="border:2px solid #000;padding:14px;text-align:center;font-size:12px;color:#555">${L.tk}<br><b dir="ltr" style="font-size:26px;letter-spacing:3px;color:#000">${esc(ticket_no)}</b></div></td></tr><tr><td style="${p}font-size:14px"><b style="font-size:16px">${L.yours}</b><br>${det}</td></tr><tr><td style="${p}"><b style="font-size:16px">${L.next}</b><br>${L.nextT}</td></tr><tr><td align="center" style="padding:6px 28px 26px"><a href="${SITE}/" style="display:inline-block;background:#000;color:#fff;padding:14px 34px;font-weight:700;text-decoration:none">${L.btn}</a></td></tr><tr><td align="center" style="background:#f7f7f7;padding:20px 28px;font-size:13px;color:#555">${L.q} ${SUPPORT}<br>${L.pages}<br><br>${L.add}${L.addr ? `<br><span dir="ltr">support@eather.online</span>` : ""}</td></tr></table></body></html>`;
};
const buildConfText = (k, { name, ticket_no, topic, order_no, message, followups = [] }) => {
  const L = CONF[k];
  return `${L.hi(name)}\n\n${L.h}\n${L.intro}\n\n${L.tk}: ${ticket_no}\n\n${L.yours}\n${L.topic}: ${topic}\n${order_no ? `${L.order}: ${order_no}\n` : ""}${L.msg}: ${message}\n${followups.length ? `\n${L.fu}:\n${fuLines(followups)}\n` : ""}\n${L.next}: ${L.nextT}\n\n${L.btn}: ${SITE}/\n\n${L.q} ${SUPPORT}\n${L.pages}\n\n${L.add}${L.addr ? "\nsupport@eather.online" : ""}\n\nEATHER — Silent Chaos`;
};
const confirmationHtmlAr = (d) => buildConfHtml("ar", d);
const confirmationTextAr = (d) => buildConfText("ar", d);
const confirmationHtml = (d) => buildConfHtml("en", d);
const confirmationText = (d) => buildConfText("en", d);

// ---- Owner notification (support-facing) ----
const waDigits = (p) => {
  let d = String(p || "").replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  else if (d.startsWith("0") && d.length === 11) d = "20" + d.slice(1);
  return d;
};
const cairoStamp = () => {
  try { return new Date().toLocaleString("en-GB", { timeZone: "Africa/Cairo", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }) + " (Cairo)"; }
  catch (e) { return new Date().toISOString(); }
};
const buildChecklist = ({ topic, order_no, message, followups }) => {
  const all = [message, ...followups.map((f) => f.question + " " + f.answer)].join(" ");
  const has = (re) => re.test(all);
  const hasOrder = !!order_no || /EA-?\s?\d{3,}/i.test(all) || /(?:رقم\s*)?(?:الطلب|اوردر|أوردر|order)\s*#?\s*\d{3,}/i.test(all);
  const size = /\b(size|xs|s|m|l|xl|xxl|xxxl)\b|مقاس|سايز|مقاسي/i;
  const items = [];
  const add = (ok, okLabel, askLabel) => items.push({ ok, label: ok ? okLabel : askLabel });
  if (topic === "Exchange/Return") {
    add(hasOrder, "Order number given", "Order number");
    add(has(size), "Size mentioned", "Size wanted");
    add(has(/unworn|tags?\b|not worn|never worn|لم يلبس|متلبس|مالبس|ما اتلبس|اتلبس|تاج|مستعمل|جديد|\bnew\b/i), "Condition mentioned (unworn / tags)", "Is the item unworn with tags?");
  } else if (topic === "Sizing") {
    add(has(/height|tall|\bcm\b|\d\.\d{2}\s?m\b|طول|طولي/i) || has(/\b1[4-9]\d\b|\b2[0-1]\d\b/), "Height given", "Height");
    add(has(/weight|\bkg\b|kilo|وزن|وزني|كيلو/i), "Weight given", "Weight");
    add(has(/usual|normally|always wear|i wear|my size|مقاسي|بلبس|عادة|مقاس/i), "Usual size given", "Usual size / fit preference");
  } else if (topic === "Shipping") {
    add(hasOrder, "Order number given", "Order number");
    add(has(/cairo|giza|alex|mansoura|tanta|city|address|governorate|القاهرة|الجيزة|اسكندرية|الإسكندرية|المنصورة|طنطا|مدينة|محافظة|عنوان|مدينتي/i), "City / address mentioned", "City / delivery address");
  } else if (topic === "Order") {
    add(hasOrder, "Order number given", "Order number");
    add(message.length >= 20, "Request is described", "Details of what they need");
  } else {
    add(message.length >= 20, "Request is described", "Details of what they need");
    add(hasOrder, "Order number given", "Order number (if about an order)");
  }
  return items;
};
const ownerHtml = ({ name, email, phone, order_no, topic, message, followups, ticket_no, isAr, received, checklist }) => {
  const F = "Tahoma,Arial,sans-serif";
  const H = "Helvetica Neue,Helvetica,Arial,sans-serif";
  const lab = (s) => `<div style="font:700 11px/1 ${H};letter-spacing:3px;text-transform:uppercase;color:#000000;padding-bottom:8px;border-bottom:1px solid #e5e5e5">${s}</div>`;
  const row = (l, v) => `<tr><td style="padding:6px 0;font:11px/1.4 ${H};letter-spacing:2px;text-transform:uppercase;color:#666666;width:80px;vertical-align:top">${l}</td><td style="padding:6px 0;font:14px/1.5 ${F};color:#000000;vertical-align:top;word-break:break-word">${v}</td></tr>`;
  const btn = (href, label, solid) => `<td style="padding:0 8px 8px 0"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" bgcolor="${solid ? "#000000" : "#ffffff"}" style="background:${solid ? "#000000" : "#ffffff"};border:2px solid #000000"><a href="${href}" style="display:inline-block;padding:12px 18px;font:700 12px/1 ${H};letter-spacing:2px;text-transform:uppercase;color:${solid ? "#ffffff" : "#000000"};text-decoration:none">${label}</a></td></tr></table></td>`;
  const wa = waDigits(phone);
  const sub = encodeURIComponent(`Re: ${ticket_no} — EATHER Support`);
  const btns = btn(`mailto:${esc(email)}?subject=${sub}`, "Reply to customer", true) + btn(`tel:${esc(phone)}`, "Call") + (wa ? btn(`https://wa.me/${wa}`, "WhatsApp customer") : "") + btn(`${SITE_URL}/admin.html`, "Open in admin");
  const fu = followups.length ? `<div style="padding-top:14px">${lab("Follow-up answers")}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${followups.map((f) => `<tr><td dir="auto" style="padding:10px 0 0;font:12px/1.5 ${F};color:#666666;unicode-bidi:plaintext">Q → ${esc(f.question)}</td></tr><tr><td dir="auto" style="padding:2px 0 0;font:14px/1.6 ${F};color:#000000;unicode-bidi:plaintext">A → ${esc(f.answer)}</td></tr>`).join("")}</table></div>` : "";
  const cl = checklist.map((c) => `<tr><td style="padding:4px 0;font:14px/1.5 ${F};color:#000000">${c.ok ? `<b>✓</b> ${esc(c.label)}` : `<b>•</b> Ask for: <b>${esc(c.label)}</b>`}</td></tr>`).join("");
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(ticket_no)}</title></head>
<body style="margin:0;padding:0;background:#f2f2f2">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(topic)} — ${esc(name)}: ${esc(message.slice(0, 90))}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f2f2f2"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background:#ffffff">
<tr><td align="center" style="background:#000000;padding:24px"><div style="font:700 24px/1 ${H};letter-spacing:10px;color:#ffffff;padding-left:10px">EATHER</div><div style="font:11px/1 ${H};letter-spacing:4px;text-transform:uppercase;color:#bdbdbd;padding-top:10px">New support ticket</div></td></tr>
<tr><td style="padding:24px 28px 8px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:2px solid #000000"><tr><td style="padding:16px 18px"><div style="font:700 30px/1.2 ${H};letter-spacing:3px;color:#000000">${esc(ticket_no)}</div><div style="padding-top:10px"><span style="display:inline-block;background:#000000;color:#ffffff;font:700 11px/1 ${H};letter-spacing:2px;text-transform:uppercase;padding:6px 10px">${esc(topic)}</span></div><div style="font:13px/1.7 ${F};color:#666666;padding-top:10px">Received: ${esc(received)}<br>Language: ${isAr ? "Arabic" : "English"}</div></td></tr></table></td></tr>
<tr><td style="padding:16px 28px 4px">${lab("Customer")}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="padding-top:6px">${row("Name", `<span dir="auto">${esc(name)}</span>`) + row("Email", `<a href="mailto:${esc(email)}" style="color:#000000">${esc(email)}</a>`) + row("Phone", `<a href="tel:${esc(phone)}" style="color:#000000">${esc(phone)}</a>`) + row("Order", order_no ? `<span dir="auto">${esc(order_no)}</span>` : "<span style=\"color:#666666\">Not given</span>")}</table></td></tr>
<tr><td style="padding:12px 28px 0"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>${btns}</tr></table></td></tr>
<tr><td style="padding:12px 28px 4px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid #000000"><tr><td style="padding:16px 18px">${lab("Message")}<div dir="auto" style="unicode-bidi:plaintext;font:15px/1.7 ${F};color:#000000;padding-top:10px;white-space:pre-wrap;word-break:break-word">${esc(message).replace(/\n/g, "<br>")}</div>${fu}</td></tr></table></td></tr>
<tr><td style="padding:12px 28px 4px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid #e5e5e5;background:#f7f7f7"><tr><td style="padding:16px 18px">${lab("Before you reply")}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="padding-top:6px">${cl}</table></td></tr></table></td></tr>
<tr><td align="center" style="background:#f7f7f7;border-top:1px solid #e5e5e5;padding:20px 28px;margin-top:16px"><div style="font:13px/1.7 ${F};color:#666666">Reply directly to this email to answer the customer.</div><div style="font:700 11px/1 ${H};letter-spacing:3px;color:#000000;padding-top:12px">EATHER — SILENT CHAOS</div></td></tr>
</table></td></tr></table></body></html>`;
};
const ownerText = ({ name, email, phone, order_no, topic, message, followups, ticket_no, isAr, received, checklist }) => {
  const wa = waDigits(phone);
  return `${ticket_no} [${topic}]\nReceived: ${received}\nLanguage: ${isAr ? "Arabic" : "English"}\n\nCUSTOMER\nName: ${name}\nEmail: ${email}\nPhone: ${phone}\nOrder: ${order_no || "Not given"}\n\nQUICK ACTIONS\nReply: mailto:${email}?subject=${encodeURIComponent(`Re: ${ticket_no} — EATHER Support`)}\nCall: tel:${phone}\n${wa ? `WhatsApp: https://wa.me/${wa}\n` : ""}Admin: ${SITE_URL}/admin.html\n\nMESSAGE\n${message}${followups.length ? "\n\nFOLLOW-UP ANSWERS\n" + followups.map((f) => `Q → ${f.question}\nA → ${f.answer}`).join("\n\n") : ""}\n\nBEFORE YOU REPLY\n${checklist.map((c) => (c.ok ? `✓ ${c.label}` : `• Ask for: ${c.label}`)).join("\n")}\n\nReply directly to this email to answer the customer.`;
};

export default route({
  async POST(request, ctx) {
    const b = (await readBody(request)) || {};
    if (b.bot) return json({ ok: true });
    if (await rateLimited(ctx, request, "tickets", 6, 600)) return error("Too many requests. Please try again later.", 429);
    const t = (k, n) => String(b[k] ?? "").trim().slice(0, n);
    const name = t("name", 120), email = t("email", 200), phone = t("phone", 40);
    const order_no = t("order_no", 60), topic = t("topic", 40), message = t("message", 4000);
    if (!name) return error("Please enter your name.", 400);
    if (!phone) return error("Please enter your phone number.", 400);
    if (!/^\+?[0-9 ()\-]{8,40}$/.test(phone) || phone.replace(/\D/g, "").length < 8) return error("Please enter a valid phone number (at least 8 digits).", 400);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return error("Please enter a valid email address.", 400);
    if (!TOPICS.includes(topic)) return error("Please pick a topic.", 400);
    if (message.length < 3) return error("Please write a message.", 400);
    const followups = (Array.isArray(b.followups) ? b.followups : []).slice(0, 2)
      .map((f) => ({ question: String((f && f.question) ?? "").trim().slice(0, 200), answer: String((f && f.answer) ?? "").trim().slice(0, 500) }))
      .filter((f) => f.question && f.answer);
    const stored = followups.length ? message + "\n\n--- Follow-up answers ---\n" + followups.map((f) => `Q: ${f.question}\nA: ${f.answer}`).join("\n") : message;

    const isAr = AR_RE.test(message + " " + name);
    const tmp = "tmp-" + Math.random().toString(36).slice(2, 10);
    const row = await ctx.db.one(
      "INSERT INTO eather_tickets (ticket_no, name, email, phone, order_no, topic, message, status) VALUES ($1,$2,$3,$4,$5,$6,$7,'Open') RETURNING id",
      [tmp, name, email, phone || null, order_no || null, topic, stored]
    );
    const ticket_no = "EA-T-" + (1000 + Number(row.id));
    await ctx.db.none("UPDATE eather_tickets SET ticket_no = $1 WHERE id = $2", [ticket_no, row.id]);

    const owner = (ctx.env.OWNER_EMAIL || "").trim() || SUPPORT;
    const sendEmail = mailer(ctx);
    let owner_sent = false, confirmation_sent = false;
    {
      let od = null;
      try {
        od = { name, email, phone, order_no, topic, message, followups, ticket_no, isAr, received: cairoStamp(), checklist: buildChecklist({ topic, order_no, message, followups }) };
        const r1 = await sendEmail({
          to: owner,
          reply_to: email,
          subject: `[${topic}] ${ticket_no} — ${name}${order_no ? ` · ${order_no}` : ""}`.replace(/[\r\n]+/g, " "),
          html: ownerHtml(od),
          text: ownerText(od),
        });
        owner_sent = r1.ok;
        if (!owner_sent) ctx.log.warn("owner email not sent", { err: r1.error });
      } catch (e) { ctx.log.warn("owner email failed", { err: String(e && e.message || e) }); }
    }
    try {
      const r2 = await sendEmail({
        to: email,
        reply_to: SUPPORT,
        headers: { "Auto-Submitted": "auto-replied" },
        subject: isAr ? `استلمنا رسالتك — تذكرة ${ticket_no} | EATHER` : `We received your message — ticket ${ticket_no} | EATHER`,
        html: (isAr ? confirmationHtmlAr : confirmationHtml)({ name, ticket_no, topic, order_no, message, followups }),
        text: (isAr ? confirmationTextAr : confirmationText)({ name, ticket_no, topic, order_no, message, followups }),
      });
      confirmation_sent = r2.ok;
      if (!confirmation_sent) ctx.log.warn("customer email not sent", { err: r2.error });
    } catch (e) { ctx.log.warn("customer email failed", { err: String(e && e.message || e) }); }

    return json({ ok: true, ticket_no, owner_sent, confirmation_sent }, { status: 201 });
  },
});
