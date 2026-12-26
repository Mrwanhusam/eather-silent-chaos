/* EATHER promo codes: client side. The server re-validates everything at order submit. */
(function () {
  if (window.__eatherPromo) return;
  window.__eatherPromo = 1;
  const $q = (s) => document.querySelector(s);
  const f = window.fetch.bind(window);
  let cur = null; // { code, type, percent, min_order }

  const ofForm = $q("#of");
  if (ofForm && !$q("#oc")) ofForm.insertAdjacentHTML("beforeend", '<input type="hidden" name="promo" id="oc"><input type="hidden" name="discount" id="od">');
  const pc = $q("#pc");
  if (pc) { pc.dir = "auto"; pc.maxLength = 40; }

  const fmt = (n) => (Math.round(n * 100) / 100).toLocaleString(undefined, { maximumFractionDigits: 2 }) + " EGP";
  const NA = "This code is not available / \u0647\u0630\u0627 \u0627\u0644\u0643\u0648\u062f \u063a\u064a\u0631 \u0645\u062a\u0627\u062d";
  const NETERR = "Couldn't check the code, try again / \u062a\u0639\u0630\u0651\u0631 \u0627\u0644\u062a\u062d\u0642\u0642 \u0645\u0646 \u0627\u0644\u0643\u0648\u062f\u060c \u062d\u0627\u0648\u0644 \u0645\u0631\u0629 \u062a\u0627\u0646\u064a\u0629";
  let bad = false;
  const say = (msg, removable, isErr) => {
    const pn = $q("#pn");
    if (!pn) return;
    bad = !!isErr;
    pn.style.color = isErr ? "#c62828" : "";
    pn.textContent = msg || "";
    if (removable) {
      const a = document.createElement("a");
      a.setAttribute("role", "button"); a.tabIndex = 0; a.id = "prm"; a.textContent = " Remove / \u0625\u0644\u063a\u0627\u0621";
      a.style.cssText = "color:inherit;text-decoration:underline;cursor:pointer;margin-inline-start:8px";
      a.onclick = (ev) => { ev.preventDefault(); cur = null; if (pc) pc.value = ""; say(""); window.upd(); };
      pn.appendChild(a);
    }
  };

  const base = window.upd;
  window.upd = function () {
    base();
    if (!cart.length) { if (cur) say(""); cur = null; if (pc) pc.value = ""; }
    const sub = total(), sh = cart.length ? zone().c : 0;
    let d = 0, s = 0;
    if (cur) {
      if (cur.min_order && sub < cur.min_order) { say("Minimum order " + cur.min_order + " EGP / \u0627\u0644\u062d\u062f \u0627\u0644\u0623\u062f\u0646\u0649 \u0644\u0644\u0637\u0644\u0628 " + cur.min_order, false, true); cur = null; }
      else if (cur.type === "percent") d = Math.round(sub * cur.percent) / 100;
      else if (cur.type === "free_shipping") s = sh;
    }
    if (cart.length) {
      const sum = $q("#sum");
      if (sum) {
        sum.innerHTML = "";
        const row = (a, b, bold) => {
          const li = document.createElement("div"); li.className = "li";
          const x = document.createElement(bold ? "b" : "span"), y = document.createElement(bold ? "b" : "span");
          x.textContent = a; y.textContent = b; li.append(x, y); sum.appendChild(li);
        };
        row("Subtotal", fmt(sub));
        row("Shipping", fmt(sh));
        if (d) row("Code " + cur.code, "-" + fmt(d));
        if (s) row("Free shipping (" + cur.code + ")", "-" + fmt(s));
        row("Total", fmt(sub + sh - d - s), true);
      }
      const ot = $q("#ot"); if (ot) ot.value = (Math.round((sub + sh - d - s) * 100) / 100) + " EGP";
      const oo = $q("#oo"); if (oo && (d + s)) oo.value += " | Code " + cur.code + " (-" + (Math.round((d + s) * 100) / 100) + " EGP)";
    }
    const oc = $q("#oc"), od = $q("#od");
    if (oc) oc.value = cur ? cur.code : "";
    if (od) od.value = d + s;
  };

  const btn = $q("#pa");
  if (btn) btn.onclick = async () => {
    const code = pc ? pc.value.trim().toUpperCase() : "";
    if (!code) return;
    if (!cart.length) return say("Add something to your cart first. / \u0636\u064a\u0641 \u062d\u0627\u062c\u0629 \u0644\u0644\u0633\u0644\u0629 \u0627\u0644\u0623\u0648\u0644.");
    btn.disabled = true; say("Checking... / \u062c\u0627\u0631\u064a \u0627\u0644\u062a\u062d\u0642\u0642");
    const ac = new AbortController(), tm = setTimeout(() => ac.abort(), 8000);
    try {
      const ph = $q("#of [name=phone]");
      const res = await f("api/promo", { method: "POST", headers: { "Content-Type": "application/json" }, signal: ac.signal, body: JSON.stringify({ action: "validate", code, subtotal: total(), shipping: zone().c, phone: ph ? ph.value : "" }) });
      const data = await res.json().catch(() => ({}));
      if (res.status >= 500 || (!res.ok && typeof data.ok === "undefined")) { cur = null; say(NETERR, false, true); }
      else if (!res.ok || !data.ok) { cur = null; say(data.message || NA, false, true); }
      else { cur = { code: data.code, type: data.type, percent: data.percent, min_order: data.min_order }; say(data.message, true); }
    } catch (e) { cur = null; say(NETERR, false, true); }
    finally { clearTimeout(tm); btn.disabled = false; }
    const keep = $q("#pn").innerHTML, was = bad; window.upd(); if (cur || was) { $q("#pn").innerHTML = keep; if (was) $q("#pn").style.color = "#c62828"; }
    if (cur) { const r = $q("#prm"); if (r) r.onclick = (ev) => { ev.preventDefault(); cur = null; if (pc) pc.value = ""; say(""); window.upd(); }; }
  };
  if (ofForm) ofForm.addEventListener("submit", (ev) => {
    const typed = pc ? pc.value.trim().toUpperCase() : "";
    if (typed && (!cur || cur.code !== typed)) {
      ev.preventDefault(); ev.stopImmediatePropagation();
      say(bad ? NA : "Press Apply to check your code, or clear it. / \u0627\u0636\u063a\u0637 \u062a\u0637\u0628\u064a\u0642 \u0644\u0644\u062a\u062d\u0642\u0642 \u0645\u0646 \u0627\u0644\u0643\u0648\u062f \u0623\u0648 \u0627\u0645\u0633\u062d\u0647.", false, true);
    }
  }, true);
  if (pc) pc.addEventListener("input", () => { if (cur && cur.code !== pc.value.trim().toUpperCase()) { cur = null; say(""); window.upd(); } else if (bad) say(""); });
  window.upd();
})();
