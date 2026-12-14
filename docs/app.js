import { runGuild, AGENTS } from "./core.js";
import { localBrief } from "./brief.js";

const BRIEF_URL = "https://patch-guild-brief.onrender.com/api/brief";
const params = new URLSearchParams(location.search);
const SPEED = Number(params.get("speed") || 1);
// Film mode: a virtual clock so a recorder can step the game one frame at a time.
const FILM = params.get("film") === "1";
let vt = 0;
if (FILM) { performance.now = () => vt; }

// ---------------- DOM ----------------
const $ = (s) => document.querySelector(s);
const cv = $("#arena"), ctx = cv.getContext("2d");
const W = cv.width, H = cv.height;
let source = "npm";
const samples = {};
async function loadSample(name) {
  if (!samples[name]) samples[name] = await (await fetch(name === "npm" ? "samples/package.json" : "samples/requirements.txt")).text();
  return samples[name];
}
async function pickSource(s) {
  source = s;
  document.querySelectorAll("#srcTabs button").forEach((b) => b.classList.toggle("on", b.dataset.src === s));
  $("#repo").hidden = s !== "repo";
  $("#manifest").hidden = s === "repo";
  if (s === "npm" || s === "pypi") $("#manifest").value = await loadSample(s);
  if (s === "paste") { $("#manifest").value = ""; $("#manifest").placeholder = "Paste a package.json or requirements.txt here"; }
  $("#live").disabled = false;
}
document.querySelectorAll("#srcTabs button").forEach((b) => b.onclick = () => pickSource(b.dataset.src));
document.querySelectorAll("#lootTabs button").forEach((b) => b.onclick = () => showLoot(b.dataset.p));

const COLORS = { scout: "#5dff9b", oracle: "#b06bff", tactician: "#38b6ff", smith: "#ff9a3d", warden: "#ffd84a" };
$("#party").innerHTML = Object.entries(AGENTS).map(([k, a]) => '<div id="p-' + k + '"><i style="background:' + COLORS[k] + '"></i><b>' + a.name + "</b><span>" + a.role + "</span></div>").join("");

// ---------------- game state ----------------
const heroes = {
  scout: { x: 100, y: 450 }, oracle: { x: 200, y: 360 }, tactician: { x: 290, y: 470 }, smith: { x: 380, y: 365 }, warden: { x: 470, y: 465 },
};
for (const [k, h] of Object.entries(heroes)) Object.assign(h, { k, hx: h.x, hy: h.y, bubble: null, bubbleUntil: 0, flash: 0, act: 0 });
let monsters = [], particles = [], orbs = [], texts = [], banner = null, shake = 0, active = null;
let hud = { tools: 0, found: 0, slain: 0, round: 0 };
const queue = [];
let busyUntil = 0, result = null, running = false;

const SEV_COLOR = { CRITICAL: "#ff3355", HIGH: "#ff8a3d", MODERATE: "#ffd23f", LOW: "#5dff9b", UNRATED: "#9a93c4" };
const SEV_SIZE = { CRITICAL: 1.35, HIGH: 1.15, MODERATE: 1, LOW: 0.85, UNRATED: 0.85 };

function spawnBoss(pkg, list, i) {
  const slot = monsters.length, cols = 3;
  const x = 625 + (slot % cols) * 118 + (Math.floor(slot / cols) % 2) * 30;
  const y = 262 + Math.floor(slot / cols) * 100;
  const worst = list.reduce((w, f) => (SEV_ORDER.indexOf(f.sev) < SEV_ORDER.indexOf(w) ? f.sev : w), "UNRATED");
  monsters.push({ pkg, ids: new Set(list.map((f) => f.id)), f: { sev: worst }, n: list.length, max: list.length, x, y, vy: -6, dropY: -60 - Math.random() * 160, born: performance.now() + i * 140, dead: false, dieAt: 0, wob: Math.random() * 6, hit: 0 });
}
const SEV_ORDER = ["CRITICAL", "HIGH", "MODERATE", "LOW", "UNRATED"];

// ---------------- event playback ----------------
const DUR = { say: 1100, tool: 45, handoff: 1200, findings: 1700, plan: 1300, verify: 2000, brief: 900, done: 400 };
function setActive(k) {
  active = k;
  document.querySelectorAll(".party div").forEach((d) => d.classList.toggle("active", d.id === "p-" + k));
}
function logLine(html, cls = "") {
  const li = document.createElement("li");
  li.className = cls; li.innerHTML = html;
  const ol = $("#log"); ol.appendChild(li); ol.scrollTop = ol.scrollHeight;
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const tag = (k) => '<em style="color:' + COLORS[k] + '">' + AGENTS[k].name + "</em>";

const filmMarks = [];
function play(e) {
  const now = performance.now();
  if (FILM) filmMarks.push([Math.round(now), e.type, e.agent || e.from || "", e.type === "verify" ? e.remaining.length : e.type === "findings" ? e.findings.length : ""]);
  if (e.type === "say") {
    const h = heroes[e.agent]; setActive(e.agent);
    h.bubble = e.msg; h.bubbleUntil = now + 2600 / SPEED; h.act = now;
    logLine(tag(e.agent) + " " + esc(e.msg), e.warn ? "warn" : "");
  } else if (e.type === "tool") {
    hud.tools++; const h = heroes[e.agent]; h.flash = now; setActive(e.agent);
    for (let i = 0; i < 6; i++) particles.push({ x: h.x + (Math.random() - .5) * 30, y: h.y - 70, vx: (Math.random() - .5) * 1.5, vy: -1 - Math.random() * 2, life: 600, born: now, c: COLORS[e.agent], s: 3 });
    logLine("&gt; " + esc(e.label) + " <span class=pill>" + e.ms + " ms</span>" + (e.ok ? "" : " HTTP " + e.status), "tool");
  } else if (e.type === "handoff") {
    const a = heroes[e.from], b = heroes[e.to];
    orbs.push({ a, b, born: now, dur: 1000 / SPEED, c: COLORS[e.from], label: e.why });
    logLine(tag(e.from) + " hands off to " + tag(e.to) + ": " + esc(e.why));
  } else if (e.type === "findings") {
    hud.found = e.findings.length;
    const byPkg = {};
    for (const f of e.findings) (byPkg[f.pkg] = byPkg[f.pkg] || []).push(f);
    Object.entries(byPkg).forEach(([pkg, list], i) => spawnBoss(pkg, list, i));
    shake = 10;
    banner = { text: e.findings.length + " ADVISORIES", sub: Object.entries(e.bySev).map(([k, v]) => v + " " + k.toLowerCase()).join("  "), born: now, dur: 1800, c: "#ff4fa3" };
  } else if (e.type === "plan") {
    setActive("tactician"); hud.round = e.round;
    const h = heroes.smith;
    for (let i = 0; i < 40; i++) particles.push({ x: h.x + 10, y: h.y - 30, vx: (Math.random() - .5) * 6, vy: -Math.random() * 5, g: .2, life: 900, born: now, c: i % 2 ? "#ffcf3f" : "#ff7b00", s: 3 });
    logLine(tag("tactician") + " plan, round " + e.round + ": " + e.plan.map((p) => esc(p.name) + " " + p.from + " &rarr; " + p.to + (p.majorBump ? " (major)" : "")).join(", "));
  } else if (e.type === "verify") {
    setActive("warden");
    const left = {};
    for (const r of e.remaining) (left[r.pkg] = left[r.pkg] || new Set()).add(r.id);
    let k = 0, closed = 0;
    for (const m of monsters) {
      if (m.dead) continue;
      const now_ = left[m.pkg] || new Set();
      for (const id of m.ids) if (!now_.has(id)) closed++;
      for (const id of now_) if (!m.ids.has(id)) hud.found++;
      m.ids = now_; m.n = now_.size; m.max = Math.max(m.max, m.n);
      if (!m.n) { m.dead = true; m.dieAt = now + 300 + k * 160; k++; }
      else { m.hit = now; m.survived = true; }
    }
    hud.slain += closed;
    if (e.remaining.length) banner = { text: e.remaining.length + " SURVIVED", sub: "Warden sends them back to the Tactician", born: now, dur: 1800, c: "#ff8a3d" };
  } else if (e.type === "brief") {
    logLine(tag("tactician") + " briefing ready (" + esc(e.brief.model) + "): " + esc(e.brief.headline));
  } else if (e.type === "done") {
    setActive(null);
    banner = e.clean ? { text: "QUEST CLEAR", sub: "Every patched version verified clean in OSV", born: now, dur: 999999, c: "#ffcf3f", big: true }
                     : { text: "PARTIAL CLEAR", sub: "Some advisories have no published fix yet", born: now, dur: 999999, c: "#ff8a3d", big: true };
    for (let i = 0; i < 120; i++) particles.push({ x: W / 2, y: 200, vx: (Math.random() - .5) * 12, vy: -Math.random() * 9, g: .18, life: 2200, born: now, c: ["#ffcf3f", "#ff4fa3", "#38e8ff", "#5dff9b"][i % 4], s: 4 });
    if (result) { renderLoot(); showLoot("findings"); }
  }
  return (DUR[e.type] || 300) / SPEED;
}

// ---------------- drawing ----------------
function px(x, y, w, h, c) { ctx.fillStyle = c; ctx.fillRect(Math.round(x), Math.round(y), w, h); }

function drawRoom(t) {
  // back wall
  const g = ctx.createLinearGradient(0, 0, 0, 190); g.addColorStop(0, "#1b1245"); g.addColorStop(1, "#2a1d63");
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, 190);
  for (let y = 0; y < 190; y += 22) for (let x = (y / 22) % 2 ? -24 : 0; x < W; x += 48) { px(x + 1, y + 1, 46, 20, "#24195a"); px(x + 1, y + 1, 46, 3, "#30246f"); }
  // banners
  for (const bx of [300, 640]) {
    px(bx, 28, 40, 90, "#5b1a6e"); px(bx, 28, 40, 6, "#ffcf3f");
    ctx.fillStyle = "#5b1a6e"; ctx.beginPath(); ctx.moveTo(bx, 118); ctx.lineTo(bx + 20, 104); ctx.lineTo(bx + 40, 118); ctx.fill();
    ctx.fillStyle = "#ffcf3f"; ctx.beginPath(); ctx.moveTo(bx + 20, 50); ctx.lineTo(bx + 32, 56); ctx.lineTo(bx + 30, 78); ctx.lineTo(bx + 20, 88); ctx.lineTo(bx + 10, 78); ctx.lineTo(bx + 8, 56); ctx.fill();
  }
  // portal on the right
  const pg = ctx.createRadialGradient(780, 120, 5, 780, 120, 80);
  pg.addColorStop(0, "#ff4fa3"); pg.addColorStop(.5, "#6b1d9a" + "cc"); pg.addColorStop(1, "#00000000");
  ctx.fillStyle = pg; ctx.beginPath(); ctx.ellipse(780, 120, 70 + Math.sin(t / 300) * 4, 60, 0, 0, 7); ctx.fill();
  // floor
  const fg = ctx.createLinearGradient(0, 190, 0, H); fg.addColorStop(0, "#1a1240"); fg.addColorStop(1, "#0d0926");
  ctx.fillStyle = fg; ctx.fillRect(0, 190, W, H - 190);
  ctx.strokeStyle = "#2b2066"; ctx.lineWidth = 1;
  for (let i = 0; i < 9; i++) { const y = 190 + Math.pow(i / 8, 1.5) * (H - 190); ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
  for (let i = -10; i <= 10; i++) { ctx.beginPath(); ctx.moveTo(W / 2 + i * 40, 190); ctx.lineTo(W / 2 + i * 120, H); ctx.stroke(); }
  // torches
  for (const tx of [80, 480, 900]) {
    px(tx - 4, 80, 8, 30, "#4a3424");
    for (let i = 0; i < 3; i++) {
      const fl = Math.sin(t / 90 + i * 2 + tx) * 3;
      ctx.fillStyle = ["#ff4d00", "#ff9a00", "#ffe27a"][i];
      ctx.beginPath(); ctx.ellipse(tx, 72 - i * 3 + fl * .3, 9 - i * 2.5, 16 - i * 4 + fl, 0, 0, 7); ctx.fill();
    }
    const lg = ctx.createRadialGradient(tx, 70, 2, tx, 70, 120); lg.addColorStop(0, "#ff9a0033"); lg.addColorStop(1, "#ff9a0000");
    ctx.fillStyle = lg; ctx.fillRect(tx - 120, 0, 240, 240);
  }
}

// Original pixel heroes, drawn from rectangles. p = pixel size.
function drawHero(k, h, t) {
  const p = 4;
  const bob = Math.round(Math.sin(t / 260 + h.hx) * 1.5);
  const isActive = active === k;
  const lunge = isActive ? Math.min(1, (t - h.act) / 200) * Math.max(0, 1 - (t - h.act - 600) / 400) : 0;
  const x = h.hx + (isActive ? 22 : 0) * (lunge > 0 ? lunge : 0), y = h.hy + bob;
  h.x = x; h.y = y;
  // shadow and ring
  ctx.fillStyle = "#00000066"; ctx.beginPath(); ctx.ellipse(x, h.hy + 4, 22, 7, 0, 0, 7); ctx.fill();
  if (isActive) { ctx.strokeStyle = COLORS[k]; ctx.lineWidth = 3; ctx.globalAlpha = .6 + Math.sin(t / 120) * .3; ctx.beginPath(); ctx.ellipse(x, h.hy + 4, 30, 10, 0, 0, 7); ctx.stroke(); ctx.globalAlpha = 1; }
  const X = (c) => x + (c - 6) * p, Y = (r) => y - (16 - r) * p;
  const R = (c, r, w, hh, col) => px(X(c), Y(r), w * p, hh * p, col);
  const skin = "#ffd2a6", dark = "#1a1030";
  const step = isActive ? Math.round(Math.sin(t / 90)) : 0;
  const cfg = {
    scout: { body: "#2f9e5b", trim: "#7dffb0", hat: "hood", item: "bow" },
    oracle: { body: "#6a2fc9", trim: "#d9b3ff", hat: "wizard", item: "orb" },
    tactician: { body: "#1f5fbf", trim: "#9fd8ff", hat: "helm", item: "flag" },
    smith: { body: "#9a4b1c", trim: "#ffb36b", hat: "band", item: "hammer" },
    warden: { body: "#d8d2ee", trim: "#ffd84a", hat: "knight", item: "shield" },
  }[k];
  // legs
  R(4, 13 + (step > 0 ? -1 : 0), 2, 3, dark); R(7, 13 + (step < 0 ? -1 : 0), 2, 3, dark);
  // body
  R(3, 8, 7, 5, cfg.body); R(3, 8, 7, 1, cfg.trim); R(6, 9, 1, 4, cfg.trim);
  // arms
  R(2, 9, 1, 3, cfg.body); R(10, 9, 1, 3, cfg.body); R(2, 12, 1, 1, skin); R(10, 12, 1, 1, skin);
  // head
  R(4, 3, 5, 5, skin); R(5, 5, 1, 1, dark); R(7, 5, 1, 1, dark);
  if (k === "smith") { R(4, 6, 5, 2, "#6b3a1a"); R(5, 7, 3, 1, "#8a5228"); }
  // headgear
  if (cfg.hat === "hood") { R(3, 2, 7, 2, cfg.body); R(3, 3, 1, 4, cfg.body); R(9, 3, 1, 4, cfg.body); R(5, 1, 3, 1, cfg.body); }
  if (cfg.hat === "wizard") { R(2, 3, 9, 1, cfg.body); R(4, 1, 5, 2, cfg.body); R(5, -1, 3, 2, cfg.body); R(6, -3, 2, 2, cfg.body); R(6, -1, 1, 1, "#ffe27a"); }
  if (cfg.hat === "helm") { R(3, 2, 7, 2, "#8aa0c8"); R(6, 0, 1, 2, "#ff4757"); R(5, -1, 3, 1, "#ff4757"); }
  if (cfg.hat === "band") { R(4, 2, 5, 1, "#ff4757"); R(4, 1, 5, 1, "#3a2010"); }
  if (cfg.hat === "knight") { R(3, 2, 7, 3, "#c9c3e3"); R(4, 4, 5, 1, dark); R(6, 0, 1, 2, "#ffd84a"); }
  // items
  const swing = isActive ? Math.sin(t / 70) * 2 : 0;
  if (cfg.item === "bow") { R(11, 6, 1, 8, "#8a5a2b"); R(12, 5, 1, 1, "#8a5a2b"); R(12, 14, 1, 1, "#8a5a2b"); R(13, 6, 0.3, 8, "#fff"); }
  if (cfg.item === "orb") { R(11, 4, 1, 10, "#7a4b22"); ctx.fillStyle = "#38e8ff"; ctx.shadowColor = "#38e8ff"; ctx.shadowBlur = 16; ctx.beginPath(); ctx.arc(X(11.5), Y(3), 7 + (isActive ? 2 : 0), 0, 7); ctx.fill(); ctx.shadowBlur = 0; }
  if (cfg.item === "flag") { R(11, 1, 1, 13, "#c9c3e3"); R(12, 1, 4, 3, "#ff4757"); R(12, 2, 4, 1, "#ffcf3f"); }
  if (cfg.item === "hammer") { R(11, 6 + swing, 1, 7, "#7a4b22"); R(10, 4 + swing, 4, 3, "#9aa3b8"); }
  if (cfg.item === "shield") { R(10, 8, 4, 6, "#ffd84a"); R(11, 9, 2, 4, "#c47f00"); R(11.5, 9, 1, 4, "#fff3a8"); }
  // flash when a tool fires
  const fa = Math.max(0, 1 - (t - h.flash) / 250);
  if (fa > 0) { ctx.globalAlpha = fa * .5; ctx.fillStyle = COLORS[k]; ctx.beginPath(); ctx.arc(x, y - 36, 40, 0, 7); ctx.fill(); ctx.globalAlpha = 1; }
  // name plate
  ctx.font = "8px 'Press Start 2P'"; ctx.textAlign = "center";
  ctx.fillStyle = "#000a"; const nw = ctx.measureText(AGENTS[k].name).width + 10; ctx.fillRect(x - nw / 2, h.hy + 12, nw, 14);
  ctx.fillStyle = COLORS[k]; ctx.fillText(AGENTS[k].name.toUpperCase(), x, h.hy + 23);
}

function wrap(text, n) { const out = []; let line = ""; for (const w of String(text).split(" ")) { if ((line + " " + w).trim().length > n) { out.push(line.trim()); line = w; } else line += " " + w; } if (line.trim()) out.push(line.trim()); return out; }
function drawBubble(h, t) {
  if (!h.bubble || t > h.bubbleUntil) return;
  ctx.font = "8px 'Press Start 2P'";
  const lines = wrap(h.bubble, 30).slice(0, 4);
  const w = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 18, hh = lines.length * 13 + 12;
  let bx = Math.min(Math.max(h.x - w / 2, 8), W - w - 8), by = h.hy - 92 - hh;
  ctx.fillStyle = "#fffdf6"; ctx.strokeStyle = COLORS[h.k]; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.roundRect(bx, by, w, hh, 8); ctx.fill(); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(h.x - 6, by + hh); ctx.lineTo(h.x, by + hh + 10); ctx.lineTo(h.x + 6, by + hh); ctx.fill();
  ctx.fillStyle = "#1a1030"; ctx.textAlign = "left";
  lines.forEach((l, i) => ctx.fillText(l, bx + 9, by + 18 + i * 13));
}

function drawMonster(m, t) {
  if (t < m.born) return;
  if (m.dropY < 0) { m.vy += .8; m.dropY = Math.min(0, m.dropY + m.vy); if (m.dropY === 0 && !m.landed) { m.landed = true; shake = Math.max(shake, 3); } }
  const sev = m.f.sev, c = SEV_COLOR[sev] || "#9a93c4";
  const s = (SEV_SIZE[sev] || 1) * (0.8 + Math.min(0.45, Math.log2(1 + m.max) * 0.12));
  let x = m.x, y = m.y + m.dropY;
  if (m.dead && t > m.dieAt) {
    if (!m.boomed) {
      m.boomed = true; shake = Math.max(shake, sev === "CRITICAL" ? 12 : 6);
      for (let i = 0; i < 40; i++) particles.push({ x, y: y - 14, vx: (Math.random() - .5) * 9, vy: -Math.random() * 7, g: .25, life: 900, born: t, c: i % 3 ? c : "#fff", s: 4 + (i % 2) * 2 });
      for (let i = 0; i < 5; i++) particles.push({ coin: true, x, y: y - 10, tx: 330, ty: 18, born: t + i * 60, life: 800, c: "#ffcf3f" });
      particles.push({ beam: true, x1: heroes.warden.x + 40, y1: heroes.warden.y - 30, x2: x, y2: y - 14, born: t, life: 260, c: "#fff3a8" });
      texts.push({ x, y: y - 50, text: "PATCHED", c: "#5dff9b", born: t, life: 1100 });
    }
    return;
  }
  const hitA = Math.max(0, 1 - (t - m.hit) / 400);
  if (hitA > 0) x += Math.sin(t / 20) * 5 * hitA;
  const wob = Math.sin(t / 180 + m.wob) * 2;
  const r = 19 * s;
  ctx.fillStyle = "#00000066"; ctx.beginPath(); ctx.ellipse(x, m.y + 4, r, 6, 0, 0, 7); ctx.fill();
  if (sev === "CRITICAL" || sev === "HIGH") { ctx.fillStyle = c + "30"; ctx.beginPath(); ctx.arc(x, y - r * .6, r * 1.5 + Math.sin(t / 100) * 3, 0, 7); ctx.fill(); }
  ctx.fillStyle = hitA > 0 ? "#ffffff" : c; ctx.beginPath(); ctx.ellipse(x, y - r * .7, r + wob, r * .85 - wob, 0, Math.PI, 0); ctx.lineTo(x + r + wob, y); ctx.lineTo(x - r - wob, y); ctx.fill();
  ctx.fillStyle = "#ffffff55"; ctx.beginPath(); ctx.ellipse(x - r * .4, y - r * 1.1, r * .25, r * .15, -.5, 0, 7); ctx.fill();
  if (sev === "CRITICAL" || sev === "HIGH") { ctx.fillStyle = "#2a0a14"; ctx.beginPath(); ctx.moveTo(x - r * .6, y - r * 1.3); ctx.lineTo(x - r * .3, y - r * 1.95); ctx.lineTo(x - r * .1, y - r * 1.35); ctx.fill(); ctx.beginPath(); ctx.moveTo(x + r * .6, y - r * 1.3); ctx.lineTo(x + r * .3, y - r * 1.95); ctx.lineTo(x + r * .1, y - r * 1.35); ctx.fill(); }
  px(x - r * .45, y - r * .9, 6, 7, "#1a1030"); px(x + r * .2, y - r * .9, 6, 7, "#1a1030");
  px(x - r * .45 + 1, y - r * .9 + 1, 2, 2, "#fff"); px(x + r * .2 + 1, y - r * .9 + 1, 2, 2, "#fff");
  px(x - r * .3, y - r * .35, r * .6, 3, "#1a1030");
  const bw = 56, frac = m.n / m.max;
  px(x - bw / 2 - 2, y - r * 2 - 14, bw + 4, 9, "#000"); px(x - bw / 2, y - r * 2 - 12, bw * frac, 5, c);
  ctx.font = "8px 'Press Start 2P'"; ctx.textAlign = "center";
  ctx.fillStyle = "#fff"; ctx.fillText(String(m.n), x + bw / 2 + 12, y - r * 2 - 6);
  ctx.fillStyle = "#000a"; const lw = ctx.measureText(m.pkg).width + 8; ctx.fillRect(x - lw / 2, y + 8, lw, 13);
  ctx.fillStyle = m.survived ? "#ff8a3d" : "#fff"; ctx.fillText(m.pkg, x, y + 18);
}

function drawFx(t) {
  particles = particles.filter((q) => t - q.born < q.life);
  for (const q of particles) {
    const a = (t - q.born) / q.life; if (a < 0) continue;
    if (q.ring) { ctx.strokeStyle = q.c; ctx.lineWidth = 6 * (1 - a); ctx.beginPath(); ctx.arc(q.x, q.y, 20 + a * 420, 0, 7); ctx.stroke(); continue; }
    if (q.beam) { ctx.strokeStyle = q.c; ctx.lineWidth = 5 * (1 - a); ctx.shadowColor = q.c; ctx.shadowBlur = 20; ctx.beginPath(); ctx.moveTo(q.x1, q.y1); ctx.lineTo(q.x2, q.y2); ctx.stroke(); ctx.shadowBlur = 0; continue; }
    if (q.coin) { const e = a * a; px(q.x + (q.tx - q.x) * e - 4, q.y + (q.ty - q.y) * e - 4 - Math.sin(a * 3.14) * 60, 8, 8, q.c); continue; }
    q.x += q.vx; q.y += q.vy; q.vy += q.g || 0;
    ctx.globalAlpha = 1 - a; px(q.x, q.y, q.s, q.s, q.c); ctx.globalAlpha = 1;
  }
  texts = texts.filter((q) => t - q.born < q.life);
  for (const q of texts) { const a = (t - q.born) / q.life; ctx.globalAlpha = 1 - a; ctx.font = "10px 'Press Start 2P'"; ctx.textAlign = "center"; ctx.fillStyle = "#000"; ctx.fillText(q.text, q.x + 2, q.y - a * 30 + 2); ctx.fillStyle = q.c; ctx.fillText(q.text, q.x, q.y - a * 30); ctx.globalAlpha = 1; }
  orbs = orbs.filter((o) => t - o.born < o.dur + 300);
  for (const o of orbs) {
    const a = Math.min(1, (t - o.born) / o.dur);
    const x1 = o.a.hx, y1 = o.a.hy - 60, x2 = o.b.hx, y2 = o.b.hy - 60;
    const mx = (x1 + x2) / 2, my = Math.min(y1, y2) - 110;
    const bz = (u) => [(1 - u) * (1 - u) * x1 + 2 * (1 - u) * u * mx + u * u * x2, (1 - u) * (1 - u) * y1 + 2 * (1 - u) * u * my + u * u * y2];
    for (let i = 0; i < 10; i++) { const [tx, ty] = bz(Math.max(0, a - i * .03)); ctx.globalAlpha = (1 - i / 10) * .7; px(tx - 4, ty - 4, 8, 8, o.c); }
    ctx.globalAlpha = 1;
    const [ox, oy] = bz(a);
    ctx.shadowColor = o.c; ctx.shadowBlur = 25; ctx.fillStyle = "#fff"; ctx.beginPath(); ctx.arc(ox, oy, 9, 0, 7); ctx.fill(); ctx.shadowBlur = 0;
    // scroll label
    ctx.font = "8px 'Press Start 2P'"; ctx.textAlign = "center";
    const lab = "HANDOFF: " + o.label.toUpperCase().slice(0, 34);
    const lw = ctx.measureText(lab).width + 16;
    ctx.fillStyle = "#0b0820dd"; ctx.fillRect(mx - lw / 2, my - 34, lw, 18); ctx.strokeStyle = o.c; ctx.lineWidth = 2; ctx.strokeRect(mx - lw / 2, my - 34, lw, 18);
    ctx.fillStyle = "#fff"; ctx.fillText(lab, mx, my - 21);
  }
}

function drawBanner(t) {
  if (!banner) return;
  const a = (t - banner.born) / banner.dur; if (a > 1) { banner = null; return; }
  const ap = Math.min(1, (t - banner.born) / 250);
  ctx.save(); ctx.globalAlpha = a > .85 && !banner.big ? (1 - a) / .15 : 1;
  const y = banner.big ? 210 : 150;
  if (banner.big) { ctx.translate(W / 2, y); for (let i = 0; i < 16; i++) { ctx.rotate(Math.PI / 8); ctx.fillStyle = i % 2 ? "#ffcf3f18" : "#ff4fa318"; ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(500, -60); ctx.lineTo(500, 60); ctx.fill(); } ctx.setTransform(1, 0, 0, 1, 0, 0); }
  ctx.font = (banner.big ? 40 : 24) * (0.6 + .4 * ap) + "px 'Press Start 2P'"; ctx.textAlign = "center";
  ctx.fillStyle = "#000"; ctx.fillText(banner.text, W / 2 + 4, y + 4);
  ctx.fillStyle = banner.c; ctx.shadowColor = banner.c; ctx.shadowBlur = 24; ctx.fillText(banner.text, W / 2, y); ctx.shadowBlur = 0;
  ctx.font = "10px 'Press Start 2P'"; ctx.fillStyle = "#fff"; ctx.fillText(banner.sub, W / 2, y + 30);
  ctx.restore();
}

function frame(t) {
  while (queue.length && t >= busyUntil) busyUntil = t + play(queue.shift());
  ctx.save();
  if (shake > 0) { ctx.translate((Math.random() - .5) * shake, (Math.random() - .5) * shake); shake *= .88; if (shake < .5) shake = 0; }
  drawRoom(t);
  const live = monsters.filter((m) => !m.dead || t <= m.dieAt).sort((a, b) => a.y - b.y);
  live.forEach((m) => drawMonster(m, t));
  monsters.filter((m) => m.dead && t > m.dieAt && !m.boomed).forEach((m) => drawMonster(m, t));
  for (const k of Object.keys(heroes)) drawHero(k, heroes[k], t);
  for (const k of Object.keys(heroes)) drawBubble(heroes[k], t);
  drawFx(t);
  drawBanner(t);
  if (!running && !result && !queue.length) {
    ctx.font = "12px 'Press Start 2P'"; ctx.textAlign = "center"; ctx.fillStyle = "#fff"; ctx.globalAlpha = .6 + Math.sin(t / 300) * .4;
    ctx.fillText("PICK A QUEST AND PRESS START RAID", W / 2 + 120, 270); ctx.globalAlpha = 1;
  }
  ctx.restore();
  $("#h-tools").textContent = hud.tools; $("#h-found").textContent = hud.found; $("#h-slain").textContent = hud.slain; $("#h-round").textContent = hud.round;
  if (!FILM) requestAnimationFrame(frame);
}
if (FILM) { window.__step = (ms) => { vt += ms; frame(vt); return queue.length; }; window.__idle = () => !running && !queue.length; window.__marks = filmMarks; window.__sprite = (k) => { ctx.clearRect(0, 0, W, H); const h = heroes[k]; h.flash = -99999; drawHero(k, h, 0); return cv.toDataURL(); }; }
else requestAnimationFrame(frame);

// ---------------- running a raid ----------------
async function replayFetch(name) {
  const tape = (await (await fetch("fixtures/" + name + "-demo.json")).json()).tape;
  return async (url, init) => {
    const key = (init && init.body ? "POST " : "GET ") + url + (init && init.body ? " " + init.body : "");
    await new Promise((r) => setTimeout(r, 20 + Math.random() * 60));
    const hit = tape[key];
    if (!hit) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: hit.status < 400, status: hit.status, json: async () => hit.body };
  };
}
async function remoteBrief(facts) {
  const c = new AbortController(); const to = setTimeout(() => c.abort(), 45000);
  try {
    const r = await fetch(BRIEF_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(facts), signal: c.signal });
    if (!r.ok) throw new Error("HTTP " + r.status);
    return await r.json();
  } finally { clearTimeout(to); }
}

async function startRaid() {
  if (running) return;
  running = true; $("#go").disabled = true; $("#go").textContent = "RAIDING...";
  monsters = []; particles = []; orbs = []; texts = []; banner = null; result = null; hud = { tools: 0, found: 0, slain: 0, round: 0 };
  $("#log").innerHTML = ""; $("#loot").innerHTML = '<p class="empty">The guild is working...</p>';
  const live = $("#live").checked;
  try {
    let text = $("#manifest").value;
    if (source === "repo") {
      const m = $("#repo").value.trim().match(/github\.com\/([^/]+)\/([^/#?]+)/);
      if (!m) throw new Error("Enter a GitHub repo URL like https://github.com/owner/repo");
      const base = "https://raw.githubusercontent.com/" + m[1] + "/" + m[2].replace(/\.git$/, "") + "/HEAD/";
      let r = await fetch(base + "package.json");
      if (!r.ok) r = await fetch(base + "requirements.txt");
      if (!r.ok) throw new Error("No package.json or requirements.txt at the root of that repo.");
      text = await r.text();
      logLine(tag("scout") + " fetched the manifest from " + esc(m[1] + "/" + m[2]));
    }
    const canReplay = !live && (source === "npm" || source === "pypi");
    if (!live && !canReplay) throw new Error("Replay mode only has the two demo quests. Turn on live tools for your own manifest.");
    const fetchImpl = canReplay ? await replayFetch(source) : (u, i) => fetch(u, i);
    const briefer = async (facts) => {
      if (!canReplay) { try { return await remoteBrief(facts); } catch (e) { queue.push({ type: "say", agent: "tactician", msg: "The briefing service is asleep, so I used the built-in rules.", warn: true }); } }
      return localBrief(facts);
    };
    result = await runGuild({ text, fetchImpl, onEvent: (e) => queue.push(e), briefer });
  } catch (e) {
    queue.push({ type: "say", agent: "scout", msg: e.message, warn: true });
  } finally {
    running = false; $("#go").disabled = false; $("#go").textContent = "START RAID";
  }
}
$("#go").onclick = startRaid;

// ---------------- loot ----------------
let lootHtml = {};
function renderLoot() {
  const r = result;
  lootHtml.findings = r.findings.length ? "<table><tr><th>Severity</th><th>Package</th><th>Advisory</th><th>Fixed in</th></tr>" + r.findings.map((f) =>
    '<tr><td><span class="sev ' + f.sev + '">' + f.sev + "</span></td><td>" + esc(f.pkg) + " " + esc(f.version) + '</td><td><a href="https://osv.dev/vulnerability/' + encodeURIComponent(f.id) + '" target="_blank" rel="noopener">' + esc(f.id) + "</a> " + esc(f.aliases.join(" ")) + "<br><small>" + esc(f.summary) + "</small></td><td>" + esc(f.fixed || "none yet") + "</td></tr>").join("") + "</table>" : '<p class="empty">No known advisories. Clean manifest.</p>';
  lootHtml.plan = r.plan.length ? "<table><tr><th>Package</th><th>From</th><th>To</th><th>Advisories</th><th></th></tr>" + r.plan.map((p) => "<tr><td>" + esc(p.name) + "</td><td>" + p.from + "</td><td><b>" + p.to + "</b></td><td>" + p.fixes.length + "</td><td>" + (p.majorBump ? '<span class="sev HIGH">MAJOR</span>' : '<span class="sev LOW">SAFE</span>') + "</td></tr>").join("") + "</table><p>Verified in " + r.rounds + " round(s). " + (r.remaining.length ? r.remaining.length + " still open." : "OSV reports nothing left on the patched versions.") + "</p>" : '<p class="empty">Nothing to upgrade.</p>';
  const orig = r.ecosystem === "npm" ? JSON.stringify(JSON.parse($("#manifest").value || r.patched), null, 2).split("\n") : ($("#manifest").value || "").split(/\r?\n/);
  const pat = (r.patched || "").split("\n");
  lootHtml.patch = r.patched ? '<div class="btnrow"><button data-dl="patched">Download patched manifest</button></div><pre>' + pat.map((l, i) => l !== orig[i] && orig[i] !== undefined ? '<span class="del">- ' + esc(orig[i]) + '</span>\n<span class="add">+ ' + esc(l) + "</span>" : "  " + esc(l)).join("\n") + "</pre>" : "";
  lootHtml.pr = r.pr ? '<div class="btnrow"><button data-copy="pr">Copy pull request text</button><button data-dl="report">Download JSON report</button></div><pre>' + esc(r.pr) + "</pre>" : "";
  const b = r.brief;
  lootHtml.brief = b ? "<p><b>" + esc(b.headline) + '</b><span class="pill">' + esc(b.model) + "</span></p><h3>Rollout order</h3><ol>" + b.order.map((n) => "<li>" + esc(n) + (b.risks[n] ? "<br><small>" + esc(b.risks[n]) + "</small>" : "") + "</li>").join("") + "</ol><h3>Checks</h3><ul>" + b.tests.map((x) => "<li>" + esc(x) + "</li>").join("") + "</ul>" : '<p class="empty">No briefing for a clean manifest.</p>';
}
function showLoot(p) {
  document.querySelectorAll("#lootTabs button").forEach((b) => b.classList.toggle("on", b.dataset.p === p));
  $("#loot").innerHTML = lootHtml[p] || '<p class="empty">Start a raid to collect loot.</p>';
  $("#loot").querySelectorAll("[data-dl]").forEach((b) => b.onclick = () => {
    const isP = b.dataset.dl === "patched";
    const blob = new Blob([isP ? result.patched : JSON.stringify({ ...result, events: undefined }, null, 2)], { type: "text/plain" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob);
    a.download = isP ? (result.ecosystem === "npm" ? "package.json" : "requirements.txt") : "patch-guild-report.json"; a.click();
  });
  $("#loot").querySelectorAll("[data-copy]").forEach((b) => b.onclick = () => navigator.clipboard.writeText(result.pr).then(() => b.textContent = "Copied"));
}

// ---------------- boot ----------------
await pickSource(params.get("auto") || "npm");
if (params.get("replay") === "1") $("#live").checked = false;
if (params.get("auto")) { await document.fonts.ready; setTimeout(startRaid, Number(params.get("delay") || 800)); }
