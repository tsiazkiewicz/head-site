"use strict";
// Head dashboard and manual. Static page: all data is read from the private repo head-data
// through the GitHub API with a token the user saves in this browser.
const OWNER = "tsiazkiewicz", DATA_REPO = "head-data";
const KIND = { "nightly-job": "Nightly", "weekly-job": "Weekly", "on-demand": "On demand", "event": "On event", "app": "App", "data-store": "Data" };
const view = document.getElementById("view");

// ---------- helpers ----------
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const short = (s, n) => s.length > n ? s.slice(0, n - 1) + "…" : s;
function getToken() { try { return localStorage.getItem("head.token") || ""; } catch (e) { return ""; } }
function setToken(t) { try { t ? localStorage.setItem("head.token", t) : localStorage.removeItem("head.token"); } catch (e) { } }

async function gh(path, asJson) {
  const token = getToken();
  if (!token) throw new Error("NO_TOKEN");
  const r = await fetch(`https://api.github.com/repos/${OWNER}/${DATA_REPO}/contents/${path}`, {
    cache: "no-store",
    headers: { Authorization: `Bearer ${token}`, Accept: asJson ? "application/vnd.github+json" : "application/vnd.github.raw+json" }
  });
  if (!r.ok) {
    let detail = ""; try { detail = (await r.json()).message || ""; } catch (e) { }
    if (r.status === 401 || r.status === 403) throw new Error(`BAD_TOKEN|${r.status}|${detail}`);
    if (r.status === 404) throw new Error(`MISSING|${path}|${detail}`);
    throw new Error(`HTTP|${r.status}|${detail}`);
  }
  return asJson ? r.json() : r.text();
}
// Write calls (notebook). Need a token with Contents: read and write, and Actions: read and write for the button.
async function ghApi(url, opts) {
  const token = getToken();
  if (!token) throw new Error("NO_TOKEN");
  const r = await fetch(`https://api.github.com/repos/${OWNER}/${DATA_REPO}/${url}`, Object.assign({ cache: "no-store" }, opts, {
    headers: Object.assign({ Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json" }, (opts && opts.headers) || {})
  }));
  if (!r.ok) {
    let detail = ""; try { detail = (await r.json()).message || ""; } catch (e) { }
    if (r.status === 401 || r.status === 403 || (r.status === 404 && url.startsWith("actions/"))) throw new Error(`NO_WRITE|${r.status}|${detail}`);
    throw new Error(`HTTP|${r.status}|${detail}`);
  }
  return r.status === 204 ? null : r.json();
}
const b64 = str => { const bytes = new TextEncoder().encode(str); let bin = ""; bytes.forEach(b => bin += String.fromCharCode(b)); return btoa(bin); };
async function putFile(path, text, message) {
  return ghApi(`contents/${path}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message, content: b64(text) }) });
}
async function loadRegistry() {
  const [areasTxt, listing] = await Promise.all([gh("registry/areas.json"), gh("registry/features", true)]);
  const areas = JSON.parse(areasTxt).areas.sort((a, b) => a.order - b.order);
  const files = listing.filter(f => f.name.endsWith(".json"));
  const feats = await Promise.all(files.map(async f => JSON.parse(await gh("registry/features/" + f.name))));
  return { areas, feats };
}
async function loadHistory() {
  try { return (await gh("history.jsonl")).split("\n").filter(Boolean).map(l => JSON.parse(l)); } catch (e) { return []; }
}
function problem(e) {
  const m = String(e.message || e), [code, a, b] = m.split("|");
  if (code === "NO_TOKEN") return `<div class="notice">No access token saved yet. Open <a href="#/settings">Settings</a> and paste your token.</div>`;
  if (code === "BAD_TOKEN") return `<div class="notice err">GitHub answered ${esc(a)}: ${esc(b || "no details")}.<br>The token may be expired, mistyped, or missing the Contents permission. Check it in <a href="#/settings">Settings</a>.</div>`;
  if (code === "MISSING") return `<div class="notice err">GitHub could not find ${esc(a)}${b ? " (" + esc(b) + ")" : ""}. For a private repository this also happens when the token does not include head-data. Check the token\u2019s repository access.</div>`;
  if (code === "NO_WRITE") return `<div class="notice err">GitHub refused the change (${esc(a)}: ${esc(b || "no details")}). Saving notes needs a token with Contents: Read and write; the Process button also needs Actions: Read and write. Update it in <a href="#/settings">Settings</a>.</div>`;
  if (code === "HTTP") return `<div class="notice err">GitHub answered ${esc(a)}: ${esc(b || "no details")}.</div>`;
  return `<div class="notice err">Could not load data: ${esc(m)}</div>`;
}

// ---------- diagrams ----------
const NW = 210, NH = 46;
function nodeSvg(f, x, y, ghost, areaName) {
  const cls = ghost ? "ghost" : f.status;
  const label = ghost ? `${areaName} · ${KIND[f.kind] || f.kind}` : (KIND[f.kind] || f.kind);
  return `<a href="#/manual/${esc(f.area)}/${esc(f.id)}"><g class="node ${cls}" transform="translate(${x},${y})">
    <rect width="${NW}" height="${NH}" rx="12"/>
    <text x="12" y="19">${esc(short(f.name, 27))}</text>
    <text class="k" x="12" y="35">${esc(label)}</text></g></a>`;
}
function defs() {
  return `<defs><marker id="arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z"/></marker></defs>`;
}
function overviewSvg(areas, feats) {
  const AW = 250, GAP = 22, COLS = 3, HEAD = 54, CH = 52;
  const boxes = areas.map(a => ({ a, fs: feats.filter(f => f.area === a.id).sort((x, y) => x.name.localeCompare(y.name)) }));
  boxes.forEach(b => b.h = HEAD + Math.max(b.fs.length, 1) * CH + 10);
  const rows = []; boxes.forEach((b, i) => { (rows[Math.floor(i / COLS)] = rows[Math.floor(i / COLS)] || []).push(b); });
  let y = 0, out = "";
  rows.forEach(r => {
    const rh = Math.max(...r.map(b => b.h));
    r.forEach((b, c) => {
      const x = c * (AW + GAP);
      out += `<g class="area"><a href="#/manual/${esc(b.a.id)}"><rect x="${x}" y="${y}" width="${AW}" height="${rh}" rx="18"/>
        <text class="t" x="${x + 16}" y="${y + 26}">${esc(b.a.name)}</text>
        <text class="s" x="${x + 16}" y="${y + 43}">${b.fs.length} ${b.fs.length === 1 ? "feature" : "features"}</text></a></g>`;
      if (!b.fs.length) out += `<text class="area s" x="${x + 16}" y="${y + HEAD + 24}" fill="currentColor" style="fill:var(--text2);font-size:12px">Nothing defined yet</text>`;
      b.fs.forEach((f, i) => { out += nodeSvg(f, x + (AW - NW) / 2, y + HEAD + i * CH, false); });
    });
    y += rh + GAP;
  });
  const W = COLS * AW + (COLS - 1) * GAP, H = y - GAP;
  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" role="img" aria-label="Overview of all areas and features">${defs()}${out}</svg>`;
}
function areaSvg(area, feats) {
  const mine = feats.filter(f => f.area === area.id);
  const ids = new Set(mine.map(f => f.id));
  const ghosts = new Map();
  feats.forEach(f => {
    if (ids.has(f.id)) return;
    const touches = f.depends_on.some(d => ids.has(d)) || mine.some(m => m.depends_on.includes(f.id));
    if (touches) ghosts.set(f.id, f);
  });
  const all = [...mine, ...ghosts.values()];
  const byId = new Map(all.map(f => [f.id, f]));
  const memo = new Map();
  const level = id => {
    if (memo.has(id)) return memo.get(id);
    memo.set(id, 0);
    const ds = byId.get(id).depends_on.filter(d => byId.has(d));
    const l = ds.length ? 1 + Math.max(...ds.map(level)) : 0;
    memo.set(id, l); return l;
  };
  all.forEach(f => level(f.id));
  const cols = [];
  all.sort((a, b) => a.name.localeCompare(b.name)).forEach(f => { (cols[memo.get(f.id)] = cols[memo.get(f.id)] || []).push(f); });
  const CW = NW + 70, RH = NH + 26, pos = new Map();
  const maxRows = Math.max(...cols.map(c => (c || []).length), 1);
  cols.forEach((c, ci) => (c || []).forEach((f, ri) => {
    const off = (maxRows - c.length) * RH / 2;
    pos.set(f.id, { x: ci * CW, y: off + ri * RH });
  }));
  let edges = "", nodes = "";
  all.forEach(f => f.depends_on.forEach(d => {
    if (!pos.has(d)) return;
    const a = pos.get(d), b = pos.get(f.id);
    const x1 = a.x + NW, y1 = a.y + NH / 2, x2 = b.x, y2 = b.y + NH / 2, dx = (x2 - x1) / 2;
    edges += `<path class="edge" d="M${x1} ${y1} C${x1 + dx} ${y1} ${x2 - dx} ${y2} ${x2 - 2} ${y2}" marker-end="url(#arr)"/>`;
  }));
  all.forEach(f => {
    const p = pos.get(f.id), isGhost = !ids.has(f.id);
    const an = isGhost ? (feats.length && areaName(f.area)) : "";
    nodes += nodeSvg(f, p.x, p.y, isGhost, an);
  });
  const W = Math.max(cols.length, 1) * CW - 70, H = maxRows * RH - 26;
  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" role="img" aria-label="Features of ${esc(area.name)} and how they depend on each other">${defs()}${edges}${nodes}</svg>`;
}
let AREA_NAMES = {};
const areaName = id => AREA_NAMES[id] || id;

// ---------- pages ----------
const LEGEND = `<div class="legend"><span>Live</span><span class="planned">Planned</span><span class="paused">Paused</span><span class="ghost">Belongs to another area</span></div>`;

async function pageManualOverview() {
  const { areas, feats } = await loadRegistry();
  AREA_NAMES = Object.fromEntries(areas.map(a => [a.id, a.name]));
  const live = feats.filter(f => f.status === "live").length;
  view.innerHTML = `<div class="label">Manual</div><h1>How the system fits together</h1>
    <p class="muted">${feats.length} features in ${areas.length} areas, ${live} of them live. This page is generated from the registry, so it always matches what exists. Click an area or a feature to open it.</p>
    <div class="diagram">${overviewSvg(areas, feats)}</div>${LEGEND}
    <h2>Areas</h2><div class="grid">${areas.map(a => `<div class="card"><h3><a href="#/manual/${esc(a.id)}">${esc(a.name)}</a></h3><p class="muted" style="margin:0">${esc(a.summary)}</p></div>`).join("")}</div>`;
}
async function pageManualArea(areaId, featureId) {
  const [{ areas, feats }, hist] = await Promise.all([loadRegistry(), loadHistory()]);
  AREA_NAMES = Object.fromEntries(areas.map(a => [a.id, a.name]));
  const area = areas.find(a => a.id === areaId);
  if (!area) { view.innerHTML = `<div class="notice err">No area called "${esc(areaId)}". <a href="#/manual">Back to the overview</a></div>`; return; }
  const mine = feats.filter(f => f.area === areaId).sort((a, b) => a.name.localeCompare(b.name));
  const link = id => { const f = feats.find(x => x.id === id); return f ? `<a href="#/manual/${esc(f.area)}/${esc(f.id)}">${esc(f.name)}</a>` : esc(id); };
  const list = v => Array.isArray(v) ? v.map(esc).join(", ") : esc(v);
  const impl = o => Object.entries(o || {}).map(([k, v]) => `${esc(k.replace(/_/g, " "))}: ${list(v)}`).join("<br>");
  const section = f => {
    const rows = [
      ["Trigger", esc(f.trigger)],
      ["Reads", f.reads.length ? list(f.reads) : "—"],
      ["Writes", f.writes.length ? list(f.writes) : "—"],
      ["Depends on", f.depends_on.length ? f.depends_on.map(link).join(", ") : "—"],
      ["Needed by", feats.filter(x => x.depends_on.includes(f.id)).map(x => link(x.id)).join(", ") || "—"],
      ["Implemented by", Object.keys(f.implemented_by || {}).length ? impl(f.implemented_by) : "not built yet"],
      ["Rules and settings", f.config ? esc([].concat(f.config).join(", ")) : "—"],
      ["How to test", esc(f.test)]
    ];
    if (f.note) rows.push(["Note", esc(f.note)]);
    const h = hist.filter(x => x.feature === f.id);
    if (h.length) rows.push(["History", `<ul class="history">${h.map(x => `<li>${esc(x.date)}: ${esc(x.change)}</li>`).join("")}</ul>`]);
    const pill = f.status === "live" ? "ok" : f.status === "paused" ? "stale" : "none";
    return `<section class="card feature" id="f-${esc(f.id)}"><div class="head"><div><div class="label">${esc(KIND[f.kind] || f.kind)}</div><h3>${esc(f.name)}</h3></div><span class="pill ${pill}">${esc(f.status)}</span></div>
      <p style="margin:6px 0 0">${esc(f.summary)}</p><table class="kv">${rows.map(r => `<tr><td>${r[0]}</td><td>${r[1]}</td></tr>`).join("")}</table></section>`;
  };
  view.innerHTML = `<div class="crumbs"><a href="#/manual">Manual</a> / ${esc(area.name)}</div><h1>${esc(area.name)}</h1><p class="muted">${esc(area.summary)}</p>
    ${mine.length ? `<div class="diagram">${areaSvg(area, feats)}</div>${LEGEND}<p class="muted" style="font-size:14px">An arrow means the feature on the left is needed by the one on the right.</p>
    <h2>Features</h2>${mine.map(section).join("")}` : `<div class="notice">Nothing is defined for this area yet.</div>`}`;
  if (featureId) { const el = document.getElementById("f-" + featureId); if (el) el.scrollIntoView(); }
}

// ---------- agenda ----------
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
function todayWarsaw() { return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Warsaw" }).format(new Date()); }
function addDays(ymd, n) { const [y, m, d] = ymd.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); }
function ruleHits(rule, ymd) {
  const [y, m, d] = ymd.split("-").map(Number), wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  if (rule.type === "weekly") return wd === rule.weekday;
  if (rule.type === "monthly-nth-weekday") return wd === rule.weekday && Math.ceil(d / 7) === rule.nth;
  return false;
}
async function loadJson(path, fallback) {
  try { return JSON.parse(await gh(path)); } catch (e) { if (String(e.message).startsWith("MISSING|")) return fallback; throw e; }
}
function eventsOn(ymd, rules, events) {
  const list = [...rules.filter(r => ruleHits(r, ymd)), ...events.filter(e => e.date === ymd)];
  return list.sort((a, b) => (a.time || "").localeCompare(b.time || ""));
}
const evHtml = e => `<div class="row"><div>${e.time ? `<span class="muted">${esc(e.time)}</span> ` : ""}${esc(e.title)}${e.note ? `<div class="muted" style="font-size:13px">${esc(e.note)}</div>` : ""}</div></div>`;
function dayLabel(ymd, today) {
  const [y, m, d] = ymd.split("-").map(Number), wd = DAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${ymd === today ? "Today" : ymd === addDays(today, 1) ? "Tomorrow" : wd}, ${wd.slice(0, 3)} ${d}.${String(m).padStart(2, "0")}`;
}

// ---------- projects ----------
const PSTATE = { active: "Active", idea: "Idea", paused: "Paused", done: "Done" };
const PORDER = { active: 0, idea: 1, paused: 2, done: 3 };
async function loadProjects() { return ((await loadJson("data/projects.json", { projects: [] })).projects || []).slice().sort((a, b) => (PORDER[a.status] ?? 9) - (PORDER[b.status] ?? 9)); }
function projectBlock(p, all) {
  const steps = (p.next || []).slice(0, all ? 99 : 2);
  return `<div class="row" style="align-items:flex-start"><div><strong>${esc(p.name)}</strong>${p.summary && all ? `<div class="muted" style="font-size:14px">${esc(p.summary)}</div>` : ""}
    ${steps.length ? `<ul style="margin:6px 0 0 18px;padding:0">${steps.map(x => `<li>${esc(x)}</li>`).join("")}</ul>` : `<div class="muted" style="font-size:14px">No next step noted.</div>`}</div>
    <span class="pill ${p.status === "active" ? "ok" : "none"}">${esc(PSTATE[p.status] || p.status)}</span></div>`;
}
async function pageProjects() {
  const list = await loadProjects();
  view.innerHTML = `<div class="label">Projects</div><h1>Projects</h1><div class="card">${list.length ? list.map(p => projectBlock(p, true)).join("") : `<p class="muted" style="margin:0">No projects yet.</p>`}</div>
    <p class="muted" style="font-size:14px">To add or change a project, tell Claude. Data file: data/projects.json.</p>`;
}

function reportHtml(r) {
  if (!r) return `<p class="muted" style="margin:0">No report yet. The first one is written on a Sunday night.</p>`;
  const trig = Object.entries(r.by_trigger || {}).map(([k, v]) => `${esc(k)}: ${v}`).join(", ");
  const line = (label, items) => items && items.length ? `<div style="margin-top:8px"><span class="muted">${label}</span> ${items.map(esc).join(", ")}</div>` : "";
  const c = r.cards || {};
  return `<div class="muted" style="font-size:14px">Week ending ${esc(r.week_ending)}</div>
    <div style="margin-top:6px"><strong>${r.logged ?? 0}</strong> items logged${trig ? ` <span class="muted">(${trig})</span>` : ""}</div>
    ${line("New words and phrases:", r.terms)}${line("Grammar concepts:", r.grammar_concepts)}${line("Came back:", r.came_back)}
    <div class="muted" style="font-size:14px;margin-top:8px">Cards: ${c.made ?? 0} made, ${c.waiting ?? 0} waiting, ${c.needs_review ?? 0} need review</div>
    ${r.summary ? `<p style="margin:10px 0 0">${esc(r.summary)}</p>` : ""}`;
}
async function pageDashboard() {
  const [{ areas, feats }, statusTxt, rec, one] = await Promise.all([loadRegistry(), gh("status.json").catch(e => { if (String(e.message).startsWith("MISSING|")) return "{}"; throw e; }), loadJson("data/recurring.json", { rules: [] }), loadJson("data/events.json", { events: [] })]);
  const projects = await loadProjects();
  const rep = await loadJson("data/english-report.json", null);
  const notebookOn = feats.some(f => f.id === "notebook" && f.status === "live");
  const nb = notebookOn ? await loadNotes(20).catch(() => null) : null;
  const nbWaiting = nb ? nb.notes.filter(n => (n.state || "new") === "new").length : 0;
  const repOn = feats.some(f => f.id === "english-report" && f.status === "live");
  const trackerOn = feats.some(f => f.id === "project-tracker" && f.status === "live");
  const today = todayWarsaw(), rules = rec.rules || [], events = one.events || [];
  const agendaOn = feats.some(f => f.id === "agenda" && f.status === "live");
  const todayHtml = eventsOn(today, rules, events).map(evHtml).join("") || `<p class="muted" style="margin:0">Nothing planned.</p>`;
  const weekHtml = [1, 2, 3, 4, 5, 6].map(n => addDays(today, n)).map(d => ({ d, list: eventsOn(d, rules, events) })).filter(x => x.list.length)
    .map(x => `<div class="label" style="margin-top:12px">${esc(dayLabel(x.d, today))}</div>${x.list.map(evHtml).join("")}`).join("") || `<p class="muted" style="margin:0">Nothing planned for the next six days.</p>`;
  const status = (JSON.parse(statusTxt || "{}").jobs) || {};
  const jobs = feats.filter(f => f.kind === "nightly-job" || f.kind === "weekly-job").sort((a, b) => a.name.localeCompare(b.name));
  const now = Date.now();
  const when = iso => new Date(iso).toLocaleString("en-GB", { timeZone: "Europe/Warsaw", dateStyle: "medium", timeStyle: "short" });
  const row = f => {
    const s = status[f.id];
    let pill = `<span class="pill none">no report yet</span>`, extra = "";
    if (f.status !== "live") pill = `<span class="pill none">not built</span>`;
    else if (s) {
      const limit = (f.kind === "weekly-job" ? 9 * 24 : 36) * 3600e3;
      const stale = !s.finished || now - new Date(s.finished).getTime() > limit;
      if (s.state === "fail") pill = `<span class="pill fail">FAILED</span>`;
      else if (stale) pill = `<span class="pill stale">no recent run</span>`;
      else pill = `<span class="pill ok">OK</span>`;
      extra = `<div class="muted" style="font-size:13px">${s.finished ? esc(when(s.finished)) : ""}${s.message ? " · " + esc(s.message) : ""}</div>`;
    }
    return `<div class="row"><div><a href="#/manual/${esc(f.area)}/${esc(f.id)}">${esc(f.name)}</a>${extra}</div>${pill}</div>`;
  };
  const soon = n => `<p class="muted" style="margin:0">Not built yet. ${esc(n)}</p>`;
  view.innerHTML = `<div class="label">Dashboard</div><h1>Today</h1>
    <div class="grid">
      <div class="card"><div class="label">System status</div>${jobs.length ? jobs.map(row).join("") : soon("")}</div>
      <div class="card"><div class="label">Today’s agenda</div>${agendaOn ? `<div class="label" style="margin-bottom:4px">${esc(dayLabel(today, today))}</div>${todayHtml}` : soon("Planning area.")}</div>
      <div class="card"><div class="label">Coming up (next six days)</div>${agendaOn ? weekHtml : soon("Planning area.")}</div>
      <div class="card"><div class="label">Projects</div>${trackerOn ? (projects.filter(p => p.status === "active").map(p => projectBlock(p, false)).join("") || `<p class="muted" style="margin:0">No active projects.</p>`) + `<p style="margin:10px 0 0"><a href="#/projects">All projects</a></p>` : soon("Projects area.")}</div>
      ${notebookOn ? `<div class="card"><div class="label">Notebook</div><p style="margin:0">${nb ? `${nbWaiting} ${nbWaiting === 1 ? "note" : "notes"} waiting to be processed.` : "Notes could not be loaded."}</p><p style="margin:10px 0 0"><a href="#/notebook">Write a note</a></p></div>` : ""}
      <div class="card"><div class="label">English report</div>${repOn ? reportHtml(rep) : soon("Study area.")}</div>
    </div>`;
}
// ---------- notebook ----------
const NSTATE = { new: ["Waiting", "stale"], done: ["Done", "ok"], partly: ["Partly done", "stale"], "not-handled": ["Not handled", "none"] };
async function loadNotes(limit) {
  let listing;
  try { listing = await gh("data/notes", true); } catch (e) { if (String(e.message).startsWith("MISSING|")) return { all: 0, waiting: 0, notes: [] }; throw e; }
  const files = listing.filter(f => /^\d{8}-\d{6}-[a-z0-9]+\.json$/.test(f.name)).map(f => f.name).sort().reverse();
  const notes = await Promise.all(files.slice(0, limit).map(async n => { try { return JSON.parse(await gh("data/notes/" + n)); } catch (e) { return null; } }));
  return { all: files.length, notes: notes.filter(Boolean) };
}
function warsawStamp() {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Warsaw", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(new Date()).map(x => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, id: `${p.year}${p.month}${p.day}-${p.hour}${p.minute}${p.second}` };
}
const noteHtml = n => {
  const [label, cls] = NSTATE[n.state || "new"] || [n.state, "none"];
  const when = n.created ? new Date(n.created).toLocaleString("en-GB", { timeZone: "Europe/Warsaw", dateStyle: "medium", timeStyle: "short" }) : "";
  return `<div class="row" style="align-items:flex-start"><div style="min-width:0"><div class="note-text">${esc(n.text)}</div>
    <div class="muted" style="font-size:13px">${esc(when)}${n.input === "voice" ? " · dictated" : ""}${n.processed_by ? " · processed by " + esc(n.processed_by === "button" ? "the button" : "the nightly run") : ""}</div>
    ${n.result ? `<div style="font-size:14px;margin-top:4px">${esc(n.result)}</div>` : ""}</div><span class="pill ${cls}">${esc(label)}</span></div>`;
};
let dictation = null;
async function pageNotebook() {
  const { all, notes } = await loadNotes(20);
  const waiting = notes.filter(n => (n.state || "new") === "new").length;
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let lang = "en-US"; try { lang = localStorage.getItem("head.dictlang") || "en-US"; } catch (e) { }
  view.innerHTML = `<div class="label">Notebook</div><h1>Notebook</h1>
    <p class="muted">Write or dictate anything for your agenda. Notes are processed every night, or now with the button below. Rules: config/notebook.md.</p>
    <div class="card"><textarea id="ntext" rows="5" placeholder="e.g. Dentist on Thursday at 10. Buy a new judogi this week."></textarea>
      <p style="margin:12px 0 0;display:flex;flex-wrap:wrap;gap:10px;align-items:center">
        <button id="nsave">Save note</button>
        ${SR ? `<button class="sec" id="ndict">Dictate</button><select id="nlang"><option value="en-US">English</option><option value="pl-PL">Polski</option></select>` : `<span class="muted" style="font-size:14px">Voice input is not supported in this browser; use the keyboard's microphone.</span>`}
      </p><div id="nmsg"></div></div>
    <div class="card"><div class="head" style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
      <div><div class="label">Process notes now</div><div class="muted" style="font-size:14px">${waiting} waiting. Runs the same task as the nightly run, in about 1–2 minutes.</div></div>
      <button id="nrun"${waiting ? "" : " disabled"}>Process now</button></div><div id="nrunmsg"></div></div>
    <h2>Recent notes</h2><div class="card">${notes.length ? notes.map(noteHtml).join("") : `<p class="muted" style="margin:0">No notes yet.</p>`}</div>
    ${all > notes.length ? `<p class="muted" style="font-size:14px">Showing the latest ${notes.length} of ${all}.</p>` : ""}`;
  const ta = document.getElementById("ntext"), msg = document.getElementById("nmsg");
  let usedVoice = false;
  try { ta.value = localStorage.getItem("head.draft") || ""; } catch (e) { }
  ta.oninput = () => { try { localStorage.setItem("head.draft", ta.value); } catch (e) { } };
  document.getElementById("nsave").onclick = async () => {
    const text = ta.value.trim(); if (!text) return;
    const st = warsawStamp(), id = `${st.id}-${Math.random().toString(36).slice(2, 6)}`;
    const note = { id, created: new Date().toISOString(), day: st.day, text, input: usedVoice ? "voice" : "typed", state: "new", processed: null, result: "" };
    msg.innerHTML = `<p class="muted">Saving…</p>`;
    try {
      await putFile(`data/notes/${id}.json`, JSON.stringify(note, null, 2) + "\n", `Note ${id}`);
      try { localStorage.removeItem("head.draft"); } catch (e) { }
      await pageNotebook();
      document.getElementById("nmsg").innerHTML = `<div class="notice">Saved.</div>`;
    } catch (e) { msg.innerHTML = problem(e); }
  };
  if (SR) {
    const sel = document.getElementById("nlang"), btn = document.getElementById("ndict");
    sel.value = lang;
    sel.onchange = () => { try { localStorage.setItem("head.dictlang", sel.value); } catch (e) { } };
    btn.onclick = () => {
      if (dictation) { dictation.stop(); return; }
      const rec = new SR(); rec.lang = sel.value; rec.continuous = true; rec.interimResults = false;
      rec.onresult = ev => {
        for (let i = ev.resultIndex; i < ev.results.length; i++) if (ev.results[i].isFinal) {
          const t = ev.results[i][0].transcript.trim();
          if (t) { ta.value = (ta.value.trim() ? ta.value.trim() + " " : "") + t; usedVoice = true; ta.oninput(); }
        }
      };
      rec.onerror = ev => { msg.innerHTML = `<div class="notice err">Voice input stopped: ${esc(ev.error)}${ev.error === "not-allowed" ? " (allow the microphone for this site)" : ""}.</div>`; };
      rec.onend = () => { dictation = null; btn.textContent = "Dictate"; btn.classList.add("sec"); };
      rec.start(); dictation = rec; btn.textContent = "Stop"; btn.classList.remove("sec"); msg.innerHTML = "";
    };
  }
  document.getElementById("nrun").onclick = async () => {
    const out = document.getElementById("nrunmsg"), btn = document.getElementById("nrun");
    btn.disabled = true; out.innerHTML = `<p class="muted">Starting…</p>`;
    const started = Date.now();
    try {
      await ghApi("actions/workflows/process-notes.yml/dispatches", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ref: "main" }) });
      for (let i = 0; i < 40; i++) {
        await new Promise(r => setTimeout(r, 8000));
        if (!location.hash.startsWith("#/notebook")) return;
        const runs = (await ghApi("actions/workflows/process-notes.yml/runs?event=workflow_dispatch&per_page=1")).workflow_runs || [];
        const run = runs.find(x => new Date(x.created_at).getTime() >= started - 60e3);
        if (!run) { out.innerHTML = `<p class="muted">Queued…</p>`; continue; }
        if (run.status !== "completed") { out.innerHTML = `<p class="muted">Running… (${Math.round((Date.now() - started) / 1000)} s)</p>`; continue; }
        if (run.conclusion === "success") { await pageNotebook(); document.getElementById("nrunmsg").innerHTML = `<div class="notice">Done. Results are shown on each note.</div>`; }
        else out.innerHTML = `<div class="notice err">The run ended with "${esc(run.conclusion)}". <a href="${esc(run.html_url)}" target="_blank" rel="noopener">Open it on GitHub</a>.</div>`;
        return;
      }
      out.innerHTML = `<div class="notice">Still running after 5 minutes. Reload this page later.</div>`;
    } catch (e) { out.innerHTML = problem(e); btn.disabled = false; }
  };
}

function pageSettings() {
  const has = !!getToken();
  view.innerHTML = `<div class="label">Settings</div><h1>Access to your data</h1>
    <p class="muted">The page itself is public and holds no personal data. Your data sits in the private repository ${esc(DATA_REPO)} and is read with a token that stays in this browser only.</p>
    <div class="card"><div class="label">GitHub token</div>
      <p class="muted">Create a fine-grained token on GitHub for the repository ${esc(DATA_REPO)} only, with the permissions Contents: Read and write and Actions: Read and write, and paste it here. Read-only access is enough for viewing; writing notes and the Process button need the write permissions.</p>
      <input type="password" id="tok" placeholder="${has ? "A token is saved. Paste a new one to replace it." : "Paste token"}" autocomplete="off">
      <p style="margin-top:14px"><button id="save">Save and test</button> <button class="sec" id="clear">Remove token</button></p>
      <div id="msg"></div></div>`;
  document.getElementById("save").onclick = async () => {
    const v = document.getElementById("tok").value.trim(); if (v) setToken(v);
    const m = document.getElementById("msg");
    try { await gh("registry/areas.json"); m.innerHTML = `<div class="notice">Works. <a href="#/">Open the dashboard</a></div>`; } catch (e) { m.innerHTML = problem(e); }
  };
  document.getElementById("clear").onclick = () => { setToken(""); pageSettings(); };
}

// ---------- router ----------
async function route() {
  const parts = (location.hash || "#/").replace(/^#\/?/, "").split("/").filter(Boolean);
  document.querySelectorAll("nav a").forEach(a => a.classList.toggle("on", a.dataset.nav === (parts[0] || "dashboard")));
  view.innerHTML = `<p class="muted">Loading…</p>`;
  try {
    if (parts[0] === "settings") pageSettings();
    else if (parts[0] === "projects") await pageProjects();
    else if (parts[0] === "notebook") await pageNotebook();
    else if (parts[0] === "manual" && parts[1]) await pageManualArea(parts[1], parts[2]);
    else if (parts[0] === "manual") await pageManualOverview();
    else await pageDashboard();
  } catch (e) { view.innerHTML = problem(e); }
  if (dictation && parts[0] !== "notebook") { try { dictation.stop(); } catch (e) { } }
  if (!(parts[0] === "manual" && parts[2])) window.scrollTo(0, 0);
}
window.addEventListener("hashchange", route);
route();
