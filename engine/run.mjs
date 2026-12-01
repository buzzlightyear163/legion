// LEGION runner: loads state, runs the 100 legionaries once against Montra's open API, writes state.json + board.json.
// Usage: node engine/run.mjs <dir>   (GitHub Actions runs it every ~15 minutes, see .github/workflows/legion.yml)
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
const E = createRequire(import.meta.url)("./core.cjs");
const API = "https://api.montramarkets.xyz";
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function api(path) {
  for (let i = 0; i < 4; i++) {
    try {
      const r = await fetch(API + path, { headers: { accept: "application/json", "user-agent": "legion-board/1 (+https://github.com/buzzlightyear163/legion)" } });
      if (r.ok) { const j = await r.json(); await sleep(150); return j; }
      if (r.status === 400 || r.status === 404) return null;
    } catch (e) {}
    await sleep(800 * (i + 1));
  }
  return null;
}

const dir = process.argv[2] || "out";
mkdirSync(dir, { recursive: true });
const sp = `${dir}/state.json`;
let S = E.fresh();
if (existsSync(sp)) { try { S = JSON.parse(readFileSync(sp, "utf8")); } catch (e) { console.log("state unreadable, starting fresh"); } }
const { board } = await E.run(S, api, { log: console.log, budget: 220, maxMs: 330e3 });
writeFileSync(sp, JSON.stringify(S));
writeFileSync(`${dir}/board.json`, JSON.stringify(board));
console.log(`board: ${board.fills.length} fills · ${board.stats.launches24} launches seen 24h · ${board.stats.open} open · ${board.stats.closed24} closed 24h · scout ${board.stats.scout}`);
