// Patch Guild core: five agents, real tools, shared by the browser and Node.
// No dependencies. Works with any fetch implementation passed in as tools.fetch.

export const OSV = "https://api.osv.dev/v1";

// ---------- manifest parsing ----------
export function detectEcosystem(text) {
  const t = text.trim();
  if (t.startsWith("{")) return "npm";
  return "PyPI";
}

export function parseManifest(text) {
  const eco = detectEcosystem(text);
  const deps = [];
  if (eco === "npm") {
    let j;
    try { j = JSON.parse(text); } catch (e) { throw new Error("package.json is not valid JSON: " + e.message); }
    for (const sec of ["dependencies", "devDependencies"]) {
      for (const [name, spec] of Object.entries(j[sec] || {})) {
        deps.push({ name, spec: String(spec), section: sec });
      }
    }
  } else {
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.replace(/#.*$/, "").trim();
      if (!line || line.startsWith("-")) continue;
      const m = line.match(/^([A-Za-z0-9_.\-]+)(\[[^\]]*\])?\s*(==|>=|~=|<=|>|<)?\s*([A-Za-z0-9_.\-*]+)?/);
      if (!m) continue;
      deps.push({ name: m[1], spec: (m[3] || "") + (m[4] || ""), section: "requirements" });
    }
  }
  return { ecosystem: eco, deps };
}

// ---------- versions ----------
function splitVer(v) {
  const s = String(v).replace(/^v/, "");
  const [main, pre] = s.split(/-(.+)/);
  const m = main.match(/^(\d+(?:\.\d+)*)(.*)$/);
  const nums = m ? m[1].split(".").map(Number) : [0];
  const tail = (pre || (m ? m[2] : "")) || "";
  return { nums, pre: tail };
}
export function cmpVer(a, b) {
  const A = splitVer(a), B = splitVer(b);
  const n = Math.max(A.nums.length, B.nums.length);
  for (let i = 0; i < n; i++) {
    const x = A.nums[i] || 0, y = B.nums[i] || 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  if (A.pre && !B.pre) return -1;
  if (!A.pre && B.pre) return 1;
  return A.pre < B.pre ? -1 : A.pre > B.pre ? 1 : 0;
}
export const isStable = (v) => !splitVer(v).pre;
export const major = (v) => splitVer(v).nums[0] || 0;

// Which version would this spec install today? (highest stable match)
export function satisfies(v, spec) {
  spec = String(spec).trim();
  if (!spec || spec === "*" || spec === "latest") return true;
  const base = spec.replace(/^(\^|~=|~|==|>=|<=|>|<|=)/, "");
  const op = spec.slice(0, spec.length - base.length);
  const c = cmpVer(v, base);
  const b = splitVer(base).nums;
  const vv = splitVer(v).nums;
  switch (op) {
    case "": case "=": case "==": return c === 0;
    case ">=": return c >= 0;
    case ">": return c > 0;
    case "<=": return c <= 0;
    case "<": return c < 0;
    case "^": {
      if (c < 0) return false;
      if (b[0] > 0) return vv[0] === b[0];
      if ((b[1] || 0) > 0) return vv[0] === 0 && vv[1] === b[1];
      return c === 0 || (vv[0] === 0 && vv[1] === 0 && vv[2] === b[2]);
    }
    case "~": return c >= 0 && vv[0] === b[0] && (vv[1] || 0) === (b[1] || 0);
    case "~=": {
      if (c < 0) return false;
      const keep = b.slice(0, Math.max(1, b.length - 1));
      return keep.every((x, i) => vv[i] === x);
    }
  }
  return false;
}

// ---------- tools (every network call goes through here and is logged) ----------
export function makeTools(fetchImpl, log) {
  async function call(agent, label, url, body) {
    const t0 = Date.now();
    const res = await fetchImpl(url, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : undefined);
    const ms = Date.now() - t0;
    if (!res.ok) { log({ type: "tool", agent, label, url, ms, ok: false, status: res.status }); throw new Error(label + " failed with HTTP " + res.status); }
    const j = await res.json();
    log({ type: "tool", agent, label, url, ms, ok: true, status: res.status });
    return j;
  }
  return {
    async versions(eco, name) {
      if (eco === "npm") {
        const j = await call("scout", "npm registry: " + name, "https://registry.npmjs.org/" + name.replace("/", "%2f"));
        return { versions: Object.keys(j.versions || {}), latest: (j["dist-tags"] || {}).latest };
      }
      const j = await call("scout", "PyPI: " + name, "https://pypi.org/pypi/" + encodeURIComponent(name) + "/json");
      const versions = Object.keys(j.releases || {}).filter((v) => (j.releases[v] || []).length > 0);
      return { versions, latest: j.info && j.info.version };
    },
    async queryBatch(agent, eco, pkgs) {
      const j = await call(agent, "OSV batch query (" + pkgs.length + " packages)", OSV + "/querybatch",
        { queries: pkgs.map((p) => ({ package: { name: p.name, ecosystem: eco }, version: p.version })) });
      return (j.results || []).map((r) => (r.vulns || []).map((v) => v.id));
    },
    async vuln(id) {
      return call("oracle", "OSV advisory " + id, OSV + "/vulns/" + encodeURIComponent(id));
    },
  };
}

// ---------- advisory helpers ----------
const SEV_RANK = { CRITICAL: 4, HIGH: 3, MODERATE: 2, MEDIUM: 2, LOW: 1 };
export function severityOf(v) {
  const s = (v.database_specific && v.database_specific.severity) || "";
  const up = String(s).toUpperCase();
  if (SEV_RANK[up]) return up === "MEDIUM" ? "MODERATE" : up;
  for (const a of v.affected || []) {
    const e = a.ecosystem_specific && a.ecosystem_specific.severity;
    if (e && SEV_RANK[String(e).toUpperCase()]) return String(e).toUpperCase();
  }
  return "UNRATED";
}
export const sevRank = (s) => SEV_RANK[s] || 0;

// Lowest version that fixes this advisory for a package currently at "current".
export function fixedVersionFor(v, eco, name, current) {
  const lname = name.toLowerCase().replace(/_/g, "-");
  let best = null, noFix = false;
  for (const a of v.affected || []) {
    const p = a.package || {};
    if (p.ecosystem !== eco || String(p.name).toLowerCase().replace(/_/g, "-") !== lname) continue;
    for (const r of a.ranges || []) {
      if (r.type !== "ECOSYSTEM" && r.type !== "SEMVER") continue;
      let intro = null;
      for (const ev of r.events || []) {
        if (ev.introduced !== undefined) intro = ev.introduced;
        if (ev.fixed !== undefined) {
          const inRange = (intro === "0" || intro === null || cmpVer(current, intro) >= 0) && cmpVer(current, ev.fixed) < 0;
          if (inRange && (!best || cmpVer(ev.fixed, best) < 0)) best = ev.fixed;
          intro = null;
        }
        if (ev.last_affected !== undefined) {
          if (intro !== null && cmpVer(current, intro) >= 0 && cmpVer(current, ev.last_affected) <= 0) noFix = true;
          intro = null;
        }
      }
      if (intro !== null && cmpVer(current, intro) >= 0) noFix = true;
    }
  }
  return best || (noFix ? null : null);
}

export async function pool(items, n, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; await fn(items[k], k); } });
  await Promise.all(workers);
}

// ---------- the guild ----------
export const AGENTS = {
  scout: { name: "Scout", role: "Reads the manifest and resolves real versions from the package registry" },
  oracle: { name: "Oracle", role: "Looks up every pinned version in the OSV vulnerability database" },
  tactician: { name: "Tactician", role: "Plans the smallest safe upgrade for each package" },
  smith: { name: "Smith", role: "Forges the patched manifest and the pull request text" },
  warden: { name: "Warden", role: "Re-checks the patched versions and sends failures back" },
};

export async function runGuild({ text, fetchImpl, onEvent = () => {}, briefer = null, maxRounds = 4 }) {
  const events = [];
  const log = (e) => { e.t = events.length; events.push(e); onEvent(e); };
  const say = (agent, msg, extra = {}) => log({ type: "say", agent, msg, ...extra });
  const handoff = (from, to, why) => log({ type: "handoff", from, to, why });
  const tools = makeTools(fetchImpl, log);

  // 1. Scout
  const { ecosystem, deps } = parseManifest(text);
  say("scout", "Found " + deps.length + " " + ecosystem + " dependencies. Resolving versions.");
  if (!deps.length) throw new Error("No dependencies found in that manifest.");
  const pkgs = [];
  const resolved = new Array(deps.length);
  await pool(deps, 6, async (d, k) => {
    let info;
    try { info = await tools.versions(ecosystem, d.name); }
    catch (e) { say("scout", "Could not reach the registry for " + d.name + ". Skipping it.", { warn: true }); return; }
    const stable = info.versions.filter(isStable).sort(cmpVer);
    const match = stable.filter((v) => satisfies(v, d.spec));
    const version = match.length ? match[match.length - 1] : null;
    if (!version) { say("scout", d.name + " " + d.spec + " matches no published version. Skipping it.", { warn: true }); return; }
    resolved[k] = { ...d, version, latest: info.latest, all: stable };
  });
  for (const r of resolved) if (r) pkgs.push(r);
  say("scout", "Resolved " + pkgs.length + " packages to exact versions.");
  handoff("scout", "oracle", pkgs.length + " exact versions to check");

  // 2. Oracle
  const ids = await tools.queryBatch("oracle", ecosystem, pkgs);
  const advisories = {};
  const uniq = [...new Set(ids.flat())];
  await pool(uniq, 6, async (id) => { advisories[id] = await tools.vuln(id); });
  const findings = [];
  for (let i = 0; i < pkgs.length; i++) {
    const seen = new Set();
    // prefer GHSA records (they carry a severity), skip aliases of advisories already counted
    const order = [...ids[i]].sort((a, b) => (b.startsWith("GHSA") ? 1 : 0) - (a.startsWith("GHSA") ? 1 : 0));
    for (const id of order) {
      const v = advisories[id];
      const keys = [id, ...(v.aliases || []), ...(v.upstream || [])];
      if (keys.some((k) => seen.has(k))) continue;
      keys.forEach((k) => seen.add(k));
      findings.push({ pkg: pkgs[i].name, version: pkgs[i].version, id, sev: severityOf(v),
        summary: v.summary || (v.details || "").split("\n")[0].slice(0, 140), aliases: (v.aliases || []).filter((a) => a.startsWith("CVE-")),
        fixed: fixedVersionFor(v, ecosystem, pkgs[i].name, pkgs[i].version) });
    }
  }
  findings.sort((a, b) => sevRank(b.sev) - sevRank(a.sev));
  const bySev = {};
  for (const f of findings) bySev[f.sev] = (bySev[f.sev] || 0) + 1;
  log({ type: "findings", findings: findings.slice(), bySev });
  say("oracle", findings.length ? findings.length + " known advisories across " + new Set(findings.map((f) => f.pkg)).size + " packages." : "No known advisories. This manifest is clean.");
  if (!findings.length) { log({ type: "done", clean: true }); return { ecosystem, pkgs, findings, plan: [], rounds: 0, events, remaining: [] }; }
  handoff("oracle", "tactician", findings.length + " advisories with fix ranges");

  // 3-5. Tactician -> Smith -> Warden loop
  const target = {};
  const notes = {};
  for (const f of findings) {
    const cur = target[f.pkg];
    if (f.fixed && (!cur || cmpVer(f.fixed, cur) > 0)) target[f.pkg] = f.fixed;
    if (!f.fixed) notes[f.pkg] = "No fixed version published for " + f.id;
  }
  let round = 0, remaining = [];
  let plan = [];
  while (round < maxRounds) {
    round++;
    plan = [];
    for (const p of pkgs) {
      const want = target[p.name];
      if (!want) continue;
      // smallest published stable version at or above the fix
      const cand = p.all.find((v) => cmpVer(v, want) >= 0);
      const to = cand || want;
      plan.push({ name: p.name, from: p.version, to, majorBump: major(to) > major(p.version), section: p.section,
        fixes: findings.filter((f) => f.pkg === p.name).map((f) => f.id) });
    }
    log({ type: "plan", round, plan });
    say("tactician", "Round " + round + ": " + plan.length + " upgrades planned, " + plan.filter((x) => x.majorBump).length + " cross a major version.");
    handoff("tactician", "smith", "upgrade plan, round " + round);
    say("smith", "Forged a patched manifest with " + plan.length + " version changes.");
    handoff("smith", "warden", "patched versions to verify");

    const check = plan.map((x) => ({ name: x.name, version: x.to }));
    const res = await tools.queryBatch("warden", ecosystem, check);
    remaining = [];
    for (let i = 0; i < check.length; i++) for (const id of res[i]) remaining.push({ pkg: check[i].name, version: check[i].version, id });
    log({ type: "verify", round, remaining });
    if (!remaining.length) { say("warden", "Every patched version is clear in OSV. Seal applied."); break; }
    say("warden", remaining.length + " advisories still hit the patched versions. Sending them back.", { warn: true });
    let moved = false;
    await pool(remaining.filter((r) => !advisories[r.id]), 6, async (r) => { advisories[r.id] = await tools.vuln(r.id); });
    for (const r of remaining) {
      const fx = fixedVersionFor(advisories[r.id], ecosystem, r.pkg, r.version);
      if (fx && cmpVer(fx, target[r.pkg]) > 0) { target[r.pkg] = fx; moved = true; }
      if (!fx) notes[r.pkg] = "No fixed version published for " + r.id;
      if (!findings.find((f) => f.id === r.id && f.pkg === r.pkg)) {
        const v = advisories[r.id];
        findings.push({ pkg: r.pkg, version: r.version, id: r.id, sev: severityOf(v), summary: v.summary || "", aliases: (v.aliases || []).filter((a) => a.startsWith("CVE-")), fixed: fx, foundBy: "warden" });
      }
    }
    handoff("warden", "tactician", remaining.length + " advisories still open");
    if (!moved) { say("tactician", "No newer fix exists for the rest. Marking them for a human.", { warn: true }); break; }
  }

  const patched = patchManifest(text, ecosystem, plan);
  const pr = prText({ ecosystem, plan, findings, remaining, notes, round });
  let brief = null;
  if (briefer) {
    try { brief = await briefer({ ecosystem, plan, findings: findings.slice(0, 25), remaining }); if (brief) log({ type: "brief", brief }); }
    catch (e) { say("tactician", "Briefing service unavailable, using the built-in plan notes.", { warn: true }); }
  }
  log({ type: "done", clean: remaining.length === 0, rounds: round });
  return { ecosystem, pkgs: pkgs.map(({ all, ...p }) => p), findings, plan, rounds: round, remaining, notes, patched, pr, brief, events };
}

export function patchManifest(text, eco, plan) {
  if (eco === "npm") {
    const j = JSON.parse(text);
    for (const x of plan) {
      const sec = j[x.section] || {};
      const old = String(sec[x.name] || "");
      const pre = (old.match(/^[\^~]/) || [""])[0];
      sec[x.name] = pre + x.to;
    }
    return JSON.stringify(j, null, 2) + "\n";
  }
  const map = Object.fromEntries(plan.map((x) => [x.name.toLowerCase(), x.to]));
  return text.split(/\r?\n/).map((line) => {
    const m = line.match(/^(\s*)([A-Za-z0-9_.\-]+)(\[[^\]]*\])?\s*(==|>=|~=|<=|>|<)?\s*([A-Za-z0-9_.\-*]+)?(.*)$/);
    if (!m || !map[m[2].toLowerCase()]) return line;
    return m[1] + m[2] + (m[3] || "") + "==" + map[m[2].toLowerCase()] + (m[6] || "");
  }).join("\n");
}

export function prText({ ecosystem, plan, findings, remaining, notes, round }) {
  const L = [];
  L.push("## Security upgrades from Patch Guild");
  L.push("");
  L.push("Checked against the OSV vulnerability database (" + ecosystem + "). Verified in " + round + " round" + (round === 1 ? "" : "s") + ".");
  L.push("");
  L.push("| Package | From | To | Advisories fixed | Note |");
  L.push("| --- | --- | --- | --- | --- |");
  for (const x of plan) L.push("| " + x.name + " | " + x.from + " | " + x.to + " | " + x.fixes.length + " | " + (x.majorBump ? "Major version change, run your tests" : "Same major version") + " |");
  L.push("");
  const crit = findings.filter((f) => f.sev === "CRITICAL" || f.sev === "HIGH");
  if (crit.length) {
    L.push("### High and critical advisories closed");
    for (const f of crit.slice(0, 12)) L.push("- " + f.pkg + " " + f.version + ": " + f.id + (f.aliases.length ? " (" + f.aliases.join(", ") + ")" : "") + " " + f.summary);
    L.push("");
  }
  if (remaining.length) {
    L.push("### Still open");
    for (const r of remaining) L.push("- " + r.pkg + " " + r.version + ": " + r.id);
  } else L.push("After the upgrade, OSV reports no known advisories for any changed package.");
  for (const [k, v] of Object.entries(notes || {})) L.push("- " + k + ": " + v);
  return L.join("\n") + "\n";
}
