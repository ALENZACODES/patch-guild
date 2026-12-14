// Patch Guild briefing service. Plain Node, no dependencies.
// POST /api/brief with the Tactician's plan. A language model orders the rollout and writes
// risk notes. The answer is checked against the plan before it is returned.
import http from "node:http";

const PORT = process.env.PORT || 8787;
const ALLOW = (process.env.ALLOW_ORIGINS || "https://alenza.dev,http://alenza.dev,https://alenzacodes.github.io,http://localhost:8080,http://localhost:8461").split(",");
const hits = new Map();

function limited(ip) {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter((t) => now - t < 60000);
  arr.push(now);
  hits.set(ip, arr);
  return arr.length > 8;
}

const PROMPT = (facts) => [
  "You are the Tactician in a dependency security team. Below is a verified upgrade plan from the OSV vulnerability database.",
  "Return ONLY JSON with this shape:",
  '{"order":[package names, safest and most urgent first],"risks":{"package":"one sentence on what could break"},"tests":["up to 4 short checks to run after upgrading"],"headline":"one sentence summary for a pull request"}',
  "Use only package names from the plan. Do not invent versions or advisory ids.",
  "Plan: " + JSON.stringify(facts.plan.map((p) => ({ name: p.name, from: p.from, to: p.to, majorBump: p.majorBump, advisories: p.fixes.length }))),
  "Top advisories: " + JSON.stringify(facts.findings.slice(0, 20).map((f) => ({ pkg: f.pkg, sev: f.sev, summary: String(f.summary).slice(0, 120) }))),
].join("\n");

async function cohere(text) {
  const r = await fetch("https://api.cohere.com/v2/chat", { method: "POST",
    headers: { authorization: "Bearer " + process.env.COHERE_API_KEY, "content-type": "application/json" },
    body: JSON.stringify({ model: "command-a-03-2025", messages: [{ role: "user", content: text }], response_format: { type: "json_object" } }) });
  if (!r.ok) throw new Error("cohere " + r.status);
  const j = await r.json();
  return { model: "Cohere Command A", text: j.message.content.map((c) => c.text || "").join("") };
}
async function glm(text) {
  const r = await fetch("https://api.z.ai/api/paas/v4/chat/completions", { method: "POST",
    headers: { authorization: "Bearer " + process.env.ZAI_API_KEY, "content-type": "application/json" },
    body: JSON.stringify({ model: "glm-4.5-flash", messages: [{ role: "user", content: text }], thinking: { type: "disabled" } }) });
  if (!r.ok) throw new Error("glm " + r.status);
  const j = await r.json();
  return { model: "GLM-4.5-Flash", text: j.choices[0].message.content };
}

export function validate(raw, facts) {
  const m = String(raw).match(/\{[\s\S]*\}/);
  if (!m) throw new Error("no JSON in reply");
  const j = JSON.parse(m[0]);
  const names = facts.plan.map((p) => p.name);
  const order = (Array.isArray(j.order) ? j.order : []).filter((n) => names.includes(n));
  for (const n of names) if (!order.includes(n)) order.push(n);
  const risks = {};
  for (const [k, v] of Object.entries(j.risks || {})) if (names.includes(k)) risks[k] = String(v).slice(0, 240);
  const tests = (Array.isArray(j.tests) ? j.tests : []).slice(0, 4).map((t) => String(t).slice(0, 160));
  return { order: [...new Set(order)], risks, tests, headline: String(j.headline || "").slice(0, 200) };
}

async function brief(facts) {
  const text = PROMPT(facts);
  const errors = [];
  for (const fn of [cohere, glm]) {
    try { const out = await fn(text); return { ...validate(out.text, facts), model: out.model }; }
    catch (e) { errors.push(e.message); }
  }
  throw new Error("all providers failed: " + errors.join("; "));
}

const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin || "";
  const cors = { "access-control-allow-origin": ALLOW.includes(origin) ? origin : ALLOW[0], "access-control-allow-headers": "content-type", "access-control-allow-methods": "POST, GET, OPTIONS", vary: "origin" };
  if (req.method === "OPTIONS") { res.writeHead(204, cors); return res.end(); }
  if (req.method === "GET" && (req.url === "/" || req.url === "/health")) { res.writeHead(200, { ...cors, "content-type": "application/json" }); return res.end(JSON.stringify({ ok: true, service: "patch-guild-brief" })); }
  if (req.method !== "POST" || req.url !== "/api/brief") { res.writeHead(404, cors); return res.end(); }
  const ip = (req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0];
  if (limited(ip)) { res.writeHead(429, cors); return res.end(); }
  let body = "";
  for await (const chunk of req) { body += chunk; if (body.length > 200000) { res.writeHead(413, cors); return res.end(); } }
  try {
    const facts = JSON.parse(body);
    if (!Array.isArray(facts.plan) || !facts.plan.length || facts.plan.length > 60) throw new Error("bad plan");
    facts.findings = Array.isArray(facts.findings) ? facts.findings : [];
    const out = await brief(facts);
    res.writeHead(200, { ...cors, "content-type": "application/json" });
    res.end(JSON.stringify(out));
  } catch (e) {
    res.writeHead(502, { ...cors, "content-type": "application/json" });
    res.end(JSON.stringify({ error: e.message }));
  }
});
if (process.argv[1] && process.argv[1].endsWith("server.mjs")) server.listen(PORT, () => console.log("patch-guild brief on :" + PORT));
