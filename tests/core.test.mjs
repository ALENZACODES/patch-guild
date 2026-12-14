import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cmpVer, satisfies, parseManifest, fixedVersionFor, patchManifest, runGuild } from "../docs/core.js";
import { localBrief } from "../docs/brief.js";

test("version compare", () => {
  assert.equal(cmpVer("1.2.10", "1.2.9"), 1);
  assert.equal(cmpVer("2.2", "2.2.0"), 0);
  assert.equal(cmpVer("1.0.0-beta", "1.0.0"), -1);
});

test("range matching", () => {
  assert.ok(satisfies("4.17.21", "^4.17.4"));
  assert.ok(!satisfies("5.0.0", "^4.17.4"));
  assert.ok(satisfies("1.2.9", "~1.2.0"));
  assert.ok(!satisfies("1.3.0", "~1.2.0"));
  assert.ok(satisfies("0.18.1", "^0.18.0"));
  assert.ok(!satisfies("0.19.0", "^0.18.0"));
  assert.ok(satisfies("2.31.0", ">=2.0"));
  assert.ok(satisfies("1.4.2", "~=1.4"));
  assert.ok(!satisfies("2.0", "~=1.4"));
});

test("manifest parsing", () => {
  const npm = parseManifest('{"dependencies":{"a":"1.0.0"},"devDependencies":{"b":"^2.0.0"}}');
  assert.equal(npm.ecosystem, "npm");
  assert.equal(npm.deps.length, 2);
  const py = parseManifest("# c\nflask==1.0\nrequests>=2.0  # x\n-r other.txt\nuvicorn[standard]==0.20\n");
  assert.equal(py.ecosystem, "PyPI");
  assert.deepEqual(py.deps.map((d) => d.name), ["flask", "requests", "uvicorn"]);
});

test("fixed version from OSV ranges", () => {
  const v = { affected: [{ package: { ecosystem: "npm", name: "x" }, ranges: [{ type: "SEMVER", events: [{ introduced: "0" }, { fixed: "1.2.0" }, { introduced: "2.0.0" }, { fixed: "2.1.0" }] }] }] };
  assert.equal(fixedVersionFor(v, "npm", "x", "1.0.0"), "1.2.0");
  assert.equal(fixedVersionFor(v, "npm", "x", "2.0.5"), "2.1.0");
  assert.equal(fixedVersionFor(v, "npm", "x", "1.5.0"), null);
});

test("patching keeps range prefixes and comments", () => {
  const out = patchManifest('{"dependencies":{"a":"^1.0.0"}}', "npm", [{ name: "a", to: "1.2.0", section: "dependencies" }]);
  assert.equal(JSON.parse(out).dependencies.a, "^1.2.0");
  const py = patchManifest("flask==1.0  # web\nrequests==2.0", "PyPI", [{ name: "flask", to: "3.1.3" }]);
  assert.equal(py, "flask==3.1.3  # web\nrequests==2.0");
});

function replay(name) {
  const tape = JSON.parse(readFileSync(new URL("../docs/fixtures/" + name + "-demo.json", import.meta.url))).tape;
  return async (url, init) => {
    const key = (init && init.body ? "POST " : "GET ") + url + (init && init.body ? " " + init.body : "");
    const hit = tape[key];
    return hit ? { ok: true, status: 200, json: async () => hit.body } : { ok: false, status: 404, json: async () => ({}) };
  };
}

for (const [name, file] of [["npm", "package.json"], ["pypi", "requirements.txt"]]) {
  test("full guild run on recorded " + name + " data ends clean", async () => {
    const text = readFileSync(new URL("../docs/samples/" + file, import.meta.url), "utf8");
    const r = await runGuild({ text, fetchImpl: replay(name), briefer: async (f) => localBrief(f) });
    assert.ok(r.findings.length > 0);
    assert.equal(r.remaining.length, 0);
    assert.ok(r.plan.length > 0);
    assert.ok(r.events.some((e) => e.type === "handoff" && e.from === "warden" && e.to === "tactician") || r.rounds === 1);
    assert.ok(r.pr.includes("| Package |"));
    assert.equal(r.brief.order.length, r.plan.length);
  });
}

test("server validation drops invented packages", async () => {
  const { validate } = await import("../server/server.mjs");
  const facts = { plan: [{ name: "a" }, { name: "b" }] };
  const out = validate('noise {"order":["b","zzz"],"risks":{"zzz":"x","a":"y"},"tests":["t"],"headline":"h"}', facts);
  assert.deepEqual(out.order, ["b", "a"]);
  assert.deepEqual(Object.keys(out.risks), ["a"]);
});
