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

// ---------- reading head-data fast ----------
// One request lists every file of the repository with its content hash (git tree). File contents are kept in
// localStorage under their hash, which never changes for the same content, so a page only downloads the files
// that changed since the last visit. The tree is refreshed at most every 20 seconds and patched after each write.
const TREE_TTL = 20000, BLOB = "head.blob.";
let tree = null, treeAt = 0, treeLoading = null;
async function ghFetch(url, accept) {
  const token = getToken();
  if (!token) throw new Error("NO_TOKEN");
  const r = await fetch(`https://api.github.com/repos/${OWNER}/${DATA_REPO}/${url}`, { cache: "no-store", headers: { Authorization: `Bearer ${token}`, Accept: accept } });
  if (!r.ok) {
    let detail = ""; try { detail = (await r.json()).message || ""; } catch (e) { }
    if (r.status === 401 || r.status === 403) throw new Error(`BAD_TOKEN|${r.status}|${detail}`);
    if (r.status === 404) throw new Error(`MISSING|${url}|${detail}`);
    throw new Error(`HTTP|${r.status}|${detail}`);
  }
  return r;
}
// The last tree is kept in localStorage, so pages render at once from it; a fresher tree is fetched in the
// background (at most every 20 s) and the page is redrawn only if something changed.
let treeRoot = null;
try { const s = JSON.parse(localStorage.getItem("head.tree") || "null"); if (s && s.map) { tree = s.map; treeRoot = s.root; treeAt = 0; } } catch (e) { }
async function fetchTree() {
  if (treeLoading) return treeLoading;
  treeLoading = (async () => {
    const t = await (await ghFetch("git/trees/HEAD?recursive=1", "application/vnd.github+json")).json();
    const map = {}; (t.tree || []).forEach(e => { map[e.path] = { sha: e.sha, type: e.type }; });
    const changed = t.sha !== treeRoot;
    tree = map; treeRoot = t.sha; treeAt = Date.now();
    try { localStorage.setItem("head.tree", JSON.stringify({ root: t.sha, map })); } catch (e) { }
    pruneBlobs(map);
    return { map, changed };
  })();
  try { return await treeLoading; } finally { treeLoading = null; }
}
async function loadTree(force) {
  if (force || !tree) return (await fetchTree()).map;
  if (Date.now() - treeAt > TREE_TTL) fetchTree().then(r => { if (r.changed) remoteChanged(); }).catch(() => { });
  return tree;
}
// someone (the nightly jobs, another device) changed head-data: redraw the page unless you are in the middle of something
function remoteChanged() {
  if (queue.length || window.headDirty || document.activeElement && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return;
  route(true);
}
function blobGet(sha) { try { return localStorage.getItem(BLOB + sha); } catch (e) { return null; } }
function blobPut(sha, text) {
  try { localStorage.setItem(BLOB + sha, text); }
  catch (e) { try { Object.keys(localStorage).filter(k => k.startsWith(BLOB)).forEach(k => localStorage.removeItem(k)); localStorage.setItem(BLOB + sha, text); } catch (e2) { } }
}
// drop cached contents that no file uses any more (at most once an hour)
function pruneBlobs(map) {
  try {
    if (Date.now() - (+localStorage.getItem("head.pruned") || 0) < 3600000) return;
    const live = new Set(Object.values(map).map(e => e.sha));
    Object.keys(localStorage).filter(k => k.startsWith(BLOB) && !live.has(k.slice(BLOB.length))).forEach(k => localStorage.removeItem(k));
    localStorage.setItem("head.pruned", String(Date.now()));
  } catch (e) { }
}
// after a write, the new content is known: no need to download it again
function treeNote(path, sha, text) { if (tree && sha) tree[path] = { sha, type: "blob" }; if (sha && text != null) blobPut(sha, text); }
async function gh(path, asJson) {
  if (!asJson && pending[path] != null) return pending[path];
  const t = await loadTree();
  const e = t[path];
  if (asJson && e && e.type === "tree") {
    const pre = path.replace(/\/$/, "") + "/";
    const paths = new Set([...Object.keys(t), ...Object.keys(pending)]);
    return [...paths].filter(p => p.startsWith(pre) && !p.slice(pre.length).includes("/")).map(p => ({ name: p.slice(pre.length), path: p, sha: (t[p] || {}).sha, type: (t[p] || {}).type === "tree" ? "dir" : "file" }));
  }
  if (asJson) {
    const pre = path.replace(/\/$/, "") + "/", local = Object.keys(pending).filter(p => p.startsWith(pre) && !p.slice(pre.length).includes("/"));
    if (local.length) return local.map(p => ({ name: p.slice(pre.length), path: p, type: "file" }));
    throw new Error(`MISSING|${path}|`);
  }
  if (!e || e.type !== "blob") throw new Error(`MISSING|${path}|`);
  const hit = blobGet(e.sha);
  if (hit != null) return hit;
  const text = await (await ghFetch(`git/blobs/${e.sha}`, "application/vnd.github.raw+json")).text();
  blobPut(e.sha, text);
  return text;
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
  const r = await ghApi(`contents/${path}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message, content: b64(text) }) });
  if (r && r.content) treeNote(path, r.content.sha, text);
  return r;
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
// classes from the USOS timetable, shaped like one-off events (kind "class")
async function loadEvents() {
  const [one, tt, tut] = await Promise.all([loadJson("data/events.json", { events: [] }), loadJson("data/timetable.json", { events: [] }), loadJson("data/tutoring.json", null)]);
  const all = [...(one.events || []), ...(tt.events || []).map(c => ({ id: c.id, date: c.date, time: c.time, title: c.title, kind: "class", note: [c.end ? "until " + c.end : "", (c.location || "").split(",")[0]].filter(Boolean).join(" · ") || null }))];
  all.tut = tut;
  return all;
}
// a class counts as planned only when chosen (go) or attended (done)
const counts = (e, marks) => e.kind === "lesson" ? !e.cancelled : e.kind !== "class" || ["go", "done"].includes(marks[e.key]);
function eventsOn(ymd, rules, events) {
  const list = [...(events.tut && typeof lessonsOn === "function" ? lessonsOn(ymd, events.tut) : []), ...rules.filter(r => ruleHits(r, ymd)).map(r => Object.assign({}, r, { key: `${r.id}@${ymd}`, date: ymd })), ...events.filter(e => e.date === ymd).map(e => Object.assign({ key: e.id }, e))];
  return list.sort((a, b) => (a.time || "").localeCompare(b.time || ""));
}
// marks: { key: "done" } from data/agenda-marks.json; key = event id, or rule id + "@" + date for periodic items
const evHtml = (e, marks, deletable) => {
  if (e.kind === "lesson") return lessonRow(e);
  const m = marks ? marks[e.key] : null, done = m === "done", cls = e.kind === "class";
  const tick = marks ? `<input type="checkbox" class="tick" data-key="${esc(e.key)}"${cls ? " data-class" : ""}${done ? " checked" : ""} aria-label="Done">` : "";
  const go = cls && marks ? `<button class="chip${m === "go" || done ? " on" : ""}" data-go="${esc(e.key)}"${done ? " disabled" : ""}>${m === "go" || done ? "Going" : "Go?"}</button>` : "";
  return `<div class="row ev${done ? " done" : ""}${cls && !m ? " undec" : ""}"><label class="evl">${tick}<div>${e.time ? `<span class="muted">${esc(e.time)}</span> ` : ""}<span class="evt">${esc(e.title)}</span>${e.note ? `<div class="muted" style="font-size:13px">${esc(e.note)}</div>` : ""}</div></label>${go}${deletable && !cls ? `<button class="sec x" data-evdel="${esc(e.id)}" aria-label="Remove">×</button>` : ""}</div>`;
};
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
  const plan = p.plan || [], dn = plan.filter(s => s.done).length;
  return `<div class="row" style="align-items:flex-start"><div><a class="pname" href="#/projects/${esc(p.id)}"><strong>${esc(p.name)}</strong></a>${plan.length ? ` <span class="muted" style="font-size:14px">${dn}/${plan.length} steps</span>` : ""}${p.summary && all ? `<div class="muted" style="font-size:14px">${esc(p.summary)}</div>` : ""}
    ${steps.length ? `<ul style="margin:6px 0 0 18px;padding:0">${steps.map(x => `<li>${esc(x)}</li>`).join("")}</ul>` : `<div class="muted" style="font-size:14px">No next step noted.</div>`}</div>
    <span class="pill ${p.status === "active" ? "ok" : "none"}">${esc(PSTATE[p.status] || p.status)}</span></div>`;
}
async function pageProjects() {
  const list = await loadProjects();
  view.innerHTML = `<div class="label">Projects</div><h1>Projects</h1><div class="card">${list.length ? list.map(p => projectBlock(p, true)).join("") : `<p class="muted" style="margin:0">No projects yet.</p>`}</div>
    <p class="muted" style="font-size:14px">Open a project to see its plan and tick steps. To add a project or change its status, tell Claude. Data file: data/projects.json.</p>`;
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
  const [{ areas, feats }, statusTxt, rec, one] = await Promise.all([loadRegistry(), gh("status.json").catch(e => { if (String(e.message).startsWith("MISSING|")) return "{}"; throw e; }), loadJson("data/recurring.json", { rules: [] }), loadEvents().then(events => ({ events }))]);
  const projects = await loadProjects();
  const rep = await loadJson("data/english-report.json", null);
  const notebookOn = feats.some(f => f.id === "notebook" && f.status === "live");
  const nb = notebookOn ? await loadNotes(20).catch(() => null) : null;
  const nbWaiting = nb ? nb.notes.filter(n => (n.state || "new") === "new").length : 0;
  const repOn = feats.some(f => f.id === "english-report" && f.status === "live");
  const trackerOn = feats.some(f => f.id === "project-tracker" && f.status === "live");
  const today = todayWarsaw(), rules = rec.rules || [], events = one.events || [];
  const agendaOn = feats.some(f => f.id === "agenda" && f.status === "live");
  const marks = (await loadJson("data/agenda-marks.json", { marks: {} })).marks || {};
  const todayHtml = eventsOn(today, rules, events).map(e => evHtml(e, marks)).join("") || `<p class="muted" style="margin:0">Nothing planned.</p>`;
  const weekHtml = [1, 2, 3, 4, 5, 6].map(n => addDays(today, n)).map(d => ({ d, list: eventsOn(d, rules, events) })).filter(x => x.list.length)
    .map(x => `<div class="label" style="margin-top:12px">${esc(dayLabel(x.d, today))}</div>${x.list.map(e => evHtml(e, marks)).join("")}`).join("") || `<p class="muted" style="margin:0">Nothing planned for the next six days.</p>`;
  const status = (JSON.parse(statusTxt || "{}").jobs) || {};
  const jobs = feats.filter(f => f.kind === "nightly-job" || f.kind === "weekly-job" || (f.status === "live" && status[f.id])).sort((a, b) => a.name.localeCompare(b.name));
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
  const dayOn = feats.some(f => f.id === "daily-log" && f.status === "live"), weekOn = feats.some(f => f.id === "weekly-report" && f.status === "live");
  const lt = logicalToday(), wd = weekOn || dayOn ? await weekData(mondayOf(lt)).catch(() => null) : null;
  const td = wd && wd.days[lt];
  const dayCard = !dayOn ? "" : `<div class="card"><div class="label">Today’s log</div>${td ? `<p style="margin:0">${[td.wake ? "woke " + td.wake : "", td.rating ? "rating " + td.rating : "", (td.trainings || []).length ? (td.trainings || []).length + " training" : "", (td.supplements || []).length ? (td.supplements || []).length + " supplements" : ""].filter(Boolean).join(" · ") || "Started, nothing filled yet."}</p>` : `<p class="muted" style="margin:0">Nothing logged today yet.</p>`}<p style="margin:10px 0 0"><a href="#/day">Open today’s log</a></p></div>`;
  const weekCard = !weekOn || !wd ? "" : `<div class="card"><div class="label">This week</div><p style="margin:0">${wd.doneN} of ${wd.planned.length} planned items done · ${wd.trainings.length} ${wd.trainings.length === 1 ? "training" : "trainings"}</p><p style="margin:10px 0 0"><a href="#/week">Weekly report</a></p></div>`;
  if (window.HeadApp && HeadApp.checkUpdate) setTimeout(() => { try { HeadApp.checkUpdate(); } catch (e) { } }, 300);
  view.innerHTML = `<div class="label">Dashboard</div><h1>Today</h1><div id="upd"></div>
    <div class="grid">
      <div class="card"><div class="label">Today’s agenda</div>${agendaOn ? `<div class="label" style="margin-bottom:4px">${esc(dayLabel(today, today))}</div>${todayHtml}` : soon("Planning area.")}</div>
      <div class="card"><div class="label">Coming up (next six days)</div>${agendaOn ? weekHtml : soon("Planning area.")}</div>
      ${dayCard}${weekCard}
      <div class="card"><div class="label">Projects</div>${trackerOn ? (projects.filter(p => p.status === "active").map(p => projectBlock(p, false)).join("") || `<p class="muted" style="margin:0">No active projects.</p>`) + `<p style="margin:10px 0 0"><a href="#/projects">All projects</a></p>` : soon("Projects area.")}</div>
      ${notebookOn ? `<div class="card"><div class="label">Notebook</div><p style="margin:0">${nb ? `${nbWaiting} ${nbWaiting === 1 ? "note" : "notes"} waiting to be processed.` : "Notes could not be loaded."}</p><p style="margin:10px 0 0"><a href="#/notebook">Write a note</a></p></div>` : ""}
      <div class="card"><div class="label">English report</div>${repOn ? reportHtml(rep) : soon("Study area.")}</div>
      <div class="card"><div class="label">System status</div>${jobs.length ? jobs.map(row).join("") : soon("")}</div>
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

// ---------- read-modify-write of JSON files in head-data ----------
const unb64 = s => new TextDecoder().decode(Uint8Array.from(atob(String(s).replace(/\s/g, "")), c => c.charCodeAt(0)));
// ---------- writes: shown at once, sent to GitHub in the background ----------
// updateJson applies the change to the local copy, so the page can redraw immediately, and queues it. The queue
// sends one change at a time: it reads the newest version from GitHub, applies the same change to it (so edits
// made elsewhere are kept) and writes it. Unsent changes survive closing the app (outbox in localStorage).
const pending = {}, queue = [];
let flushing = false;
const clone = x => JSON.parse(JSON.stringify(x));
try { JSON.parse(localStorage.getItem("head.outbox") || "[]").forEach(q => { queue.push(q); pending[q.path] = q.text; }); } catch (e) { }
function saveOutbox() { try { localStorage.setItem("head.outbox", JSON.stringify(queue.map(q => ({ path: q.path, text: q.text, message: q.message, fallback: q.fallback })))); } catch (e) { } }
async function readJson(path, fallback) {
  try { return { data: JSON.parse(await gh(path)), sha: null }; }
  catch (e) { if (String(e.message).startsWith("MISSING|")) return { data: clone(fallback), sha: null }; throw e; }
}
async function updateJson(path, fallback, change, message) {
  const { data } = await readJson(path, fallback);
  change(data);
  const text = JSON.stringify(data, null, 2) + "\n";
  pending[path] = text;
  queue.push({ path, fallback, change, message, text });
  saveOutbox(); syncState(); flush();
  return data;
}
async function putText(path, text, sha, message) {
  const body = { message, content: b64(text) };
  if (sha) body.sha = sha;
  const r = await ghApi(`contents/${path}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (r && r.content) treeNote(path, r.content.sha, text);
}
async function sendOne(q) {
  for (let i = 0; i < 3; i++) {
    let data = clone(q.fallback ?? {}), sha = null;
    try { const m = await (await ghFetch(`contents/${q.path}`, "application/vnd.github+json")).json(); data = JSON.parse(unb64(m.content)); sha = m.sha; }
    catch (e) { if (!String(e.message).startsWith("MISSING|")) throw e; }
    // after a restart the change itself is gone: the saved text is written as it is
    const text = q.change ? (q.change(data), JSON.stringify(data, null, 2) + "\n") : q.text;
    try { await putText(q.path, text, sha, q.message); return; }
    catch (e) { if (!/^HTTP\|(409|422)/.test(String(e.message))) throw e; }
  }
  throw new Error("HTTP|409|the file kept changing");
}
async function flush() {
  if (flushing) return;
  flushing = true;
  try {
    while (queue.length) {
      const q = queue[0];
      try { await sendOne(q); }
      catch (e) {
        const m = String(e.message), offline = !/^(BAD_TOKEN|NO_WRITE|NO_TOKEN|HTTP\|4)/.test(m);
        if (offline && (q.tries = (q.tries || 0) + 1) < 6) { syncState("retry"); await new Promise(r => setTimeout(r, 3000 * q.tries)); continue; }
        queue.shift(); if (!queue.some(x => x.path === q.path)) delete pending[q.path]; saveOutbox();
        toast(`Not saved: ${q.message}. ${m.split("|").slice(1).join(" ")}`); route(true);
        continue;
      }
      queue.shift();
      if (!queue.some(x => x.path === q.path)) delete pending[q.path];
      saveOutbox();
    }
  } finally { flushing = false; syncState(); }
}
function syncState(mode) {
  const el = document.getElementById("sync"); if (!el) return;
  el.className = "sync" + (queue.length ? (mode === "retry" ? " retry" : " busy") : "");
  el.title = queue.length ? (mode === "retry" ? "Offline: changes will be sent when the connection is back" : "Saving…") : "All saved";
}
function toast(msg) {
  const t = document.createElement("div"); t.className = "toast"; t.textContent = msg; document.body.appendChild(t);
  setTimeout(() => t.remove(), 6000);
}
window.addEventListener("online", () => flush());
setTimeout(flush, 500);
const newId = p => `${p}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
function nowHM() { return new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Warsaw", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date()); }
const hm2m = t => { if (!t) return null; const [h, m] = t.split(":").map(Number); return h * 60 + m; };
const m2hm = m => { m = ((Math.round(m) % 1440) + 1440) % 1440; return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`; };
const dur = m => m == null ? "–" : m >= 60 ? `${Math.floor(m / 60)} h ${String(Math.round(m % 60)).padStart(2, "0")} min` : `${Math.round(m)} min`;
function span(start, end) { const a = hm2m(start), b = hm2m(end); if (a == null || b == null) return null; return b >= a ? b - a : b + 1440 - a; }
const avg = xs => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
// clock times around midnight are averaged on a scale that starts at noon
const avgNight = ts => { const v = ts.filter(Boolean).map(t => { const m = hm2m(t); return m < 720 ? m + 1440 : m; }); return v.length ? m2hm(avg(v)) : null; };
const avgDay = ts => { const v = ts.filter(Boolean).map(hm2m); return v.length ? m2hm(avg(v)) : null; };
function mondayOf(ymd) { const [y, m, d] = ymd.split("-").map(Number); const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); return addDays(ymd, -((wd + 6) % 7)); }
function isoWeek(ymd) { const [y, m, d] = addDays(mondayOf(ymd), 3).split("-").map(Number); return [y, Math.floor((Date.UTC(y, m - 1, d) - Date.UTC(y, 0, 1)) / 864e5 / 7) + 1]; }
const shortDate = ymd => { const [y, m, d] = ymd.split("-").map(Number); return `${DAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()].slice(0, 3)} ${d}.${String(m).padStart(2, "0")}`; };
const TTYPES = { calisthenics: "Calisthenics", running: "Running", other: "Other" };

// ---------- agenda ticks (data/agenda-marks.json) ----------
const MARKS_FALLBACK = { note: "Done marks for agenda items. Key: event id, or periodic rule id + '@' + date. Value: done. Written by the dashboard.", marks: {} };
view.addEventListener("change", async ev => {
  const box = ev.target;
  if (!box.classList || !box.classList.contains("tick")) return;
  const key = box.dataset.key, on = box.checked, row = box.closest(".ev"), cls = box.hasAttribute("data-class");
  box.disabled = true;
  try {
    await updateJson("data/agenda-marks.json", MARKS_FALLBACK, d => { d.marks = d.marks || {}; if (on) d.marks[key] = "done"; else if (cls) d.marks[key] = "go"; else delete d.marks[key]; }, `Agenda: ${on ? "done" : "not done"} ${key}`);
    if (row) { row.classList.toggle("done", on); row.classList.remove("undec"); const c = row.querySelector(".chip"); if (c) { c.disabled = on; c.classList.add("on"); c.textContent = "Going"; } }
  } catch (e) { box.checked = !on; const n = document.createElement("div"); n.innerHTML = problem(e); row ? row.after(n.firstChild) : view.prepend(n.firstChild); }
  box.disabled = false;
});

view.addEventListener("click", async ev => {
  const b = ev.target.closest && ev.target.closest("[data-go]");
  if (!b || b.disabled) return;
  const key = b.dataset.go, on = !b.classList.contains("on"), row = b.closest(".ev");
  b.disabled = true;
  try {
    await updateJson("data/agenda-marks.json", MARKS_FALLBACK, d => { d.marks = d.marks || {}; if (on) d.marks[key] = "go"; else delete d.marks[key]; }, `Agenda: ${on ? "going to" : "not going to"} ${key}`);
    b.classList.toggle("on", on); b.textContent = on ? "Going" : "Go?"; if (row) row.classList.toggle("undec", !on);
  } catch (e) { const n = document.createElement("div"); n.innerHTML = problem(e); row ? row.after(n.firstChild) : view.prepend(n.firstChild); }
  b.disabled = false;
});

// ---------- day log (data/daily/<date>.json) ----------
// One file per day: wake = end of the night before (sleep "to"), phone_off = start of the night after (sleep "from";
// a time before noon means after midnight), rating 1-5, supplements (ids), trainings (type, start, end).
const SUPP_FALLBACK = { note: "Supplements offered on the Day page. Removed ones stay with active false so old days still show their names.", supplements: [] };
// Until 04:00 the day you are in is still yesterday (you have not slept yet).
function logicalToday() { const t = todayWarsaw(); return hm2m(nowHM()) < 240 ? addDays(t, -1) : t; }
const swatches = (cur, attr) => `<div class="rating">${[1, 2, 3, 4, 5].map(n => `<button class="sw c${n}${cur === n ? " on" : ""}" ${attr}="${n}" aria-label="${n} of 5" aria-pressed="${cur === n}"></button>`).join("")}</div>`;
async function pageDay(dateArg) {
  const today = logicalToday(), date = /^\d{4}-\d{2}-\d{2}$/.test(dateArg || "") ? dateArg : today;
  const path = `data/daily/${date}.json`;
  const [{ data: day0 }, { data: supp }] = await Promise.all([readJson(path, null), readJson("data/supplements.json", SUPP_FALLBACK)]);
  const day = day0 || { date, wake: null, rating: null, supplements: [], trainings: [], phone_off: null };
  day.supplements = day.supplements || []; day.trainings = day.trainings || [];
  let dirty = false, editList = false;
  const allSupp = supp.supplements || [];
  const draw = () => {
    const shown = allSupp.filter(s => s.active !== false || day.supplements.includes(s.id));
    view.innerHTML = `<div class="label">Day</div>
      <div class="dayhead"><a class="btn sec" href="#/day/${addDays(date, -1)}" aria-label="Previous day">‹</a><h1>${esc(dayLabel(date, today))}</h1>${date < today ? `<a class="btn sec" href="#/day/${addDays(date, 1)}" aria-label="Next day">›</a>` : ""}</div>
      <div class="grid">
        <div class="card"><div class="label">Wake up</div>
          <div class="field"><span>Sleep to</span><input type="time" id="wk" value="${esc(day.wake || "")}"></div></div>
        <div class="card"><div class="label">Training</div>
          ${day.trainings.length ? day.trainings.map((t, i) => `<div class="row"><div><strong>${esc(TTYPES[t.type] || t.type)}</strong> <span class="muted">${esc(t.start || "?")}–${esc(t.end || "…")}${t.end ? " · " + dur(span(t.start, t.end)) : " · in progress"}</span></div>
            <div class="acts">${!t.end ? `<button data-fin="${i}">Finish now</button>` : ""}<button class="sec x" data-del="${i}" aria-label="Remove">×</button></div></div>`).join("") : `<p class="muted" style="margin:0 0 8px">No training logged.</p>`}
          <div class="addrow"><select id="tt">${Object.entries(TTYPES).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select>
            ${date === today ? `<button id="tnow">Start now</button>` : ""}
            <input type="time" id="ts" aria-label="Start"><input type="time" id="te" aria-label="End"><button class="sec" id="tadd">Add</button></div></div>
        <div class="card"><div class="label">Supplements</div>
          ${shown.length ? shown.map(s => `<label class="chk"><input type="checkbox" data-s="${esc(s.id)}"${day.supplements.includes(s.id) ? " checked" : ""}> ${esc(s.name)}</label>`).join("") : `<p class="muted" style="margin:0">No supplements on the list yet.</p>`}
          ${editList ? `<div style="margin-top:12px">${allSupp.filter(s => s.active !== false).map(s => `<div class="row"><span>${esc(s.name)}</span><button class="sec x" data-rm="${esc(s.id)}" aria-label="Remove from list">×</button></div>`).join("")}
            <div class="addrow"><input type="text" id="sname" placeholder="e.g. Vitamin D3 2000 IU"><button class="sec" id="sadd">Add to list</button></div></div>` : ""}
          <p style="margin:10px 0 0"><a href="javascript:void 0" id="sedit">${editList ? "Done editing the list" : "Edit the list"}</a></p></div>
        <div class="card"><div class="label">How was the day</div>${swatches(day.rating, "data-r")}</div>
        <div class="card"><div class="label">Phone off</div>
          <div class="field"><span>Sleep from</span><span class="acts"><input type="time" id="po" value="${esc(day.phone_off || "")}">${date === today ? `<button id="ponow">Now</button>` : ""}</span></div></div>
      </div>
      <div class="savebar"><button id="save"${dirty ? "" : " disabled"}>${dirty ? "Save" : "Saved"}</button><span id="dmsg" class="muted"></span></div>`;
    bind();
  };
  const mark = () => { dirty = true; window.headDirty = true; const b = document.getElementById("save"); b.disabled = false; b.textContent = "Save"; };
  const save = async () => {
    day.updated = new Date().toISOString();
    const snap = clone(day);
    await updateJson(path, {}, d => { Object.keys(d).forEach(k => delete d[k]); Object.assign(d, clone(snap)); }, `Day log ${date}`);
    dirty = false; window.headDirty = false;
    const b = document.getElementById("save"); if (b) { b.disabled = true; b.textContent = "Saved"; }
  };
  const bind = () => {
    const $ = id => document.getElementById(id);
    $("wk").onchange = e => { day.wake = e.target.value || null; mark(); };
    $("po").onchange = e => { day.phone_off = e.target.value || null; mark(); };
    if ($("ponow")) $("ponow").onclick = async () => { day.phone_off = nowHM(); draw(); mark(); await save(); };
    view.querySelectorAll("[data-r]").forEach(b => b.onclick = () => { const n = +b.dataset.r; day.rating = day.rating === n ? null : n; draw(); mark(); });
    view.querySelectorAll("[data-s]").forEach(c => c.onchange = () => { const id = c.dataset.s; day.supplements = day.supplements.filter(x => x !== id); if (c.checked) day.supplements.push(id); mark(); });
    view.querySelectorAll("[data-del]").forEach(b => b.onclick = () => { day.trainings.splice(+b.dataset.del, 1); draw(); mark(); });
    view.querySelectorAll("[data-fin]").forEach(b => b.onclick = async () => { day.trainings[+b.dataset.fin].end = nowHM(); draw(); mark(); await save(); });
    if ($("tnow")) $("tnow").onclick = async () => { day.trainings.push({ type: $("tt").value, start: nowHM(), end: null }); draw(); mark(); await save(); };
    $("tadd").onclick = () => { const s = $("ts").value, e = $("te").value; if (!s) { $("ts").focus(); return; } day.trainings.push({ type: $("tt").value, start: s, end: e || null }); draw(); mark(); };
    $("sedit").onclick = () => { editList = !editList; draw(); if (dirty) mark(); };
    if ($("sadd")) $("sadd").onclick = async () => {
      const name = $("sname").value.trim(); if (!name) return;
      const sid = newId("sup");
      try {
        const d = await updateJson("data/supplements.json", SUPP_FALLBACK, d => {
          const ex = d.supplements.find(s => s.name.toLowerCase() === name.toLowerCase());
          if (ex) ex.active = true; else d.supplements.push({ id: sid, name, active: true });
        }, `Supplements: add ${name}`);
        allSupp.splice(0, allSupp.length, ...d.supplements); draw(); if (dirty) mark();
      } catch (e) { document.getElementById("dmsg").innerHTML = problem(e); }
    };
    view.querySelectorAll("[data-rm]").forEach(b => b.onclick = async () => {
      try {
        const d = await updateJson("data/supplements.json", SUPP_FALLBACK, d => { const s = d.supplements.find(x => x.id === b.dataset.rm); if (s) s.active = false; }, `Supplements: remove ${b.dataset.rm}`);
        allSupp.splice(0, allSupp.length, ...d.supplements); draw(); if (dirty) mark();
      } catch (e) { document.getElementById("dmsg").innerHTML = problem(e); }
    });
    $("save").onclick = save;
  };
  draw();
}

// ---------- project pages (plan checklist in data/projects.json) ----------
async function pageProject(id) {
  const { data } = await readJson("data/projects.json", { projects: [] });
  const p = (data.projects || []).find(x => x.id === id);
  if (!p) { view.innerHTML = `<div class="notice err">No project with the id ${esc(id)}. <a href="#/projects">All projects</a></div>`; return; }
  const plan = p.plan || [], done = plan.filter(s => s.done).length, pct = plan.length ? Math.round(100 * done / plan.length) : 0;
  const hist = plan.filter(s => s.done).sort((a, b) => b.done.localeCompare(a.done));
  view.innerHTML = `<div class="crumbs"><a href="#/projects">Projects</a> / ${esc(p.name)}</div>
    <div class="head" style="display:flex;justify-content:space-between;align-items:baseline;gap:12px;flex-wrap:wrap"><h1>${esc(p.name)}</h1><span class="pill ${p.status === "active" ? "ok" : "none"}">${esc(PSTATE[p.status] || p.status)}</span></div>
    ${p.summary ? `<p class="muted">${esc(p.summary)}</p>` : ""}
    <div class="grid">
      <div class="card"><div class="label">Plan</div>
        ${plan.length ? `<div class="bar"><span style="width:${pct}%"></span></div><div class="muted" style="font-size:14px;margin:6px 0 4px">${done} of ${plan.length} steps done (${pct}%)</div>` : `<p class="muted" style="margin:0 0 6px">No plan yet. Add the steps below; ticking a step records the day it was done.</p>`}
        ${plan.map(s => `<div class="row ev${s.done ? " done" : ""}"><label class="evl"><input type="checkbox" data-step="${esc(s.id)}"${s.done ? " checked" : ""}><div><span class="evt">${esc(s.text)}</span>${s.done ? `<div class="muted" style="font-size:13px">done ${esc(shortDate(s.done))}</div>` : ""}</div></label><button class="sec x" data-sdel="${esc(s.id)}" aria-label="Remove step">×</button></div>`).join("")}
        <div class="addrow"><input type="text" id="pstep" placeholder="New step"><button class="sec" id="padd">Add step</button></div><div id="pmsg"></div></div>
      ${(p.next || []).length ? `<div class="card"><div class="label">Next steps (noted earlier)</div><ul style="margin:0 0 0 18px;padding:0">${p.next.map(x => `<li>${esc(x)}</li>`).join("")}</ul></div>` : ""}
      <div class="card"><div class="label">Progress history</div>${hist.length ? hist.map(s => `<div class="row"><span>${esc(s.text)}</span><span class="muted" style="white-space:nowrap">${esc(shortDate(s.done))}</span></div>`).join("") : `<p class="muted" style="margin:0">Nothing ticked yet.</p>`}</div>
    </div>`;
  const change = async (fn, msg) => {
    try { await updateJson("data/projects.json", { projects: [] }, d => { const q = d.projects.find(x => x.id === id); if (q) { q.plan = q.plan || []; fn(q); q.updated = todayWarsaw(); } }, msg); await pageProject(id); }
    catch (e) { document.getElementById("pmsg").innerHTML = problem(e); }
  };
  view.querySelectorAll("[data-step]").forEach(c => c.onchange = () => change(q => { const s = q.plan.find(x => x.id === c.dataset.step); if (s) s.done = c.checked ? todayWarsaw() : null; }, `Project ${id}: step ${c.checked ? "done" : "reopened"}`));
  view.querySelectorAll("[data-sdel]").forEach(b => b.onclick = () => { if (confirmStep(b)) change(q => { q.plan = q.plan.filter(x => x.id !== b.dataset.sdel); }, `Project ${id}: step removed`); });
  const add = () => { const t = document.getElementById("pstep").value.trim(), sid = newId("st"); if (t) change(q => q.plan.push({ id: sid, text: t, done: null }), `Project ${id}: step added`); };
  document.getElementById("padd").onclick = add;
  document.getElementById("pstep").onkeydown = e => { if (e.key === "Enter") add(); };
}
// a second tap within 3 s confirms removing a step (no browser dialogs)
function confirmStep(b) { if (b.dataset.armed) return true; b.dataset.armed = "1"; b.textContent = "Remove?"; setTimeout(() => { delete b.dataset.armed; b.textContent = "×"; }, 3000); return false; }

// ---------- reports: shared period data ----------
async function loadDays(from, to) {
  let listing = [];
  try { listing = await gh("data/daily", true); } catch (e) { if (!String(e.message).startsWith("MISSING|")) throw e; }
  const names = listing.map(f => f.name).filter(n => /^\d{4}-\d{2}-\d{2}\.json$/.test(n) && n.slice(0, 10) >= from && n.slice(0, 10) <= to);
  const days = await Promise.all(names.map(async n => { try { return JSON.parse(await gh("data/daily/" + n)); } catch (e) { return null; } }));
  return Object.fromEntries(days.filter(Boolean).map(d => [d.date, d]));
}
// Everything the reports show for the days from..to, computed from the raw files.
async function periodData(from, to) {
  const today = logicalToday(), dates = [];
  for (let d = from; d <= to; d = addDays(d, 1)) dates.push(d);
  const [rec, one, marksF, projects, days, supp] = await Promise.all([
    loadJson("data/recurring.json", { rules: [] }), loadEvents().then(events => ({ events })), loadJson("data/agenda-marks.json", { marks: {} }),
    loadJson("data/projects.json", { projects: [] }), loadDays(from, addDays(to, 1)), loadJson("data/supplements.json", SUPP_FALLBACK)]);
  const marks = marksF.marks || {};
  const agenda = dates.map(d => ({ d, items: eventsOn(d, rec.rules || [], one.events || []) }));
  const planned = agenda.flatMap(x => x.items).filter(e => counts(e, marks)), doneN = planned.filter(e => marks[e.key] === "done" || (e.kind === "lesson" && e.date <= today)).length;
  const proj = (projects.projects || []).map(p => ({ p, plan: p.plan || [], done: (p.plan || []).filter(s => s.done && s.done >= from && s.done <= to) })).filter(x => x.plan.length);
  const logged = dates.map(d => days[d]).filter(Boolean);
  const trainings = dates.flatMap(d => ((days[d] || {}).trainings || []).map(t => Object.assign({ date: d, min: span(t.start, t.end) }, t)));
  const byType = {}; trainings.forEach(t => { const b = byType[t.type] = byType[t.type] || { n: 0, min: 0 }; b.n++; b.min += t.min || 0; });
  const elapsed = dates.filter(d => d <= today).length;
  const suppUse = (supp.supplements || []).map(s => ({ s, n: logged.filter(d => (d.supplements || []).includes(s.id)).length })).filter(x => x.s.active !== false || x.n);
  const ratings = logged.filter(d => d.rating).map(d => d.rating);
  // night of D: phone off on D (sleep from) to wake-up on D+1 (sleep to)
  const nights = dates.map(d => ({ d, from: (days[d] || {}).phone_off || null, to: (days[addDays(d, 1)] || {}).wake || null })).filter(n => n.from || n.to)
    .map(n => Object.assign(n, { len: n.from && n.to ? (hm2m(n.from) >= 720 ? hm2m(n.to) + 1440 - hm2m(n.from) : hm2m(n.to) - hm2m(n.from)) : null }));
  return { from, to, today, dates, days, marks, agenda, planned, doneN, proj, logged, trainings, byType, elapsed, suppUse, ratings, nights };
}
const none = t => `<p class="muted" style="margin:0">${t}</p>`;
const nightName = d => `${shortDate(d).slice(0, 3)}→${shortDate(addDays(d, 1)).slice(0, 3)}`;
function trainingHtml(w, list) {
  const total = w.trainings.reduce((a, t) => a + (t.min || 0), 0), daysTrained = new Set(w.trainings.map(t => t.date)).size;
  if (!w.trainings.length) return none("No training logged.");
  return `<div><strong>${w.trainings.length}</strong> ${w.trainings.length === 1 ? "session" : "sessions"} · ${dur(total)} · ${daysTrained} ${daysTrained === 1 ? "day" : "days"}</div>
    <div class="muted" style="font-size:14px">${Object.entries(w.byType).map(([k, b]) => `${esc(TTYPES[k] || k)}: ${b.n} × · ${dur(b.min)}`).join("<br>")}</div>
    ${list ? w.trainings.map(t => `<div class="row"><span>${esc(shortDate(t.date))} · ${esc(TTYPES[t.type] || t.type)}</span><span class="muted">${esc(t.start || "?")}–${esc(t.end || "…")}</span></div>`).join("") : ""}`;
}
function sleepHtml(w, list) {
  if (!w.nights.length) return none("No nights logged.");
  const lens = w.nights.map(n => n.len).filter(x => x != null);
  return `<div class="muted" style="font-size:14px">Averages: from ${avgNight(w.nights.map(n => n.from)) || "–"} · to ${avgDay(w.nights.map(n => n.to)) || "–"} · night ${dur(avg(lens))}</div>
    ${list ? w.nights.map(n => `<div class="row"><span>${esc(nightName(n.d))}</span><span class="muted">${esc(n.from || "?")} → ${esc(n.to || "?")}${n.len != null ? " · " + dur(n.len) : ""}</span></div>`).join("") : `<div class="muted" style="font-size:14px">${w.nights.length} nights logged.</div>`}`;
}
const suppHtml = w => w.suppUse.length ? w.suppUse.map(x => `<div class="row"><span>${esc(x.s.name)}</span><span class="muted">${x.n} of ${w.elapsed} days</span></div>`).join("") : none("No supplements on the list.");

// ---------- tutoring (data/tutoring.json) ----------
// Lessons come from each student's weekly slots (with from/to dates) plus one-off lessons; every lesson counts as
// held unless cancelled. A held lesson is a sale at the student's price on that day (prices keep their history).
const TUT_FALLBACK = { note: "Tutoring: students with prices (from a date) and weekly slots (from/to dates), cancelled lesson ids, one-off lessons. Written by the dashboard.", students: [], cancelled: [], extra: [] };
const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const zl = n => `${(Math.round(n * 100) / 100).toLocaleString("pl-PL", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} zł`;
const weekday = ymd => { const [y, m, d] = ymd.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); };
function priceOn(st, ymd) { let p = null; (st.prices || []).slice().sort((a, b) => a.from.localeCompare(b.from)).forEach(x => { if (x.from <= ymd) p = x.amount; }); return p ?? 0; }
// all lessons of one day: {key, kind:"lesson", date, time, minutes, student, amount, cancelled}
function lessonsOn(ymd, tut) {
  if (!tut) return [];
  const out = [], wd = weekday(ymd), cancelled = new Set(tut.cancelled || []);
  (tut.students || []).forEach(st => (st.slots || []).forEach(sl => {
    if (sl.weekday !== wd || sl.from > ymd || (sl.to && sl.to < ymd)) return;
    const key = `les-${sl.id}-${ymd}`;
    out.push({ key, id: key, kind: "lesson", date: ymd, time: sl.time, minutes: sl.minutes, student: st, amount: priceOn(st, ymd), cancelled: cancelled.has(key) });
  }));
  (tut.extra || []).filter(x => x.date === ymd).forEach(x => {
    const st = (tut.students || []).find(s => s.id === x.student) || { id: x.student, name: "?" };
    out.push({ key: x.id, id: x.id, kind: "lesson", extra: true, date: ymd, time: x.time, minutes: x.minutes, student: st, amount: x.amount ?? priceOn(st, ymd), cancelled: cancelled.has(x.id) });
  });
  return out.map(l => Object.assign(l, { title: `Tutoring: ${l.student.name}`, note: `${l.minutes} min · ${zl(l.amount)}${l.extra ? " · one-off" : ""}` })).sort((a, b) => (a.time || "").localeCompare(b.time || ""));
}
// held lessons (sales) between two dates, up to today
function lessonSales(tut, from, to) {
  const today = logicalToday(), out = [];
  for (let d = from; d <= to && d <= today; d = addDays(d, 1)) lessonsOn(d, tut).filter(l => !l.cancelled).forEach(l => out.push(l));
  return out;
}
const lessonRow = l => `<div class="row ev${l.cancelled ? " done" : ""}"><div class="evl"><div>${l.time ? `<span class="muted">${esc(l.time)}</span> ` : ""}<span class="evt">${esc(l.title)}</span><div class="muted" style="font-size:13px">${l.cancelled ? "cancelled · " : ""}${esc(l.note)}</div></div></div>
  ${l.cancelled ? `<button class="chip" data-lundo="${esc(l.key)}">Undo</button>` : `<button class="chip" data-lcancel="${esc(l.key)}">Cancel</button>`}</div>`;
view.addEventListener("click", async ev => {
  const b = ev.target.closest && ev.target.closest("[data-lcancel],[data-lundo]");
  if (!b) return;
  const key = b.dataset.lcancel || b.dataset.lundo, cancel = !!b.dataset.lcancel;
  b.disabled = true;
  try { await updateJson("data/tutoring.json", TUT_FALLBACK, d => { d.cancelled = (d.cancelled || []).filter(k => k !== key); if (cancel) d.cancelled.push(key); }, `Tutoring: ${cancel ? "cancel" : "restore"} ${key}`); await route(); }
  catch (e) { b.disabled = false; const n = document.createElement("div"); n.innerHTML = problem(e); b.closest(".row").after(n.firstChild); }
});
async function pageTutoring() {
  const { data: tut } = await readJson("data/tutoring.json", TUT_FALLBACK);
  const today = logicalToday(), sts = tut.students || [];
  const upcoming = []; for (let i = 0; i < 14; i++) lessonsOn(addDays(today, i), tut).forEach(l => upcoming.push(l));
  const slotTxt = sl => `${WD[sl.weekday]} ${sl.time}, ${sl.minutes} min${sl.from > today ? ` (from ${shortDate(sl.from)})` : ""}${sl.to ? ` (until ${shortDate(sl.to)})` : ""}`;
  const active = sts.filter(s => s.active !== false), old = sts.filter(s => s.active === false);
  const opts = active.map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join("");
  view.innerHTML = `<div class="label">Tutoring</div><h1>Tutoring</h1>
    <div class="grid">
      <div class="card"><div class="label">Students</div>
        ${active.length ? active.map(s => `<div class="row" style="display:block"><div style="display:flex;justify-content:space-between;gap:12px"><strong>${esc(s.name)}</strong><span class="muted">${zl(priceOn(s, today))} a lesson</span></div>
          <div class="muted" style="font-size:14px">${(s.slots || []).filter(sl => !sl.to || sl.to >= today).map(slotTxt).join("<br>") || "No weekly slot"}</div>
          <p style="margin:8px 0 0"><a href="#/tutoring/${esc(s.id)}">Edit</a></p></div>`).join("") : none("No students yet.")}
        ${old.length ? `<div class="muted" style="font-size:13px;margin-top:8px">Former: ${old.map(s => `<a href="#/tutoring/${esc(s.id)}">${esc(s.name)}</a>`).join(", ")}</div>` : ""}</div>
      <div class="card"><div class="label">Add a student</div>
        <div class="field"><span>Name</span><input type="text" id="sn" style="max-width:220px"></div>
        <div class="field"><span>Price per lesson (zł)</span><input type="text" class="num" id="sp" inputmode="decimal"></div>
        <div class="field"><span>Weekly lesson</span><span class="acts"><select id="sw">${[1, 2, 3, 4, 5, 6, 0].map(d => `<option value="${d}">${WD[d]}</option>`).join("")}</select><input type="time" id="st"></span></div>
        <div class="field"><span>Length (min)</span><input type="text" class="num" id="sm" inputmode="numeric" value="60"></div>
        <div class="field"><span>From</span><input type="date" id="sf" value="${today}" style="max-width:180px"></div>
        <p style="margin:10px 0 0"><button id="sadd">Add student</button></p><div id="smsg"></div></div>
      <div class="card"><div class="label">Next two weeks</div>${upcoming.length ? upcoming.map(l => `<div class="label" style="margin-top:10px">${esc(shortDate(l.date))}</div>${lessonRow(l)}`).join("") : none("No lessons.")}
        <div class="label" style="margin-top:14px">One-off or moved lesson</div>
        <div class="addrow"><select id="xs">${opts}</select><input type="date" id="xd" value="${today}" style="max-width:170px"><input type="time" id="xt"><input type="text" class="num" id="xm" inputmode="numeric" value="60" aria-label="Minutes"><button class="sec" id="xadd">Add</button></div>
        <div class="muted" style="font-size:13px;margin-top:6px">To move a lesson, cancel it and add it here on the new day.</div><div id="xmsg"></div></div>
    </div>`;
  const $ = id => document.getElementById(id);
  $("sadd").onclick = async () => {
    const name = $("sn").value.trim(), price = parseNum($("sp").value), t = $("st").value, min = parseInt($("sm").value, 10), from = $("sf").value || today;
    if (!name || !(price >= 0) || Number.isNaN(price)) { $("smsg").innerHTML = `<div class="notice err">Write the name and the price.</div>`; return; }
    const stu = { id: newId("stu"), name, active: true, prices: [{ from, amount: price }], slots: t ? [{ id: newId("sl"), weekday: +$("sw").value, time: t, minutes: min || 60, from, to: null }] : [] };
    try {
      await updateJson("data/tutoring.json", TUT_FALLBACK, d => { d.students = d.students || []; if (!d.students.some(x => x.id === stu.id)) d.students.push(clone(stu)); }, `Tutoring: add ${name}`);
      await pageTutoring();
    } catch (e) { $("smsg").innerHTML = problem(e); }
  };
  if ($("xadd")) $("xadd").onclick = async () => {
    const s = $("xs").value, d = $("xd").value, t = $("xt").value, m = parseInt($("xm").value, 10) || 60;
    if (!s || !d) return;
    const ex = { id: newId("ex"), student: s, date: d, time: t || null, minutes: m, amount: null };
    try { await updateJson("data/tutoring.json", TUT_FALLBACK, x => { x.extra = x.extra || []; if (!x.extra.some(y => y.id === ex.id)) x.extra.push(clone(ex)); }, `Tutoring: one-off lesson ${d}`); await pageTutoring(); }
    catch (e) { $("xmsg").innerHTML = problem(e); }
  };
}
async function pageStudent(id) {
  const { data: tut } = await readJson("data/tutoring.json", TUT_FALLBACK);
  const st = (tut.students || []).find(s => s.id === id), today = logicalToday();
  if (!st) { view.innerHTML = `<div class="notice err">No such student. <a href="#/tutoring">Tutoring</a></div>`; return; }
  const [pay] = await Promise.all([loadJson("data/finance/payments.json", { entries: [] })]);
  const due = lessonSales(tut, "2000-01-01", today).filter(l => l.student.id === id).reduce((a, l) => a + l.amount, 0);
  const paid = (pay.entries || []).filter(p => p.student === id).reduce((a, p) => a + p.amount, 0);
  view.innerHTML = `<div class="crumbs"><a href="#/tutoring">Tutoring</a> / ${esc(st.name)}</div><h1>${esc(st.name)}</h1>
    <div class="grid">
      <div class="card"><div class="label">Balance</div><div>Lessons held: <strong>${zl(due)}</strong> · paid: <strong>${zl(paid)}</strong></div>
        <div style="margin-top:6px">${due - paid > 0.004 ? `<span class="pill fail">owes ${zl(due - paid)}</span>` : due - paid < -0.004 ? `<span class="pill ok">paid ahead ${zl(paid - due)}</span>` : `<span class="pill ok">settled</span>`}</div></div>
      <div class="card"><div class="label">Price</div>${(st.prices || []).slice().sort((a, b) => b.from.localeCompare(a.from)).map(p => `<div class="row"><span>${zl(p.amount)}</span><span class="muted">from ${esc(shortDate(p.from))} ${p.from.slice(0, 4)}</span></div>`).join("")}
        <div class="addrow"><input type="text" class="num" id="np" inputmode="decimal" placeholder="zł"><input type="date" id="npf" value="${today}" style="max-width:170px"><button class="sec" id="npadd">Change price</button></div>
        <div class="muted" style="font-size:13px;margin-top:6px">Lessons before the date keep the old price.</div></div>
      <div class="card"><div class="label">Weekly lessons</div>${(st.slots || []).map(sl => `<div class="row"><span>${WD[sl.weekday]} ${esc(sl.time)}, ${sl.minutes} min <span class="muted" style="font-size:13px">from ${esc(shortDate(sl.from))}${sl.to ? ` until ${esc(shortDate(sl.to))}` : ""}</span></span>${!sl.to ? `<button class="chip" data-end="${esc(sl.id)}">End</button>` : ""}</div>`).join("") || none("None.")}
        <div class="addrow"><select id="aw">${[1, 2, 3, 4, 5, 6, 0].map(d => `<option value="${d}">${WD[d]}</option>`).join("")}</select><input type="time" id="at"><input type="text" class="num" id="am" value="60" inputmode="numeric" aria-label="Minutes"><input type="date" id="af" value="${today}" style="max-width:170px"><button class="sec" id="aadd">Add</button></div>
        <div class="muted" style="font-size:13px;margin-top:6px">End stops the slot after today; past lessons stay.</div></div>
      <div class="card"><div class="label">Status</div><p style="margin:0">${st.active === false ? "Former student." : "Active."}</p>
        <p style="margin:10px 0 0"><button class="sec" id="act">${st.active === false ? "Make active again" : "Stop all lessons (former student)"}</button></p><div id="pmsg"></div></div>
    </div>`;
  const $ = x => document.getElementById(x);
  const change = async (fn, msg) => { try { await updateJson("data/tutoring.json", TUT_FALLBACK, d => { const s = d.students.find(x => x.id === id); if (s) fn(s); }, msg); await pageStudent(id); } catch (e) { $("pmsg").innerHTML = problem(e); } };
  $("npadd").onclick = () => { const v = parseNum($("np").value), f = $("npf").value || today; if (v >= 0 && !Number.isNaN(v)) change(s => { s.prices = (s.prices || []).filter(p => p.from !== f); s.prices.push({ from: f, amount: v }); }, `Tutoring: ${st.name} price ${v} from ${f}`); };
  $("aadd").onclick = () => { const t = $("at").value, slid = newId("sl"); if (t) change(s => { s.slots = s.slots || []; if (s.slots.some(x => x.id === slid)) return; s.slots.push({ id: slid, weekday: +$("aw").value, time: t, minutes: parseInt($("am").value, 10) || 60, from: $("af").value || today, to: null }); s.active = true; }, `Tutoring: ${st.name} new weekly lesson`); };
  view.querySelectorAll("[data-end]").forEach(b => b.onclick = () => { if (confirmStep(b)) change(s => { const sl = s.slots.find(x => x.id === b.dataset.end); if (sl) sl.to = today; }, `Tutoring: ${st.name} weekly lesson ended`); });
  $("act").onclick = () => change(s => { if (s.active === false) s.active = true; else { s.active = false; (s.slots || []).forEach(sl => { if (!sl.to) sl.to = today; }); } }, `Tutoring: ${st.name} ${st.active === false ? "active" : "former"}`);
}

// ---------- finance (data/finance/*.json, config/finance.json) ----------
// Sales record of the unregistered activity: held lessons plus other sales; payments received (any source) and costs.
const quarterOf = ymd => { const [y, m] = ymd.split("-").map(Number); return `${y}-Q${Math.ceil(m / 3)}`; };
const quarterRange = q => { const [y, n] = q.split("-Q").map(Number), m = (n - 1) * 3 + 1; const from = `${y}-${String(m).padStart(2, "0")}-01`; return [from, lastDay(`${y}-${String(m + 2).padStart(2, "0")}`)]; };
const prevQ = (q, k) => { let [y, n] = q.split("-Q").map(Number); n += k; while (n < 1) { n += 4; y--; } while (n > 4) { n -= 4; y++; } return `${y}-Q${n}`; };
async function financeData() {
  const [tut, sales, pay, costs, cfg] = await Promise.all([loadJson("data/tutoring.json", TUT_FALLBACK), loadJson("data/finance/sales.json", { entries: [] }), loadJson("data/finance/payments.json", { entries: [] }), loadJson("data/finance/costs.json", { entries: [] }), loadJson("config/finance.json", { limits: {} })]);
  return { tut, sales: sales.entries || [], pay: pay.entries || [], costs: costs.entries || [], cfg };
}
// the sales record for a period: lessons + other sales, by date
function salesIn(f, from, to) {
  return [...lessonSales(f.tut, from, to).map(l => ({ id: l.key, date: l.date, text: `Lesson: ${l.student.name}`, amount: l.amount, lesson: true })),
    ...f.sales.filter(s => s.date >= from && s.date <= to).map(s => ({ id: s.id, date: s.date, text: s.description, amount: s.amount }))].sort((a, b) => a.date.localeCompare(b.date) || a.text.localeCompare(b.text));
}
async function pageFinance(arg) {
  const today = logicalToday(), q = /^\d{4}-Q[1-4]$/.test(arg || "") ? arg : quarterOf(today), [from, to] = quarterRange(q), year = q.slice(0, 4);
  const f = await financeData();
  const rec = salesIn(f, from, to); let run = 0; rec.forEach(r => { run += r.amount; r.cum = run; });
  const limit = (f.cfg.limits || {})[year], pct = limit ? Math.min(100, 100 * run / limit) : 0;
  const yearSales = salesIn(f, `${year}-01-01`, `${year}-12-31`).reduce((a, r) => a + r.amount, 0);
  const yearCosts = f.costs.filter(c => c.date.startsWith(year)).reduce((a, c) => a + c.amount, 0);
  const yPay = f.pay.filter(p => p.date.startsWith(year)), bySrc = {}; yPay.forEach(p => { const k = p.source || "Other"; bySrc[k] = (bySrc[k] || 0) + p.amount; });
  const allDue = {}; lessonSales(f.tut, "2000-01-01", today).forEach(l => { allDue[l.student.id] = (allDue[l.student.id] || 0) + l.amount; });
  const allPaid = {}; f.pay.filter(p => p.student).forEach(p => { allPaid[p.student] = (allPaid[p.student] || 0) + p.amount; });
  const sts = (f.tut.students || []).filter(s => allDue[s.id] || allPaid[s.id] || s.active !== false);
  const owing = sts.map(s => ({ s, bal: (allDue[s.id] || 0) - (allPaid[s.id] || 0) })).filter(x => Math.abs(x.bal) > 0.004);
  const stOpts = (f.tut.students || []).map(s => `<option value="${esc(s.id)}">${esc(s.name)}</option>`).join("");
  view.innerHTML = `<div class="label">Finance</div>
    <div class="dayhead"><a class="btn sec" href="#/finance/${prevQ(q, -1)}" aria-label="Previous quarter">‹</a><h1>${q.replace("-", " ")}</h1>${q < quarterOf(today) ? `<a class="btn sec" href="#/finance/${prevQ(q, 1)}" aria-label="Next quarter">›</a>` : ""}</div>
    <div class="grid">
      <div class="card"><div class="label">Limit of the unregistered activity</div>
        ${limit ? `<div><strong>${zl(run)}</strong> of ${zl(limit)} due this quarter</div><div class="bar"><span class="${pct >= 100 ? "bad" : pct >= 80 ? "warn" : ""}" style="width:${pct}%"></span></div>
          <div class="muted" style="font-size:14px;margin-top:6px">${pct >= 100 ? "Over the limit: the activity must be registered in CEIDG within 7 days." : pct >= 80 ? `Close to the limit: ${zl(limit - run)} left.` : `${zl(limit - run)} left this quarter.`} Counts amounts due (held lessons), paid or not.</div>`
          : `<p class="muted" style="margin:0">No limit set for ${year} in config/finance.json.</p>`}</div>
      <div class="card"><div class="label">Who owes</div>${owing.length ? owing.map(x => `<div class="row"><a href="#/tutoring/${esc(x.s.id)}">${esc(x.s.name)}</a><span class="${x.bal > 0 ? "pill fail" : "pill ok"}">${x.bal > 0 ? "owes " + zl(x.bal) : "ahead " + zl(-x.bal)}</span></div>`).join("") : none("Everyone is settled.")}</div>
      <div class="card"><div class="label">Add a payment</div>
        <div class="addrow"><input type="date" id="pd" value="${today}" style="max-width:170px"><input type="text" class="num" id="pa" inputmode="decimal" placeholder="zł"><select id="pm"><option>BLIK</option><option>Transfer</option><option>Cash</option></select></div>
        <div class="addrow"><select id="ps"><option value="">Other income…</option>${stOpts}</select><input type="text" id="po" placeholder="Source (for other income)" style="max-width:240px"></div>
        <p style="margin:10px 0 0"><button id="padd">Add payment</button></p><div id="pmsg"></div></div>
      <div class="card"><div class="label">Sales record (ewidencja sprzedaży) · ${q.replace("-", " ")}</div>
        ${rec.length ? `<div style="overflow-x:auto"><table class="prog"><tr><th>#</th><th>Date</th><th>What</th><th>Amount</th><th>Since the quarter began</th></tr>
          ${rec.map((r, i) => `<tr><td>${i + 1}</td><td>${esc(r.date)}</td><td>${esc(r.text)}</td><td>${zl(r.amount)}</td><td>${zl(r.cum)}</td></tr>`).join("")}</table></div>` : none("No sales in this quarter.")}
        <div class="addrow"><input type="date" id="sd" value="${today}" style="max-width:170px"><input type="text" id="st" placeholder="Other sale (what)" style="max-width:220px"><input type="text" class="num" id="sa" inputmode="decimal" placeholder="zł"><button class="sec" id="sadd">Add sale</button></div>
        <p style="margin:10px 0 0"><button class="sec" id="csv">Download as CSV</button></p><div id="smsg"></div></div>
      <div class="card"><div class="label">Payments received in ${year}</div>${Object.keys(bySrc).length ? Object.entries(bySrc).map(([k, v]) => `<div class="row"><span>${esc(k === "tutoring" ? "Tutoring" : k)}</span><span>${zl(v)}</span></div>`).join("") : none("None yet.")}
        ${yPay.length ? `<div class="label" style="margin-top:12px">Latest</div>${yPay.slice().sort((a, b) => b.date.localeCompare(a.date)).slice(0, 8).map(p => `<div class="row"><span>${esc(shortDate(p.date))} · ${esc(p.student ? ((f.tut.students || []).find(s => s.id === p.student) || {}).name || "?" : p.source)} <span class="muted" style="font-size:13px">${esc(p.method || "")}</span></span><span class="acts">${zl(p.amount)}<button class="sec x" data-pdel="${esc(p.id)}" aria-label="Remove">×</button></span></div>`).join("")}` : ""}</div>
      <div class="card"><div class="label">Costs in ${year}</div>${f.costs.filter(c => c.date.startsWith(year)).map(c => `<div class="row"><span>${esc(shortDate(c.date))} · ${esc(c.description)}</span><span class="acts">${zl(c.amount)}<button class="sec x" data-cdel="${esc(c.id)}" aria-label="Remove">×</button></span></div>`).join("") || none("None yet.")}
        <div class="addrow"><input type="date" id="cd" value="${today}" style="max-width:170px"><input type="text" id="ct" placeholder="e.g. Subscription (yearly)" style="max-width:220px"><input type="text" class="num" id="ca" inputmode="decimal" placeholder="zł"><button class="sec" id="cadd">Add cost</button></div><div id="cmsg"></div></div>
      <div class="card"><div class="label">Year ${year} for PIT-36</div>
        <div class="row"><span>Revenue (amounts due)</span><span>${zl(yearSales)}</span></div><div class="row"><span>Costs</span><span>${zl(yearCosts)}</span></div><div class="row"><strong>Income</strong><strong>${zl(yearSales - yearCosts)}</strong></div>
        <div class="muted" style="font-size:13px;margin-top:6px">Settled once a year in PIT-36 (unregistered activity). Check the final figures before filing.</div></div>
    </div>`;
  const $ = x => document.getElementById(x);
  const add = async (path, entry, msgId, message) => { try { await updateJson(path, { entries: [] }, d => { d.entries = d.entries || []; if (d.entries.some(x => x.id === entry.id)) return; d.entries.push(clone(entry)); d.entries.sort((a, b) => a.date.localeCompare(b.date)); }, message); await pageFinance(q); } catch (e) { $(msgId).innerHTML = problem(e); } };
  const del = async (path, id, msgId) => { try { await updateJson(path, { entries: [] }, d => { d.entries = (d.entries || []).filter(x => x.id !== id); }, `Finance: remove ${id}`); await pageFinance(q); } catch (e) { $(msgId).innerHTML = problem(e); } };
  $("padd").onclick = () => {
    const amount = parseNum($("pa").value), stu = $("ps").value, src = $("po").value.trim();
    if (!(amount > 0)) { $("pmsg").innerHTML = `<div class="notice err">Write the amount.</div>`; return; }
    if (!stu && !src) { $("pmsg").innerHTML = `<div class="notice err">Choose the student or write the source.</div>`; return; }
    add("data/finance/payments.json", { id: newId("pay"), date: $("pd").value || today, amount, method: $("pm").value, student: stu || null, source: stu ? "tutoring" : src, note: null }, "pmsg", `Payment ${amount} zł`);
  };
  $("sadd").onclick = () => { const a = parseNum($("sa").value), t = $("st").value.trim(); if (a > 0 && t) add("data/finance/sales.json", { id: newId("sale"), date: $("sd").value || today, description: t, amount: a }, "smsg", `Sale ${t}`); };
  $("cadd").onclick = () => { const a = parseNum($("ca").value), t = $("ct").value.trim(); if (a > 0 && t) add("data/finance/costs.json", { id: newId("cost"), date: $("cd").value || today, description: t, amount: a }, "cmsg", `Cost ${t}`); };
  view.querySelectorAll("[data-pdel]").forEach(b => b.onclick = () => { if (confirmStep(b)) del("data/finance/payments.json", b.dataset.pdel, "pmsg"); });
  view.querySelectorAll("[data-cdel]").forEach(b => b.onclick = () => { if (confirmStep(b)) del("data/finance/costs.json", b.dataset.cdel, "cmsg"); });
  $("csv").onclick = () => {
    const lines = [["Lp", "Data sprzedaży", "Opis", "Kwota", "Narastająco od początku kwartału"].join(";"), ...rec.map((r, i) => [i + 1, r.date, `"${r.text.replace(/"/g, '""')}"`, r.amount.toFixed(2).replace(".", ","), r.cum.toFixed(2).replace(".", ",")].join(";"))];
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv" })); a.download = `ewidencja-sprzedazy-${q}.csv`; a.click();
  };
}
// money in a period, for the weekly and monthly reports
async function earningsHtml(from, to) {
  const f = await financeData();
  const held = lessonSales(f.tut, from, to), due = held.reduce((a, l) => a + l.amount, 0);
  const paid = f.pay.filter(p => p.date >= from && p.date <= to).reduce((a, p) => a + p.amount, 0);
  const other = f.sales.filter(s => s.date >= from && s.date <= to).reduce((a, s) => a + s.amount, 0);
  if (!held.length && !paid && !other) return none("No lessons or payments.");
  return `<div class="row"><span>${held.length} ${held.length === 1 ? "lesson" : "lessons"} held</span><span>${zl(due)}</span></div>${other ? `<div class="row"><span>Other sales</span><span>${zl(other)}</span></div>` : ""}<div class="row"><span>Received</span><span>${zl(paid)}</span></div><p style="margin:8px 0 0"><a href="#/finance">Finance</a></p>`;
}

// ---------- screen time (data/screen/phone|pc/<date>.json, groups in config/screen-time.json) ----------
async function loadScreen(from, to) {
  const out = [];
  for (const dev of ["phone", "pc"]) {
    let listing = [];
    try { listing = await gh(`data/screen/${dev}`, true); } catch (e) { if (!String(e.message).startsWith("MISSING|")) throw e; }
    const names = listing.map(f => f.name).filter(n => /^\d{4}-\d{2}-\d{2}\.json$/.test(n) && n.slice(0, 10) >= from && n.slice(0, 10) <= to);
    (await Promise.all(names.map(async n => { try { return JSON.parse(await gh(`data/screen/${dev}/${n}`)); } catch (e) { return null; } }))).filter(Boolean).forEach(d => out.push(Object.assign({ device: dev }, d)));
  }
  return out;
}
function screenGroup(cfg, a) {
  if (a.group) return a.group;
  const hay = `${a.id || ""} ${a.name || ""}`.toLowerCase();
  const g = (cfg.groups || []).find(g => (g.apps || []).some(p => hay.includes(String(p).toLowerCase())));
  return g ? g.id : "other";
}
async function screenHtml(from, to) {
  const [days, cfg] = await Promise.all([loadScreen(from, to), loadJson("config/screen-time.json", { groups: [] })]);
  if (!days.length) return none("No screen time yet. It comes from the Head app on the phone and ActivityWatch on the computer.");
  const groups = [...(cfg.groups || []), { id: "other", name: "Other", quality: "neutral" }];
  const byG = {}, byApp = {}, byDev = {};
  days.forEach(d => {
    byDev[d.device] = byDev[d.device] || { min: 0, days: new Set() }; byDev[d.device].days.add(d.date);
    (d.apps || []).forEach(a => {
      const g = screenGroup(cfg, a), m = +a.minutes || 0;
      byG[g] = (byG[g] || 0) + m; byDev[d.device].min += m;
      const k = `${d.device}|${a.name || a.id}`; byApp[k] = (byApp[k] || 0) + m;
    });
  });
  const total = Object.values(byG).reduce((x, y) => x + y, 0) || 1;
  const devName = { phone: "Phone", pc: "Computer" };
  // minutes per hour of the day, all devices together
  const hrs = {}; days.forEach(d => { if (!Array.isArray(d.hours)) return; const h = hrs[d.date] = hrs[d.date] || Array(24).fill(0); d.hours.forEach((m, i) => { h[i] += +m || 0; }); });
  const hDates = Object.keys(hrs).sort();
  let hourly = "";
  if (hDates.length && hDates.length <= 7) {
    hourly = `<div class="label" style="margin-top:12px">By hour</div><div class="heat">${hDates.map(d => `<span class="hd">${esc(shortDate(d).slice(0, 2))}</span>${hrs[d].map((m, i) => `<i style="opacity:${Math.min(1, m / 45).toFixed(2)}" title="${esc(shortDate(d))} ${i}:00 · ${Math.round(m)} min"></i>`).join("")}`).join("")}
      <span></span>${Array.from({ length: 24 }, (_, i) => `<span class="hx">${i % 6 === 0 ? i : ""}</span>`).join("")}</div>`;
  } else if (hDates.length) {
    const avgH = Array.from({ length: 24 }, (_, i) => hDates.reduce((s, d) => s + hrs[d][i], 0) / hDates.length), mx = Math.max(...avgH, 1);
    hourly = `<div class="label" style="margin-top:12px">Average day, by hour</div><div class="hbars">${avgH.map((m, i) => `<i style="height:${Math.round(100 * m / mx)}%" title="${i}:00 · ${Math.round(m)} min"></i>`).join("")}</div><div class="hxs"><span>0</span><span>6</span><span>12</span><span>18</span><span>24</span></div>`;
  }
  return `<div class="muted" style="font-size:14px">${Object.entries(byDev).map(([k, v]) => `${devName[k]}: ${dur(v.min)} (${dur(v.min / v.days.size)} a day)`).join(" · ")}</div>${hourly}
    ${groups.filter(g => byG[g.id]).map(g => `<div class="row" style="display:block"><div style="display:flex;justify-content:space-between;gap:12px"><span>${esc(g.name)} <span class="q ${esc(g.quality)}">${g.quality === "good" ? "good" : g.quality === "bad" ? "bad" : ""}</span></span><span class="muted">${dur(byG[g.id])}</span></div>
      <div class="bar"><span class="${esc(g.quality)}" style="width:${Math.round(100 * byG[g.id] / total)}%"></span></div></div>`).join("")}
    <div class="label" style="margin-top:12px">Top apps</div>
    ${Object.entries(byApp).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, m]) => { const [dev, name] = k.split("|"); return `<div class="row"><span>${esc(name)} <span class="muted" style="font-size:13px">${devName[dev]}</span></span><span class="muted">${dur(m)}</span></div>`; }).join("")}`;
}

// ---------- weekly report (#/week) ----------
async function weekData(monday) { return periodData(monday, addDays(monday, 6)); }
async function pageWeek(arg) {
  const today = logicalToday(), monday = mondayOf(/^\d{4}-\d{2}-\d{2}$/.test(arg || "") ? arg : arg === "next" ? addDays(today, 7) : today);
  const w = await weekData(monday), [, wk] = isoWeek(monday), cur = mondayOf(today), sunday = addDays(monday, 6);
  const when = monday === cur ? "This week" : monday === addDays(cur, 7) ? "Next week" : monday < cur ? "" : "Planned week";
  const engF = monday <= cur ? await loadJson("data/english-report.json", null) : null, english = engF && engF.period && engF.period[0] === monday ? engF : null;
  const future = monday > cur;
  view.innerHTML = `<div class="label">Weekly report${when ? " · " + when : ""}</div>
    <div class="dayhead"><a class="btn sec" href="#/week/${addDays(monday, -7)}" aria-label="Previous week">‹</a><h1>Week ${wk}: ${esc(shortDate(monday))} – ${esc(shortDate(sunday))}</h1><a class="btn sec" href="#/week/${addDays(monday, 7)}" aria-label="Next week">›</a></div>
    ${monday === cur ? `<p class="muted">So far: ${w.elapsed} of 7 days. <a href="#/week/${addDays(monday, 7)}">Plan next week</a></p>` : ""}
    <div class="grid">
      <div class="card"><div class="label">Plan</div>
        ${w.planned.length && !future ? `<div style="margin-bottom:6px"><strong>${w.doneN}</strong> of ${w.planned.length} planned items done</div>` : ""}
        ${w.agenda.filter(x => x.items.length).map(x => `<div class="label" style="margin-top:12px">${esc(shortDate(x.d))}</div>${x.items.map(e => evHtml(e, w.marks, !e.type)).join("")}`).join("") || none("Nothing planned for this week.")}
        <div class="addrow"><select id="pday">${w.dates.map(d => `<option value="${d}"${d === (today >= monday && today <= sunday ? today : monday) ? " selected" : ""}>${esc(shortDate(d))}</option>`).join("")}</select>
          <input type="time" id="ptime" aria-label="Time (optional)"><input type="text" id="ptitle" placeholder="Add to the plan"><button class="sec" id="padd">Add</button></div><div id="pmsg"></div></div>
      ${future ? "" : `
      <div class="card"><div class="label">Projects</div>
        ${w.proj.length ? w.proj.map(({ p, plan, done }) => { const dn = plan.filter(s => s.done).length, pct = Math.round(100 * dn / plan.length);
          return `<div class="row" style="display:block"><div style="display:flex;justify-content:space-between;gap:12px"><a href="#/projects/${esc(p.id)}">${esc(p.name)}</a><span class="muted">${pct}%</span></div><div class="bar"><span style="width:${pct}%"></span></div>
            ${done.length ? `<ul style="margin:6px 0 0 18px;padding:0">${done.map(s => `<li>${esc(s.text)}</li>`).join("")}</ul>` : `<div class="muted" style="font-size:14px;margin-top:4px">No step ticked this week.</div>`}</div>`; }).join("")
          : none("No project has a plan with steps yet. Open a project and add its steps.")}</div>
      <div class="card"><div class="label">Training</div>${trainingHtml(w, true)}</div>
      <div class="card"><div class="label">Sleep</div>${sleepHtml(w, true)}</div>
      <div class="card"><div class="label">How the days were</div>
        <div class="dots">${w.dates.map(d => { const r = (w.days[d] || {}).rating; return `<div><span class="dot${r ? " c" + r : ""}"></span><span class="muted">${esc(shortDate(d).slice(0, 2))}</span></div>`; }).join("")}</div></div>
      <div class="card"><div class="label">Supplements</div>${suppHtml(w)}</div>
      <div class="card"><div class="label">English</div>${english ? reportHtml(english) : none("No English report for this week.")}</div>
      <div class="card"><div class="label">Earnings</div>${await earningsHtml(monday, sunday)}</div>
      <div class="card"><div class="label">Screen time</div>${await screenHtml(monday, sunday)}</div>`}
    </div>`;
  const add = async () => {
    const title = document.getElementById("ptitle").value.trim(); if (!title) return;
    const date = document.getElementById("pday").value, time = document.getElementById("ptime").value || null;
    try {
      const evid = `ev-${date}-${Math.random().toString(16).slice(2, 8)}`;
      await updateJson("data/events.json", { events: [] }, d => { d.events = d.events || []; if (!d.events.some(x => x.id === evid)) d.events.push({ id: evid, date, time, title, note: null }); d.events.sort((a, b) => a.date.localeCompare(b.date)); }, `Plan: add ${title}`);
      await pageWeek(monday);
    } catch (e) { document.getElementById("pmsg").innerHTML = problem(e); }
  };
  document.getElementById("padd").onclick = add;
  document.getElementById("ptitle").onkeydown = e => { if (e.key === "Enter") add(); };
  view.querySelectorAll("[data-evdel]").forEach(b => b.onclick = async () => {
    if (!confirmStep(b)) return;
    try { await updateJson("data/events.json", { events: [] }, d => { d.events = (d.events || []).filter(x => x.id !== b.dataset.evdel); }, `Plan: remove ${b.dataset.evdel}`); await pageWeek(monday); }
    catch (e) { document.getElementById("pmsg").innerHTML = problem(e); }
  });
}

// ---------- monthly report (#/month) ----------
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const monthOf = ymd => ymd.slice(0, 7);
const addMonths = (ym, n) => { let [y, m] = ym.split("-").map(Number); m += n; while (m > 12) { m -= 12; y++; } while (m < 1) { m += 12; y--; } return `${y}-${String(m).padStart(2, "0")}`; };
const lastDay = ym => { const [y, m] = ym.split("-").map(Number); return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`; };
const mmss = s => s == null ? "" : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;
const parseMmss = t => { t = String(t || "").trim(); if (!t) return null; const p = t.split(":").map(Number); if (p.some(x => !isFinite(x))) return NaN; return p.length === 2 ? p[0] * 60 + p[1] : p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : NaN; };
const parseNum = t => { t = String(t || "").trim().replace(",", "."); if (!t) return null; const v = parseFloat(t); return isFinite(v) ? v : NaN; };
// a result as text, and a number to compare months (levels first, then seconds)
function testValue(t, r) {
  if (!r) return { txt: "–", score: null };
  if (t.kind === "time") return { txt: mmss(r.seconds), score: r.seconds == null ? null : -r.seconds };
  if (t.kind === "level") { const i = (t.levels || []).indexOf(r.level); return { txt: `${r.level || "?"}${r.seconds != null ? " · " + r.seconds + " s" : ""}`, score: i < 0 ? null : i * 10000 + (r.seconds || 0) }; }
  return { txt: r.seconds != null ? `${r.seconds} s` : "–", score: r.seconds ?? null };
}
async function loadMonthly() {
  let listing = [];
  try { listing = await gh("data/monthly", true); } catch (e) { if (!String(e.message).startsWith("MISSING|")) throw e; }
  const all = await Promise.all(listing.map(f => f.name).filter(n => /^\d{4}-\d{2}\.json$/.test(n)).map(async n => { try { return JSON.parse(await gh("data/monthly/" + n)); } catch (e) { return null; } }));
  return Object.fromEntries(all.filter(Boolean).map(m => [m.month, m]));
}
async function pageMonth(arg) {
  const today = logicalToday(), ym = /^\d{4}-\d{2}$/.test(arg || "") ? arg : monthOf(today), from = `${ym}-01`, to = lastDay(ym);
  const [w, cfg, monthly] = await Promise.all([periodData(from, to), loadJson("config/training-tests.json", { tests: [] }), loadMonthly()]);
  const tests = cfg.tests || [], me = monthly[ym] || { month: ym, weight_kg: null, tests: {} }, prev = monthly[addMonths(ym, -1)];
  const [y, m] = ym.split("-").map(Number);
  const lead = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;
  const trained = new Set(w.trainings.map(t => t.date));
  const cells = [...Array(lead).fill(`<div></div>`), ...w.dates.map(d => { const r = (w.days[d] || {}).rating;
    return `<a class="cal${r ? " c" + r : ""}${d > today ? " fut" : ""}${d === today ? " now" : ""}" href="#/day/${d}" title="${esc(shortDate(d))}"><span>${+d.slice(8)}</span>${trained.has(d) ? `<i></i>` : ""}</a>`; })].join("");
  const counts = [1, 2, 3, 4, 5].map(n => w.ratings.filter(r => r === n).length);
  const months = Object.keys(monthly).sort().filter(k => k <= ym).slice(-6);
  const delta = (t, a, b) => { const x = testValue(t, a).score, z = testValue(t, b).score; return x == null || z == null || x === z ? "" : z > x ? ` <span class="up">▲</span>` : ` <span class="down">▼</span>`; };
  const weeks = w.elapsed / 7;
  view.innerHTML = `<div class="label">Monthly report</div>
    <div class="dayhead"><a class="btn sec" href="#/month/${addMonths(ym, -1)}" aria-label="Previous month">‹</a><h1>${MONTHS[m - 1]} ${y}</h1>${ym < monthOf(today) ? `<a class="btn sec" href="#/month/${addMonths(ym, 1)}" aria-label="Next month">›</a>` : ""}</div>
    <div class="grid">
      <div class="card"><div class="label">How the days were</div>
        <div class="calgrid">${["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map(x => `<b>${x}</b>`).join("")}${cells}</div>
        <div class="muted" style="font-size:13px;margin-top:8px">A dot marks a training day. Tap a day to open its log.</div>
        <div class="dist">${counts.map((c, i) => `<div><span class="dot c${i + 1}"></span><span>${c}</span></div>`).join("")}</div></div>
      <div class="card"><div class="label">Training</div>${trainingHtml(w, false)}${w.trainings.length && weeks ? `<div class="muted" style="font-size:14px">About ${(w.trainings.length / weeks).toFixed(1)} sessions a week.</div>` : ""}</div>
      <div class="card"><div class="label">Sleep</div>${sleepHtml(w, false)}</div>
      <div class="card"><div class="label">Plan</div>${w.planned.length ? `<div><strong>${w.doneN}</strong> of ${w.planned.length} planned items done${w.planned.length ? ` (${Math.round(100 * w.doneN / w.planned.length)}%)` : ""}</div>` : none("Nothing was planned.")}</div>
      <div class="card"><div class="label">Projects</div>${w.proj.length ? w.proj.map(({ p, plan, done }) => `<div class="row" style="display:block"><a href="#/projects/${esc(p.id)}">${esc(p.name)}</a> <span class="muted">${done.length} ${done.length === 1 ? "step" : "steps"} this month · ${Math.round(100 * plan.filter(s => s.done).length / plan.length)}% overall</span>${done.length ? `<ul style="margin:6px 0 0 18px;padding:0">${done.map(s => `<li>${esc(s.text)}</li>`).join("")}</ul>` : ""}</div>`).join("") : none("No project has a plan yet.")}</div>
      <div class="card"><div class="label">Supplements</div>${suppHtml(w)}</div>
      <div class="card"><div class="label">Monthly measurements</div>
        <div class="field"><span>Weight (kg)</span><input type="text" class="num" id="mw" inputmode="decimal" value="${me.weight_kg ?? ""}"></div>
        ${prev && prev.weight_kg ? `<div class="muted" style="font-size:13px">Last month: ${prev.weight_kg} kg</div>` : ""}
        ${tests.map(t => { const r = (me.tests || {})[t.id] || {};
          return `<div class="test"><div><strong>${esc(t.name)}</strong> <span class="muted" style="font-size:13px">last month: ${esc(testValue(t, prev && prev.tests && prev.tests[t.id]).txt)}</span></div><div class="muted" style="font-size:13px">${esc(t.how)}</div>
            <div class="addrow">${t.kind === "level" ? `<select data-tl="${esc(t.id)}"><option value="">level</option>${t.levels.map(l => `<option${r.level === l ? " selected" : ""}>${esc(l)}</option>`).join("")}</select>` : ""}
            <input type="text" class="num" data-tv="${esc(t.id)}" inputmode="${t.kind === "time" ? "text" : "numeric"}" placeholder="${t.kind === "time" ? "mm:ss" : "seconds"}" value="${esc(t.kind === "time" ? mmss(r.seconds) : r.seconds ?? "")}"></div></div>`; }).join("")}
        <p style="margin:12px 0 0"><button id="msave">Save measurements</button></p><div id="mmsg"></div></div>
      <div class="card"><div class="label">Progress over months</div>${months.length ? `<div style="overflow-x:auto"><table class="prog"><tr><th></th>${months.map(k => `<th>${MONTHS[+k.slice(5) - 1].slice(0, 3)}</th>`).join("")}</tr>
        <tr><td>Weight</td>${months.map(k => `<td>${monthly[k].weight_kg ?? "–"}</td>`).join("")}</tr>
        ${tests.map(t => `<tr><td>${esc(t.name)}</td>${months.map((k, i) => { const r = (monthly[k].tests || {})[t.id]; return `<td>${esc(testValue(t, r).txt)}${i ? delta(t, (monthly[months[i - 1]].tests || {})[t.id], r) : ""}</td>`; }).join("")}</tr>`).join("")}</table></div>` : none("No measurements saved yet.")}</div>
      <div class="card"><div class="label">Screen time</div>${await screenHtml(from, to)}</div>
      <div class="card"><div class="label">Earnings</div>${await earningsHtml(from, to)}</div>
    </div>`;
  document.getElementById("msave").onclick = async () => {
    const msg = document.getElementById("mmsg"), out = { weight_kg: parseNum(document.getElementById("mw").value), tests: {} };
    if (Number.isNaN(out.weight_kg)) { msg.innerHTML = `<div class="notice err">Weight must be a number.</div>`; return; }
    for (const t of tests) {
      const raw = view.querySelector(`[data-tv="${t.id}"]`).value, lv = t.kind === "level" ? view.querySelector(`[data-tl="${t.id}"]`).value : null;
      const s = t.kind === "time" ? parseMmss(raw) : parseNum(raw);
      if (Number.isNaN(s)) { msg.innerHTML = `<div class="notice err">${esc(t.name)}: write ${t.kind === "time" ? "minutes:seconds, e.g. 24:35" : "a number of seconds"}.</div>`; return; }
      if (s != null || lv) out.tests[t.id] = t.kind === "level" ? { level: lv || null, seconds: s } : { seconds: s };
    }
    try { await updateJson(`data/monthly/${ym}.json`, { month: ym, weight_kg: null, tests: {} }, d => { d.month = ym; d.weight_kg = out.weight_kg; d.tests = out.tests; d.updated = new Date().toISOString(); }, `Monthly measurements ${ym}`); await pageMonth(ym); document.getElementById("mmsg").innerHTML = `<div class="notice">Saved.</div>`; }
    catch (e) { msg.innerHTML = problem(e); }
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
      <div id="msg"></div></div>
    ${window.HeadApp ? `<div class="card"><div class="label">Phone app</div>
      <p class="muted">Head ${esc(HeadApp.version())}. Screen time is uploaded every 3 hours. It needs Usage access for Head (Android settings).</p>
      <p>Usage access: <strong>${HeadApp.hasUsageAccess() ? "allowed" : "not allowed yet"}</strong></p>
      <p style="display:flex;gap:10px;flex-wrap:wrap"><button class="sec" id="ua">Open Usage access</button><button class="sec" id="sync">Upload screen time now</button></p>
      <p class="muted" style="font-size:14px">Last upload: ${esc(HeadApp.lastSync() || "none yet")}</p></div>`
    : `<div class="card"><div class="label">Android app</div><p class="muted" style="margin:0">Install Head on the phone from the <a href="https://github.com/${OWNER}/${DATA_REPO}/releases/latest" target="_blank" rel="noopener">latest release</a> (sign in to GitHub). Then save the token once inside the app.</p></div>`}`;
  document.getElementById("save").onclick = async () => {
    const v = document.getElementById("tok").value.trim(); if (v) { setToken(v); toApp(); }
    const m = document.getElementById("msg");
    try { await gh("registry/areas.json"); m.innerHTML = `<div class="notice">Works. <a href="#/">Open the dashboard</a></div>`; } catch (e) { m.innerHTML = problem(e); }
  };
  document.getElementById("clear").onclick = () => { setToken(""); pageSettings(); };
  if (window.HeadApp) {
    document.getElementById("ua").onclick = () => HeadApp.openUsageAccess();
    document.getElementById("sync").onclick = () => { HeadApp.syncNow(); setTimeout(pageSettings, 8000); };
  }
}

// In the Android app: new versions (answers from HeadApp.checkUpdate / installUpdate)
window.headUpdate = r => {
  const box = document.getElementById("upd"); if (!box || !r || !r.name) return;
  box.innerHTML = `<div class="card" style="background:var(--secondary-c)"><div class="label">New version available</div><p style="margin:0 0 10px">${esc(r.name)}</p><div id="updp"><button id="updb">Update</button></div></div>`;
  document.getElementById("updb").onclick = () => { document.getElementById("updp").innerHTML = `<div class="bar"><span style="width:0%"></span></div>`; HeadApp.installUpdate(); };
};
window.headUpdateProgress = p => {
  const el = document.getElementById("updp"); if (!el) return;
  if (typeof p === "number") { const s = el.querySelector(".bar span"); if (s) s.style.width = Math.round(p * 100) + "%"; }
  else if (p && p.message) el.innerHTML = `<p class="muted" style="margin:0">${esc(p.message)}</p><p style="margin:8px 0 0"><button id="updb">Update</button></p>`, document.getElementById("updb").onclick = () => HeadApp.installUpdate();
};
// In the Android app, the token is handed to the app so it can upload screen time in the background.
function toApp() { try { if (window.HeadApp && getToken()) HeadApp.setToken(getToken()); } catch (e) { } }
toApp();
document.addEventListener("visibilitychange", () => { if (!document.hidden && location.hash.startsWith("#/settings") && window.HeadApp) pageSettings(); });

// ---------- router ----------
const TITLES = { dashboard: "Today", day: "Day", week: "Week", month: "Month", notebook: "Notebook", projects: "Projects", tutoring: "Tutoring", finance: "Finance", manual: "Manual", settings: "Settings", more: "More" };
const MORE = ["notebook", "projects", "tutoring", "finance", "manual", "settings", "more"];
function pageMore() {
  view.innerHTML = `<div class="card list">${[["notebook", "Notebook", "Notes for the agenda"], ["projects", "Projects", "Plans and progress"], ["tutoring", "Tutoring", "Students and lessons"], ["finance", "Finance", "Sales record, payments, limit"], ["manual", "Manual", "How everything works"], ["settings", "Settings", "Token and phone app"]].map(([k, t, d]) => `<a class="item" href="#/${k}"><span>${t}<br><span class="muted">${d}</span></span><span class="muted">›</span></a>`).join("")}</div>`;
}
async function route(quiet) {
  const parts = (location.hash || "#/").replace(/^#\/?/, "").split("/").filter(Boolean);
  const sec = parts[0] || "dashboard";
  document.querySelectorAll(".topnav a").forEach(a => a.classList.toggle("on", a.dataset.nav === sec));
  document.querySelectorAll(".bottomnav a").forEach(a => a.classList.toggle("on", a.dataset.nav === (MORE.includes(sec) ? "more" : sec)));
  document.querySelector(".gear").classList.toggle("on", sec === "settings");
  document.getElementById("apptitle").textContent = TITLES[sec] || "Head";
  document.title = `${TITLES[sec] || "Head"} · Head`;
  const y = window.scrollY, slow = quiet ? null : setTimeout(() => { view.innerHTML = `<p class="muted">Loading…</p>`; }, 250);
  if (!quiet) window.headDirty = false;
  try {
    if (sec === "settings") pageSettings();
    else if (sec === "more") pageMore();
    else if (sec === "projects" && parts[1]) await pageProject(parts[1]);
    else if (sec === "projects") await pageProjects();
    else if (sec === "tutoring" && parts[1]) await pageStudent(parts[1]);
    else if (sec === "tutoring") await pageTutoring();
    else if (sec === "finance") await pageFinance(parts[1]);
    else if (sec === "day") await pageDay(parts[1]);
    else if (sec === "week") await pageWeek(parts[1]);
    else if (sec === "month") await pageMonth(parts[1]);
    else if (sec === "notebook") await pageNotebook();
    else if (sec === "manual" && parts[1]) await pageManualArea(parts[1], parts[2]);
    else if (sec === "manual") await pageManualOverview();
    else await pageDashboard();
  } catch (e) { view.innerHTML = problem(e); }
  clearTimeout(slow);
  if (quiet) { window.scrollTo(0, y); return; }
  if (dictation && sec !== "notebook") { try { dictation.stop(); } catch (e) { } }
  if (!(sec === "manual" && parts[2])) window.scrollTo(0, 0);
}
window.addEventListener("hashchange", () => route());
route();
