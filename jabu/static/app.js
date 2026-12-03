/* Jabu front end: one file, no build step. State lives in memory + localStorage; writes go
   through a queue so logging works offline and syncs when the server is reachable again.
   Layout follows the "Jabu" design (Today · Trends · + · Sites); charts are hand-drawn SVG. */
"use strict";

// ---------- constants ----------
const DOSES = [2.5, 5, 7.5, 10, 12.5, 15];
const COMPOUNDS = ["Tirzepatide", "Semaglutide", "Retatrutide"];
// Front view: "your right" is drawn on the left, like a mirror held by someone facing you.
const SITES = ["Right arm", "Left arm", "Right abdomen", "Left abdomen", "Right thigh", "Left thigh"];
const OLD_SITES = { "Abdomen L": "Left abdomen", "Abdomen R": "Right abdomen", "Thigh L": "Left thigh",
  "Thigh R": "Right thigh", "Arm L": "Left arm", "Arm R": "Right arm" };
const EFFECTS = ["Nausea", "Low appetite", "Fatigue", "Reflux", "Constipation", "Diarrhea", "Burps", "Headache",
                 "Food noise", "Site reaction", "Vomiting"];
const SEV = ["", "mild", "moderate", "strong"];
const FEEL = ["Rough", "Meh", "Okay", "Good", "Great"];
const ENERGY = ["Drained", "Low", "Normal", "Good", "High"];
const APPETITE = ["None", "Low", "Some", "Normal", "Hungry"];
// Tirzepatide label PK: half-life ~5 days, peak ~24 h (8-72 h), ~80% bioavailable (subcutaneous).
const PK = { half: 120, tmax: 24, F: 0.8 };
const DAY = 864e5;
const LS = { cache: "jabu.cache.v1", queue: "jabu.queue.v1" };
const C = { card: "#1C1320", line: "#2F2434", text: "#F2ECF3", dim: "#A896AD", pri: "#E3C6E8", acc: "#B88CC0",
  green: "#8FD3AC", orange: "#F2A766", blue: "#7CC4E8", heat: ["#2A1E2E", "#4A3550", "#6E5175", "#E3C6E8"] };

const I = {
  today: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2.5"/>',
  trends: '<path d="M3 17l5-5 4 3 8-8"/><path d="M15 7h5v5"/>',
  sites: '<path d="M12 3v3M12 18v3M3 12h3M18 12h3"/><circle cx="12" cy="12" r="6"/>',
  more: '<circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  shot: '<path d="m18 2 4 4M17 7l3-3M19 9 8.7 19.3a2.4 2.4 0 0 1-3.4 0l-.6-.6a2.4 2.4 0 0 1 0-3.4L15 5"/><path d="m9 11 4 4M5 19l-3 3M14 4l6 6"/>',
  weight: '<rect x="3" y="3" width="18" height="18" rx="5"/><path d="M8 9.5a5 5 0 0 1 8 0"/><path d="m12 11 1.5-2.5"/>',
  checkin: '<circle cx="12" cy="12" r="9"/><path d="M8.5 14.5s1.3 1.8 3.5 1.8 3.5-1.8 3.5-1.8"/><path d="M9 9.5h.01M15 9.5h.01"/>',
  history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/>',
  settings: '<path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="18" r="2"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
};
const icon = (k) => `<svg class="ni" viewBox="0 0 24 24" aria-hidden="true">${I[k]}</svg>`;
const LOGO = `<svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true"><circle cx="14" cy="15" r="11" fill="#8A4592"/><ellipse cx="10" cy="11" rx="3" ry="2" fill="#fff" opacity=".35"/><path d="M11 4.5l3 2 3-2" fill="none" stroke="#8FD3AC" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

// ---------- state ----------
let S = { user: "", settings: {}, entries: [] };
let queue = [];
let signedOut = false;
let route = "today";
let range = "all";
let histKind = "all";

function loadLocal() {
  try { S = JSON.parse(localStorage.getItem(LS.cache)) || S; } catch {}
  try { queue = JSON.parse(localStorage.getItem(LS.queue)) || []; } catch {}
}
function saveLocal() {
  localStorage.setItem(LS.cache, JSON.stringify(S));
  localStorage.setItem(LS.queue, JSON.stringify(queue));
}
const settings = () => ({ unit: "lb", interval: 7, med: "Tirzepatide", ...S.settings });

// ---------- helpers ----------
const $ = (sel, el = document) => el.querySelector(sel);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2)).replace(/[^A-Za-z0-9-]/g, "");
const nowISO = () => new Date().toISOString();
const pad = (n) => String(n).padStart(2, "0");
function localISO(d) { // 2026-12-02T08:30:00-05:00
  const o = -d.getTimezoneOffset(), s = o >= 0 ? "+" : "-";
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:00${s}${pad(Math.floor(Math.abs(o) / 60))}:${pad(Math.abs(o) % 60)}`;
}
const inputDT = (d) => localISO(d).slice(0, 16);
const t = (e) => new Date(e.at).getTime();
const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dayStart = (ms) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
const addDays = (ms, n) => { const d = new Date(ms); d.setDate(d.getDate() + n); return d.getTime(); };
const wd = (ms) => new Date(ms).toLocaleDateString(undefined, { weekday: "short" });
const fmtDay = (d) => new Date(d).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
const fmtShort = (d) => new Date(d).toLocaleDateString(undefined, { month: "short", day: "numeric" });
const fmtTime = (d) => new Date(d).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
const kg = () => settings().unit === "kg";
const toUnit = (lb) => (kg() ? lb / 2.20462 : lb);
const fromUnit = (v) => (kg() ? v * 2.20462 : v);
const w1 = (lb) => (lb == null ? "–" : toUnit(lb).toFixed(1));
const unit = () => (kg() ? "kg" : "lb");
const mg = (d) => `${+d} mg`;
const sign = (v, digits = 1) => (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toFixed(digits);
const relDays = (ms) => Math.round((dayStart(ms) - dayStart(Date.now())) / DAY);
const daysAgo = (ms) => Math.round((dayStart(Date.now()) - dayStart(ms)) / DAY);
function toast(msg) {
  const el = document.createElement("div");
  el.className = "toast"; el.textContent = msg;
  document.body.append(el); setTimeout(() => el.remove(), 2200);
}

const byKind = (k) => S.entries.filter((e) => e.kind === k).sort((a, b) => t(a) - t(b));
const shots = () => byKind("shot");
const weights = () => byKind("weight");
const checkins = () => byKind("checkin");
const siteOf = (s) => OLD_SITES[s?.data?.site] || s?.data?.site || null;
const sevOf = (c, fx) => (c.data.severity && c.data.severity[fx]) || 1; // older check-ins: presence = mild
function daySeverity(list) { // strongest side effect on a set of check-ins: 0..3
  let m = 0;
  for (const c of list) for (const fx of c.data.side_effects || []) m = Math.max(m, sevOf(c, fx));
  return m;
}

// ---------- pharmacokinetics (estimate) ----------
const ke = Math.LN2 / PK.half;
const ka = (() => { // solve tmax = ln(ka/ke)/(ka-ke) for ka by bisection
  let lo = ke * 1.0001, hi = 5;
  for (let i = 0; i < 100; i++) {
    const m = (lo + hi) / 2, tm = Math.log(m / ke) / (m - ke);
    if (tm > PK.tmax) lo = m; else hi = m;
  }
  return (lo + hi) / 2;
})();
function level(ms, list = shots()) {
  let sum = 0;
  for (const s of list) {
    const h = (ms - t(s)) / 36e5;
    if (h <= 0) continue;
    sum += (+s.data.dose_mg || 0) * PK.F * ka / (ka - ke) * (Math.exp(-ke * h) - Math.exp(-ka * h));
  }
  return sum;
}

// ---------- derived numbers ----------
function shotStatus() {
  const sh = shots(), last = sh[sh.length - 1];
  if (!last) return null;
  const due = t(last) + settings().interval * DAY;
  return { last, due, days: relDays(due) };
}
// Dose for a shot at `ms`: the planned step once its date arrives, else the current dose.
function doseAt(ms) {
  const st = settings(), last = shots().pop();
  if (st.plan_dose && st.plan_date && ms >= new Date(st.plan_date + "T00:00").getTime()) return +st.plan_dose;
  return last ? +last.data.dose_mg : 2.5;
}
// Future shots on schedule from the last one, up to `until`.
function plannedShots(until) {
  const ss = shotStatus(), out = [];
  if (!ss) return out;
  for (let at = Math.max(ss.due, Date.now()); at <= until; at += settings().interval * DAY)
    out.push({ at: new Date(at).toISOString(), data: { dose_mg: doseAt(at) }, planned: true });
  return out;
}
const rotation = () => {
  const on = (settings().sites || []).map((s) => OLD_SITES[s] || s);
  return on.length ? SITES.filter((s) => on.includes(s)) : SITES;
};
function siteDays() { // site -> ms of last use (or null)
  const m = Object.fromEntries(SITES.map((s) => [s, null]));
  for (const s of shots()) { const k = siteOf(s); if (k in m) m[k] = t(s); }
  return m;
}
function nextSite() {
  const sh = shots(), sites = rotation(), used = siteDays();
  const lastSite = sh.length ? siteOf(sh[sh.length - 1]) : null;
  // the site used longest ago (never-used first, in body order), never the one used last time
  const pool = sites.length > 1 ? sites.filter((s) => s !== lastSite) : sites;
  return [...pool].sort((a, b) => (used[a] ?? -Infinity) - (used[b] ?? -Infinity))[0];
}
function siteState(ms) {
  if (ms == null) return { k: "ready", label: "Ready", color: C.green };
  const d = daysAgo(ms);
  if (d <= 7) return { k: "soon", label: "Too soon", color: C.orange };
  if (d <= 21) return { k: "rest", label: "Resting", color: C.acc };
  return { k: "ready", label: "Ready", color: C.green };
}
function treatmentWeek() {
  const st = settings(), first = shots()[0];
  const start = st.start_date ? new Date(st.start_date + "T00:00").getTime() : first ? t(first) : null;
  if (start == null) return null;
  return Math.max(1, Math.floor((Date.now() - dayStart(start)) / (7 * DAY)) + 1);
}
function weightStats() {
  const ws = weights(), st = settings();
  if (!ws.length) return null;
  const first = ws[0], last = ws[ws.length - 1];
  const start = +st.start_weight || +first.data.weight;
  const startAt = st.start_date ? new Date(st.start_date + "T00:00").getTime() : t(first);
  const cur = +last.data.weight;
  return { start, startAt, cur, lost: start - cur, pct: ((start - cur) / start) * 100, last, goal: +st.goal || null };
}
// periods of constant dose: [{dose, from, to, n}]
function dosePeriods(endMs = Date.now(), list = shots()) {
  const out = [];
  for (const s of list) {
    const d = +s.data.dose_mg;
    if (!out.length || out[out.length - 1].dose !== d) {
      if (out.length) out[out.length - 1].to = t(s);
      out.push({ dose: d, from: t(s), to: endMs, n: 0, planned: !!s.planned });
    }
    out[out.length - 1].n++;
  }
  return out;
}
const doseRank = (d) => { const i = DOSES.indexOf(+d); return i < 0 ? Math.min(5, Math.max(0, Math.floor(+d / 2.5) - 1)) : i; };
const doseOpacity = (d) => [0.04, 0.08, 0.12, 0.17, 0.21, 0.25][doseRank(d)];
function onSchedule() {
  const sh = shots(), iv = settings().interval * DAY;
  return sh.map((s, i) => i === 0 || t(s) - t(sh[i - 1]) <= iv + 36 * 36e5);
}

// ---------- sync ----------
async function api(method, path, body) {
  const r = await fetch(path, {
    method, redirect: "manual", credentials: "same-origin",
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.type === "opaqueredirect" || r.status === 401) { signedOut = true; throw new Error("signed out"); }
  if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { status: r.status });
  signedOut = false;
  return r.json();
}
let flushing = false;
async function flush() {
  if (flushing) return;
  flushing = true;
  try {
    while (queue.length) {
      const op = queue[0];
      try {
        if (op.op === "put") await api("PUT", `/api/entries/${op.entry.id}`, op.entry);
        else if (op.op === "del") await api("DELETE", `/api/entries/${op.id}?updated=${encodeURIComponent(op.updated)}`);
        else if (op.op === "settings") await api("PUT", "/api/settings", op.settings);
      } catch (e) {
        if (e.status >= 400 && e.status < 500) { console.warn("dropped op", op, e); } // invalid: don't retry forever
        else break;
      }
      queue.shift(); saveLocal();
    }
  } finally { flushing = false; syncBadge(); }
}
async function pull() {
  await flush();
  try {
    const st = await api("GET", "/api/state");
    // re-apply anything still queued on top of the server copy
    const map = new Map(st.entries.map((e) => [e.id, e]));
    for (const op of queue) {
      if (op.op === "put") map.set(op.entry.id, op.entry);
      if (op.op === "del") map.delete(op.id);
      if (op.op === "settings") st.settings = op.settings;
    }
    S = { user: st.user, settings: st.settings, entries: [...map.values()] };
    saveLocal();
  } catch (e) { console.info("offline:", e.message); }
  syncBadge(); render();
}
function syncBadge() {
  const el = $("#sync");
  el.className = "sync" + (signedOut ? " out" : queue.length ? " pending" : "");
  el.textContent = signedOut ? "Signed out" : queue.length ? `${queue.length} to sync` : "";
  el.title = signedOut ? "Your login expired. Reload to sign in; nothing is lost." : queue.length ? "Saved on this device; syncs when the server is reachable" : "Synced";
  $("#signedout").hidden = !signedOut;
}
function saveEntry(entry) {
  entry.updated = nowISO();
  const i = S.entries.findIndex((e) => e.id === entry.id);
  if (i >= 0) S.entries[i] = entry; else S.entries.push(entry);
  queue.push({ op: "put", entry }); saveLocal(); render(); flush();
}
function deleteEntry(id) {
  S.entries = S.entries.filter((e) => e.id !== id);
  queue.push({ op: "del", id, updated: nowISO() }); saveLocal(); render(); flush();
}
function saveSettings(patch) {
  S.settings = { ...S.settings, ...patch };
  queue = queue.filter((o) => o.op !== "settings");
  queue.push({ op: "settings", settings: S.settings }); saveLocal(); render(); flush();
}

// ---------- rendering ----------
function render() {
  document.querySelectorAll("#nav a[data-r]").forEach((a) => a.classList.toggle("on", a.dataset.r === route));
  const v = $("#view");
  v.innerHTML = { today: viewToday, trends: viewTrends, sites: viewSites, history: viewHistory, settings: viewSettings }[route]();
  // charts are drawn to the width they actually get
  hideTip();
  v.querySelectorAll("[data-chart]").forEach((el) => {
    const k = el.dataset.chart; delete HV[k];
    el.innerHTML = CHARTS[k](el.clientWidth);
    attachHover(el, HV[k]);
  });
}
const card = (body, cls = "") => `<section class="card ${cls}">${body}</section>`;
const legend = (items) => `<div class="legend">${items.join("")}</div>`;
const lgLine = (color, text, dashed) => `<span><i class="ln${dashed ? " dash" : ""}" style="border-color:${color}"></i>${text}</span>`;
const lgBox = (color, text, round) => `<span><i class="bx" style="background:${color};${round ? "border-radius:6px" : ""}"></i>${text}</span>`;
const lgHeat = (text) => `<span><i class="heat4">${C.heat.map((c) => `<b style="background:${c}"></b>`).join("")}</i>${text}</span>`;
const big = (v, u) => `${v}<small> ${u}</small>`;

// ----- Today -----
function viewToday() {
  const ss = shotStatus(), st = settings(), wk = treatmentWeek();
  const head = `<header class="top"><div class="brand">${LOGO}<span>jabu</span></div>
    <span class="dim">${new Date().toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}</span></header>`;
  let hero;
  if (!ss) {
    hero = `<section class="hero"><p class="eyebrow">Get started</p><p class="huge" style="font-size:34px">Log your first shot</p>
      <p class="sub">Jabu tracks your schedule, sites, level and weight from there.</p>
      <div class="hero-foot"><span></span><button class="pill-btn" data-log="shot">Log shot</button></div></section>`;
  } else {
    const d = ss.days, nextDose = doseAt(ss.due);
    const when = d === 0 ? "Today" : d === 1 ? "Tomorrow" : d > 1 ? `${d} days` : `${-d} day${d < -1 ? "s" : ""} late`;
    const since = Math.round((dayStart(Date.now()) - dayStart(t(ss.last))) / DAY), iv = st.interval;
    const segs = [...Array(iv)].map((_, i) => `<span class="${i < Math.min(since, iv) ? "on" : ""}"></span>`).join("");
    hero = `<section class="hero">
      <div class="hero-top"><div><p class="eyebrow">Next shot</p><p class="huge ${d < 0 ? "late" : ""}">${when}</p>
        <p class="sub">${fmtDay(ss.due)} · ${mg(nextDose)} ${esc(st.med.toLowerCase())}</p></div>
        ${wk ? `<span class="wkpill">Week ${wk}</span>` : ""}</div>
      <div><div class="segs">${segs}</div><p class="seglabel">${since === 0 ? "Shot day" : `Day ${since} of ${iv} since last shot`}</p></div>
      <div class="hero-foot"><span class="nextsite"><i></i>Next site: ${esc(nextSite())}</span><button class="pill-btn" data-log="shot">Log shot</button></div>
    </section>`;
  }
  const now = level(Date.now()), last = ss && ss.last;
  const weekCard = !ss ? "" : card(`
    <div class="chead"><div><h2>This week · est. on board</h2><p class="dim s13">Since ${wd(t(last))}'s ${mg(last.data.dose_mg)} shot</p></div>
      <p class="bignum pri">${big(now.toFixed(1), "mg")}</p></div>
    <div data-chart="week"></div>
    ${legend([lgLine(C.pri, "Est. on board"), lgLine("#6E5175", "Projected", true), lgHeat("Side effects")])}
    <p class="fine">Modeled from your log · half-life ≈ 5 days · an estimate, not a lab value · <a href="#trends">Full history</a></p>`);
  // tiles
  const ws = weightStats();
  const wtile = ws ? `<a class="card tile" href="#trends"><span class="th">Weight</span><span class="tv">${big(w1(ws.cur), unit())}</span>
      <span class="ts ${ws.lost >= 0 ? "good" : ""}">${sign(-toUnit(ws.lost))} since ${fmtShort(ws.startAt)}</span><span data-chart="spark"></span></a>`
    : `<button class="card tile" data-log="weight"><span class="th">Weight</span><span class="tv">–</span><span class="ts">Log a weigh-in</span></button>`;
  const os = onSchedule(), onTime = os.filter(Boolean).length;
  const sh = shots(), iv = st.interval;
  const dots = os.map((ok, i) => {
    const late = i ? Math.round((t(sh[i]) - t(sh[i - 1])) / DAY - iv) : 0;
    return `<b style="background:${ok ? C.acc : C.orange}" data-tip="${esc(tipLine(`${fmtDay(t(sh[i]))} · ${mg(sh[i].data.dose_mg)}`, ok ? "On time" : `${late} day${late === 1 ? "" : "s"} late`))}"></b>`;
  }).slice(-26).join("") + (ss ? `<b style="background:${C.heat[0]}" data-tip="${esc(tipLine(`Next: ${fmtDay(ss.due)}`, mg(doseAt(ss.due))))}"></b>` : "");
  const stile = `<div class="card tile"><span class="th">On schedule</span><span class="tv">${big(onTime, `/ ${os.length}`)}</span>
      <span class="ts dim">shots on time</span><div class="dots">${dots}</div></div>`;
  return `<div class="page">${head}${hero}${weekCard}<div class="tiles">${wtile}${stile}</div></div>`;
}

// This-week window: from the day of the last shot through the day before the next one is due
// (stretched to include today when the shot is late).
function weekWindow() {
  const ss = shotStatus(); if (!ss) return null;
  const from = dayStart(t(ss.last));
  let n = settings().interval;
  const todayEnd = addDays(dayStart(Date.now()), 1);
  if (addDays(from, n) < todayEnd) n = Math.round((todayEnd - from) / DAY);
  return { from, to: addDays(from, n), n, last: ss.last };
}

// ----- Trends -----
function rangeBounds() {
  const first = S.entries.length ? Math.min(...S.entries.map(t)) : Date.now() - 30 * DAY;
  const back = { "1m": 30, "3m": 91 }[range];
  return [back ? Math.max(Date.now() - back * DAY, first) : first, Date.now()];
}
function viewTrends() {
  const seg = [["1m", "1M"], ["3m", "3M"], ["all", "All"]]
    .map(([k, l]) => `<button type="button" data-rg="${k}" aria-pressed="${range === k}">${l}</button>`).join("");
  const head = `<header class="top"><h1>Trends</h1><div class="seg" role="group" aria-label="Range">${seg}</div></header>`;
  const [from] = rangeBounds(), wl = weights(), inR = wl.filter((w) => t(w) >= from - DAY);
  let wcard;
  if (inR.length) {
    const a = inR[0], b = inR[inR.length - 1], ch = b.data.weight - a.data.weight;
    wcard = card(`<div><h2>Weight</h2><p class="bignum">${big(w1(b.data.weight), unit())}</p>
      <p class="s14 ${ch <= 0 ? "good" : "dim"}" style="font-weight:600">${sign(toUnit(ch))} ${unit()} · ${sign((ch / a.data.weight) * 100)}% since ${fmtShort(t(a))}</p></div>
      <div data-chart="weight"></div>
      ${legend([lgLine(C.blue, "Weight"), lgBox(C.acc, "Dose period"), lgHeat("Side effects / wk")])}`);
  } else wcard = card(`<h2>Weight</h2><p class="empty">Log a few weigh-ins to see the trend.</p>`);

  const ss = shotStatus(), st = settings();
  let dcard;
  if (ss) {
    const planned = st.plan_dose && st.plan_date && new Date(st.plan_date + "T00:00") > new Date();
    dcard = card(`<div class="col10"><div><h2>Dose &amp; est. level</h2>
        <p class="s20">${mg(ss.last.data.dose_mg)} ${st.interval === 7 ? "weekly" : `every ${st.interval} days`} · ${level(Date.now()).toFixed(1)} mg on board</p></div>
        ${planned ? `<span class="gpill">Plan: ${mg(st.plan_dose)} ${fmtShort(new Date(st.plan_date + "T00:00"))}</span>` : ""}</div>
      <div data-chart="dose"></div>
      ${legend([lgLine(C.pri, "Avg on board"), lgBox("rgba(184,140,192,.45)", "Weekly range"), ...(planned ? [lgBox(C.green, "Planned")] : []), lgHeat("Side effects")])}`);
  } else dcard = card(`<h2>Dose &amp; est. level</h2><p class="empty">Shows once you log shots.</p>`);

  // average loss per week, by dose
  const rows = dosePeriods().map((p) => {
    const inP = wl.filter((w) => t(w) >= p.from - DAY && t(w) <= p.to + DAY);
    if (inP.length < 2) return null;
    const wks = (t(inP[inP.length - 1]) - t(inP[0])) / (7 * DAY);
    return wks >= 0.5 ? { dose: p.dose, rate: (inP[inP.length - 1].data.weight - inP[0].data.weight) / wks } : null;
  }).filter(Boolean);
  const byDose = new Map(); // a dose can come back (e.g. after a step down): average its periods
  rows.forEach((r) => byDose.set(r.dose, [...(byDose.get(r.dose) || []), r.rate]));
  const avg = [...byDose].map(([dose, rs]) => ({ dose, rate: rs.reduce((a, b) => a + b) / rs.length })).sort((a, b) => a.dose - b.dose);
  const maxLoss = Math.max(...avg.map((r) => -r.rate), 0.01);
  const lcard = card(`<div class="chead base"><h2>Avg loss per week, by dose</h2><span class="dim s12">${unit()} / wk</span></div>
    ${avg.length ? `<div class="bars">${avg.map((r) => `<span class="s13 b">${mg(r.dose)}</span>
      <span class="track"><i style="width:${Math.max(0, (-r.rate / maxLoss) * 100)}%"></i></span>
      <span class="s13 dim r">${sign(toUnit(r.rate), 2)}</span>`).join("")}</div>` : `<p class="empty">Needs a couple of weigh-ins at each dose.</p>`}`);
  return `<div class="page">${head}${wcard}${dcard}${lcard}</div>`;
}

// ----- Sites & effects -----
function viewSites() {
  const head = `<header class="top"><h1>Sites &amp; effects</h1></header>`;
  const used = siteDays(), rot = rotation(), next = shots().length ? nextSite() : rot[0];
  const nd = used[next];
  const pill = nd == null ? "Not used yet" : `${daysAgo(nd)} days rested`;
  const rcard = card(`<div class="chead"><div><h2>Rotation</h2><p class="s20">Next: ${esc(next)}</p></div><span class="gpill">${pill}</span></div>
    ${bodyMap(used, rot, next)}
    ${legend([lgBox(C.orange, `<b class="hi">Too soon</b> ≤1 wk`, 1), lgBox(C.acc, `<b class="hi">Resting</b> 1–3 wks`, 1), lgBox(C.green, `<b class="hi">Ready</b> 3+ wks`, 1)])}`);
  const list = [...rot].sort((a, b) => (used[a] ?? -Infinity) - (used[b] ?? -Infinity)).map((s, i) => {
    const ms = used[s], stt = siteState(ms), d = ms == null ? null : daysAgo(ms);
    const tag = s === next ? `<span class="nexttag">Next</span>` : `<span class="s12 b" style="color:${stt.color}">${stt.label}</span>`;
    return `<li><div class="srow"><span class="sname"><i style="background:${stt.color}"></i><span><b>${esc(s)}</b>
        <span class="dim s12">${ms == null ? "Not used yet" : `Last used ${fmtDay(ms)} · ${d} day${d === 1 ? "" : "s"} ago`}</span></span></span>${tag}</div>
      <span class="track thin"><i style="width:${ms == null ? 100 : Math.min(100, (d / 42) * 100)}%;background:${stt.color}"></i></span></li>`;
  }).join("");
  const off = SITES.filter((s) => !rot.includes(s));
  const lcard = card(`<div class="chead base"><h2>All sites</h2><span class="dim s12">Most rested first</span></div>
    <ul class="sites">${list}</ul>${off.length ? `<p class="fine">Not in your rotation: ${off.join(", ")} · <a href="#settings">change</a></p>` : ""}`);
  return `<div class="page">${head}${rcard}${lcard}${effectsByDay()}</div>`;
}
function bodyMap(used, rot, next) {
  const P = { "Right arm": [104, 118, "L", 106], "Right abdomen": [139, 150, "L", 166], "Right thigh": [138, 238, "L", 232],
    "Left arm": [206, 118, "R", 106], "Left abdomen": [171, 150, "R", 166], "Left thigh": [172, 238, "R", 232] };
  const short = (s) => s.replace("abdomen", "abd.");
  // a soft, round little figure (site dots keep their spots on it)
  let g = `<g class="fig">
    <rect x="92" y="66" width="24" height="112" rx="12" class="bd" transform="rotate(9 104 118)"/>
    <rect x="194" y="66" width="24" height="112" rx="12" class="bd" transform="rotate(-9 206 118)"/>
    <ellipse cx="133" cy="306" rx="17" ry="9" class="bd"/><ellipse cx="177" cy="306" rx="17" ry="9" class="bd"/>
    <rect x="122" y="182" width="32" height="122" rx="16" class="bd"/><rect x="156" y="182" width="32" height="122" rx="16" class="bd"/>
    <rect x="110" y="60" width="90" height="142" rx="42" class="bd"/>
    <circle cx="155" cy="36" r="24" class="bd"/>
    <path d="M155 12 C155 8 155 6 156 3" stroke="#8FD3AC" stroke-width="2.2" fill="none" stroke-linecap="round"/>
    <path d="M156 5 C162 1 169 2 172 6 C166 9 160 9 156 5 Z" fill="#8FD3AC"/>
    <circle cx="146.5" cy="34" r="2.6" fill="${C.dim}"/><circle cx="163.5" cy="34" r="2.6" fill="${C.dim}"/>
    <ellipse cx="141" cy="42" rx="4" ry="2.4" fill="${C.pri}" opacity=".3"/><ellipse cx="169" cy="42" rx="4" ry="2.4" fill="${C.pri}" opacity=".3"/>
    <path d="M150 43 Q155 48 160 43" stroke="${C.dim}" stroke-width="2" fill="none" stroke-linecap="round"/>
    <circle cx="155" cy="168" r="2.5" fill="#4A3A50"/></g>`;
  for (const [s, [x, y, side, ty]] of Object.entries(P)) {
    const on = rot.includes(s), ms = used[s], stt = siteState(ms), d = ms == null ? null : daysAgo(ms);
    const color = on ? stt.color : "#4A3A50", lx = side === "L" ? 66 : 244, ex = side === "L" ? (s.includes("arm") ? 89 : x - 15) : (s.includes("arm") ? 221 : x + 15);
    g += `<path d="M${lx} ${ty + 2} L${ex} ${y}" stroke="${C.dim}" stroke-dasharray="2 3" opacity=".7"/>`;
    if (s === next) g += `<circle cx="${x}" cy="${y}" r="19" fill="none" stroke="${C.green}" stroke-width="2"/><circle cx="${x}" cy="${y}" r="24" fill="none" stroke="${C.green}" opacity=".4"/>`;
    const stip = esc(tipLine(s, !on ? "Not in your rotation" : ms == null ? "Not used yet · ready" : `Last used ${fmtDay(ms)} · ${d} day${d === 1 ? "" : "s"} ago · ${stt.label.toLowerCase()}${s === next ? " · next" : ""}`));
    g += `<g class="site" data-tip="${stip}"><circle cx="${x}" cy="${y}" r="17" fill="transparent"/><circle cx="${x}" cy="${y}" r="13" fill="${color}" stroke="${C.card}" stroke-width="2"/>
      <text x="${x}" y="${y + 4}" text-anchor="middle" font-size="11" font-weight="700" fill="#1D0F20">${on ? (d == null ? "–" : d) : "off"}</text></g>`;
    const tx = side === "L" ? 0 : 310, an = side === "L" ? "start" : "end";
    const sub = !on ? "Off" : s === next ? `Next · ${d == null ? "new" : `${d} days`}` : d == null ? "Not used" : `${d} days`;
    g += `<text x="${tx}" y="${ty}" text-anchor="${an}" font-size="12" font-weight="600" fill="${C.text}">${short(s)}</text>
      <text x="${tx}" y="${ty + 15}" text-anchor="${an}" font-size="11" font-weight="600" fill="${on ? stt.color : C.dim}">${sub}</text>`;
  }
  g += `<text x="0" y="14" font-size="10" font-weight="600" letter-spacing=".08em" fill="${C.dim}">YOUR RIGHT</text>
    <text x="310" y="14" text-anchor="end" font-size="10" font-weight="600" letter-spacing=".08em" fill="${C.dim}">YOUR LEFT</text>`;
  return `<svg class="bodymap" viewBox="0 0 310 330" role="img" aria-label="Body map of injection sites with days since each was used">${g}</svg>`;
}
// Average severity of each side effect on day 1..7 after the last few shots.
function effectsByDay(nShots = 4) {
  const sh = shots(), ci = checkins(), recent = sh.slice(-nShots);
  const grid = {}, seen = {};
  recent.forEach((s, k) => {
    const start = dayStart(t(s)), stop = k + 1 < recent.length ? t(recent[k + 1]) : sh.indexOf(s) + 1 < sh.length ? t(sh[sh.indexOf(s) + 1]) : Infinity;
    for (let d = 0; d < 7; d++) {
      const a = addDays(start, d), b = addDays(start, d + 1);
      if (a > Date.now() || a >= stop) continue;
      const day = ci.filter((c) => t(c) >= a && t(c) < b);
      if (!day.length) continue;
      seen[d] = (seen[d] || 0) + 1;
      day.forEach((c) => (c.data.side_effects || []).forEach((fx) => {
        grid[fx] = grid[fx] || Array(7).fill(0);
        grid[fx][d] = Math.max(grid[fx][d], 0) + sevOf(c, fx) / day.length;
      }));
    }
  });
  const fxs = Object.entries(grid).map(([fx, row]) => [fx, row.map((v, d) => (seen[d] ? v / seen[d] : 0))])
    .sort((a, b) => b[1].reduce((x, y) => x + y) - a[1].reduce((x, y) => x + y)).slice(0, 5);
  if (!fxs.length) return card(`<h2>Side effects by day after shot</h2><p class="empty">${ci.length ? "No side effects logged after your recent shots." : "Check in daily to see which days after a shot are hardest."}</p>`);
  const tot = [...Array(7)].map((_, d) => fxs.reduce((a, [, r]) => a + r[d], 0));
  const top = tot.map((v, d) => [v, d]).sort((a, b) => b[0] - a[0]).slice(0, 2).map(([, d]) => d + 1).sort((a, b) => a - b);
  const lvl = (v) => (v < 0.35 ? 0 : v < 1.25 ? 1 : v < 2.25 ? 2 : 3);
  const cells = fxs.map(([fx, r]) => `<span class="s13">${esc(fx)}</span>${r.map((v, d) =>
    `<span class="hc" style="background:${C.heat[lvl(v)]}" data-tip="${esc(tipLine(`${esc(fx)} · day ${d + 1}`, `${["none", "mild", "moderate", "strong"][lvl(v)]} on average (${v.toFixed(1)} of 3)`))}"></span>`).join("")}`).join("");
  return card(`<div><h2>Side effects by day after shot</h2><p class="dim s13">Average of last ${recent.length} shot${recent.length > 1 ? "s" : ""} · strongest day${top[1] === top[0] + 1 ? `s ${top[0]}–${top[1]}` : `s ${top.join(" and ")}`}</p></div>
    <div class="fxgrid"><span></span>${[...Array(7)].map((_, d) => `<span class="dim s11 c">D${d + 1}</span>`).join("")}${cells}</div>
    ${legend(["None", "Mild", "Moderate", "Strong"].map((l, i) => lgBox(C.heat[i], l)))}`);
}

// ----- History & settings (behind More) -----
function describe(e) {
  const d = e.data;
  if (e.kind === "shot") return { t: `${mg(d.dose_mg)}${siteOf(e) ? ` · ${siteOf(e)}` : ""}`, d: [d.compound, d.ml ? `${d.ml} mL` : "", d.notes].filter(Boolean).join(" · ") || "Shot" };
  if (e.kind === "weight") {
    const ws = weights(), i = ws.findIndex((x) => x.id === e.id);
    const delta = i > 0 ? ` · ${sign(toUnit(d.weight - ws[i - 1].data.weight))}` : "";
    return { t: `${w1(d.weight)} ${unit()}${delta}`, d: d.notes || (d.source === "scale" ? "From scale" : "Weigh-in") };
  }
  const bits = [];
  if (d.energy) bits.push(`energy ${ENERGY[d.energy - 1].toLowerCase()}`);
  if (d.appetite) bits.push(`appetite ${APPETITE[d.appetite - 1].toLowerCase()}`);
  if (d.protein_g) bits.push(`${d.protein_g}g protein`);
  if (d.water_oz) bits.push(`${d.water_oz}oz water`);
  const fx = (d.side_effects || []).map((x) => `${x}${d.severity && d.severity[x] > 1 ? ` (${SEV[d.severity[x]]})` : ""}`).join(", ");
  return { t: `${d.feeling ? FEEL[d.feeling - 1] : "Check-in"}${fx ? ` · ${fx}` : ""}`, d: [bits.join(" · "), d.notes].filter(Boolean).join(" — ") || "Check-in" };
}
function rowHTML(e) {
  const x = describe(e);
  return `<li class="tap" data-edit="${e.id}"><span class="ic ${e.kind}">${icon(e.kind)}</span>
    <div class="main"><div class="t">${esc(x.t)}</div><div class="d">${esc(x.d)}</div></div><span class="when">${fmtTime(e.at)}</span></li>`;
}
function viewHistory() {
  const list = [...S.entries].filter((e) => histKind === "all" || e.kind === histKind).sort((a, b) => t(b) - t(a));
  const groups = [];
  for (const e of list) {
    const k = dayKey(new Date(e.at));
    if (!groups.length || groups[groups.length - 1].k !== k) groups.push({ k, d: t(e), items: [] });
    groups[groups.length - 1].items.push(e);
  }
  const seg = [["all", "All"], ["shot", "Shots"], ["weight", "Weight"], ["checkin", "Check-ins"]]
    .map(([k, l]) => `<button type="button" data-hk="${k}" aria-pressed="${histKind === k}">${l}</button>`).join("");
  return `<div class="page"><header class="top"><h1>History</h1></header><div class="seg wide">${seg}</div>
    ${card(groups.length ? groups.map((g) => `<div class="day">${fmtDay(g.d)}</div><ul class="rows">${g.items.map(rowHTML).join("")}</ul>`).join("")
      : `<p class="empty">Nothing here yet.</p>`)}</div>`;
}
function viewSettings() {
  const st = settings();
  const ft = st.height_in ? Math.floor(st.height_in / 12) : "", inch = st.height_in ? Math.round(st.height_in % 12) : "";
  const rot = rotation();
  return `<div class="page"><header class="top"><h1>Settings</h1></header>
  <form class="card set" id="setform">
    <div class="row2">
      <label class="field"><span>Compound</span><select name="med">${[...new Set([...COMPOUNDS, st.med])].map((c) => `<option ${c === st.med ? "selected" : ""}>${esc(c)}</option>`).join("")}</select></label>
      <label class="field"><span>Days between shots</span><input name="interval" type="number" min="1" max="30" value="${st.interval}"></label>
    </div>
    <div class="row2">
      <label class="field"><span>Vial strength <em>mg/mL</em></span><input name="vial_mg_ml" type="number" step="0.1" min="0" value="${st.vial_mg_ml ?? ""}" placeholder="e.g. 20"></label>
      <label class="field"><span>Units</span><select name="unit"><option value="lb" ${st.unit === "lb" ? "selected" : ""}>Pounds</option><option value="kg" ${st.unit === "kg" ? "selected" : ""}>Kilograms</option></select></label>
    </div>
    <div class="row2">
      <label class="field"><span>Next dose step</span><select name="plan_dose"><option value="">None planned</option>${DOSES.map((d) => `<option value="${d}" ${+st.plan_dose === d ? "selected" : ""}>${d} mg</option>`).join("")}</select></label>
      <label class="field"><span>Starting on</span><input name="plan_date" type="date" value="${esc(st.plan_date || "")}"></label>
    </div>
    <div class="row2">
      <label class="field"><span>Starting weight <em>${unit()}</em></span><input name="start_weight" type="number" step="0.1" value="${st.start_weight ? toUnit(st.start_weight).toFixed(1) : ""}" placeholder="first weigh-in"></label>
      <label class="field"><span>Goal weight <em>${unit()}</em></span><input name="goal" type="number" step="0.1" value="${st.goal ? toUnit(st.goal).toFixed(1) : ""}"></label>
    </div>
    <div class="row2">
      <label class="field"><span>Start date</span><input name="start_date" type="date" value="${esc(st.start_date || "")}"></label>
      <label class="field"><span>Height <em>ft / in</em></span><div class="row2"><input name="ft" type="number" min="3" max="8" value="${ft}" placeholder="ft"><input name="in" type="number" min="0" max="11" value="${inch}" placeholder="in"></div></label>
    </div>
    <div class="field"><span>Injection sites <em>in your rotation</em></span>
      <div class="grid2" data-multi="sites">${SITES.map((s) => `<button type="button" class="opt ${rot.includes(s) ? "on" : ""}" data-v="${s}">${s}</button>`).join("")}</div></div>
    <button class="primary">Save</button>
  </form>
  ${card(`<h2>Data</h2><div class="row2"><a class="btn" href="/api/export.csv" download>Export CSV</a><a class="btn" href="#history">History</a></div>
    <p class="fine">${S.entries.length} entries · ${queue.length ? `${queue.length} waiting to sync` : "all synced"}</p>`)}</div>`;
}

// ---------- tooltips ----------
// One floating tip for everything: chart scrubbing (HV specs) and any element with data-tip (HTML, escaped).
const tipEl = Object.assign(document.createElement("div"), { className: "tip", hidden: true });
document.body.append(tipEl);
function showTip(html, cx, cy) {
  tipEl.innerHTML = html; tipEl.hidden = false;
  const w = tipEl.offsetWidth, h = tipEl.offsetHeight;
  const left = Math.min(Math.max(cx - w / 2, 8), innerWidth - w - 8);
  const top = cy - h - 14 < 8 ? cy + 18 : cy - h - 14;
  tipEl.style.left = left + "px"; tipEl.style.top = top + "px";
}
function hideTip() {
  tipEl.hidden = true;
  document.querySelectorAll(".hl").forEach((g) => { g.style.display = "none"; });
  document.querySelectorAll(".tipon").forEach((e) => e.classList.remove("tipon"));
}
const HV = {}; // chart name -> { y0, y1, pts: [{ x, y, html, color }] } in SVG units, filled by the generators
function attachHover(el, spec) {
  const svg = el.querySelector("svg");
  if (!spec || !spec.pts.length || !svg) return;
  el.classList.add("scrub");
  const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
  g.setAttribute("class", "hl"); g.style.display = "none"; g.style.pointerEvents = "none";
  g.innerHTML = `<line y1="${spec.y0}" y2="${spec.y1}" stroke="${C.text}" stroke-opacity=".35"/><circle r="5.5" fill="${C.card}" stroke-width="2.5"/>`;
  svg.append(g);
  const [line, dot] = g.children, vb = svg.viewBox.baseVal;
  const move = (ev) => {
    if (ev.target.closest("[data-tip]")) { g.style.display = "none"; return; } // a cell with its own tip
    const r = svg.getBoundingClientRect(), k = vb.width / r.width;
    const x = (ev.clientX - r.left) * k + vb.x;
    let p = spec.pts[0];
    for (const q of spec.pts) if (Math.abs(q.x - x) < Math.abs(p.x - x)) p = q;
    hideTip();
    g.style.display = "";
    line.setAttribute("x1", p.x); line.setAttribute("x2", p.x);
    dot.setAttribute("cx", p.x); dot.setAttribute("cy", p.y); dot.setAttribute("stroke", p.color || C.pri);
    showTip(p.html, r.left + (p.x - vb.x) / k, r.top + (p.y - vb.y) / k);
  };
  el.addEventListener("pointermove", move);
  el.addEventListener("pointerdown", move);
  el.addEventListener("pointerleave", (ev) => { if (ev.pointerType === "mouse") hideTip(); });
}
const tipLine = (a, b) => `<b>${a}</b>${b ? `<span>${b}</span>` : ""}`;
function fxText(list) { // "Nausea (moderate), Fatigue (mild)" for a set of check-ins
  const m = {};
  for (const c of list) for (const fx of c.data.side_effects || []) m[fx] = Math.max(m[fx] || 0, sevOf(c, fx));
  return Object.entries(m).sort((a, b) => b[1] - a[1]).map(([fx, v]) => `${fx} (${SEV[v]})`).join(", ");
}
function dayTip(a) {
  const list = checkins().filter((c) => t(c) >= a && t(c) < addDays(a, 1));
  return esc(tipLine(fmtDay(a), !list.length ? "No check-in" : fxText(list) || "No side effects"));
}

// ---------- charts (SVG strings sized to the container width) ----------
const nice = (v) => { const s = [1, 2, 2.5, 5, 10]; const p = 10 ** Math.floor(Math.log10(v || 1)); return s.map((x) => x * p).find((x) => x >= v) || 10 * p; };
function yTicks(lo, hi, n = 3) {
  const step = nice((hi - lo) / n), out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(2));
  return out;
}
const path = (pts) => pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
const txt = (x, y, s, o = {}) => `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-size="${o.size || 10}" ${o.anchor ? `text-anchor="${o.anchor}"` : ""} font-weight="${o.weight || 400}" fill="${o.fill || C.dim}">${s}</text>`;
function monthLabels(x0, x1, X, y) {
  let out = "", d = new Date(x0); d.setDate(1); d.setHours(0, 0, 0, 0); d.setMonth(d.getMonth() + 1);
  const span = x1 - x0, step = span > 300 * DAY ? 3 : span > 150 * DAY ? 2 : 1;
  for (; d.getTime() <= x1; d.setMonth(d.getMonth() + step)) out += txt(X(d.getTime()), y, d.toLocaleDateString(undefined, { month: "short" }), { anchor: "middle" });
  if (!out && span < 45 * DAY) for (let ms = addDays(dayStart(x0), 7); ms <= x1; ms = addDays(ms, 7)) out += txt(X(ms), y, fmtShort(ms), { anchor: "middle" });
  return out;
}
function weeklyHeat(x0, x1, X, y, h) {
  let out = "";
  for (let a = dayStart(x0); a < x1; a = addDays(a, 7)) {
    const b = Math.min(addDays(a, 7), x1), xa = X(a) + 1, w = Math.max(X(b) - X(a) - 2, 2);
    if (a > Date.now()) { out += `<rect x="${(xa + .5).toFixed(1)}" y="${y + .5}" width="${(w - 1).toFixed(1)}" height="${h - 1}" rx="3" fill="none" stroke="${C.line}"/>`; continue; }
    // a week's colour: the average of each checked-in day's strongest side effect
    const days = {}; checkins().filter((c) => t(c) >= a && t(c) < b).forEach((c) => (days[dayKey(new Date(c.at))] ||= []).push(c));
    const vals = Object.values(days).map(daySeverity), m = vals.length ? vals.reduce((x, y) => x + y) / vals.length : 0;
    const lv = m < 0.35 ? 0 : m < 1.25 ? 1 : m < 2.25 ? 2 : 3;
    const list = checkins().filter((c) => t(c) >= a && t(c) < b);
    const tip = esc(tipLine(`Week of ${fmtShort(a)}`, !vals.length ? "No check-ins" : `${["No", "Mild", "Moderate", "Strong"][lv]} side effects on average${fxText(list) ? ` · ${fxText(list)}` : ""}`));
    out += `<rect x="${xa.toFixed(1)}" y="${y}" width="${w.toFixed(1)}" height="${h}" rx="3" fill="${C.heat[lv]}" data-tip="${tip}"/>`;
  }
  return out;
}
const CHARTS = {
  // Today: est. on board since the last shot, projected to the next one, side effects per day.
  week(W) {
    const win = weekWindow(); if (!win) return "";
    const L = 24, n = win.n, nowMs = Date.now(), sh = shots();
    const xs = [], ys = [];
    for (let ms = win.from; ms <= win.to; ms += 36e5) { xs.push(ms); ys.push(level(ms, sh)); }
    HV.week = { y0: -6, y1: 110, pts: [] };
    const peakI = ys.indexOf(Math.max(...ys)), top = Math.max(5, Math.ceil((Math.max(...ys) * 1.12) / 5) * 5);
    const X = (ms) => L + ((ms - win.from) / (win.to - win.from)) * (W - L), Y = (v) => 110 - (v / top) * 104;
    const past = [], fut = [];
    xs.forEach((ms, i) => { if (ms <= nowMs) past.push([X(ms), Y(ys[i])]); if (ms >= nowMs - 36e5) fut.push([X(ms), Y(ys[i])]); });
    xs.forEach((ms, i) => {
      if (i % 2 && i !== peakI) return; // every 2 h, plus the peak itself
      const proj = ms > nowMs, dfx = fxText(checkins().filter((c) => dayKey(new Date(c.at)) === dayKey(new Date(ms))));
      HV.week.pts.push({ x: X(ms), y: Y(ys[i]), color: proj ? C.acc : C.pri,
        html: tipLine(`${ys[i].toFixed(1)} mg${i === peakI ? " · peak" : ""}`, `${fmtDay(ms)} ${fmtTime(ms)}${proj ? " · projected" : ""}${!proj && dfx ? `<br>${esc(dfx)}` : ""}`) });
    });
    let g = `<defs><linearGradient id="lv" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${C.acc}" stop-opacity=".28"/><stop offset="1" stop-color="${C.acc}" stop-opacity="0"/></linearGradient></defs>`;
    for (const v of yTicks(0, top, top / 5 > 3 ? 2 : 3).filter((v) => v > 0)) g += `<line x1="${L}" y1="${Y(v)}" x2="${W}" y2="${Y(v)}" stroke="${C.line}"/>${txt(18, Y(v) + 3.5, v, { anchor: "end" })}`;
    if (past.length > 1) g += `<path d="${path(past)} L${past[past.length - 1][0].toFixed(1)},110 L${L},110 Z" fill="url(#lv)"/><path d="${path(past)}" fill="none" stroke="${C.pri}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>`;
    if (fut.length > 1) g += `<path d="${path(fut)}" fill="none" stroke="${C.acc}" stroke-width="2" stroke-dasharray="1 5" stroke-linecap="round"/>`;
    g += `<line x1="${L}" y1="110" x2="${W}" y2="110" stroke="${C.line}"/>`;
    const nx = X(Math.min(nowMs, win.to)), ny = Y(level(nowMs, sh));
    g += `<line x1="${nx}" y1="-6" x2="${nx}" y2="136" stroke="${C.pri}" stroke-dasharray="2 3" opacity=".6"/>`;
    const px = X(xs[peakI]), py = Y(ys[peakI]);
    g += `<circle cx="${px}" cy="${py}" r="4" fill="${C.pri}"/>${txt(Math.min(Math.max(px, L + 26), W - 26), py - 10, `Peak ${ys[peakI].toFixed(1)}`, { anchor: "middle", weight: 600, fill: C.pri })}`;
    const ev = ys[ys.length - 1], ey = Y(ev);
    g += `<circle cx="${W - 5}" cy="${ey}" r="4" fill="${C.card}" stroke="${C.acc}" stroke-width="1.5"/>${txt(W - 5, ey + 18, `${wd(win.to)} ${ev.toFixed(1)}`, { anchor: "end", weight: 600 })}`;
    g += `<circle cx="${nx}" cy="${ny}" r="6" fill="${C.card}" stroke="${C.pri}" stroke-width="2.5"/>`;
    const cw = (W - L) / n, today = dayStart(nowMs);
    for (let k = 0; k < n; k++) {
      const a = addDays(win.from, k), x = L + k * cw + 1.5, w = cw - 3;
      if (a > today) g += `<rect x="${(x + .5).toFixed(1)}" y="120.5" width="${(w - 1).toFixed(1)}" height="13" rx="4" fill="none" stroke="${C.line}"/>`;
      else g += `<rect x="${x.toFixed(1)}" y="120" width="${w.toFixed(1)}" height="14" rx="4" fill="${C.heat[daySeverity(checkins().filter((c) => t(c) >= a && t(c) < addDays(a, 1)))]}" data-tip="${dayTip(a)}"/>`;
      g += txt(L + k * cw + cw / 2, 152, a === today ? "Today" : wd(a), { anchor: "middle", weight: a === today ? 700 : 400, fill: a === today ? C.text : C.dim });
    }
    return `<svg width="${W}" height="174" viewBox="0 -16 ${W} 174" role="img" aria-label="This week: estimated level ${level(nowMs, sh).toFixed(1)} mg now, peak ${ys[peakI].toFixed(1)} mg, ${ev.toFixed(1)} mg by ${wd(win.to)}">${g}</svg>`;
  },
  spark(W) {
    const ws = weights().filter((w) => t(w) >= Date.now() - 84 * DAY);
    if (ws.length < 2) return "";
    W = Math.min(W, 160);
    const v = ws.map((w) => +w.data.weight), lo = Math.min(...v), hi = Math.max(...v), x0 = t(ws[0]), x1 = t(ws[ws.length - 1]);
    const pts = ws.map((w) => [((t(w) - x0) / (x1 - x0 || 1)) * W, 4 + (1 - (w.data.weight - lo) / (hi - lo || 1)) * 28]);
    return `<svg width="${W}" height="36" viewBox="0 0 ${W} 36" aria-hidden="true"><path d="${path(pts)}" fill="none" stroke="${C.blue}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
  },
  weight(W) {
    const [from, to] = rangeBounds(), ws = weights().filter((w) => t(w) >= from - DAY);
    if (!ws.length) return "";
    const L = 28, x0 = Math.min(from, t(ws[0])), x1 = Math.max(to, t(ws[ws.length - 1]));
    const v = ws.map((w) => toUnit(w.data.weight)), lo = Math.min(...v), hi = Math.max(...v), pad = Math.max((hi - lo) * 0.08, 1);
    const ticks = yTicks(lo - pad, hi + pad, 3), y0 = Math.min(lo - pad, ticks[0]), y1 = Math.max(hi + pad, ticks[ticks.length - 1]);
    const X = (ms) => L + ((ms - x0) / (x1 - x0 || 1)) * (W - L - 8), Y = (val) => 170 - ((val - y0) / (y1 - y0 || 1)) * 164;
    let g = `<defs><linearGradient id="wa" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${C.blue}" stop-opacity=".22"/><stop offset="1" stop-color="${C.blue}" stop-opacity="0"/></linearGradient></defs>`;
    for (const p of dosePeriods(x1)) {
      const a = X(Math.max(p.from, x0)), b = X(Math.min(p.to, x1)); if (b - a < 1) continue;
      g += `<rect x="${a.toFixed(1)}" y="0" width="${(b - a).toFixed(1)}" height="170" fill="${C.pri}" opacity="${doseOpacity(p.dose)}"/>`;
      if (b - a > 34) g += txt(a + 5, 163, mg(p.dose), { weight: 600, fill: C.acc });
    }
    for (const tv of ticks) g += `<line x1="${L}" y1="${Y(tv)}" x2="${W}" y2="${Y(tv)}" stroke="${C.line}"/>${txt(22, Y(tv) + 3.5, tv, { anchor: "end" })}`;
    const pts = ws.map((w, i) => [X(t(w)), Y(v[i])]), per = dosePeriods(x1);
    HV.weight = { y0: 0, y1: 170, pts: ws.map((w, i) => {
      const p = per.find((q) => t(w) >= q.from && t(w) < q.to), d = i ? v[i] - v[i - 1] : null;
      return { x: pts[i][0], y: pts[i][1], color: C.blue, html: tipLine(`${v[i].toFixed(1)} ${unit()}${d != null ? ` · ${sign(d)}` : ""}`,
        `${fmtDay(t(w))}${p ? ` · on ${mg(p.dose)}` : ""}${w.data.source === "scale" ? " · scale" : ""}`) };
    }) };
    g += `<path d="${path(pts)} L${pts[pts.length - 1][0].toFixed(1)},170 L${pts[0][0].toFixed(1)},170 Z" fill="url(#wa)"/>`;
    g += `<path d="${path(pts)}" fill="none" stroke="${C.blue}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>`;
    if (pts.length <= 40) g += pts.slice(0, -1).map(([x, y]) => `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3" fill="${C.card}" stroke="${C.blue}" stroke-width="1.5"/>`).join("");
    const [lx, ly] = pts[pts.length - 1];
    g += `<circle cx="${lx.toFixed(1)}" cy="${ly.toFixed(1)}" r="6" fill="${C.card}" stroke="${C.blue}" stroke-width="2.5"/>`;
    g += `<line x1="${L}" y1="170" x2="${W}" y2="170" stroke="${C.line}"/>` + weeklyHeat(x0, x1, X, 178, 12) + monthLabels(x0, x1, X, 208);
    return `<svg width="${W}" height="214" viewBox="0 0 ${W} 214" role="img" aria-label="Weight over time with dose periods">${g}</svg>`;
  },
  dose(W) {
    const [from] = rangeBounds(), sh = shots(); if (!sh.length) return "";
    const st = settings(), nowMs = Date.now();
    const planEnd = st.plan_dose && st.plan_date ? new Date(st.plan_date + "T00:00").getTime() + 14 * DAY : 0;
    const x0 = Math.max(from, t(sh[0])), x1 = Math.max(nowMs + 28 * DAY, Math.min(planEnd, nowMs + 120 * DAY));
    const all = [...sh, ...plannedShots(x1)], L = 28;
    const X = (ms) => L + ((ms - x0) / (x1 - x0)) * (W - L - 6);
    const buckets = [];
    for (let a = dayStart(x0); a < x1; a = addDays(a, 7)) {
      const b = Math.min(addDays(a, 7), x1); let mn = Infinity, mx = 0, sum = 0, n = 0;
      for (let ms = a; ms < b; ms += 3 * 36e5) { const v = level(ms, ms <= nowMs ? sh : all); mn = Math.min(mn, v); mx = Math.max(mx, v); sum += v; n++; }
      if (n) buckets.push({ x: X((a + b) / 2), mn, mx, avg: sum / n, past: a <= nowMs, a, b });
    }
    const top = Math.max(5, Math.ceil((Math.max(...buckets.map((b) => b.mx), 1) * 1.1) / 5) * 5), Y = (v) => 150 - (v / top) * 132;
    let g = "";
    for (const p of dosePeriods(x1, all)) {
      const a = X(Math.max(p.from, x0)), b = X(Math.min(p.to, x1)); if (b - a < 1) continue;
      g += p.planned && p.dose !== +sh[sh.length - 1].data.dose_mg
        ? `<rect x="${a.toFixed(1)}" y="0" width="${(b - a).toFixed(1)}" height="150" fill="${C.green}" opacity=".12"/>${b - a > 22 ? txt(a + 5, 14, p.dose, { weight: 600, fill: C.green }) : ""}`
        : `<rect x="${a.toFixed(1)}" y="0" width="${(b - a).toFixed(1)}" height="150" fill="${C.pri}" opacity="${doseOpacity(p.dose)}"/>${b - a > 22 ? txt(a + 5, 14, b - a > 44 ? mg(p.dose) : p.dose, { weight: 600, fill: C.acc }) : ""}`;
    }
    for (const v of yTicks(0, top, 2).filter((v) => v > 0)) g += `<line x1="${L}" y1="${Y(v)}" x2="${W}" y2="${Y(v)}" stroke="${C.line}"/>${txt(22, Y(v) + 3.5, v, { anchor: "end" })}`;
    const band = (list, op) => list.length > 1 ? `<path d="${path(list.map((b) => [b.x, Y(b.mx)]))} ${list.slice().reverse().map((b) => `L${b.x.toFixed(1)},${Y(b.mn).toFixed(1)}`).join(" ")} Z" fill="${C.acc}" opacity="${op}"/>` : "";
    const past = buckets.filter((b) => b.past), fut = buckets.filter((b, i) => !b.past || (buckets[i + 1] && !buckets[i + 1].past));
    g += band(past, .35) + band(fut, .14);
    const per = dosePeriods(x1, all);
    HV.dose = { y0: 20, y1: 150, pts: buckets.map((b) => {
      const p = per.find((q) => (b.a + b.b) / 2 >= q.from && (b.a + b.b) / 2 < q.to), fx = b.past ? fxText(checkins().filter((c) => t(c) >= b.a && t(c) < b.b)) : "";
      return { x: b.x, y: Y(b.avg), color: b.past ? C.pri : C.acc, html: tipLine(`${b.avg.toFixed(1)} mg avg${p ? ` · ${mg(p.dose)}` : ""}`,
        `Week of ${fmtShort(b.a)}${b.past ? "" : " · projected"}<br>range ${b.mn.toFixed(1)}–${b.mx.toFixed(1)} mg${fx ? `<br>${esc(fx)}` : ""}`) };
    }) };
    if (past.length > 1) g += `<path d="${path(past.map((b) => [b.x, Y(b.avg)]))}" fill="none" stroke="${C.pri}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>`;
    if (fut.length > 1) g += `<path d="${path(fut.map((b) => [b.x, Y(b.avg)]))}" fill="none" stroke="${C.acc}" stroke-width="2" stroke-dasharray="1 5" stroke-linecap="round"/>`;
    const nx = X(nowMs), lp = past[past.length - 1];
    g += `<line x1="${nx}" y1="20" x2="${nx}" y2="172" stroke="${C.pri}" stroke-dasharray="2 3" opacity=".6"/>`;
    if (lp) g += `<circle cx="${lp.x.toFixed(1)}" cy="${Y(lp.avg).toFixed(1)}" r="5" fill="${C.card}" stroke="${C.pri}" stroke-width="2.5"/>`;
    g += `<line x1="${L}" y1="150" x2="${W}" y2="150" stroke="${C.line}"/>` + weeklyHeat(x0, x1, X, 158, 12) + monthLabels(x0, x1, X, 188);
    return `<svg width="${W}" height="194" viewBox="0 0 ${W} 194" role="img" aria-label="Estimated medication on board by week, with dose steps">${g}</svg>`;
  },
};

// ---------- log sheets ----------
function openSheet(kind, id) {
  const e = id ? S.entries.find((x) => x.id === id) : null;
  if (kind === "shot") return openShot(e);
  const d = e ? e.data : {};
  const at = e ? new Date(e.at) : new Date();
  const title = { weight: "Weight", checkin: "Check-in" }[kind];
  let body;
  if (kind === "weight") {
    const last = weights().pop();
    const v = d.weight ? toUnit(d.weight).toFixed(1) : last ? toUnit(last.data.weight).toFixed(1) : "";
    body = `<label class="field"><span>Weight <em>${unit()}</em></span><input class="big" name="weight" type="number" inputmode="decimal" step="0.1" min="50" max="900" value="${v}" required></label>`;
  } else {
    const scale = (name, labels) => `<div class="scale" data-pick="${name}">${labels.map((l, i) => `<button type="button" class="chip ${d[name] === i + 1 ? "on" : ""}" data-v="${i + 1}">${l}</button>`).join("")}</div>`;
    const sev = d.severity || {};
    body = `
      <div class="field"><span>Feeling</span>${scale("feeling", FEEL)}</div>
      <div class="field"><span>Energy</span>${scale("energy", ENERGY)}</div>
      <div class="field"><span>Appetite</span>${scale("appetite", APPETITE)}</div>
      <div class="field"><span>Side effects <em>tap again for stronger</em></span><div class="chips" data-sev>${EFFECTS.map((s) => {
        const lv = (d.side_effects || []).includes(s) ? sev[s] || 1 : 0;
        return `<button type="button" class="chip sev${lv}" data-v="${s}" data-l="${lv}">${s}${lv ? ` · ${SEV[lv]}` : ""}</button>`;
      }).join("")}</div></div>
      <div class="row2"><label class="field"><span>Protein <em>g</em></span><input name="protein_g" type="number" inputmode="numeric" min="0" max="500" value="${d.protein_g ?? ""}"></label>
        <label class="field"><span>Water <em>oz</em></span><input name="water_oz" type="number" inputmode="numeric" min="0" max="500" value="${d.water_oz ?? ""}"></label></div>`;
  }
  showSheet(`<form class="panel" id="logform" data-kind="${kind}" ${e ? `data-id="${e.id}"` : ""}>
    <div class="grab"></div>
    <div class="head"><h2>${e ? "Edit " + title.toLowerCase() : title}</h2><button type="button" class="x" data-close aria-label="Close">${icon("close")}</button></div>
    ${body}
    <div class="row2 wn"><label class="field"><span>When</span><input name="at" type="datetime-local" value="${inputDT(at)}" required></label>
      <label class="field"><span>Notes</span><input name="notes" value="${esc(d.notes || "")}" placeholder="optional"></label></div>
    <div class="foot">${e ? `<button type="button" class="btn danger" data-del>Delete</button>` : ""}<button type="button" class="btn" data-close>Cancel</button><button class="primary">Save</button></div>
  </form>`);
  const bigIn = $("input.big", $("#sheet"));
  if (bigIn && !e) setTimeout(() => bigIn.select(), 50);
}
function syringe(dose) {
  const c = +settings().vial_mg_ml;
  if (!c) return `<a href="#settings" data-close>Add your vial strength</a> to see mL and syringe units`;
  const ml = dose / c;
  return `At ${c} mg/mL → ${ml.toFixed(2)} mL · ${Math.round(ml * 100)} units`;
}
function openShot(e) {
  const d = e ? e.data : {}, st = settings(), last = shots().pop(), used = siteDays();
  const dose = +(d.dose_mg ?? (last ? doseAt(Date.now()) : 2.5)), sugg = e ? siteOf(e) : nextSite();
  const comp = d.compound || st.med;
  const sites = SITES.map((s) => {
    const ms = used[s], stt = siteState(ms), dd = ms == null ? "new" : `${daysAgo(ms)}d`;
    const on = s === sugg;
    return `<button type="button" class="opt site ${on ? "on" : ""}" data-v="${s}">${s}<span style="color:${on ? "#1D0F20" : stt.color}">${!e && s === nextSite() ? `Next · ${dd}` : dd}</span></button>`;
  }).join("");
  showSheet(`<form class="full" id="shotform" ${e ? `data-id="${e.id}"` : ""}>
    <header class="fhead"><button type="button" class="link" data-close>Cancel</button><h1>${e ? "Edit shot" : "Log a shot"}</h1>
      ${e ? `<button type="button" class="link danger" data-del>Delete</button>` : "<span></span>"}</header>
    <label class="field"><span>Compound</span><select name="compound">${[...new Set([...COMPOUNDS, comp])].map((c) => `<option ${c === comp ? "selected" : ""}>${esc(c)}</option>`).join("")}</select></label>
    <fieldset class="field"><legend>Dose (mg)</legend>
      <div class="grid3" data-pick="dose_mg">${DOSES.map((v) => `<button type="button" class="opt ${dose === v ? "on" : ""}" data-v="${v}">${v}</button>`).join("")}</div>
      <p class="dim s13" id="syr">${syringe(dose)}</p></fieldset>
    <fieldset class="field"><legend>Injection site</legend><div class="grid2" data-pick="site">${sites}</div></fieldset>
    <div class="row2"><label class="field"><span>When</span><input name="at" type="datetime-local" value="${inputDT(e ? new Date(e.at) : new Date())}" required></label>
      ${e ? "<span></span>" : `<label class="field"><span>Weight (${unit()})</span><input name="weight" type="number" inputmode="decimal" step="0.1" min="50" max="900" placeholder="Optional"></label>`}</div>
    <label class="field"><span>Notes</span><textarea name="notes" rows="3" placeholder="How are you feeling?">${esc(d.notes || "")}</textarea></label>
    <button class="primary big">Save shot</button>
  </form>`, true);
}
function showSheet(html, full = false) {
  const sheet = $("#sheet");
  sheet.className = "sheet" + (full ? " is-full" : "");
  sheet.innerHTML = html; sheet.hidden = false;
  if (!history.state?.sheet) history.pushState({ sheet: 1 }, "");
}
function closeSheet(fromPop = false) {
  const sheet = $("#sheet");
  if (sheet.hidden) return;
  sheet.hidden = true; sheet.innerHTML = "";
  if (!fromPop && history.state?.sheet) history.back();
}
function submitLog(form) {
  const kind = form.dataset.kind, fd = new FormData(form), data = {};
  form.querySelectorAll("[data-pick]").forEach((g) => { const on = $(".chip.on", g); if (on) data[g.dataset.pick] = isNaN(+on.dataset.v) ? on.dataset.v : +on.dataset.v; });
  const sevs = [...form.querySelectorAll("[data-sev] .chip")].filter((c) => +c.dataset.l > 0);
  if (kind === "checkin") {
    data.side_effects = sevs.map((c) => c.dataset.v);
    if (sevs.some((c) => +c.dataset.l > 1)) data.severity = Object.fromEntries(sevs.map((c) => [c.dataset.v, +c.dataset.l]));
  }
  for (const [k, v] of fd) {
    if (k === "at" || v === "") continue;
    data[k] = k === "notes" ? v.trim() : +v;
  }
  if (!data.notes) delete data.notes;
  if (kind === "weight") data.weight = +fromUnit(data.weight).toFixed(2);
  const id = form.dataset.id || uid();
  saveEntry({ id, kind, at: localISO(new Date(fd.get("at"))), data });
  closeSheet();
  toast(form.dataset.id ? "Updated" : `${({ weight: "Weight", checkin: "Check-in" })[kind]} logged`);
}
function submitShot(form) {
  const fd = new FormData(form), pick = (n) => { const on = $(`[data-pick="${n}"] .opt.on`, form); return on && on.dataset.v; };
  const dose = +pick("dose_mg");
  if (!dose) return toast("Pick a dose");
  const at = localISO(new Date(fd.get("at")));
  const data = { dose_mg: dose, site: pick("site") || undefined, compound: fd.get("compound") };
  if (+settings().vial_mg_ml) data.ml = +(dose / +settings().vial_mg_ml).toFixed(3);
  const notes = (fd.get("notes") || "").trim(); if (notes) data.notes = notes;
  if (!data.site) delete data.site;
  saveEntry({ id: form.dataset.id || uid(), kind: "shot", at, data });
  const w = fd.get("weight");
  if (w) saveEntry({ id: uid(), kind: "weight", at, data: { weight: +fromUnit(+w).toFixed(2) } });
  closeSheet();
  toast(form.dataset.id ? "Updated" : "Shot logged");
}
function chooser() {
  showSheet(`<div class="panel"><div class="grab"></div>
    <div class="head"><h2>Log</h2><button type="button" class="x" data-close aria-label="Close">${icon("close")}</button></div>
    <div class="choose">
      <button class="qbtn" data-log="shot">${icon("shot")}<span>Shot</span></button>
      <button class="qbtn" data-log="weight">${icon("weight")}<span>Weight</span></button>
      <button class="qbtn" data-log="checkin">${icon("checkin")}<span>Check-in</span></button></div></div>`);
}
function moreMenu() {
  showSheet(`<div class="panel"><div class="grab"></div>
    <div class="head"><h2>More</h2><button type="button" class="x" data-close aria-label="Close">${icon("close")}</button></div>
    <ul class="menu">
      <li><a href="#history" data-close>${icon("history")}History</a></li>
      <li><a href="#settings" data-close>${icon("settings")}Settings</a></li>
      <li><button data-log="weight">${icon("weight")}Log weight</button></li>
      <li><button data-log="checkin">${icon("checkin")}Daily check-in</button></li>
    </ul></div>`);
}

// ---------- events ----------
document.addEventListener("click", (ev) => {
  const el = ev.target.closest("button, a, li[data-edit]");
  if (!el) { if (ev.target.id === "sheet") closeSheet(); return; }
  if (el.matches("a[data-close]")) { const h = el.getAttribute("href"); closeSheet(); setTimeout(() => { location.hash = h; }, 0); ev.preventDefault(); return; }
  if (el.matches("[data-close]")) return closeSheet();
  if (el.matches("[data-add]")) { ev.preventDefault(); return chooser(); }
  if (el.matches("[data-more]")) { ev.preventDefault(); return moreMenu(); }
  if (el.dataset.log) {
    const inSheet = !$("#sheet").hidden;
    if (inSheet) { $("#sheet").hidden = true; }
    let id = el.dataset.id;
    if (el.dataset.log === "checkin" && !id) {
      const today = checkins().filter((c) => dayKey(new Date(c.at)) === dayKey(new Date())).pop();
      if (today) id = today.id;
    }
    return openSheet(el.dataset.log, id);
  }
  if (el.dataset.edit) { const e = S.entries.find((x) => x.id === el.dataset.edit); return e && openSheet(e.kind, e.id); }
  if (el.matches("[data-del]")) {
    const id = el.closest("form").dataset.id;
    if (confirm("Delete this entry?")) { deleteEntry(id); closeSheet(); toast("Deleted"); }
    return;
  }
  const sev = el.closest("[data-sev]");
  if (sev && el.classList.contains("chip")) { // none → mild → moderate → strong → none
    const lv = (+el.dataset.l + 1) % 4;
    el.dataset.l = lv; el.className = `chip sev${lv}`;
    el.textContent = el.dataset.v + (lv ? ` · ${SEV[lv]}` : "");
    return;
  }
  const pick = el.closest("[data-pick]");
  if (pick && (el.classList.contains("chip") || el.classList.contains("opt"))) {
    const was = el.classList.contains("on");
    pick.querySelectorAll(".chip, .opt").forEach((c) => c.classList.remove("on"));
    if (!was || pick.dataset.pick === "dose_mg" || pick.dataset.pick === "site") el.classList.add("on");
    if (pick.dataset.pick === "dose_mg" && $("#syr")) $("#syr").innerHTML = syringe(+el.dataset.v);
    if (pick.dataset.pick === "site") pick.querySelectorAll(".opt span").forEach((s) => { s.style.color = ""; });
    return;
  }
  if (el.closest("[data-multi]") && el.classList.contains("opt")) { el.classList.toggle("on"); return; }
  if (el.dataset.rg) { range = el.dataset.rg; return render(); }
  if (el.dataset.hk) { histKind = el.dataset.hk; return render(); }
});
document.addEventListener("submit", (ev) => {
  ev.preventDefault();
  const f = ev.target;
  if (f.id === "logform") return submitLog(f);
  if (f.id === "shotform") return submitShot(f);
  if (f.id === "setform") {
    const fd = new FormData(f), num = (k) => (fd.get(k) === "" ? null : +fd.get(k));
    const ft = num("ft"), inch = num("in");
    const unitNow = fd.get("unit");
    const conv = (v) => (v == null ? null : +(unitNow === "kg" ? v * 2.20462 : v).toFixed(2));
    saveSettings({
      med: fd.get("med") || "Tirzepatide", interval: num("interval") || 7, unit: unitNow,
      vial_mg_ml: num("vial_mg_ml"), plan_dose: num("plan_dose"), plan_date: fd.get("plan_date") || null,
      height_in: ft ? ft * 12 + (inch || 0) : null,
      start_weight: conv(num("start_weight")), goal: conv(num("goal")), start_date: fd.get("start_date") || null,
      sites: [...f.querySelectorAll('[data-multi="sites"] .opt.on')].map((c) => c.dataset.v),
    });
    toast("Saved");
  }
});
document.addEventListener("keydown", (ev) => { if (ev.key === "Escape") { closeSheet(); hideTip(); } });
// data-tip: hover with a mouse, tap on touch; tapping anywhere else hides it
function tipFor(el) {
  hideTip();
  const r = el.getBoundingClientRect();
  el.classList.add("tipon");
  showTip(el.dataset.tip, r.left + r.width / 2, r.top);
}
document.addEventListener("pointerover", (ev) => { const el = ev.target.closest("[data-tip]"); if (el && ev.pointerType === "mouse") tipFor(el); });
document.addEventListener("pointerout", (ev) => { const el = ev.target.closest("[data-tip]"); if (el && ev.pointerType === "mouse" && !el.contains(ev.relatedTarget)) hideTip(); });
document.addEventListener("pointerdown", (ev) => {
  const el = ev.target.closest("[data-tip]");
  if (el) return tipFor(el);
  if (!ev.target.closest(".scrub")) hideTip();
});
window.addEventListener("scroll", () => { if (!tipEl.hidden) hideTip(); }, { passive: true });
window.addEventListener("popstate", () => closeSheet(true));
const ROUTES = ["today", "trends", "sites", "history", "settings"];
// #route or #route?log=shot (manifest shortcuts); #progress is the old name of #trends
function readHash() {
  let [r, q] = location.hash.slice(1).split("?");
  if (r === "progress") r = "trends";
  const log = new URLSearchParams(q || "").get("log");
  if (log && ["shot", "weight", "checkin"].includes(log)) { history.replaceState(null, "", "#" + (r || "today")); setTimeout(() => openSheet(log), 0); }
  return ROUTES.includes(r) ? r : "today";
}
window.addEventListener("hashchange", () => { route = readHash(); closeSheet(true); render(); window.scrollTo(0, 0); });
window.addEventListener("online", flush);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") pull(); });
let rz, lastW = innerWidth;
window.addEventListener("resize", () => { if (innerWidth === lastW) return; lastW = innerWidth; clearTimeout(rz); rz = setTimeout(render, 150); });

// ---------- boot ----------
function boot() {
  const tab = (r, l) => `<a href="#${r}" data-r="${r}">${icon(r)}<span>${l}</span></a>`;
  $("#nav").innerHTML = tab("today", "Today") + tab("trends", "Trends")
    + `<a href="#" class="add" data-add aria-label="Log">${icon("plus")}</a>`
    + tab("sites", "Sites") + `<a href="#" data-more>${icon("more")}<span>More</span></a>`;
  loadLocal(); route = readHash(); render(); syncBadge(); pull();
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
}
boot();
