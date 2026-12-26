import { db, ensureSchema } from "./db.js";

export const json = (obj, init = {}) =>
  new Response(JSON.stringify(obj), { status: init.status || 200, headers: { "Content-Type": "application/json", ...(init.headers || {}) } });
export const error = (message, status = 400) => json({ error: message }, { status });
export const readBody = async (request) => { try { return await request.json(); } catch (_) { return null; } };
export const route = (handlers) => handlers;

const ctx = { db, env: process.env, log: console };

export const adapt = (h) => {
  const wrap = (fn) => async (request) => {
    try {
      try { await ensureSchema(); } catch (e) { console.error("ensureSchema failed", String((e && e.message) || e)); }
      return await fn(request, ctx);
    } catch (e) {
      console.error("handler error", String((e && e.message) || e));
      return json({ error: "Server error." }, { status: 500 });
    }
  };
  const out = {};
  for (const m of ["GET", "POST"]) if (typeof h[m] === "function") out[m] = wrap(h[m]);
  return out;
};