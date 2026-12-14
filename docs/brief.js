// Built-in briefing, used in replay mode or when the briefing service is asleep.
import { sevRank } from "./core.js";
export function localBrief({ plan, findings }) {
  const worst = {};
  for (const f of findings) worst[f.pkg] = Math.max(worst[f.pkg] || 0, sevRank(f.sev));
  const order = [...plan].sort((a, b) => (a.majorBump - b.majorBump) || ((worst[b.name] || 0) - (worst[a.name] || 0)) || (b.fixes.length - a.fixes.length)).map((p) => p.name);
  const risks = {};
  for (const p of plan) if (p.majorBump) risks[p.name] = "Moves from major version " + p.from.split(".")[0] + " to " + p.to.split(".")[0] + ". Read the changelog and run the full test suite before merging.";
  const tests = ["Install from a clean lockfile and run the full test suite", "Start the app and hit its main routes once"];
  if (plan.some((p) => p.majorBump)) tests.push("Ship the major version upgrades in a separate commit so they are easy to revert");
  const crit = findings.filter((f) => f.sev === "CRITICAL").length;
  return { order, risks, tests, headline: plan.length + " dependency upgrades close " + findings.length + " known advisories" + (crit ? ", " + crit + " of them critical" : "") + ".", model: "built-in rules" };
}
