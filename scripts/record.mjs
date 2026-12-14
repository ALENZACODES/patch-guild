// Records the real API responses for a sample so demo mode can replay them without network.
import { runGuild } from "../docs/core.js";
import { readFileSync, writeFileSync } from "node:fs";
const [src, out] = process.argv.slice(2);
const tape = {};
const recFetch = async (url, init) => {
  const res = await fetch(url, init);
  let body = await res.json();
  // keep only what the agents read, so fixtures stay small
  if (url.startsWith("https://registry.npmjs.org/")) body = { versions: Object.fromEntries(Object.keys(body.versions || {}).map((v) => [v, 1])), "dist-tags": body["dist-tags"] };
  else if (url.startsWith("https://pypi.org/")) body = { info: { version: body.info && body.info.version }, releases: Object.fromEntries(Object.entries(body.releases || {}).map(([v, f]) => [v, f.length ? [1] : []])) };
  else if (url.includes("/vulns/")) body = { id: body.id, summary: body.summary, details: (body.details || "").slice(0, 400), aliases: body.aliases, upstream: body.upstream, database_specific: body.database_specific && { severity: body.database_specific.severity }, affected: (body.affected || []).map((a) => ({ package: a.package, ranges: a.ranges, ecosystem_specific: a.ecosystem_specific && { severity: a.ecosystem_specific.severity } })) };
  tape[(init && init.body ? "POST " : "GET ") + url + (init && init.body ? " " + init.body : "")] = { status: res.status, body };
  return { ok: res.ok, status: res.status, json: async () => body };
};
const r = await runGuild({ text: readFileSync(src, "utf8"), fetchImpl: recFetch });
writeFileSync(out, JSON.stringify({ recorded: new Date().toISOString(), source: src.split("/").pop(), tape }));
console.log(out, Object.keys(tape).length, "responses", r.findings.length, "findings", r.rounds, "rounds");
