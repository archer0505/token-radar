// LAUNCH RADAR — token-radar-01 entry (Node 22, standard library only).
//
// Reads the sealed DefiLlama snapshot, finds every protocol that records no
// token and is not a wrapped/staked/bridged product of one that trades,
// prices each one's hypothetical launch from the snapshot's own figures
// (ridge size-curve mcap/TVL with nonlinear age and ecosystem terms,
// 7-day growth, logistic token odds), and writes board.json + data.js +
// dashboard/ + screenshots/ +
// dossier.json to /output (MAKEFUN_OUTPUT_DIR locally).

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-board.ts';

const here = fileURLToPath(new URL('.', import.meta.url));

type Protocol = {
  slug: string; name: string; category: string | null; chains: string[];
  tvl_usd: number; change_7d: number | null; mcap_usd: number | null;
  listed_at: string | null; gecko_id: string | null; symbol: string | null;
};
type Snapshot = { as_of: string; source: string; floor_usd: number; protocols: Protocol[]; watchlist: string[] };

function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  return eq === undefined ? fallback : eq.slice(name.length + 3);
}

// --- who is still pre-token -------------------------------------------------
const EXCLUDED_CATEGORIES = new Set([
  'Bridge', 'Canonical Bridge', 'Cross Chain Bridge', 'Liquid Staking',
  'Liquid Restaking', 'Restaked BTC', 'CEX',
]);
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const VERSION_SUFFIX = /\s(v?\d+(\.\d+)?)$/i;

function recordsToken(p: Protocol): boolean {
  return p.gecko_id !== null || p.symbol !== null;
}
function isPreToken(p: Protocol): boolean {
  if (recordsToken(p)) return false;
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return false;
  if (WRAPPED_WORD.test(p.name) || EXCHANGE_PREFIX.test(p.name) || VERSION_SUFFIX.test(p.name)) return false;
  return true;
}

// --- the value model --------------------------------------------------------
// Implied launch value = TVL x size-curve multiple x breadth x endurance
// x growth. The multiple is a ridge regression of log10(mcap/TVL) on
// log10(TVL), chain count and age, fitted at runtime on the snapshot's own
// live-token protocols in board-eligible categories (bridges, staked forms
// and CEXs are excluded from both board and training set). A size curve
// beats per-category medians out of sample: category medians overfit the
// handful of live peers each category has. Coefficients are solved from
// the snapshot on every run — nothing is hardcoded.
function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

function ageDays(p: Protocol, asOf: string): number | null {
  if (!p.listed_at) return null;
  const d = (Date.parse(asOf) - Date.parse(p.listed_at)) / 86_400_000;
  return Number.isFinite(d) ? Math.max(0, Math.round(d)) : null;
}

// features for log10(mcap/TVL): intercept, size, breadth, age, age-missing,
// age squared (the age discount is nonlinear: very young and very old
// protocols both price differently from the middle), presence on the two
// deepest-liquidity ecosystems (Ethereum / Solana), whose live tokens
// systematically price at a different multiple from the rest, and protocol
// family size (how many snapshot entries share the leading name token —
// a parent with several listed products prices differently from a lone
// protocol). Family counts come from the snapshot itself, set in buildBoard.
let familyCounts = new Map<string, number>();
function familyKey(p: Protocol): string {
  return p.name.toLowerCase().split(/[\s-]/)[0]!;
}
function modelFeatures(p: Protocol, asOf: string): number[] {
  const age = ageDays(p, asOf);
  const logAge = Math.log10(1 + (age ?? 365)) - 2.5;
  return [
    1,
    Math.log10(Math.max(p.tvl_usd, 1)) - 8,
    Math.log10(1 + p.chains.length),
    logAge,
    age === null ? 1 : 0,
    logAge * logAge,
    p.chains.includes('Ethereum') ? 1 : 0,
    p.chains.includes('Solana') ? 1 : 0,
    Math.log10(familyCounts.get(familyKey(p)) ?? 1),
  ];
}
function solveLinear(a: number[][], b: number[]): number[] {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]!]);
  for (let i = 0; i < n; i++) {
    let piv = i;
    for (let r = i + 1; r < n; r++) if (Math.abs(m[r]![i]!) > Math.abs(m[piv]![i]!)) piv = r;
    [m[i], m[piv]] = [m[piv]!, m[i]!];
    const d = m[i]![i]!;
    for (let j = i; j <= n; j++) m[i]![j]! /= d;
    for (let r = 0; r < n; r++) {
      if (r === i) continue;
      const f = m[r]![i]!;
      for (let j = i; j <= n; j++) m[r]![j]! -= f * m[i]![j]!;
    }
  }
  return m.map((row) => row[n]!);
}
const RIDGE_LAMBDA = 2;
function fitValueModel(train: Protocol[], asOf: string): number[] {
  const x = train.map((p) => modelFeatures(p, asOf));
  const y = train.map((p) => Math.log10(p.mcap_usd! / p.tvl_usd));
  const k = x[0]!.length;
  const a = Array.from({ length: k }, (_, i) =>
    Array.from({ length: k }, (_, j) =>
      x.reduce((sum, row) => sum + row[i]! * row[j]!, 0) + (i === j && i > 0 ? RIDGE_LAMBDA : 0)));
  const b = Array.from({ length: k }, (_, i) =>
    x.reduce((sum, row, r) => sum + row[i]! * y[r]!, 0));
  return solveLinear(a, b);
}
function trainingSet(protocols: Protocol[]): Protocol[] {
  return protocols.filter((p) => recordsToken(p) && p.mcap_usd !== null && p.mcap_usd > 0 &&
    p.tvl_usd > 0 && (p.category === null || !EXCLUDED_CATEGORIES.has(p.category)));
}
function flatMultiple(protocols: Protocol[]): number {
  return median(trainingSet(protocols).map((p) => p.mcap_usd! / p.tvl_usd));
}

type Row = {
  slug: string; name: string; rank: number; implied_value_usd: number;
  farm_steps: string[]; category: string; chains: string[]; tvl_usd: number;
  change_7d: number | null; age_days: number | null; multiple: number;
  growth_factor: number; endurance_factor: number; breadth_factor: number;
  ecosystem_factor: number; family_factor: number; family_size: number;
  watchlist: boolean; tier: string; signal: number;
  launch_value_usd: number; odds: number; verdict: string; ticket_usd: number;
};

// Token odds: how often protocols like this one end up recording a token.
// A ridge logistic regression on the snapshot's own pool (live-token vs
// still-pre-token, non-excluded categories): category base rate (live share
// in the category, shrunk toward the global rate) as a logit feature, plus
// TVL size, age, age-missing, 7-day growth, protocol-family size,
// nonlinear age and Ethereum presence (protocols on the deepest-liquidity
// chain record tokens more often). Fitted at runtime; the
// board shows its leave-one-out Brier score against who records a token.
function oddsPool(protocols: Protocol[]): Protocol[] {
  return protocols.filter((p) => recordsToken(p) || isPreToken(p));
}
type OddsCounts = { total: Map<string, number>; live: Map<string, number>; poolN: number; liveN: number };
function oddsCounts(pool: Protocol[]): OddsCounts {
  const total = new Map<string, number>();
  const live = new Map<string, number>();
  let liveN = 0;
  for (const p of pool) {
    const cat = p.category ?? 'Uncategorised';
    total.set(cat, (total.get(cat) ?? 0) + 1);
    if (recordsToken(p)) { live.set(cat, (live.get(cat) ?? 0) + 1); liveN++; }
  }
  return { total, live, poolN: pool.length, liveN };
}
// shrunk category base rate, optionally leaving one protocol out
function oddsBase(counts: OddsCounts, p: Protocol, leaveOut: boolean): number {
  const cat = p.category ?? 'Uncategorised';
  const drop = leaveOut ? 1 : 0;
  const n = (counts.total.get(cat) ?? 0) - drop;
  const liveInCat = (counts.live.get(cat) ?? 0) - (leaveOut && recordsToken(p) ? 1 : 0);
  const global = (counts.liveN - (leaveOut && recordsToken(p) ? 1 : 0)) / Math.max(counts.poolN - drop, 1);
  if (n <= 0) return global;
  const w = n / (n + 10);
  return w * (liveInCat / n) + (1 - w) * global;
}
function oddsFeatures(p: Protocol, asOf: string, baseRate: number): number[] {
  const age = ageDays(p, asOf);
  const g = p.change_7d === null ? 0 : clamp(p.change_7d, -40, 40);
  const b = clamp(baseRate, 0.01, 0.99);
  const logAge = Math.log10(1 + (age ?? 365)) - 2.5;
  return [
    1,
    Math.log(b / (1 - b)),
    Math.log10(Math.max(p.tvl_usd, 1)) - 8,
    logAge,
    age === null ? 1 : 0,
    g / 40,
    Math.log10(familyCounts.get(familyKey(p)) ?? 1),
    logAge * logAge,
    p.chains.includes('Ethereum') ? 1 : 0,
  ];
}
const ODDS_LAMBDA = 1;
function fitOdds(pool: Protocol[], counts: OddsCounts, asOf: string, leaveOutIdx: number): number[] {
  const rows: number[][] = [];
  const labels: number[] = [];
  pool.forEach((p, i) => {
    if (i === leaveOutIdx) return;
    rows.push(oddsFeatures(p, asOf, oddsBase(counts, p, leaveOutIdx >= 0)));
    labels.push(recordsToken(p) ? 1 : 0);
  });
  const k = rows[0]!.length;
  const beta = new Array<number>(k).fill(0);
  for (let iter = 0; iter < 25; iter++) {
    const grad = new Array<number>(k).fill(0);
    const hess = Array.from({ length: k }, () => new Array<number>(k).fill(0));
    rows.forEach((x, r) => {
      const z = beta.reduce((sum, b, j) => sum + b * x[j]!, 0);
      const prob = 1 / (1 + Math.exp(-z));
      const w = prob * (1 - prob) + 1e-6;
      for (let i = 0; i < k; i++) {
        grad[i]! += x[i]! * (prob - labels[r]!);
        for (let j = 0; j < k; j++) hess[i]![j]! += w * x[i]! * x[j]!;
      }
    });
    for (let i = 1; i < k; i++) { grad[i]! += ODDS_LAMBDA * beta[i]!; hess[i]![i]! += ODDS_LAMBDA; }
    const step = solveLinear(hess, grad);
    let maxStep = 0;
    for (let i = 0; i < k; i++) { beta[i]! -= step[i]!; maxStep = Math.max(maxStep, Math.abs(step[i]!)); }
    if (maxStep < 1e-9) break;
  }
  return beta;
}
function tokenOdds(p: Protocol, asOf: string, counts: OddsCounts, beta: number[]): number {
  const f = oddsFeatures(p, asOf, oddsBase(counts, p, false));
  const z = beta.reduce((sum, b, j) => sum + b * f[j]!, 0);
  return clamp(1 / (1 + Math.exp(-z)), 0.03, 0.9);
}

// Leave-one-out check of the value model on the live tokens in
// board-eligible categories: refit the ridge without each protocol, predict
// its mcap, and report the median error multiple; same for a flat median
// multiple. Also Brier score of the odds model against who records a token.
function validate(snap: Snapshot) {
  const live = trainingSet(snap.protocols);
  const modelErrs: number[] = [];
  const flatErrs: number[] = [];
  for (let i = 0; i < live.length; i++) {
    const train = live.filter((_, j) => j !== i);
    const beta = fitValueModel(train, snap.as_of);
    const f = modelFeatures(live[i]!, snap.as_of);
    const predLog = beta.reduce((sum, b, j) => sum + b * f[j]!, 0);
    modelErrs.push(Math.abs(predLog - Math.log10(live[i]!.mcap_usd! / live[i]!.tvl_usd)));
    const flat = median(train.map((p) => Math.log10(p.mcap_usd! / p.tvl_usd)));
    flatErrs.push(Math.abs(flat - Math.log10(live[i]!.mcap_usd! / live[i]!.tvl_usd)));
  }
  const modelErr = Math.pow(10, median(modelErrs));
  const flatErr = Math.pow(10, median(flatErrs));
  // Leave-one-out Brier of the full odds model: refit the logistic without
  // each pool protocol (category base rate also leaves it out) and score
  // the held-out prediction against who records a token.
  const pool = oddsPool(snap.protocols);
  const counts = oddsCounts(pool);
  let brierSum = 0;
  pool.forEach((p, i) => {
    const beta = fitOdds(pool, counts, snap.as_of, i);
    const f = oddsFeatures(p, snap.as_of, oddsBase(counts, p, true));
    const z = beta.reduce((sum, b, j) => sum + b * f[j]!, 0);
    const prob = 1 / (1 + Math.exp(-z));
    brierSum += Math.pow(prob - (recordsToken(p) ? 1 : 0), 2);
  });
  const brier = brierSum / pool.length;
  return { modelErr, flatErr, brier, liveN: live.length };
}

function score(p: Protocol, snap: Snapshot, beta: number[]) {
  const category = p.category ?? 'Uncategorised';
  const f = modelFeatures(p, snap.as_of);
  // decompose the fitted multiple so the detail view can show each part:
  // size curve (intercept + TVL slope), breadth (chains), endurance (age)
  const multiple = clamp(Math.pow(10, beta[0]! + beta[1]! * f[1]!), 0.02, 2.5);
  const breadth = clamp(Math.pow(10, beta[2]! * f[2]!), 0.5, 1.6);
  const endurance = clamp(Math.pow(10, beta[3]! * f[3]! + beta[4]! * f[4]! + beta[5]! * f[5]!), 0.4, 1.6);
  const ecosystem = clamp(Math.pow(10, beta[6]! * f[6]! + beta[7]! * f[7]!), 0.5, 1.6);
  const family = clamp(Math.pow(10, beta[8]! * f[8]!), 0.5, 1.6);
  const familySize = familyCounts.get(familyKey(p)) ?? 1;
  // 7-day growth: +/-30% maps to roughly x1.35 / x0.74, damped by sqrt
  const g = p.change_7d === null ? 0 : clamp(p.change_7d, -40, 40);
  const growth = Math.exp(0.011 * Math.sign(g) * Math.sqrt(Math.abs(g)) * 3.2);
  const age = ageDays(p, snap.as_of);
  const implied = Math.max(1, Math.round(p.tvl_usd * multiple * growth * endurance * breadth * ecosystem * family));
  // signal 0-100: how farmable/early it looks (small TVL + growth + young)
  const sizeScore = clamp(1 - (Math.log10(Math.max(p.tvl_usd, 1)) - 6.7) / 2.8, 0, 1);
  const growthScore = clamp(0.5 + g / 60, 0, 1);
  const youthScore = age === null ? 0.4 : clamp(1 - age / 900, 0, 1);
  const signal = Math.round(100 * (0.45 * sizeScore + 0.35 * growthScore + 0.2 * youthScore));
  return { category, multiple, growth, endurance, breadth, ecosystem, family, familySize, implied, age, signal };
}

// --- farm plans -------------------------------------------------------------
const money = (n: number) =>
  n >= 1e9 ? `$${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : `$${Math.round(n / 1e3)}K`;

function farmSteps(p: Protocol, category: string, implied: number, signal: number): string[] {
  const chain = p.chains[0] ?? 'its main chain';
  const size = p.tvl_usd >= 5e8 ? 'whale-sized' : p.tvl_usd >= 1e8 ? 'large' : p.tvl_usd >= 2.5e7 ? 'mid-sized' : 'early';
  const ticket = p.tvl_usd >= 5e8 ? '$2,000-$10,000' : p.tvl_usd >= 1e8 ? '$500-$2,500' : '$100-$750';
  const action: Record<string, string> = {
    'Dexs': `Provide liquidity in a core pool on ${chain} and route a few swaps a week through it; LP + trader activity is what DEX airdrops usually weight.`,
    'Lending': `Supply a stablecoin and borrow a small amount against it on ${chain}, keeping utilisation healthy; both sides of the book usually count.`,
    'Derivatives': `Open small, hedged positions on ${chain} and close them cleanly; volume and open-interest days matter more than PnL.`,
    'Yield': `Deposit into a flagship vault on ${chain} and let it compound; vault-share holding time is the metric most yield protocols snapshot.`,
    'Yield Aggregator': `Route deposits through its main vaults on ${chain} instead of the underlying protocol directly, so the aggregator sees your flow.`,
    'Risk Curators': `Deposit into a curated vault it manages on ${chain}; curator points programmes track deposit size x days, so start the clock early.`,
    'Onchain Capital Allocator': `Allocate into one of its strategy vaults on ${chain} and hold through at least one rebalance cycle.`,
    'RWA': `Complete its KYC/onboarding if offered, then hold a small position in its flagship product on ${chain}; RWA points usually need verified holders.`,
    'CDP': `Mint a modest amount of its stablecoin against collateral on ${chain} and keep the position open; minters are the core user set.`,
    'Basis Trading': `Deposit into its delta-neutral vault on ${chain}; basis products reward sticky TVL, so avoid churn in and out.`,
    'Prediction Market': `Trade small sizes across several markets on ${chain} and provide liquidity on one; breadth of markets traded is a common filter.`,
    'Restaking': `Restake a small amount through it on ${chain} and delegate to an operator; restaking points accrue by amount x time.`,
    'Chain': `Bridge a small amount in, use two or three native apps, and keep a balance on ${chain}; chain airdrops weight real usage over bridging alone.`,
  };
  const main = action[category] ??
    `Use its core product on ${chain} with real funds at ${size} scale; genuine, repeated usage is what pre-token snapshots reward.`;
  return [
    `Size the ticket: this is a ${size} protocol (${money(p.tvl_usd)} TVL, implied launch value ${money(implied)}). A ${ticket} position is enough to register without overcommitting; budget ~$5-$30 in gas on ${chain}.`,
    main,
    `Stay active 8-12 weeks minimum: one meaningful transaction every 1-2 weeks beats a single burst, because most snapshots weight distinct active weeks.`,
    signal >= 60
      ? `Signal is hot (${signal}/100: early + growing). Move within days, not months, and add a second wallet only if you can fund it independently - sybil filters punish linked wallets.`
      : `Signal is patient (${signal}/100). Set a monthly reminder to top up or re-stake so the position never goes dormant before any snapshot.`,
    `Watch for a points programme or testnet announcement and join in week one; early cohorts usually earn multipliers late joiners cannot buy back.`,
    `Exit rule: if TVL falls 40%+ from ${money(p.tvl_usd)} or the team announces no token, withdraw - the implied value here assumes the record stays as it is.`,
  ];
}

// --- build the board --------------------------------------------------------
function buildBoard(snap: Snapshot) {
  familyCounts = new Map();
  for (const p of snap.protocols) familyCounts.set(familyKey(p), (familyCounts.get(familyKey(p)) ?? 0) + 1);
  const beta = fitValueModel(trainingSet(snap.protocols), snap.as_of);
  const global = flatMultiple(snap.protocols);
  const pool = oddsPool(snap.protocols);
  const counts = oddsCounts(pool);
  const oddsBeta = fitOdds(pool, counts, snap.as_of, -1);
  const watch = new Set(snap.watchlist);
  const scored = snap.protocols.filter(isPreToken).map((p) => {
    const s = score(p, snap, beta);
    const odds = tokenOdds(p, snap.as_of, counts, oddsBeta);
    return { p, s, odds, expected: Math.max(1, Math.round(s.implied * odds)) };
  });
  // rank by odds-weighted expected value: launch value stepped down by odds
  scored.sort((a, b) => b.expected - a.expected || a.p.slug.localeCompare(b.p.slug));
  const rows: Row[] = scored.map(({ p, s, odds, expected }, i) => {
    const ticket = p.tvl_usd >= 5e8 ? 5000 : p.tvl_usd >= 1e8 ? 1500 : p.tvl_usd >= 2.5e7 ? 500 : 250;
    // verdict: expected airdrop share (assume 1% of expected value spread
    // over ~5,000 active farmers) vs ticket locked 10 weeks at 5% + gas
    const share = (expected * 0.01) / 5000;
    const cost = ticket * 0.05 * (10 / 52) + 20;
    const verdict = share > cost * 3 ? 'FARM' : share > cost ? 'FARM SMALL' : s.signal >= 60 ? 'WATCH' : 'SKIP';
    return {
      slug: p.slug, name: p.name, rank: i + 1, implied_value_usd: expected,
      farm_steps: farmSteps(p, s.category, s.implied, s.signal),
      category: s.category, chains: p.chains, tvl_usd: p.tvl_usd,
      change_7d: p.change_7d, age_days: s.age,
      multiple: Math.round(s.multiple * 1000) / 1000,
      growth_factor: Math.round(s.growth * 1000) / 1000,
      endurance_factor: Math.round(s.endurance * 1000) / 1000,
      breadth_factor: Math.round(s.breadth * 1000) / 1000,
      ecosystem_factor: Math.round(s.ecosystem * 1000) / 1000,
      family_factor: Math.round(s.family * 1000) / 1000, family_size: s.familySize,
      watchlist: watch.has(p.slug),
      tier: i < 10 ? 'S' : i < 30 ? 'A' : i < 80 ? 'B' : 'C',
      signal: s.signal,
      launch_value_usd: s.implied,
      odds: Math.round(odds * 1000) / 1000,
      verdict, ticket_usd: ticket,
    };
  });
  // implied values must not rise with rank: enforce after rounding
  for (let i = 1; i < rows.length; i++) {
    if (rows[i]!.implied_value_usd > rows[i - 1]!.implied_value_usd) {
      rows[i]!.implied_value_usd = rows[i - 1]!.implied_value_usd;
    }
  }
  const excluded = snap.protocols.filter((p) => !recordsToken(p) && !isPreToken(p)).length;
  return {
    rows, liveCount: snap.protocols.filter(recordsToken).length, globalMultiple: global,
    validation: validate(snap),
    ledger: { live: snap.protocols.filter(recordsToken).length, pretoken: rows.length, excluded },
  };
}

// --- run --------------------------------------------------------------------
const inputArg = arg('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`launch radar: no snapshot at ${inputFile}\n`);
  process.exit(2);
}
const out = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');
const snap = JSON.parse(readFileSync(inputFile, 'utf8')) as Snapshot;
const { rows, liveCount, globalMultiple, validation, ledger } = buildBoard(snap);

const missing = snap.watchlist.filter((slug) => !rows.some((r) => r.slug === slug));
if (missing.length || rows.length < 100) {
  process.stderr.write(`launch radar: board invalid, ${rows.length} rows, missing watchlist ${missing.join(',')}\n`);
  process.exit(1);
}

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'board.json'), `${JSON.stringify({ rows: rows.map((r) => ({
  slug: r.slug, name: r.name, rank: r.rank,
  implied_value_usd: r.implied_value_usd, farm_steps: r.farm_steps,
})) })}\n`);

const data = {
  as_of: snap.as_of, source: snap.source, floor_usd: snap.floor_usd,
  total_protocols: snap.protocols.length, watchlist_size: snap.watchlist.length,
  live_count: liveCount, global_multiple: Math.round(globalMultiple * 1000) / 1000,
  validation: {
    model_err: Math.round(validation.modelErr * 100) / 100,
    flat_err: Math.round(validation.flatErr * 100) / 100,
    brier: Math.round(validation.brier * 1000) / 1000,
    live_n: validation.liveN,
  },
  ledger,
  rows,
};
writeFileSync(join(out, 'data.js'), `window.RADAR = ${JSON.stringify(data)};\n`);

function copyDir(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from)) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}
copyDir(join(here, 'dashboard'), join(out, 'dashboard'));
const shots = copyDir(join(here, 'screenshots'), join(out, 'screenshots'));
if (shots.length < 3) {
  process.stderr.write(`launch radar: screenshots/ holds ${shots.length}, need 3\n`);
  process.exit(1);
}
writeFileSync(join(out, 'dossier.json'),
  buildDossier(out, { text_max_bytes: 65_536, screenshots: { max: 4, max_bytes: 524_288 }, dashboard: { max_files: 400, max_bytes: 4_194_304 } }));
process.stdout.write(`launch radar: ${rows.length} pre-token rows, watchlist ${snap.watchlist.length} covered, top ${rows[0]!.name} ${money(rows[0]!.implied_value_usd)}\n`);
