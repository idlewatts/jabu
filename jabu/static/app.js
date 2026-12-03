/* Jabu front end: one file, no build step. State lives in memory + localStorage; writes go
   through a queue so logging works offline and syncs when the server is reachable again. */
"use strict";

// ---------- constants ----------
const DOSES = [2.5, 5, 7.5, 10, 12.5, 15];
const SITES = ["Abdomen L", "Abdomen R", "Thigh L", "Thigh R", "Arm L", "Arm R"];
const EFFECTS = ["Nausea", "Constipation", "Diarrhea", "Heartburn", "Burps", "Fatigue", "Headache",
                 "Food noise", "Site reaction", "Vomiting"];
const FEEL = ["Rough", "Meh", "Okay", "Good", "Great"];
const ENERGY = ["Drained", "Low", "Normal", "Good", "High"];
const APPETITE = ["None", "Low", "Some", "Normal", "Hungry"];
// Tirzepatide label PK: half-life ~5 days, peak ~24 h (8-72 h), ~80% bioavailable (subcutaneous).
const PK = { half: 120, tmax: 24, F: 0.8 };
const DAY = 864e5;
const LS = { cache: "jabu.cache.v1", queue: "jabu.queue.v1" };

const I = {
  today: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/>',
  progress: '<path d="M3 3v18h18"/><path d="m7 15 4-4 3 3 6-6"/>',
  history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/>',
  settings: '<path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="18" r="2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  shot: '<path d="m18 2 4 4M17 7l3-3M19 9 8.7 19.3a2.4 2.4 0 0 1-3.4 0l-.6-.6a2.4 2.4 0 0 1 0-3.4L15 5"/><path d="m9 11 4 4M5 19l-3 3M14 4l6 6"/>',
  weight: '<rect x="3" y="3" width="18" height="18" rx="5"/><path d="M8 9.5a5 5 0 0 1 8 0"/><path d="m12 11 1.5-2.5"/>',
  checkin: '<circle cx="12" cy="12" r="9"/><path d="M8.5 14.5s1.3 1.8 3.5 1.8 3.5-1.8 3.5-1.8"/><path d="M9 9.5h.01M15 9.5h.01"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
};
const icon = (k) => `<svg class="ni" viewBox="0 0 24 24" aria-hidden="true">${I[k]}</svg>`;

// ---------- state ----------
let S = { user: "", settings: {}, entries: [] };
let queue = [];
let signedOut = false;
let route = "today";
let range = "3m";
let histKind = "all";
const charts = [];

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
const fmtDay = (d) => d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
const fmtShort = (d) => d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
const fmtTime = (d) => d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
const kg = () => settings().unit === "kg";
const toUnit = (lb) => (kg() ? lb / 2.20462 : lb);
const fromUnit = (v) => (kg() ? v * 2.20462 : v);
const w1 = (lb) => (lb == null ? "–" : toUnit(lb).toFixed(1));
const unit = () => (kg() ? "kg" : "lb");
const mg = (d) => `${+d} mg`;
const sign = (v, digits = 1) => (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toFixed(digits);
function relDays(ms) {
  const a = new Date(); a.setHours(0, 0, 0, 0);
  const b = new Date(ms); b.setHours(0, 0, 0, 0);
  return Math.round((b - a) / DAY);
}
function toast(msg) {
  const el = document.createElement("div");
  el.className = "toast"; el.textContent = msg;
  document.body.append(el); setTimeout(() => el.remove(), 2200);
}

const byKind = (k) => S.entries.filter((e) => e.kind === k).sort((a, b) => t(a) - t(b));
const shots = () => byKind("shot");
const weights = () => byKind("weight");
const checkins = () => byKind("checkin");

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
// Sites in the rotation (Settings → Injection sites); all six when none are picked.
const rotation = () => { const on = settings().sites; return Array.isArray(on) && on.length ? SITES.filter((s) => on.includes(s)) : SITES; };
function nextSite() {
  const sh = shots(), sites = rotation();
  const lastUse = Object.fromEntries(sites.map((s) => [s, -1]));
  sh.forEach((s, i) => { if (s.data.site in lastUse) lastUse[s.data.site] = i; });
  const lastSite = sh.length ? sh[sh.length - 1].data.site : null;
  // the site used least recently (never-used first, in list order), never the one used last time
  const pool = sites.length > 1 ? sites.filter((s) => s !== lastSite) : sites;
  return [...pool].sort((a, b) => lastUse[a] - lastUse[b])[0];
}
// Week of treatment, counting the week of the start date (or first shot) as week 1.
function treatmentWeek() {
  const st = settings(), first = shots()[0];
  const start = st.start_date ? new Date(st.start_date + "T00:00").getTime() : first ? t(first) : null;
  if (start == null) return null;
  const a = new Date(start); a.setHours(0, 0, 0, 0);
  return Math.max(1, Math.floor((Date.now() - a) / (7 * DAY)) + 1);
}
function weightStats() {
  const ws = weights(), st = settings();
  if (!ws.length) return null;
  const first = ws[0], last = ws[ws.length - 1];
  const start = +st.start_weight || +first.data.weight;
  const cur = +last.data.weight;
  const lost = start - cur;
  const startMs = st.start_date ? new Date(st.start_date + "T00:00").getTime() : (shots()[0] ? t(shots()[0]) : t(first));
  const weeks = Math.max((t(last) - startMs) / (7 * DAY), 0);
  const recent = slope(ws.filter((e) => t(e) >= t(last) - 28 * DAY)); // lb/week, last 4 weeks
  const bmi = st.height_in ? (703 * cur) / (st.height_in * st.height_in) : null;
  const prev = ws.length > 1 ? +ws[ws.length - 2].data.weight : null;
  return { start, cur, lost, pct: (lost / start) * 100, weeks, perWeek: weeks >= 1 ? lost / weeks : null,
           recent, bmi, prev, last, goal: +st.goal || null };
}
function slope(list) {
  if (list.length < 2) return null;
  const xs = list.map((e) => t(e) / (7 * DAY)), ys = list.map((e) => +e.data.weight);
  const mx = xs.reduce((a, b) => a + b) / xs.length, my = ys.reduce((a, b) => a + b) / ys.length;
  let num = 0, den = 0;
  xs.forEach((x, i) => { num += (x - mx) * (ys[i] - my); den += (x - mx) ** 2; });
  return den ? num / den : null;
}
// periods of constant dose: [{dose, from, to}]
function dosePeriods(endMs = Date.now()) {
  const out = [];
  for (const s of shots()) {
    const d = +s.data.dose_mg;
    if (!out.length || out[out.length - 1].dose !== d) {
      if (out.length) out[out.length - 1].to = t(s);
      out.push({ dose: d, from: t(s), to: endMs, n: 0 });
    }
    out[out.length - 1].n++;
  }
  return out;
}
const doseRank = (d) => { const i = DOSES.indexOf(+d); return i < 0 ? Math.min(5, Math.floor(+d / 2.5) - 1) : i; };
const doseAlpha = (d) => 0.05 + doseRank(d) * 0.035; // sequential: one hue, more dose = stronger
const doseFill = (d, a = doseAlpha(d)) => `rgb(229 138 196 / ${a})`;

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
  charts.splice(0).forEach((c) => c.destroy());
  document.querySelectorAll(".nav a[data-r]").forEach((a) => a.classList.toggle("on", a.dataset.r === route));
  const v = $("#view");
  v.innerHTML = { today: viewToday, progress: viewProgress, history: viewHistory, settings: viewSettings }[route]();
  if (route === "today") drawWeek($("#wk"));
  if (route === "progress") {
    const [from, to] = rangeBounds();
    drawWeight($("#wchart"), from, to);
    drawLevel($("#lchart"), from, to);
  }
}

function statCell(l, v, s = "", cls = "", tag = "") {
  return `<div class="stat ${cls}"><div class="l">${l}${tag ? `<span class="tag">${tag}</span>` : ""}</div><div class="v">${v}</div><div class="s">${s}</div></div>`;
}

function doseCell() {
  const p = dosePeriods().pop();
  if (!p) return statCell("Dose", "–", "No shots yet");
  const wk = Math.floor((Date.now() - p.from) / (7 * DAY)) + 1;
  return statCell("Dose", `${+p.dose}<small>mg</small>`, `week ${wk} at this dose · ${p.n} shot${p.n > 1 ? "s" : ""}`);
}
function viewToday() {
  const ss = shotStatus(), ws = weightStats(), st = settings();
  let due = statCell("Next shot", "–", "No shots yet");
  if (ss) {
    const d = ss.days, when = new Date(ss.due);
    const v = d === 0 ? "Today" : d === 1 ? "Tomorrow" : d < 0 ? `${-d}d late` : `in ${d}d`;
    const wk = treatmentWeek();
    due = statCell("Next shot", v, `${fmtDay(when)} · ${mg(ss.last.data.dose_mg)}`, d <= 0 ? (d < 0 ? "late" : "due") : "", wk ? `Week ${wk}` : "");
  }
  const wcell = ws
    ? statCell("Weight", `${w1(ws.cur)}<small>${unit()}</small>`,
        ws.prev != null ? `${sign(toUnit(ws.cur - ws.prev))} since last` : fmtShort(new Date(ws.last.at)))
    : statCell("Weight", "–", "Log a weigh-in");
  const lost = ws && ws.lost
    ? statCell("Lost", `${w1(ws.lost)}<small>${unit()}</small>`, `${ws.pct.toFixed(1)}%${ws.perWeek != null ? ` · ${toUnit(ws.perWeek).toFixed(1)}/wk` : ""}`)
    : statCell("Lost", "–", ws ? "Since start" : "");
  const today = checkins().filter((c) => dayKey(new Date(c.at)) === dayKey(new Date())).pop();

  const recent = [...S.entries].sort((a, b) => t(b) - t(a)).slice(0, 6);
  return `
  <div class="card stats">${due}${wcell}${lost}${doseCell()}</div>
  <div class="quick">
    <button class="qbtn" data-log="shot">${icon("shot")} Shot ${ss ? `<span class="q2">${esc(nextSite())}</span>` : ""}</button>
    <button class="qbtn" data-log="weight">${icon("weight")} Weight</button>
    <button class="qbtn" data-log="checkin" ${today ? `data-id="${today.id}"` : ""}>${icon("checkin")} ${today ? "Today" : "Check-in"} ${today ? `<span class="q2">${FEEL[today.data.feeling - 1] || "edit"}</span>` : ""}</button>
  </div>
  <div class="grid cols-2">
    ${weekCard()}
    <div class="card"><div class="card-head"><h2>Recent</h2><a href="#history" class="small">All</a></div>
      ${recent.length ? `<ul class="rows">${recent.map(rowHTML).join("")}</ul>` : `<div class="empty">Nothing logged yet. Start with your last shot and a weigh-in.</div>`}</div>
  </div>`;
}

function describe(e) {
  const d = e.data;
  if (e.kind === "shot") return { t: `${mg(d.dose_mg)}${d.site ? ` · ${d.site}` : ""}`, d: d.notes || "Shot" };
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
  const fx = (d.side_effects || []).join(", ");
  return { t: `${d.feeling ? FEEL[d.feeling - 1] : "Check-in"}${fx ? ` · ${fx}` : ""}`, d: [bits.join(" · "), d.notes].filter(Boolean).join(" — ") || "Check-in" };
}
function rowHTML(e, withDay = true) {
  const x = describe(e), at = new Date(e.at);
  const when = withDay ? `${relDays(at) === 0 ? "Today" : relDays(at) === -1 ? "Yesterday" : fmtShort(at)}` : fmtTime(at);
  return `<li class="tap" data-edit="${e.id}"><span class="ic ${e.kind}">${icon(e.kind)}</span>
    <div class="main"><div class="t">${esc(x.t)}</div><div class="d">${esc(x.d)}</div></div><span class="when">${when}</span></li>`;
}

function viewHistory() {
  const list = [...S.entries].filter((e) => histKind === "all" || e.kind === histKind).sort((a, b) => t(b) - t(a));
  const groups = [];
  for (const e of list) {
    const k = dayKey(new Date(e.at));
    if (!groups.length || groups[groups.length - 1].k !== k) groups.push({ k, d: new Date(e.at), items: [] });
    groups[groups.length - 1].items.push(e);
  }
  const seg = [["all", "All"], ["shot", "Shots"], ["weight", "Weight"], ["checkin", "Check-ins"]]
    .map(([k, l]) => `<button data-hk="${k}" class="${histKind === k ? "on" : ""}">${l}</button>`).join("");
  return `<div class="card"><div class="card-head"><h2>History</h2><div class="seg">${seg}</div></div>
    ${groups.length ? groups.map((g) => `<div class="day">${fmtDay(g.d)}</div><ul class="rows">${g.items.map((e) => rowHTML(e, false)).join("")}</ul>`).join("")
      : `<div class="empty">Nothing here yet.</div>`}</div>`;
}

function rangeBounds() {
  const all = S.entries.map(t);
  const first = all.length ? Math.min(...all) : Date.now() - 30 * DAY;
  const back = { "1m": 30, "3m": 91, "6m": 182, "1y": 365 }[range];
  const from = back ? Math.max(Date.now() - back * DAY, first - DAY) : first - DAY;
  return [from, Date.now() + DAY];
}

function viewProgress() {
  const ws = weightStats();
  const seg = [["1m", "1M"], ["3m", "3M"], ["6m", "6M"], ["1y", "1Y"], ["all", "All"]]
    .map(([k, l]) => `<button data-rg="${k}" class="${range === k ? "on" : ""}">${l}</button>`).join("");
  const stats = ws ? `<div class="card stats" style="--n:5">
      ${statCell("Start", `${w1(ws.start)}<small>${unit()}</small>`, ws.bmi ? `BMI ${((703 * ws.start) / settings().height_in ** 2).toFixed(1)}` : "")}
      ${statCell("Now", `${w1(ws.cur)}<small>${unit()}</small>`, ws.bmi ? `BMI ${ws.bmi.toFixed(1)}` : fmtShort(new Date(ws.last.at)))}
      ${statCell("Lost", `${w1(ws.lost)}<small>${unit()}</small>`, `${ws.pct.toFixed(1)}% in ${Math.round(ws.weeks)} wk`)}
      ${statCell("Pace", ws.recent != null ? `${sign(toUnit(ws.recent))}<small>${unit()}/wk</small>` : "–", "last 4 weeks")}
      ${statCell("To goal", ws.goal ? `${w1(Math.max(ws.cur - ws.goal, 0))}<small>${unit()}</small>` : "–",
        ws.goal ? (ws.recent < 0 && ws.cur > ws.goal ? `~${Math.ceil((ws.cur - ws.goal) / -ws.recent)} wk at this pace` : `goal ${w1(ws.goal)}`) : "Set a goal in Settings")}
    </div>` : "";

  // by dose
  const periods = dosePeriods();
  const wl = weights();
  const ci = checkins();
  const byDose = periods.map((p) => {
    const inP = wl.filter((w) => t(w) >= p.from && t(w) < p.to + DAY);
    const before = [...wl].reverse().find((w) => t(w) <= p.from + DAY) || inP[0];
    const after = inP[inP.length - 1];
    const change = before && after && after !== before ? after.data.weight - before.data.weight : null;
    const wk = (Math.min(p.to, Date.now()) - p.from) / (7 * DAY);
    const feels = ci.filter((c) => t(c) >= p.from && t(c) < p.to).map((c) => +c.data.feeling).filter(Boolean);
    const fx = {};
    ci.filter((c) => t(c) >= p.from && t(c) < p.to).forEach((c) => (c.data.side_effects || []).forEach((s) => (fx[s] = (fx[s] || 0) + 1)));
    const top = Object.entries(fx).sort((a, b) => b[1] - a[1])[0];
    return { ...p, change, wk, feel: feels.length ? feels.reduce((a, b) => a + b) / feels.length : null, top: top ? top[0] : "" };
  }).reverse();

  // side effects in range
  const [from] = rangeBounds();
  const inRange = ci.filter((c) => t(c) >= from);
  const fx = {};
  inRange.forEach((c) => (c.data.side_effects || []).forEach((s) => (fx[s] = (fx[s] || 0) + 1)));
  const fxRows = Object.entries(fx).sort((a, b) => b[1] - a[1]);
  const maxFx = fxRows.length ? fxRows[0][1] : 1;

  return `
  <div class="card-head" style="margin:0"><h2>Progress</h2><div class="seg">${seg}</div></div>
  ${stats}
  <div class="card"><div class="card-head"><h2>Weight</h2><span class="dim small">shaded by dose</span></div>
    ${wl.length ? `<div id="wchart" class="chart"></div>` : `<div class="empty">Log a few weigh-ins to see the trend.</div>`}</div>
  <div class="grid cols-2">
    <div class="card"><div class="card-head"><h2>By dose</h2></div>
      ${byDose.length ? `<table class="tbl"><tr><th>Dose</th><th class="num">Weeks</th><th class="num">Change</th><th class="num">Feeling</th><th>Most common</th></tr>
        ${byDose.map((r) => `<tr><td><span class="dose-dot" style="background:${doseFill(r.dose, 0.25 + doseRank(r.dose) * 0.13)}"></span>${mg(r.dose)}</td>
          <td class="num">${r.wk.toFixed(r.wk < 10 ? 1 : 0)}</td><td class="num">${r.change != null ? sign(toUnit(r.change)) : "–"}</td>
          <td class="num">${r.feel != null ? r.feel.toFixed(1) : "–"}</td><td class="dim">${esc(r.top) || "–"}</td></tr>`).join("")}</table>`
        : `<div class="empty">Shows once you log shots.</div>`}</div>
    <div class="card"><div class="card-head"><h2>Side effects</h2><span class="dim small">days, of ${inRange.length} check-ins</span></div>
      ${fxRows.length ? fxRows.map(([k, n]) => `<div class="barrow"><span>${esc(k)}</span><span class="bar"><i style="width:${(n / maxFx) * 100}%"></i></span><span class="right">${n}</span></div>`).join("")
        : `<div class="empty">${inRange.length ? "None logged in this range." : "Check in to track how you feel."}</div>`}</div>
  </div>
  <div class="card"><div class="card-head"><h2>Medication level</h2><span class="dim small">estimate, mg</span></div>
    ${shots().length ? `<div id="lchart" class="chart sm"></div>` : `<div class="empty">Shows once you log shots.</div>`}</div>`;
}

function viewSettings() {
  const st = settings();
  const ft = st.height_in ? Math.floor(st.height_in / 12) : "", inch = st.height_in ? Math.round(st.height_in % 12) : "";
  return `<div class="card"><div class="card-head"><h2>Settings</h2><span class="dim small">${esc(S.user || "")}</span></div>
  <form class="set" id="setform">
    <div class="row2">
      <label class="field"><span>Medication</span><input name="med" value="${esc(st.med)}" placeholder="Tirzepatide"></label>
      <label class="field"><span>Days between shots</span><input name="interval" type="number" min="1" max="30" value="${st.interval}"></label>
    </div>
    <div class="row2">
      <label class="field"><span>Units</span><select name="unit"><option value="lb" ${st.unit === "lb" ? "selected" : ""}>Pounds</option><option value="kg" ${st.unit === "kg" ? "selected" : ""}>Kilograms</option></select></label>
      <label class="field"><span>Height <span>ft / in</span></span><div class="row2"><input name="ft" type="number" min="3" max="8" value="${ft}" placeholder="ft"><input name="in" type="number" min="0" max="11" value="${inch}" placeholder="in"></div></label>
    </div>
    <div class="row2">
      <label class="field"><span>Starting weight <span>${unit()}</span></span><input name="start_weight" type="number" step="0.1" value="${st.start_weight ? toUnit(st.start_weight).toFixed(1) : ""}" placeholder="first weigh-in"></label>
      <label class="field"><span>Goal weight <span>${unit()}</span></span><input name="goal" type="number" step="0.1" value="${st.goal ? toUnit(st.goal).toFixed(1) : ""}"></label>
    </div>
    <label class="field"><span>Start date</span><input name="start_date" type="date" value="${esc(st.start_date || "")}"></label>
    <div class="field"><span>Injection sites <span>in your rotation</span></span>
      <div class="sites" data-multi="sites">${SITES.map((s) => `<button type="button" class="chip ${rotation().includes(s) ? "on" : ""}" data-v="${s}">${s}</button>`).join("")}</div>
      <div class="note">Next shot suggests the site you used longest ago, never the same one twice in a row.${shots().length ? ` Next up: <b class="hi">${esc(nextSite())}</b>.` : ""}</div></div>
    <div><button class="btn primary">Save</button></div>
  </form></div>
  <div class="card"><div class="card-head"><h2>Data</h2></div>
    <div class="chips"><a class="btn" href="/api/export.csv" download>Export CSV</a></div>
    <div class="note">${S.entries.length} entries · ${queue.length ? `${queue.length} waiting to sync` : "all synced"}</div></div>`;
}

// ---------- charts ----------
const axisStyle = { stroke: "#9F97B8", grid: { stroke: "#262142", width: 1 }, ticks: { show: false }, font: "11px Inter, sans-serif" };
function tooltip(fmt) {
  let tip;
  return { hooks: {
    init: (u) => { tip = document.createElement("div"); tip.className = "tip"; tip.hidden = true; u.over.append(tip); },
    setCursor: (u) => {
      const i = u.cursor.idx;
      if (i == null || u.cursor.left < 0) { tip.hidden = true; return; }
      const html = fmt(u, i);
      if (!html) { tip.hidden = true; return; }
      tip.hidden = false; tip.innerHTML = html;
      tip.style.left = Math.min(Math.max(u.cursor.left, 60), u.over.clientWidth - 60) + "px";
      tip.style.top = u.cursor.top + "px";
    },
  } };
}
function sized(el, opts, data) {
  const u = new uPlot({ ...opts, width: el.clientWidth, height: el.clientHeight }, data, el);
  charts.push(u);
  return u;
}
function xAxis() {
  return { ...axisStyle, size: 26, space: 60, values: (u, ticks) => ticks.map((v) => fmtShort(new Date(v * 1000))) };
}

function drawWeight(el, from, to) {
  if (!el) return;
  const ws = weights().filter((w) => t(w) >= from - DAY);
  const xs = ws.map((w) => t(w) / 1000), ys = ws.map((w) => +toUnit(w.data.weight).toFixed(1));
  const goal = settings().goal ? toUnit(settings().goal) : null;
  const periods = dosePeriods(to);
  const vals = ys.concat(goal && goal > Math.min(...ys) - 15 ? [goal] : []);
  const lo = Math.floor(Math.min(...vals) - 2), hi = Math.ceil(Math.max(...vals) + 2);
  sized(el, {
    padding: [10, 6, 0, 0],
    scales: { x: { time: true, range: [from / 1000, to / 1000] }, y: { range: [lo, hi] } },
    axes: [xAxis(), { ...axisStyle, size: 40 }],
    legend: { show: false },
    cursor: { points: { size: 9, fill: "#72C6D6", stroke: "#1C1830", width: 2 }, y: false, drag: { x: false, y: false } },
    series: [{}, { stroke: "#72C6D6", width: 2, points: { show: ys.length < 60, size: 6, fill: "#72C6D6", stroke: "#1C1830", width: 2 } }],
    hooks: { drawClear: [(u) => {
      const { ctx, bbox } = u;
      ctx.save();
      for (const p of periods) {
        const x0 = Math.max(u.valToPos(p.from / 1000, "x", true), bbox.left), x1 = Math.min(u.valToPos(p.to / 1000, "x", true), bbox.left + bbox.width);
        if (x1 <= x0) continue;
        ctx.fillStyle = doseFill(p.dose); ctx.fillRect(x0, bbox.top, x1 - x0, bbox.height);
        if (x1 - x0 > 34 * devicePixelRatio) {
          ctx.fillStyle = "#9F97B8"; ctx.font = `${11 * devicePixelRatio}px Inter, sans-serif`;
          ctx.fillText(`${p.dose} mg`, x0 + 5 * devicePixelRatio, bbox.top + 13 * devicePixelRatio);
        }
      }
      if (goal) {
        const y = u.valToPos(goal, "y", true);
        if (y > bbox.top && y < bbox.top + bbox.height) {
          ctx.strokeStyle = "#9F97B8"; ctx.setLineDash([4 * devicePixelRatio, 4 * devicePixelRatio]); ctx.lineWidth = devicePixelRatio;
          ctx.beginPath(); ctx.moveTo(bbox.left, y); ctx.lineTo(bbox.left + bbox.width, y); ctx.stroke();
          ctx.setLineDash([]); ctx.fillStyle = "#9F97B8";
          ctx.fillText("goal", bbox.left + bbox.width - 30 * devicePixelRatio, y - 4 * devicePixelRatio);
        }
      }
      ctx.restore();
    }] },
    plugins: [tooltip((u, i) => {
      const w = ws[i]; if (!w) return "";
      const p = periods.find((p) => t(w) >= p.from && t(w) < p.to);
      return `${ys[i].toFixed(1)} ${unit()}<span class="dim">${fmtDay(new Date(w.at))}${p ? ` · ${p.dose} mg` : ""}</span>`;
    })],
  }, [xs, ys]);
}

function drawLevel(el, from, to, mini = false) {
  if (!el) return;
  const sh = shots();
  if (!sh.length) { el.outerHTML = `<div class="empty">Log a shot to see this.</div>`; return; }
  const step = Math.max(3, Math.round((to - from) / 36e5 / 400)) * 36e5;
  const xs = [], past = [], future = [], nowMs = Date.now();
  for (let ms = from; ms <= to; ms += step) {
    const v = +level(ms, sh).toFixed(2);
    xs.push(ms / 1000);
    past.push(ms <= nowMs ? v : null);
    future.push(ms >= nowMs - step ? v : null);
  }
  const peak = Math.max(...past.filter((v) => v != null), ...future.filter((v) => v != null), 1);
  sized(el, {
    padding: [8, 6, 0, 0],
    scales: { x: { time: true }, y: { range: [0, Math.ceil(peak * 1.15)] } },
    axes: [xAxis(), { ...axisStyle, size: 34 }],
    legend: { show: false },
    cursor: { points: { size: 8, fill: "#E58AC4", stroke: "#1C1830", width: 2 }, y: false, drag: { x: false, y: false } },
    series: [{},
      { stroke: "#E58AC4", width: 2, fill: "rgb(229 138 196 / .12)", points: { show: false } },
      { stroke: "#E58AC4", width: 1.5, dash: [5, 4], points: { show: false } }],
    hooks: { draw: [(u) => {
      const { ctx, bbox } = u, x = u.valToPos(nowMs / 1000, "x", true);
      if (x < bbox.left || x > bbox.left + bbox.width) return;
      ctx.save(); ctx.strokeStyle = "#9F97B8"; ctx.lineWidth = devicePixelRatio; ctx.setLineDash([2 * devicePixelRatio, 3 * devicePixelRatio]);
      ctx.beginPath(); ctx.moveTo(x, bbox.top); ctx.lineTo(x, bbox.top + bbox.height); ctx.stroke();
      ctx.setLineDash([]); ctx.fillStyle = "#9F97B8"; ctx.font = `${11 * devicePixelRatio}px Inter, sans-serif`;
      ctx.fillText("now", x + 4 * devicePixelRatio, bbox.top + 11 * devicePixelRatio); ctx.restore();
    }] },
    plugins: [tooltip((u, i) => {
      const v = past[i] ?? future[i]; if (v == null) return "";
      const d = new Date(xs[i] * 1000);
      return `${v.toFixed(1)} mg<span class="dim">${fmtDay(d)} ${fmtTime(d)}${xs[i] * 1000 > nowMs ? " · projected" : ""}</span>`;
    })],
  }, [xs, past, future]);
}

// ---------- this week (Today) ----------
// Mon 00:00 .. next Mon 00:00, local time.
function weekBounds(ms = Date.now()) {
  const d = new Date(ms); d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  const from = d.getTime(), e = new Date(d); e.setDate(e.getDate() + 7);
  return [from, e.getTime()];
}
// The next shot as planned (same dose, on its due date, or now if late), if it falls inside the week.
function plannedShot(weekEnd) {
  const ss = shotStatus();
  if (!ss) return null;
  const at = Math.max(ss.due, Date.now());
  return at < weekEnd ? { at: new Date(at).toISOString(), data: { dose_mg: ss.last.data.dose_mg }, planned: true } : null;
}
function weekSeries() {
  const [from, to] = weekBounds(), nowMs = Date.now(), sh = shots(), plan = plannedShot(to);
  const withPlan = plan ? [...sh, plan] : sh;
  const step = 36e5, xs = [], on = [], proj = [], all = [];
  for (let ms = from; ms <= to; ms += step) {
    xs.push(ms / 1000);
    const a = level(ms, sh), p = level(ms, withPlan);
    on.push(ms <= nowMs ? +a.toFixed(2) : null);
    proj.push(ms >= nowMs - step ? +p.toFixed(2) : null);
    all.push(ms <= nowMs ? a : p);
  }
  // most recent peak: last local max at or before now; else the first projected one
  const maxima = [];
  for (let i = 1; i < all.length - 1; i++)
    if (all[i] >= all[i - 1] && all[i] > all[i + 1] && all[i] > 0.05) maxima.push({ i, v: all[i], ms: xs[i] * 1000 });
  let peak = maxima.filter((m) => m.ms <= nowMs).pop() || null; // last real peak, never a projected one
  if (!peak && sh.length) { // the peak happened before this week: find it after the last real shot
    const ls = t(sh[sh.length - 1]);
    for (let ms = ls; ms <= Math.min(nowMs, ls + 4 * DAY); ms += step) {
      const v = level(ms, sh);
      if (!peak || v > peak.v) peak = { i: null, v, ms };
    }
  }
  return { from, to, nowMs, xs, on, proj, all, peak, plan };
}
function weekEffects(from) {
  return [...Array(7)].map((_, k) => {
    const d0 = new Date(from); d0.setDate(d0.getDate() + k);
    const key = dayKey(d0), set = new Set(), cis = checkins().filter((c) => dayKey(new Date(c.at)) === key);
    cis.forEach((c) => (c.data.side_effects || []).forEach((x) => set.add(x)));
    return { d: d0, fx: [...set], logged: cis.length > 0, future: d0.getTime() > Date.now(), today: key === dayKey(new Date()) };
  });
}
function weekCard() {
  if (!shots().length) return `<div class="card"><div class="card-head"><h2>This week</h2></div><div class="empty">Log a shot to see your week.</div></div>`;
  const [from, to] = weekBounds(), plan = plannedShot(to), now = level(Date.now());
  const days = weekEffects(from);
  const heat = days.map((x) => {
    const n = x.fx.length, lvl = Math.min(n, 3);
    const tip = x.future ? "" : !x.logged ? "No check-in" : n ? x.fx.join(", ") : "No side effects";
    return `<div class="hd h${x.future ? "f" : x.logged ? lvl : "x"} ${x.today ? "today" : ""}" title="${esc(fmtDay(x.d))}: ${esc(tip)}">
      <span>${x.d.toLocaleDateString(undefined, { weekday: "short" })}</span></div>`;
  }).join("");
  const planNote = plan ? ` Projection assumes your next ${mg(plan.data.dose_mg)} shot ${new Date(plan.at) - Date.now() < 36e5 ? "today" : `on ${new Date(plan.at).toLocaleDateString(undefined, { weekday: "long" })}`}.` : "";
  return `<div class="card week"><div class="card-head"><h2>This week</h2>
      <div class="nowbig" title="Estimated ${esc(settings().med.toLowerCase())} on board now">${now.toFixed(1)}<small>mg now</small></div></div>
    <div id="wk" class="chart sm"></div>
    <div class="heat">${heat}</div>
    <div class="legend"><span><i class="ln"></i>Est. on board</span><span><i class="ln dash"></i>Projected</span><span><i class="sq"></i>Side effects</span></div>
    <div class="note">Estimate from your logged doses (half-life ~5 days, peak ~1 day).${planNote}</div></div>`;
}
function drawWeek(el) {
  if (!el) return;
  const W = weekSeries(), dpr = devicePixelRatio;
  const top = Math.max(...W.all, W.peak ? W.peak.v : 0, 1);
  const label = (ctx, x, y, text, align) => {
    ctx.font = `600 ${11.5 * dpr}px Inter, sans-serif`; ctx.textAlign = align; ctx.textBaseline = "bottom";
    const w = ctx.measureText(text).width, px = align === "right" ? x - w - 6 * dpr : align === "center" ? x - w / 2 - 6 * dpr : x - 6 * dpr;
    ctx.fillStyle = "rgb(20 17 31 / .85)"; ctx.fillRect(px, y - 17 * dpr, w + 12 * dpr, 16 * dpr);
    ctx.fillStyle = "#F3EEFB"; ctx.fillText(text, x, y - 2.5 * dpr);
  };
  const dot = (ctx, x, y) => { ctx.beginPath(); ctx.arc(x, y, 3.5 * dpr, 0, 7); ctx.fillStyle = "#E58AC4"; ctx.fill();
    ctx.lineWidth = 2 * dpr; ctx.strokeStyle = "#1C1830"; ctx.stroke(); };
  sized(el, {
    padding: [22, 6, 6, 0],
    scales: { x: { time: true, range: [W.from / 1000, W.to / 1000] }, y: { range: [0, Math.ceil(top * 1.2)] } },
    axes: [{ show: false }, { ...axisStyle, size: 30, space: 30 }],
    legend: { show: false },
    cursor: { points: { size: 8, fill: "#E58AC4", stroke: "#1C1830", width: 2 }, y: false, drag: { x: false, y: false } },
    series: [{},
      { stroke: "#E58AC4", width: 2, fill: "rgb(229 138 196 / .14)", points: { show: false } },
      { stroke: "#E58AC4", width: 1.5, dash: [5, 4], points: { show: false } }],
    hooks: {
      drawClear: [(u) => { // day columns, today tinted
        const { ctx, bbox } = u; ctx.save();
        for (let k = 0; k <= 7; k++) {
          const x = Math.round(bbox.left + (bbox.width * k) / 7);
          ctx.fillStyle = "#262142"; ctx.fillRect(x, bbox.top, dpr, bbox.height);
        }
        const k = Math.floor((W.nowMs - W.from) / DAY);
        ctx.fillStyle = "rgb(229 138 196 / .06)";
        ctx.fillRect(bbox.left + (bbox.width * k) / 7, bbox.top, bbox.width / 7, bbox.height);
        ctx.restore();
      }],
      draw: [(u) => {
        const { ctx, bbox } = u; ctx.save();
        const nx = u.valToPos(W.nowMs / 1000, "x", true);
        ctx.strokeStyle = "#9F97B8"; ctx.lineWidth = dpr; ctx.setLineDash([2 * dpr, 3 * dpr]);
        ctx.beginPath(); ctx.moveTo(nx, bbox.top); ctx.lineTo(nx, bbox.top + bbox.height); ctx.stroke(); ctx.setLineDash([]);
        if (W.peak) {
          const txt = `Peak ${W.peak.v.toFixed(1)}`;
          if (W.peak.ms >= W.from) {
            const x = u.valToPos(W.peak.ms / 1000, "x", true), y = u.valToPos(W.peak.v, "y", true);
            dot(ctx, x, y);
            const al = x < bbox.left + 40 * dpr ? "left" : x > bbox.left + bbox.width - 40 * dpr ? "right" : "center";
            label(ctx, al === "left" ? x + 6 * dpr : al === "right" ? x - 6 * dpr : x, y - 6 * dpr, txt, al);
          } else {
            label(ctx, bbox.left + 6 * dpr, bbox.top + 2 * dpr, `${txt} · ${new Date(W.peak.ms).toLocaleDateString(undefined, { weekday: "short" })}`, "left");
          }
        }
        const ev = W.all[W.all.length - 1], ex = bbox.left + bbox.width, ey = u.valToPos(ev, "y", true);
        dot(ctx, ex - 2 * dpr, ey);
        label(ctx, ex - 8 * dpr, ey - 6 * dpr, `Sun ${ev.toFixed(1)}`, "right");
        ctx.restore();
      }],
    },
    plugins: [tooltip((u, i) => {
      const v = W.on[i] ?? W.proj[i]; if (v == null) return "";
      const d = new Date(W.xs[i] * 1000);
      return `${v.toFixed(1)} mg<span class="dim">${fmtDay(d)} ${fmtTime(d)}${W.xs[i] * 1000 > W.nowMs ? " · projected" : ""}</span>`;
    })],
  }, [W.xs, W.on, W.proj]);
}

// ---------- log sheet ----------
function openSheet(kind, id) {
  const e = id ? S.entries.find((x) => x.id === id) : null;
  const d = e ? e.data : {};
  const at = e ? new Date(e.at) : new Date();
  const title = { shot: "Shot", weight: "Weight", checkin: "Check-in" }[kind];
  let body = "";
  if (kind === "shot") {
    const last = shots().pop(), sugg = nextSite();
    const dose = d.dose_mg ?? (last ? last.data.dose_mg : 2.5);
    body = `
      <div class="field"><span>Dose</span><div class="chips" data-pick="dose_mg">${DOSES.map((v) => `<button type="button" class="chip ${+dose === v ? "on" : ""}" data-v="${v}">${v} mg</button>`).join("")}</div></div>
      <div class="field"><span>Site ${!e && last ? `<span>last: ${esc(last.data.site || "–")}</span>` : ""}</span>
        <div class="sites" data-pick="site">${SITES.map((s) => `<button type="button" class="chip ${(d.site || (!e && sugg)) === s ? "on" : ""} ${!e && s === sugg ? "sugg" : ""}" data-v="${s}">${s}</button>`).join("")}</div></div>`;
  } else if (kind === "weight") {
    const last = weights().pop();
    const v = d.weight ? toUnit(d.weight).toFixed(1) : last ? toUnit(last.data.weight).toFixed(1) : "";
    body = `<label class="field"><span>Weight <span>${unit()}</span></span><input class="big" name="weight" type="number" inputmode="decimal" step="0.1" min="50" max="900" value="${v}" required></label>`;
  } else {
    const scale = (name, labels) => `<div class="scale" data-pick="${name}">${labels.map((l, i) => `<button type="button" class="chip ${d[name] === i + 1 ? "on" : ""}" data-v="${i + 1}">${l}</button>`).join("")}</div>`;
    body = `
      <div class="field"><span>Feeling</span>${scale("feeling", FEEL)}</div>
      <div class="field"><span>Energy</span>${scale("energy", ENERGY)}</div>
      <div class="field"><span>Appetite</span>${scale("appetite", APPETITE)}</div>
      <div class="field"><span>Side effects</span><div class="chips" data-multi="side_effects">${EFFECTS.map((s) => `<button type="button" class="chip ${(d.side_effects || []).includes(s) ? "on" : ""}" data-v="${s}">${s}</button>`).join("")}</div></div>
      <div class="row2"><label class="field"><span>Protein <span>g</span></span><input name="protein_g" type="number" inputmode="numeric" min="0" max="500" value="${d.protein_g ?? ""}"></label>
        <label class="field"><span>Water <span>oz</span></span><input name="water_oz" type="number" inputmode="numeric" min="0" max="500" value="${d.water_oz ?? ""}"></label></div>`;
  }
  const sheet = $("#sheet");
  sheet.innerHTML = `<form class="panel" id="logform" data-kind="${kind}" ${e ? `data-id="${e.id}"` : ""}>
    <div class="grab"></div>
    <div class="head"><h2>${e ? "Edit " + title.toLowerCase() : title}</h2><button type="button" class="x" data-close aria-label="Close">${icon("close")}</button></div>
    ${body}
    <div class="row2 wn"><label class="field"><span>When</span><input name="at" type="datetime-local" value="${inputDT(at)}" required></label>
      <label class="field"><span>Notes</span><input name="notes" value="${esc(d.notes || "")}" placeholder="optional"></label></div>
    <div class="foot">${e ? `<button type="button" class="btn danger" data-del>Delete</button>` : ""}<button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Save</button></div>
  </form>`;
  sheet.hidden = false;
  history.pushState({ sheet: 1 }, "");
  const big = $("input.big", sheet);
  if (big && !e) setTimeout(() => big.select(), 50);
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
  form.querySelectorAll("[data-multi]").forEach((g) => { data[g.dataset.multi] = [...g.querySelectorAll(".chip.on")].map((c) => c.dataset.v); });
  for (const [k, v] of fd) {
    if (k === "at" || v === "") continue;
    data[k] = k === "notes" ? v.trim() : +v;
  }
  if (!data.notes) delete data.notes;
  if (kind === "weight") data.weight = +fromUnit(data.weight).toFixed(2);
  if (kind === "shot" && !data.dose_mg) { toast("Pick a dose"); return; }
  const id = form.dataset.id || uid();
  saveEntry({ id, kind, at: localISO(new Date(fd.get("at"))), data });
  closeSheet();
  toast(form.dataset.id ? "Updated" : `${({ shot: "Shot", weight: "Weight", checkin: "Check-in" })[kind]} logged`);
}
function chooser() {
  const sheet = $("#sheet");
  sheet.innerHTML = `<div class="panel"><div class="grab"></div>
    <div class="head"><h2>Log</h2><button type="button" class="x" data-close aria-label="Close">${icon("close")}</button></div>
    <div class="quick">
      <button class="qbtn" data-log="shot">${icon("shot")} Shot</button>
      <button class="qbtn" data-log="weight">${icon("weight")} Weight</button>
      <button class="qbtn" data-log="checkin">${icon("checkin")} Check-in</button></div></div>`;
  sheet.hidden = false;
  history.pushState({ sheet: 1 }, "");
}

// ---------- events ----------
document.addEventListener("click", (ev) => {
  const el = ev.target.closest("button, a, li[data-edit]");
  if (!el) { if (ev.target.id === "sheet") closeSheet(); return; }
  if (el.matches("[data-close]")) return closeSheet();
  if (el.matches("[data-add]")) { ev.preventDefault(); return chooser(); }
  if (el.dataset.log) {
    const inSheet = !$("#sheet").hidden;
    if (inSheet) { $("#sheet").hidden = true; if (history.state?.sheet) history.replaceState(null, ""); }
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
  const pick = el.closest("[data-pick]");
  if (pick && el.classList.contains("chip")) { // single choice; tapping the chosen one clears it (except dose)
    const was = el.classList.contains("on");
    pick.querySelectorAll(".chip").forEach((c) => c.classList.remove("on"));
    if (!was || pick.dataset.pick === "dose_mg") el.classList.add("on");
    return;
  }
  if (el.closest("[data-multi]") && el.classList.contains("chip")) { el.classList.toggle("on"); return; }
  if (el.dataset.rg) { range = el.dataset.rg; return render(); }
  if (el.dataset.hk) { histKind = el.dataset.hk; return render(); }
});
document.addEventListener("submit", (ev) => {
  ev.preventDefault();
  const f = ev.target;
  if (f.id === "logform") return submitLog(f);
  if (f.id === "setform") {
    const fd = new FormData(f), num = (k) => (fd.get(k) === "" ? null : +fd.get(k));
    const ft = num("ft"), inch = num("in");
    const unitNow = fd.get("unit");
    const conv = (v) => (v == null ? null : +(unitNow === "kg" ? v * 2.20462 : v).toFixed(2));
    saveSettings({
      med: fd.get("med").trim() || "Tirzepatide", interval: num("interval") || 7, unit: unitNow,
      height_in: ft ? ft * 12 + (inch || 0) : null,
      start_weight: conv(num("start_weight")), goal: conv(num("goal")), start_date: fd.get("start_date") || null,
      sites: [...f.querySelectorAll('[data-multi="sites"] .chip.on')].map((c) => c.dataset.v),
    });
    toast("Saved");
  }
});
document.addEventListener("keydown", (ev) => { if (ev.key === "Escape") closeSheet(); });
window.addEventListener("popstate", () => closeSheet(true));
// #route or #route?log=shot (manifest shortcuts)
function readHash() {
  const [r, q] = location.hash.slice(1).split("?");
  const log = new URLSearchParams(q || "").get("log");
  if (log && ["shot", "weight", "checkin"].includes(log)) { history.replaceState(null, "", "#" + (r || "today")); setTimeout(() => openSheet(log), 0); }
  return ["today", "progress", "history", "settings"].includes(r) ? r : "today";
}
window.addEventListener("hashchange", () => { route = readHash(); closeSheet(true); render(); window.scrollTo(0, 0); });
window.addEventListener("online", flush);
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") pull(); });
let rz; window.addEventListener("resize", () => { clearTimeout(rz); rz = setTimeout(render, 150); });

// ---------- boot ----------
function boot() {
  const nav = [["today", "Today"], ["progress", "Progress"], ["history", "History"], ["settings", "Settings"]]
    .map(([r, l]) => `<a href="#${r}" data-r="${r}">${icon(r)}<span class="nl">${l}</span></a>`).join("")
    + `<a href="#" class="add" data-add>${icon("plus")}<span class="nl">Log</span></a>`;
  $("#nav").innerHTML = nav;
  loadLocal(); route = readHash(); render(); syncBadge(); pull();
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
}
boot();
