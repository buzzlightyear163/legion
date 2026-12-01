/* LEGION engine (core.cjs) · 100 paper-trading agents in 10 cohorts on every new Montra launch.
   Pure JavaScript. engine/run.mjs runs it in GitHub Actions every ~15 minutes; it also runs in a browser for testing.
   Prices come from Montra's open API (token lists and each launch's trade tape). No keys, no wallets, no real HYPE.

   How a run works
   1. Read the newest launches (2 hours deep) and the graduated, trending and volume lists.
   2. For every launch under 2 hours old that traded since the last run, fetch the new trades and replay them in order.
      At each trade the legionaries check their rule; a buy is filled at that trade's price plus 0.5% slippage,
      paying the pool's fee (or the anti-snipe fee the trade itself paid). Exits are checked the same way.
   3. Older positions are marked at the latest list price; take profit, stop loss and time stops apply there.
   4. Equity is snapshotted for every legionary, and board.json is written: 1h / 24h / 7d PnL in HYPE,
      win rate, graduation hit and max drawdown, per legionary and per cohort, plus the latest fills. */
const LegionEngine = (() => {
  const ROMAN = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X"];
  const COHORTS = ["First Block", "Holder Count", "Volume Spike", "Dip Buyer", "Graduation Run", "Fee Reader", "Wallet Follower", "Late Entry", "Diamond", "Scalper"];
  const GRAD_X = 16.8, SQ = Math.sqrt(GRAD_X) - 1;
  const START = 10, SLIP = 0.005, TAPE_H = 2;
  const MIN = 60e3, HOUR = 3600e3, DAY = 86400e3;
  const AS_TIERS = [5, 10, 30, 60, 300, 900, 1800];

  const lerp = (a, b, j) => +(a + (b - a) * j / 9).toFixed(4);
  // Rule parameters per cohort, for legionary j = 0..9 (each legionary differs a little)
  const PARAMS = [
    j => ({ k: 1 + (j % 5), w: j < 5 ? 20 : 45, tp: lerp(.3, 1.2, j), sl: lerp(.35, .55, j), hold: (20 + 5 * j) * MIN, sz: .3, max: 8 }),
    j => ({ h: [25, 25, 30, 40, 50, 50, 60, 75, 100, 100][j], tp: [.4, .8, .5, .6, .5, 1, .7, .8, .6, 1.2][j], sl: [.25, .35, .3, .3, .25, .4, .3, .35, .3, .4][j], hold: (2 + (j % 4)) * HOUR, sz: .5, max: 6 }),
    j => ({ m: lerp(2, 4, j), n: 6 + (j % 3) * 2, tp: lerp(.25, .6, j), sl: lerp(.2, .35, j), hold: (1 + (j % 3)) * HOUR, sz: .5, max: 6 }),
    j => ({ pump: lerp(.8, 2, j), dip: [.3, .3, .35, .3, .4, .35, .3, .4, .35, .3][j], tp: lerp(.3, .6, j), sl: .25, hold: 2 * HOUR, sz: .6, max: 5 }),
    j => ({ g: lerp(.5, .8, j), tp: j % 2 ? null : lerp(.4, .8, j), sl: lerp(.2, .3, j), hold: 6 * HOUR, sz: .8, max: 4 }),
    j => ({ fee: j < 5 ? 10000 : 20000, as: [5, 10, 30, 5, 10, 30, 60, 5, 10, 30][j], h: [10, 15, 20, 20, 10, 15, 20, 30, 25, 30][j], tp: lerp(.3, .6, j), sl: .3, hold: 3 * HOUR, sz: .5, max: 6 }),
    j => ({ top: [5, 5, 10, 10, 20, 20, 30, 30, 50, 50][j], tp: j % 2 ? 1 : .5, sl: .3, hold: 3 * HOUR, sz: .6, max: 6 }),
    j => ({ age: (6 + (j % 5)) * HOUR, g: lerp(.1, .3, j), tp: lerp(.3, .6, j), sl: lerp(.2, .3, j), hold: 12 * HOUR, sz: 1, max: 4 }),
    j => ({ h: lerp(10, 30, j) | 0, sl: lerp(.7, .85, j), hold: 72 * HOUR, sz: .8, max: 5 }),
    j => ({ n: 3 + (j % 3), s: 60, tp: lerp(.08, .15, j), sl: lerp(.08, .12, j), hold: (2 + (j % 5)) * MIN, sz: .4, max: 3 })
  ];
  const AGENTS = [];
  for (let c = 0; c < 10; c++) for (let j = 0; j < 10; j++) {
    const p = PARAMS[c](j); p.sz = +(p.sz * (.8 + .05 * j)).toFixed(3);
    AGENTS.push({ i: c * 10 + j, c, j, id: `LEG-${ROMAN[c]}-${String(j + 1).padStart(2, "0")}`, p });
  }
  const BY = c => AGENTS.filter(a => a.c === c);

  // ---------- small helpers ----------
  const num = s => Number(s) || 0;
  const amt = s => num(s) / 1e18;
  const pctS = x => (x > 0 ? "+" : x < 0 ? "−" : "") + Math.abs(x * 100).toFixed(1) + "%";
  const pctI = x => Math.round(Math.abs(x) * 100) + "%";
  const short = a => a ? a.slice(0, 6) + "…" + a.slice(-4) : "";
  const dur = ms => ms < HOUR ? Math.max(1, Math.round(ms / MIN)) + "m" : (ms / HOUR).toFixed(ms < 10 * HOUR ? 1 : 0).replace(/\.0$/, "") + "h";
  const feeS = pips => (pips / 10000).toString().replace(/\.0+$/, "") + "%";
  const ord = k => k + (k === 1 ? "st" : k === 2 ? "nd" : k === 3 ? "rd" : "th");
  const asS = s => s >= 60 ? (s / 60) + " min" : s + " s";
  const r4 = x => Math.round(x * 1e4) / 1e4;

  function fresh() {
    return { v: 1, created: 0, runs: 0, last: 0, cursor: 0, p0: {}, tokens: {}, pos: [], closed: [], fills: [], eq: [], cash: AGENTS.map(() => START), wallets: {}, scout: [], reg: [] };
  }

  // token record from a Montra list entry
  function rec(t) {
    return { s: t.symbol, q: (t.quote && t.quote.symbol) || "HYPE", f: t.totalFeePips || 0, L: t.launchedAt, cr: (t.creator || "").toLowerCase(), img: t.imageUrl || "",
      lt: 0, tt: 0, lta: t.lastTradeAt || 0, sw: t.swaps || 0, ho: t.holders || 0, px: num(t.price), pr: t.graduation ? t.graduation.progressBps : 0, ga: 0, as: -1, R: null, td: 0, b: 0, e: [] };
  }
  function touch(T, t, now) {
    if (t.swaps != null) T.sw = t.swaps;
    if (t.holders != null) T.ho = t.holders;
    const px = num(t.price); if (px) T.px = px;
    if (t.lastTradeAt) T.lta = t.lastTradeAt;
    if (t.graduation) { T.pr = t.graduation.progressBps; if (t.graduation.stage === "graduated" && !T.ga) T.ga = t.graduation.graduatedAt || now; }
    T.rf = now;
  }
  // opening price per quote asset: a launch with no real trades still sits at its opening price
  function p0learn(S, t) {
    const q = t.quote && t.quote.symbol, px = num(t.price);
    if (!q || !px || !t.graduation) return;
    if (t.graduation.progressBps === 0 && (t.swaps || 0) <= 1) S.p0[q] = S.p0[q] ? Math.min(S.p0[q], px) : px;
  }
  const p0of = (S, T) => S.p0[T.q] || (T.px && T.pr > 50 ? T.px / (T.pr / 1e4 * SQ + 1) ** 2 : 0);
  const progress = (px, p0) => p0 ? (Math.sqrt(px / p0) - 1) / SQ : 0;

  function fill(S, f) { S.fills.push(f); }

  // ---------- positions ----------
  function enter(S, A, ca, T, t, px, why, fee) {
    const p = A.p;
    if (T.e.includes(A.i) || S.oc[A.i] >= p.max || S.cash[A.i] < p.sz) return false;
    S.cash[A.i] = r4(S.cash[A.i] - p.sz); S.oc[A.i]++;
    T.e.push(A.i); T.b++;
    const q = { a: A.i, ca, t0: t, px0: px * (1 + SLIP), f0: Math.min(.99, Math.max(T.f / 1e6, fee || 0)), sz: p.sz };
    S.pos.push(q);
    fill(S, { t, a: A.i, ca, s: T.s, img: T.img, k: "b", v: p.sz, why });
    return true;
  }
  const ret = (q, T, px) => (px * (1 - SLIP) / q.px0) * (1 - q.f0) * (1 - T.f / 1e6) - 1;
  function exit(S, q, T, t, px, why) {
    const r = ret(q, T, px), pnl = q.sz * r;
    S.cash[q.a] = r4(S.cash[q.a] + q.sz + pnl); S.oc[q.a]--;
    S.closed.push([q.a, q.ca, q.t0, t, r4(r), r4(pnl), q.sz]);
    fill(S, { t, a: q.a, ca: q.ca, s: T.s, img: T.img, k: "s", v: r4(r), why });
    q.x = 1;
  }
  function checkExit(S, q, T, t, px, P0) {
    if (q.x || !px) return;
    const A = AGENTS[q.a], p = A.p, ch = px * (1 - SLIP) / q.px0 - 1, held = t - q.t0;
    const grad = P0 && px >= GRAD_X * P0;
    if (A.c === 8) {
      if (grad) return exit(S, q, T, t, px, `Graduated at 16.8x open · held ${dur(held)}`);
      if (ch <= -p.sl) return exit(S, q, T, t, px, `Held to −${pctI(p.sl)}, then out`);
      if (held >= p.hold) return exit(S, q, T, t, px, `Time stop after ${dur(p.hold)}`);
      return;
    }
    if (A.c === 4 && grad) return exit(S, q, T, t, px, `Sold at graduation, 16.8x open`);
    if (p.tp != null && ch >= p.tp) return exit(S, q, T, t, px, `Take profit ${pctI(p.tp)} hit · held ${dur(held)}`);
    if (ch <= -p.sl) return exit(S, q, T, t, px, `Stop loss −${pctI(p.sl)} hit · held ${dur(held)}`);
    if (held >= p.hold) return exit(S, q, T, t, px, `Time stop after ${dur(p.hold)}`);
  }

  // ---------- trade-by-trade replay of one launch ----------
  function replay(S, ca, T, trades) {
    const R = T.R || (T.R = { b: {}, nh: 0, k: 0, hi: 0, fp: 0, lp: 0, w: [], ar: 0, early: [], fz: 0 });
    const P0 = p0of(S, T), base = () => P0 || R.fp;
    const scoutRank = new Map(S.scout.map((s, r) => [s[0], r]));
    const open = S.pos.filter(q => q.ca === ca && !q.x);
    const fee = T.f / 1e6;
    for (const tr of trades) {
      const t = tr.t, px = num(tr.price); if (!px) continue;
      const w = (tr.sender || "").toLowerCase(), q = amt(tr.quoteAmount), tok = amt(tr.tokenAmount), isC = w === T.cr;
      const age = (t - T.L) / 1000, fr = q > 0 ? amt(tr.hookFee) / q : 0;
      if (!R.fp) R.fp = px;
      if (tr.isBuy && age <= 1800 && fr > 2.5 * fee + .02) R.ar = Math.max(R.ar, age);
      // holders, from the tape (wallets holding more than one token)
      const prevH = R.nh, before = R.b[w] || 0, after = before + (tr.isBuy ? tok : -tok);
      if (before <= 1 && after > 1) R.nh++; else if (before > 1 && after <= 1) R.nh--;
      if (after > 1) R.b[w] = after; else delete R.b[w];
      if (tr.isBuy && !isC) R.k++;
      const lp = R.lp || px; R.lp = px;
      R.hi = Math.max(R.hi, px);
      R.w.push([t, q, tr.isBuy ? 1 : 0]); while (R.w.length && t - R.w[0][0] > 10 * MIN) R.w.shift();
      if (P0 && px >= GRAD_X * P0 && !T.ga) T.ga = t;
      // early buyers, for the Wallet Follower scout list
      if (!R.fz) {
        for (const e of R.early) if (px > e[2]) e[2] = px;
        if (tr.isBuy && !isC && age <= 600 && R.early.length < 80) R.early.push([w, px, px]);
        if (age >= 3600) finalizeScout(S, T);
      }
      // exits first, at this trade's price
      for (const o of open) checkExit(S, o, T, t, px, P0);
      if (age > TAPE_H * 3600) continue;
      const buyFee = tr.isBuy && fr > fee ? fr : fee;
      // I · First Block
      if (tr.isBuy && !isC) for (const A of BY(0)) if (R.k === A.p.k && age <= A.p.w)
        enter(S, A, ca, T, t, px, `Took the ${ord(A.p.k)} buy, ${Math.round(age)}s after launch · fee ${feeS(T.f)}` + (buyFee > fee * 2 ? ` · paid ${pctI(buyFee)} anti-snipe fee` : ""), buyFee) && open.push(S.pos.at(-1));
      // II · Holder Count
      for (const A of BY(1)) if (prevH < A.p.h && R.nh >= A.p.h)
        enter(S, A, ca, T, t, px, `Crossed ${A.p.h} holders · ${dur(age * 1000)} after launch · fee ${feeS(T.f)}`, buyFee) && open.push(S.pos.at(-1));
      // III · Volume Spike
      if (age >= 300) {
        let v5 = 0, vp = 0, n5 = 0;
        for (const [wt, wq] of R.w) { if (t - wt <= 5 * MIN) { v5 += wq; n5++; } else vp += wq; }
        const x = vp > 0 ? v5 / vp : 0;
        for (const A of BY(2)) if (n5 >= A.p.n && x >= A.p.m)
          enter(S, A, ca, T, t, px, `5m volume ${x.toFixed(1)}x · ${n5} trades in 5m · ${R.nh} holders`, buyFee) && open.push(S.pos.at(-1));
      }
      // IV · Dip Buyer
      const b0 = base();
      if (b0) for (const A of BY(3)) {
        const lvl = R.hi * (1 - A.p.dip);
        if (R.hi >= b0 * (1 + A.p.pump) && px <= lvl && lp > lvl)
          enter(S, A, ca, T, t, px, `First −${pctI(1 - px / R.hi)} dip after a +${pctI(R.hi / b0 - 1)} run`, buyFee) && open.push(S.pos.at(-1));
      }
      // V · Graduation Run
      if (P0) { const g = progress(px, P0), g0 = progress(lp, P0);
        for (const A of BY(4)) if (g >= A.p.g && g0 < A.p.g && g < 1)
          enter(S, A, ca, T, t, px, `Bought at ${pctI(g)} to graduation · ${R.nh} holders`, buyFee) && open.push(S.pos.at(-1));
      }
      // VI · Fee Reader
      const win = T.as > 0 ? T.as : (T.as === 0 ? 0 : (R.ar > 0 ? AS_TIERS.find(x => x >= R.ar) || 1800 : -1));
      if (win > 0 && age > win) for (const A of BY(5)) if (T.f <= A.p.fee && win >= A.p.as && R.nh >= A.p.h)
        enter(S, A, ca, T, t, px, `Fee ${feeS(T.f)} · anti-snipe ${asS(win)} on · ${R.nh} holders`, fee) && open.push(S.pos.at(-1));
      // VII · Wallet Follower
      if (tr.isBuy && !isC && scoutRank.has(w)) { const r = scoutRank.get(w), s = S.scout[r];
        for (const A of BY(6)) if (r < A.p.top)
          enter(S, A, ca, T, t, px * 1.005, `Copied ${short(w)} · ${s[1]} of ${s[2]} early buys ran 2x`, buyFee) && open.push(S.pos.at(-1));
      }
      // IX · Diamond
      if (age <= 3600) for (const A of BY(8)) if (prevH < A.p.h && R.nh >= A.p.h)
        enter(S, A, ca, T, t, px, `Bought at ${A.p.h} holders · holding to graduation or −${pctI(A.p.sl)}`, buyFee) && open.push(S.pos.at(-1));
      // X · Scalper
      if (tr.isBuy && !isC) {
        let n = 0; for (let i = R.w.length - 1; i >= 0 && R.w[i][2] === 1 && t - R.w[i][0] <= 60e3; i--) n++;
        for (const A of BY(9)) if (n === A.p.n)
          enter(S, A, ca, T, t, px, `${n} buys in a row inside 60s · in for a quick ${pctI(A.p.tp)}`, buyFee) && open.push(S.pos.at(-1));
      }
    }
    if (trades.length) { const l = trades.at(-1); T.lt = l.id; T.tt = l.t; T.px = num(l.price) || T.px; }
  }
  function finalizeScout(S, T) {
    const R = T.R; if (!R || R.fz) return;
    for (const [w, px, mx] of R.early) { const s = S.wallets[w] || (S.wallets[w] = [0, 0]); s[1]++; if (mx >= 2 * px) s[0]++; }
    R.fz = 1; R.early = [];
  }
  function buildScout(S) {
    const all = Object.entries(S.wallets);
    if (all.length > 4000) { all.sort((a, b) => b[1][1] - a[1][1]); S.wallets = Object.fromEntries(all.slice(0, 3000)); }
    S.scout = Object.entries(S.wallets).filter(([, s]) => s[1] >= 4 && s[0] >= 2)
      .sort((a, b) => (b[1][0] + 1) / (b[1][1] + 2) - (a[1][0] + 1) / (a[1][1] + 2) || b[1][0] - a[1][0])
      .slice(0, 50).map(([w, s]) => [w, s[0], s[1]]);
  }

  // ---------- one run ----------
  async function run(S, api, opt = {}) {
    const now = opt.now || Date.now(), budget = opt.budget || 200, maxMs = opt.maxMs || 300e3, t0 = Date.now();
    let req = 0;
    const get = async p => { if (req >= budget || Date.now() - t0 > maxMs) return null; req++; try { return await api(p); } catch (e) { return null; } };
    const log = opt.log || (() => {});
    if (!S.created) S.created = now;
    S.oc = AGENTS.map(a => S.pos.filter(q => q.a === a.i && !q.x).length);
    const seenNow = new Set();

    // 1 · newest launches, 2 hours deep
    const horizon = now - TAPE_H * HOUR - 10 * MIN;
    let reg = 0, maxL = S.cursor;
    for (let page = 1; page <= 30; page++) {
      const j = await get(`/api/tokens?sort=new&limit=100&page=${page}`);
      if (!j || !j.tokens || !j.tokens.length) break;
      for (const t of j.tokens) {
        const ca = String(t.address).toLowerCase(); p0learn(S, t);
        let T = S.tokens[ca];
        if (!T) { if (t.launchedAt < horizon) continue; T = S.tokens[ca] = rec(t); if (t.launchedAt > S.cursor) reg++; }
        touch(T, t, now); seenNow.add(ca); maxL = Math.max(maxL, t.launchedAt);
      }
      if (j.tokens.at(-1).launchedAt < horizon) break;
    }
    S.cursor = maxL; S.reg.push([now, reg]);

    // 2 · graduations, trending and volume (prices for older positions, Late Entry candidates)
    const g = await get(`/api/tokens?sort=graduated&limit=100`);
    if (g && g.tokens) for (const t of g.tokens) { const T = S.tokens[String(t.address).toLowerCase()]; if (T) { touch(T, t, now); seenNow.add(String(t.address).toLowerCase()); } }
    const late = new Map();
    for (const sort of ["trending", "volume"]) {
      const j = await get(`/api/tokens?sort=${sort}&limit=100`);
      if (j && j.tokens) for (const t of j.tokens) {
        const ca = String(t.address).toLowerCase(); let T = S.tokens[ca];
        if (!T && now - t.launchedAt >= 6 * HOUR) T = S.tokens[ca] = Object.assign(rec(t), { td: 1 });
        if (!T) continue;
        touch(T, t, now); seenNow.add(ca);
        if (now - t.launchedAt >= 6 * HOUR) late.set(ca, t);
      }
    }

    // 3 · trade tapes for launches under 2 hours old
    const due = Object.entries(S.tokens).filter(([, T]) => !T.td && now - T.L <= TAPE_H * HOUR + 10 * MIN && T.sw >= 2 && T.lta > T.tt)
      .sort((a, b) => a[1].L - b[1].L);
    let taped = 0;
    for (const [ca, T] of due) {
      if (req >= budget - 4) break;
      if (T.as < 0 && T.f <= 20000 && T.sw >= 15) { const d = await get(`/api/tokens/${ca}`); if (d && d.pool) T.as = d.pool.earlyBuyFeeWindow || 0; }
      const got = []; let before = null;
      for (let pg = 0; pg < 12; pg++) {
        const j = await get(`/api/tokens/${ca}/trades?limit=200` + (before ? `&before=${before}` : ""));
        if (!j || !j.trades || !j.trades.length) break;
        let stop = false;
        for (const tr of j.trades) { if (tr.id <= T.lt) { stop = true; break; } got.push(tr); }
        before = j.trades.at(-1).id;
        if (stop || j.trades.length < 200) break;
      }
      got.sort((a, b) => a.id - b.id);
      if (got.length) { replay(S, ca, T, got); taped++; }
    }

    // 4 · launches past 2 hours: close the tape, keep a light record only if a legionary traded it
    for (const [ca, T] of Object.entries(S.tokens)) {
      if (T.td || now - T.L <= TAPE_H * HOUR + 10 * MIN) continue;
      if (T.R) finalizeScout(S, T);
      T.R = null; T.td = 1;
      if (!T.b && !late.has(ca)) delete S.tokens[ca];
    }

    // 5 · VIII · Late Entry: launches older than 6 hours that are still growing
    for (const [ca, t] of late) {
      const T = S.tokens[ca]; if (!T) continue;
      const age = now - T.L, px = num(t.price), ho = t.holders || 0;
      if (!T.hs || now - T.hs[0] > 3 * HOUR) { T.hs = [now, ho, px]; continue; }
      const dt = now - T.hs[0]; if (dt < 45 * MIN || !T.hs[1]) continue;
      const gr = ho / T.hs[1] - 1;
      if (px >= T.hs[2] && (t.traders1h || 0) >= 5)
        for (const A of BY(7)) if (age >= A.p.age && gr >= A.p.g)
          enter(S, A, ca, T, now, px, `${dur(age)} old · holders +${pctI(gr)} in ${dur(dt)} · still growing`, T.f / 1e6);
    }

    // 6 · refresh prices of older open positions not seen in a list this run
    const stale = [...new Set(S.pos.filter(q => !q.x).map(q => q.ca))].filter(ca => S.tokens[ca] && S.tokens[ca].td && !seenNow.has(ca))
      .sort((a, b) => (S.tokens[a].rf || 0) - (S.tokens[b].rf || 0));
    for (const ca of stale) {
      const T = S.tokens[ca];
      if (now - (T.rf || 0) < (now - T.L < 12 * HOUR ? 10 * MIN : 40 * MIN)) continue;
      const d = await get(`/api/tokens/${ca}`); if (!d) break;
      touch(T, d, now);
    }

    // 7 · exits at the latest price (take profit, stop loss, graduation, time stops)
    for (const q of S.pos) { const T = S.tokens[q.ca]; if (T) checkExit(S, q, T, now, T.px, p0of(S, T)); }
    S.pos = S.pos.filter(q => !q.x);

    // 8 · equity snapshot, pruning, scout list
    const eq = AGENTS.map(a => S.cash[a.i]);
    for (const q of S.pos) { const T = S.tokens[q.ca]; eq[q.a] += q.sz * (1 + (T && T.px ? ret(q, T, T.px) : 0)); }
    S.eq.push([now, eq.map(r4)]);
    S.eq = S.eq.filter((e, i, arr) => now - e[0] <= DAY || (now - e[0] <= 7 * DAY && (i === 0 || Math.floor(e[0] / HOUR) !== Math.floor(arr[i - 1][0] / HOUR))));
    S.closed = S.closed.filter(c => now - c[3] <= 7 * DAY);
    S.reg = S.reg.filter(r => now - r[0] <= DAY);
    S.fills.sort((a, b) => b.t - a.t); S.fills = S.fills.slice(0, 120);
    const keep = new Set([...S.pos.map(q => q.ca), ...S.closed.map(c => c[1])]);
    for (const [ca, T] of Object.entries(S.tokens)) if (T.td && !keep.has(ca) && !(T.hs && now - T.hs[0] < 3 * HOUR) && now - T.L > 8 * HOUR) delete S.tokens[ca];
    buildScout(S);
    S.runs++; S.last = now; delete S.oc;
    log(`run ${S.runs}: ${req} requests · ${reg} new launches · ${taped} tapes · ${S.pos.length} open · ${S.closed.length} closed (7d)`);
    return { board: board(S, now), req, taped, reg };
  }

  // ---------- the public board ----------
  function board(S, now) {
    const W = { "1h": HOUR, "24h": DAY, "7d": 7 * DAY }, windows = {};
    const eqAt = from => { if (from <= S.created) return AGENTS.map(() => START); const e = S.eq.find(x => x[0] >= from); return e ? e[1] : AGENTS.map(() => START); };
    const nowEq = S.eq.length ? S.eq.at(-1)[1] : AGENTS.map(() => START);
    for (const [k, ms] of Object.entries(W)) {
      const from = now - ms, e0 = eqAt(from), snaps = S.eq.filter(x => x[0] >= from);
      const st = AGENTS.map(() => ({ w: 0, n: 0, b: 0, g: 0 }));
      for (const [a, ca, t0, t1, r] of S.closed) {
        if (t1 >= from) { st[a].n++; if (r > 0) st[a].w++; }
        if (t0 >= from) { st[a].b++; const T = S.tokens[ca]; if (T && T.ga && T.ga >= t0) st[a].g++; }
      }
      for (const q of S.pos) if (q.t0 >= from) { st[q.a].b++; const T = S.tokens[q.ca]; if (T && T.ga && T.ga >= q.t0) st[q.a].g++; }
      const mdd = series => { let pk = -Infinity, dd = 0; for (const v of series) { pk = Math.max(pk, v); if (pk > 0) dd = Math.max(dd, (pk - v) / pk); } return r4(dd); };
      const series = i => [e0[i], ...snaps.map(x => x[1][i])];
      const agents = AGENTS.map(a => [r4(nowEq[a.i] - e0[a.i]), st[a.i].n ? r4(st[a.i].w / st[a.i].n) : null, st[a.i].b ? r4(st[a.i].g / st[a.i].b) : null, mdd(series(a.i)), st[a.i].n, st[a.i].b]);
      const cohorts = COHORTS.map((_, c) => {
        const ids = BY(c).map(a => a.i), sum = arr => ids.reduce((s, i) => s + arr[i], 0);
        const n = ids.reduce((s, i) => s + st[i].n, 0), w = ids.reduce((s, i) => s + st[i].w, 0), b = ids.reduce((s, i) => s + st[i].b, 0), gg = ids.reduce((s, i) => s + st[i].g, 0);
        return [r4(sum(nowEq) - sum(e0)), n ? r4(w / n) : null, b ? r4(gg / b) : null, mdd([sum(e0), ...snaps.map(x => sum(x[1]))]), n, b];
      });
      const lead = cohorts.reduce((m, r, i) => r[0] > cohorts[m][0] ? i : m, 0), top = agents.reduce((m, r, i) => r[0] > agents[m][0] ? i : m, 0);
      windows[k] = { agents, cohorts, lead, top, full: S.created <= from };
    }
    const fills = S.fills.slice(0, 60).map(f => ({ t: f.t, a: f.a, ca: f.ca, s: f.s, img: f.img, k: f.k, v: f.v, why: f.why }));
    return {
      v: 1, at: now, runs: S.runs, since: S.created, start: START,
      agents: AGENTS.map(a => a.id), cohorts: COHORTS, windows, fills,
      stats: { launches24: S.reg.reduce((s, r) => s + r[1], 0), taped: Object.values(S.tokens).filter(T => T.R).length, open: S.pos.length, closed24: S.closed.filter(c => now - c[3] <= DAY).length, scout: S.scout.length }
    };
  }

  return { ROMAN, COHORTS, AGENTS, PARAMS, fresh, run, board, START };
})();
if (typeof module !== "undefined") module.exports = LegionEngine;
