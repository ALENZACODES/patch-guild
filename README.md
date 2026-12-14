# Patch Guild

**Five agents raid your dependency vulnerabilities, and you watch it happen.**

Paste a `package.json` or `requirements.txt`, or point at a public GitHub repo. A party of five agents reads it, looks up every pinned version in the [OSV](https://osv.dev) vulnerability database, plans the smallest safe upgrades, forges the patched manifest and a pull request, then checks the patch again. If anything still hits the patched versions, the Warden sends it back to the Tactician for another round.

Each agent is a character in a pixel dungeon. Each vulnerable package is a monster with an HP bar equal to its open advisories. A monster only dies when the Warden has proven the new version clean.

**Play it:** https://alenza.dev/patch-guild/

![Patch Guild raid on a Node app: the Warden sends survivors back, then the patch verifies clean](docs/media/raid.gif)

## Why

Most small teams and student projects never run a dependency audit. When they do, the output is a wall of advisory IDs with no plan. The fix that clears one advisory can still be hit by another, so a single pass is often wrong. Patch Guild does the whole loop: find, plan, patch, verify, and repeat until the verification passes or no fix exists.

On the bundled Node demo (an Express shop API with eight pinned packages), the first plan leaves 4 advisories open on the patched versions. The Warden catches them, the Tactician raises those versions, and round 2 verifies clean: 70 advisories closed, 81 real tool calls.

![The Warden sends 4 surviving advisories back](docs/media/survived.png)

![66 advisories found in the Node demo](docs/media/battle.png)

## The party

| Agent | Job | Tools it calls |
| --- | --- | --- |
| Scout | Parses the manifest and resolves each range to the exact version it would install today | npm registry, PyPI JSON API |
| Oracle | Queries OSV for every exact version and pulls each advisory's details | OSV `/v1/querybatch`, `/v1/vulns/{id}` |
| Tactician | Reads each advisory's fix ranges and picks the smallest published version that clears all of them; flags major version jumps | OSV fix ranges, registry version lists; optional briefing service |
| Smith | Writes the patched manifest (keeping `^`/`~` prefixes and comments) and the pull request text | none, pure transform |
| Warden | Re-queries OSV with the patched versions. Clean means done. Anything left goes back to the Tactician | OSV `/v1/querybatch` |

Handoffs are explicit events (`scout -> oracle -> tactician -> smith -> warden -> tactician ...`), shown in the game as glowing scrolls and listed in the quest log with every tool call and its latency.

## Architecture

```
browser (GitHub Pages)                      optional
+------------------------------------+      +---------------------------+
| app.js   canvas game + quest log   |      | server/server.mjs (Render) |
| core.js  the five agents           | ---> | POST /api/brief            |
|   Scout -> Oracle -> Tactician     |      |  language model orders the |
|   -> Smith -> Warden --+           |      |  rollout and writes risk   |
|        ^---------------+ (retry)   |      |  notes; reply is checked   |
| brief.js built-in briefing         |      |  against the plan          |
+------------------------------------+      +---------------------------+
        |  registry.npmjs.org, pypi.org, api.osv.dev (all public, CORS)
```

* **No keys in the browser.** Registry and OSV calls are public. The briefing service keeps its keys in Render environment variables. It tries Cohere Command A, then GLM-4.5-Flash, and drops any package name the model invents.
* **Works without the server.** If the briefing service is asleep, the Tactician uses built-in rules (same major first, worst severity first), and the run still ends with a verified patch.
* **Replay mode.** Untick "Live tools" to replay recorded responses from the same APIs (`docs/fixtures/`), so the demo works offline and gives the same result every time.
* **Your manifest stays local.** Only package names and versions go to the public registries and OSV.

## Run it

```bash
git clone https://github.com/ALENZACODES/patch-guild
cd patch-guild
npm test                      # 8 tests, including two full guild runs on recorded data
node scripts/serve.mjs 8080   # open http://localhost:8080
```

Optional briefing service:

```bash
COHERE_API_KEY=... ZAI_API_KEY=... node server/server.mjs   # listens on :8787
```

Re-record the demo fixtures from the live APIs:

```bash
node scripts/record.mjs docs/samples/package.json docs/fixtures/npm-demo.json
node scripts/record.mjs docs/samples/requirements.txt docs/fixtures/pypi-demo.json
```

No dependencies and no build step. Node 18 or newer.

## What you get at the end

* **Findings:** every advisory with severity, CVE aliases, a link to OSV, and the version that fixes it
* **Upgrade plan:** from, to, advisories closed, and whether it crosses a major version
* **Patched manifest:** a line diff you can download
* **Pull request:** markdown ready to paste
* **Briefing:** rollout order, risk notes for risky upgrades, and checks to run

![Quest clear](docs/media/clear.png)

## Limits

* npm and PyPI only. Lockfiles and transitive dependencies are not read yet; the Scout resolves each direct range to the newest matching version.
* "Clean" means OSV lists no known advisory for that exact version today. It does not mean the code has no bugs.
* Major version upgrades can break your app. They are flagged, and the briefing asks you to test them separately.

## Credits

Data: [OSV.dev](https://osv.dev), the npm registry and PyPI. Fonts: Press Start 2P and Inter (SIL Open Font License, Google Fonts). All art is drawn in code for this project.

Built by John K in Toronto, Ontario. MIT licence.
