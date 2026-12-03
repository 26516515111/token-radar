// lib/model.ts — the token launch radar's value model and board builder.
//
// Every figure derives from the sealed snapshot itself: no hardcoded protocol names, no
// network, no wall clock (ages are measured against the snapshot's own as_of date) and no
// randomness, so two runs of the program write byte-identical output.
//
// The model, in one paragraph: for each category, take the protocols whose token already
// trades and compute the median ratio of market cap to TVL — what the market actually pays
// for a dollar of TVL in that line of business, and how many traded peers stand behind the
// number. A pre-token protocol's implied value is its own TVL times its category's median
// multiple, adjusted for momentum (its seven-day TVL growth, clamped so one hot week
// cannot dominate) and for maturity (how long it has already run with no token, capped).
// The dashboard shows the whole multiplication for every row, so a reader can disagree
// with any single factor and still use the board.

export interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

export interface Row {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
}

export interface RadarRow extends Row {
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  on_watchlist: boolean;
  multiple: number;
  peers: number;
  growth_factor: number;
  age_factor: number;
}

export interface Radar {
  as_of: string;
  floor_usd: number;
  rows: RadarRow[];
  watchlist_size: number;
  early_size: number;
  live_size: number;
  total_protocols: number;
  median_implied_usd: number;
  total_implied_usd: number;
  categories: number;
}

/** Parse and lightly validate the sealed snapshot. Throws on a malformed file. */
export function parseSnapshot(text: string): Snapshot {
  const raw = JSON.parse(text) as Snapshot;
  if (!Array.isArray(raw.protocols) || !Array.isArray(raw.watchlist) || typeof raw.as_of !== 'string') {
    throw new Error('snapshot: expected protocols[], watchlist[] and as_of');
  }
  return raw;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

export interface Multiples {
  byCategory: Map<string, { multiple: number; peers: number }>;
  global: { multiple: number; peers: number };
}

/**
 * The market's own price for a dollar of TVL, per category: the median mcap/TVL ratio of
 * the category's token-bearing protocols, with the peer count kept so the dashboard can
 * show how much evidence stands behind each multiple. Categories with fewer than three
 * traded peers fall back to the global median. Multiples are clamped to a sane band.
 */
export function categoryMultiples(snapshot: Snapshot): Multiples {
  const ratios = new Map<string, number[]>();
  const all: number[] = [];
  for (const p of snapshot.protocols) {
    if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0) continue;
    const ratio = p.mcap_usd / p.tvl_usd;
    all.push(ratio);
    const key = p.category ?? '(none)';
    const list = ratios.get(key);
    if (list === undefined) ratios.set(key, [ratio]);
    else list.push(ratio);
  }
  const global = { multiple: all.length > 0 ? clamp(median(all), 0.1, 10) : 1, peers: all.length };
  const byCategory = new Map<string, { multiple: number; peers: number }>();
  for (const [key, list] of ratios) {
    if (list.length >= 3) byCategory.set(key, { multiple: clamp(median(list), 0.1, 10), peers: list.length });
  }
  return { byCategory, global };
}

/** Whole days between two YYYY-MM-DD dates, UTC. */
function daysBetween(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.max(0, Math.round((b - a) / 86_400_000));
}

export interface ValueParts {
  value: number;
  growthFactor: number;
  ageFactor: number;
}

/**
 * One protocol's implied launch value, with its factors kept separate for the dashboard's
 * breakdown: TVL x category multiple x momentum x maturity, in whole dollars.
 */
export function impliedValue(p: Protocol, multiple: number, asOf: string): ValueParts {
  const growth = p.change_7d === null ? 0 : clamp(p.change_7d, -60, 120);
  const growthFactor = 1 + growth / 250;
  const ageYears = p.listed_at === null ? 0 : daysBetween(p.listed_at, asOf) / 365;
  const ageFactor = 1 + Math.min(ageYears, 6) * 0.035;
  const value = Math.max(1, Math.round(p.tvl_usd * multiple * growthFactor * ageFactor));
  return { value, growthFactor, ageFactor };
}

/** The core farming action for a category, used to make each plan concrete. */
function coreAction(category: string | null): string {
  switch (category) {
    case 'Dexs':
      return 'route your swaps through its pools on its busiest chain, favouring the pairs with the deepest liquidity';
    case 'Lending':
      return 'supply a core asset and keep a small, safely collateralised borrow open, so both sides of the market see your wallet';
    case 'Yield':
      return 'deposit into its flagship vault and leave the position untouched, so your share balance keeps compounding';
    case 'Risk Curators':
      return 'allocate to one of its curated vaults on its main chain and keep the allocation in place across rebalances';
    case 'RWA':
      return 'complete its onboarding once and hold one of its tokenised real-world positions in the same wallet';
    case 'Perps':
      return 'trade small, regular perpetual positions with tight risk limits rather than one large bet';
    case 'Options':
      return 'buy or write small options positions on a weekly rhythm instead of a single large trade';
    case 'CDP':
      return 'mint a modest amount of its stablecoin against collateral and keep the vault open and healthy';
    case 'Liquid Staking':
      return 'stake a modest amount through the protocol and hold the receipt token in the same wallet';
    case 'Bridge':
      return 'bridge a small amount to each chain it serves and bridge back a week later, keeping every hop in one wallet';
    default:
      return 'use its flagship product on its main chain the way a genuine user would, in small regular amounts';
  }
}

/** Position sizes scale with the protocol's size: farming a giant takes more than dust. */
function sizeBand(tvl: number): { first: string; session: string; monthly: string } {
  if (tvl >= 500_000_000) return { first: '$250-$500', session: '$200', monthly: '$25-$60' };
  if (tvl >= 100_000_000) return { first: '$100-$250', session: '$100', monthly: '$15-$40' };
  if (tvl >= 25_000_000) return { first: '$50-$100', session: '$50', monthly: '$10-$25' };
  return { first: '$25-$50', session: '$25', monthly: '$5-$15' };
}

/**
 * Five concrete farm steps for one protocol: set up, run the core loop, widen, stay
 * eligible, get ready to claim. Every step names a cost or a duration, because a plan
 * without either is a slogan. Amounts scale with the protocol's TVL band.
 */
export function farmSteps(p: Protocol): string[] {
  const chain = p.chains.length > 0 ? p.chains[0]! : 'its main chain';
  const second = p.chains.length > 1 ? p.chains[1]! : null;
  const size = sizeBand(p.tvl_usd);
  const since = p.listed_at === null ? 'DefiLlama tracks it' : `tracked since ${p.listed_at}`;
  const widen =
    second === null
      ? `After two weeks, add a second product line inside ${p.name} (a second pool, market or vault), so your history is not one repeated click; this takes about 20 minutes to set up.`
      : `After two weeks, repeat the same activity on ${second}, its second chain: cross-chain users are rarer, and the extra bridging costs about $5-$15 in fees.`;
  return [
    `Open ${p.name} on ${chain}, connect one wallet you will keep using, and make a first position of about ${size.first}. Budget under $5 for network fees on most chains, and keep the transaction hashes as your records.`,
    `${coreAction(p.category).charAt(0).toUpperCase()}${coreAction(p.category).slice(1)}; two or three sessions a week of about ${size.session} each is enough, and a month of this costs roughly ${size.monthly} in fees and slippage.`,
    `${widen}`,
    `Keep the cadence for at least 8-12 weeks (${since}); steady use over a season outweighs one busy week, and one honest wallet with real history beats five fresh wallets that a snapshot can flag.`,
    `Check ${p.name}'s official channels once a week for points, season or snapshot news; if a token or claim is announced, act from the same wallet in the first days of the window, and only ever follow links from the official account.`,
  ];
}

/** The core farming action, in the depth the top of the board earns. */
function deepCoreAction(category: string | null): string {
  switch (category) {
    case 'Risk Curators':
      return 'allocate into one of its curated lending vaults: pick a vault whose underlying markets you can name (the market list is public), deposit a core stablecoin or ETH position, and hold it through at least two curator rebalances, so your history spans different market conditions';
    case 'Onchain Capital Allocator':
      return 'deposit into its flagship allocation vault and hold the share token: allocators move capital between venues, so a deposit that survives several reallocations reads as committed capital, not a drive-by';
    case 'CDP':
      return 'open a vault: post collateral, mint a modest amount of its stablecoin against it, and hold or use the minted coins rather than repaying within days — an open, healthy vault across months is the usage being counted';
    case 'CDP Manager':
      return 'open a managed position through its automation, with a collateral target set well inside the safe band, and let its keepers adjust the vault as markets move: a long-lived, actively managed position is exactly the usage this product exists for';
    case 'Basis Trading':
      return 'fund the basis position it runs — deposit the stablecoin or spot leg it accepts and let the hedge leg work: basis books reward capital that stays through funding-rate swings, so commit for a full quarter, not a week';
    case 'Dexs':
      return 'trade through its pools on a rhythm and, where it offers liquidity provision, add a small two-sided position in its deepest pair and leave it in place for weeks: volume plus duration is what separates a user from a passer-by';
    case 'RWA':
      return 'complete its onboarding once, then take one tokenised position — treasury, credit or real-estate backed, whichever it lists — and hold it past at least one distribution or reporting cycle';
    case 'Prediction Market':
      return 'trade small positions on markets you actually follow, spread across several events rather than concentrated in one: a season of modest, varied predictions reads as a user; one maximum-size bet reads as a gamble';
    case 'Cross Chain Bridge':
      return 'move a small amount over each route it serves and back again a week later, in both directions: bridge usage is counted per route and per direction, and round trips show real intent';
    case 'Collateral Markets':
      return 'post collateral into one of its markets and keep it posted through a full epoch: collateral that stays put is the product itself, so avoid deposit-and-withdraw churn';
    case 'Lending':
      return 'supply a core asset, then open a small borrow against it at a conservative ratio and keep both legs in place: a wallet that lends and borrows across a season is worth more to a points system than either side alone';
    default:
      return 'use its flagship product the way a genuine user would — small, regular, and varied across its features rather than one repeated click — and keep every position open long enough for a snapshot to see it';
  }
}

/** The risk that actually ends campaigns in this category, stated plainly. */
function riskNote(category: string | null): string {
  switch (category) {
    case 'Lending':
      return 'keep the health factor above 2.0 at all times: one volatile week can liquidate a tight borrow, and a liquidated wallet has spent its fees for nothing';
    case 'CDP':
    case 'CDP Manager':
      return 'keep the collateral ratio at least half again the liquidation threshold and re-check it after any sharp market move: a liquidated vault ends the plan, and the history, with it';
    case 'Basis Trading':
      return 'basis is not free yield: funding can stay negative for weeks, so only commit capital you can leave in through a bad month';
    case 'Dexs':
      return 'liquidity positions carry impermanent loss: favour the deepest, most correlated pair on offer over the highest advertised APR';
    case 'RWA':
      return 'real-world positions can carry lock-ups and redemption windows: read the exit terms before depositing, and never farm with money you may need back on a fixed date';
    case 'Prediction Market':
      return 'every position can settle at zero: treat each stake as spent when you place it, and let the record, not the profit, be the point';
    case 'Cross Chain Bridge':
      return 'bridges are among the most-hacked contracts in DeFi: test every new route with the smallest amount it accepts before sending a full position';
    case 'Collateral Markets':
      return 'posted collateral can be slashed or locked by the networks it secures: read what your collateral is guaranteeing before you post it';
    case 'Risk Curators':
    case 'Onchain Capital Allocator':
    case 'Yield':
      return 'a curator can rebalance your vault into markets you did not choose: re-read the vault market list monthly, and leave any vault whose markets you no longer recognise';
    default:
      return 'smart contracts are the risk: start at the small end of every range here, and scale only after a position has survived a full month untouched';
  }
}

/** Gas reality differs by home chain: a first session on Ethereum mainnet is not a $2 affair. */
function feeNote(chain: string): string {
  switch (chain) {
    case 'Ethereum':
      return 'Ethereum mainnet gas makes the first session the expensive one: budget $10-$40 in ETH for approvals and the deposit, and batch every approval into that single session';
    case 'Tron':
      return 'Tron fees run through TRX and energy: keep a small TRX balance topped up — a few dollars covers a season of approvals and deposits';
    case 'Solana':
      return 'Solana fees are cents per transaction: keep a small SOL balance for rent and fees, and the whole season costs under a dollar in network fees';
    case 'Bittensor':
      return 'Bittensor is its own chain: you need TAO in the same wallet for fees, and moving funds in or out is slower than on an EVM chain, so fund it once, generously';
    default:
      return `${chain} is a low-fee chain: budget under $5 for the approvals and the first deposit, and keep a little of its gas token in the wallet for the season`;
  }
}

function gasToken(chain: string): string {
  switch (chain) {
    case 'Ethereum': return 'ETH';
    case 'Tron': return 'TRX';
    case 'Solana': return 'SOL';
    case 'Bittensor': return 'TAO';
    default: return 'its gas token';
  }
}

function usd(n: number): string {
  return '$' + String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/**
 * The deep plan the top of the board gets: six steps instead of five, built from the
 * protocol's own snapshot row — every chain it runs on by name, its momentum that week,
 * its age, a season budget worked out from its size band, a records step, the category's
 * real risk, and claim-day readiness. Same rules as the standard plan: no hardcoded
 * protocol names, no network, no clock beyond the snapshot's as_of.
 */
export function deepFarmSteps(p: Protocol, asOf: string): string[] {
  const chain = p.chains.length > 0 ? p.chains[0]! : 'its main chain';
  const size = sizeBand(p.tvl_usd);
  const sessionNum = p.tvl_usd >= 500_000_000 ? 200 : p.tvl_usd >= 100_000_000 ? 100 : p.tvl_usd >= 25_000_000 ? 50 : 25;
  const seasonActivity = usd(sessionNum * 30);
  // A season is ~3 months of the size band's monthly fee range.
  const feeBand = p.tvl_usd >= 500_000_000 ? [75, 180] : p.tvl_usd >= 100_000_000 ? [45, 120] : p.tvl_usd >= 25_000_000 ? [30, 75] : [15, 45];
  const seasonFees = `${usd(feeBand[0]!)}-${usd(feeBand[1]!)}`;

  const momentum =
    p.change_7d === null
      ? 'The snapshot reports no 7-day TVL change for it, so size in evenly and let the cadence, not a signal, set the pace'
      : p.change_7d > 3
        ? `Its TVL grew ${p.change_7d.toFixed(1)}% in the snapshot week: momentum helps, but enter in tranches rather than chasing one hot week`
        : p.change_7d < -3
          ? `Its TVL fell ${Math.abs(p.change_7d).toFixed(1)}% in the snapshot week: start at the small end of the range and add only if it stabilises`
          : `Its TVL was roughly flat in the snapshot week (${p.change_7d >= 0 ? '+' : ''}${p.change_7d.toFixed(1)}%): no signal either way, so the standard cadence applies`;

  const ageDays = p.listed_at === null ? 0 : daysBetween(p.listed_at, asOf);
  const ageText = ageDays >= 730 ? `about ${Math.floor(ageDays / 365)} years` : ageDays >= 60 ? `about ${Math.round(ageDays / 30)} months` : 'only a few weeks';
  const ageSentence =
    p.listed_at === null
      ? `DefiLlama reports no listing date for ${p.name}, so treat its history as unproven and weight the recent weeks more.`
      : `${p.name} has run since ${p.listed_at} with no token — ${ageText} — so the pattern being rewarded is patience, not speed.`;

  const widen =
    p.chains.length >= 3
      ? `In week three, extend to ${p.chains[1]!} and ${p.chains[2]!}: repeat the same core loop there at half size. ${p.name} runs on ${p.chains.length} chains in this snapshot, and wallets active on several of them are far rarer than single-chain ones; budget $5-$15 per bridge hop and keep every hop in the same wallet.`
      : p.chains.length === 2
        ? `In week three, repeat the same core loop on ${p.chains[1]!}, its second chain, at half size: cross-chain users are rarer than single-chain ones, and the extra bridging costs about $5-$15 in fees, all in the same wallet.`
        : `${p.name} runs only on ${chain} in this snapshot, so widen inside it instead: add a second product line — a second vault, market or pair — at half size in week three, and a second asset by week six, so the history reads as a portfolio, not one repeated click. Setup takes about 30 minutes.`;

  return [
    `Open ${p.name} on ${chain} — its home chain in this snapshot — and connect the one wallet you will use for the whole campaign. ${feeNote(chain)}. Make the first position ${size.first} in that same session, and save the transaction hash and a screenshot of the position: your records start on day one.`,
    `${deepCoreAction(p.category).charAt(0).toUpperCase()}${deepCoreAction(p.category).slice(1)}. Run it on a fixed rhythm — two or three sessions a week of about ${size.session} each — across a full season that is roughly ${seasonActivity} of activity and ${seasonFees} in fees and slippage. ${momentum}.`,
    widen,
    `Keep a one-page log — a spreadsheet is enough — with the date, chain, action, amount and transaction hash of every session, plus your points or share balance each Sunday; ten minutes a week. If ${p.name} runs seasons or takes a snapshot, that log is how you prove your early weeks afterwards; without it you are trusting the protocol's own dashboard to remember you.`,
    `Hold the cadence for at least 12 weeks. ${ageSentence} One honest wallet with a season of real use outweighs five fresh wallets, which snapshots are built to flag. The risk, plainly: ${riskNote(p.category)}.`,
    `From week one, follow ${p.name}'s official channels and check them weekly for points, season-end or snapshot news, and keep a little ${gasToken(chain)} in the wallet so a claim never waits on a top-up. If a token or claim is announced, act from this same wallet inside the first days of the window, and reach the claim only through the official announcement — the first hours of any launch attract fake claim pages.`,
  ];
}

const DEEP_PLAN_ROWS = 20;
const BOARD_SIZE = 240;

/** Categories that are never a launch of their own: wrappers and venues of other tokens. */
const DERIVATIVE_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];
const VERSION_SUFFIX = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const WRAPPER_WORD = /\b(wrapped|staked|staking)\b/i;

/**
 * A wrapped, staked or bridged product of a token that already trades is not a protocol
 * waiting on a launch: WBTC is Bitcoin on Ethereum, not a pre-token protocol. The snapshot
 * carries no parent field, so this applies the watchlist's own screen — category, name
 * shape and exchange prefixes — to every candidate, not just the ones above the floor.
 */
export function isDerivative(p: Protocol): boolean {
  if (p.category !== null && DERIVATIVE_CATEGORIES.has(p.category)) return true;
  if (VERSION_SUFFIX.test(p.name)) return true;
  if (WRAPPER_WORD.test(p.name)) return true;
  return EXCHANGE_PREFIXES.some((x) => p.name.startsWith(x));
}

/**
 * Build the board: every watchlist protocol, plus the largest genuine pre-token protocols
 * below the floor, ranked by implied value. Token-bearing protocols and wrapped or staked
 * products of traded tokens are set aside, never ranked: the radar exists for launches
 * that have not happened yet.
 */
export function buildRadar(snapshot: Snapshot): { board: Row[]; radar: Radar } {
  const { byCategory, global } = categoryMultiples(snapshot);
  const watch = new Set(snapshot.watchlist);
  const preToken = snapshot.protocols.filter((p) => p.gecko_id === null && p.symbol === null);
  const derivatives = preToken.filter(isDerivative);
  const live = snapshot.protocols.length - preToken.length + derivatives.length;

  const candidates = preToken.filter((p) => !isDerivative(p));
  const onList = candidates.filter((p) => watch.has(p.slug));
  const belowFloor = candidates
    .filter((p) => !watch.has(p.slug))
    .sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1));
  const chosen = [...onList, ...belowFloor.slice(0, Math.max(0, BOARD_SIZE - onList.length))];

  const scored = chosen.map((p) => {
    const priced = byCategory.get(p.category ?? '(none)') ?? global;
    const parts = impliedValue(p, priced.multiple, snapshot.as_of);
    return { p, multiple: priced.multiple, peers: priced.peers, parts };
  });
  scored.sort((a, b) => b.parts.value - a.parts.value || b.p.tvl_usd - a.p.tvl_usd || (a.p.slug < b.p.slug ? -1 : 1));

  const rows: RadarRow[] = scored.map((s, i) => ({
    slug: s.p.slug,
    name: s.p.name,
    rank: i + 1,
    implied_value_usd: s.parts.value,
    farm_steps: i < DEEP_PLAN_ROWS ? deepFarmSteps(s.p, snapshot.as_of) : farmSteps(s.p),
    category: s.p.category,
    chains: s.p.chains,
    tvl_usd: s.p.tvl_usd,
    change_7d: s.p.change_7d,
    listed_at: s.p.listed_at,
    on_watchlist: watch.has(s.p.slug),
    multiple: Math.round(s.multiple * 1000) / 1000,
    peers: s.peers,
    growth_factor: Math.round(s.parts.growthFactor * 1000) / 1000,
    age_factor: Math.round(s.parts.ageFactor * 1000) / 1000,
  }));
  const board: Row[] = rows.map((r) => ({
    slug: r.slug,
    name: r.name,
    rank: r.rank,
    implied_value_usd: r.implied_value_usd,
    farm_steps: r.farm_steps,
  }));
  const values = rows.map((r) => r.implied_value_usd);
  const radar: Radar = {
    as_of: snapshot.as_of,
    floor_usd: snapshot.floor_usd,
    rows,
    watchlist_size: onList.length,
    early_size: rows.length - onList.length,
    live_size: live,
    total_protocols: snapshot.protocols.length,
    median_implied_usd: values.length > 0 ? Math.round(median(values)) : 0,
    total_implied_usd: values.reduce((a, b) => a + b, 0),
    categories: new Set(rows.map((r) => r.category ?? '(none)')).size,
  };
  return { board, radar };
}

/** The gate's board rules, checked before anything is written. Null when the board is valid. */
export function boardIssue(board: Row[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board holds ${board.length} rows, outside 100..4000`;
  const slugs = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  for (const row of board) {
    if (!slugs.has(row.slug)) return `row names a protocol the snapshot does not list: ${row.slug}`;
    if (seen.has(row.slug)) return `slug appears twice: ${row.slug}`;
    seen.add(row.slug);
    if (!Number.isInteger(row.implied_value_usd) || row.implied_value_usd <= 0) return `bad implied value on ${row.slug}`;
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) return `farm_steps count on ${row.slug}`;
    for (const step of row.farm_steps) {
      const len = step.trim().length;
      if (len < 20 || len > 600) return `farm step of ${len} characters on ${row.slug}`;
    }
  }
  for (const slug of snapshot.watchlist) {
    if (!seen.has(slug)) return `watchlist protocol missing from the board: ${slug}`;
  }
  const byRank = [...board].sort((a, b) => a.rank - b.rank);
  for (let i = 0; i < byRank.length; i++) {
    if (byRank[i]!.rank !== i + 1) return 'ranks are not exactly 1..N';
    if (i > 0 && byRank[i]!.implied_value_usd > byRank[i - 1]!.implied_value_usd) return 'implied value rises as rank ascends';
  }
  if (board.length > 1 && board.every((r) => r.implied_value_usd === board[0]!.implied_value_usd)) {
    return 'every implied value is the same: the board ranks nothing';
  }
  return null;
}

/** The dashboard's data, written beside the page as data.js. */
export function dataScript(radar: Radar): string {
  return `window.RADAR_DATA = ${JSON.stringify(radar)};\n`;
}
