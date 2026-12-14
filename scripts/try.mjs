import { runGuild } from "../docs/core.js";
import { readFileSync } from "node:fs";
const f = process.argv[2];
const r = await runGuild({ text: readFileSync(f, "utf8"), fetchImpl: fetch, onEvent: (e) => { if (e.type==="say"||e.type==="handoff") console.log(e.type, e.agent||e.from+">"+e.to, e.msg||e.why); } });
console.log(JSON.stringify(r.plan.map(p=>[p.name,p.from,p.to,p.fixes.length])), r.findings.length, r.rounds, r.remaining.length);
console.log(r.events.filter(e=>e.type==="tool").length, "tool calls");
