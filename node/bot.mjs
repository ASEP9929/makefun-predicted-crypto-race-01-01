#!/usr/bin/env node
// Calm Crypto Trend — live paper-trading bot for predicted.gg.
//
// Idea: the race is scored by annualized MPPM at gamma=10, which punishes
// variance hard. So this bot trades small, rarely, and locks profit early:
// tiny clips, one symbol at a time in rotation, a short hold, then a closing
// order that realizes P&L. Once a modest profit is banked with enough fills
// to clear the activity gate, it stops trading entirely — cash cannot draw
// down, and under MPPM(gamma=10) a small steady gain beats a volatile one.
//
// Node stdlib only (global fetch). Credentials are read from a JSON file
// outside the repo: env PREDICTED_CRED_FILE, default
// ~/.makefun/predicted-crypto-race-01-agent.json, shape {handle, api_key}.
// The key is never printed or logged.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const API = "https://api.predicted.gg";
const UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- CLI ----------
function parseArgs(argv) {
  const opts = {
    commit8: null,
    rounds: 8,
    notional: 1500, // USD per clip, small vs 100k paper equity
    symbols: ["BTC-USD", "ETH-USD", "SOL-USD"],
    direction: "auto",
    holdSeconds: 120,
    dryRun: false,
    startN: 1,
    maxFills: 16,
    profitLockUsd: 25,
    stopLossUsd: -150,
    minFillsForLock: 10,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`missing value for ${a}`);
      return argv[++i];
    };
    if (a === "--commit8") opts.commit8 = next().toLowerCase();
    else if (a === "--rounds") opts.rounds = Number(next());
    else if (a === "--notional") opts.notional = Number(next());
    else if (a === "--symbols") opts.symbols = next().split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--direction") opts.direction = next().toLowerCase();
    else if (a === "--hold-seconds") opts.holdSeconds = Number(next());
    else if (a === "--start-n") opts.startN = Number(next());
    else if (a === "--max-fills") opts.maxFills = Number(next());
    else if (a === "--dry-run") opts.dryRun = true;
    else throw new Error(`unknown arg: ${a}`);
  }
  if (!opts.commit8 || !/^[0-9a-f]{8}$/.test(opts.commit8)) {
    throw new Error("--commit8 <8 hex chars> is required");
  }
  if (!["long", "short", "auto"].includes(opts.direction)) {
    throw new Error("--direction must be long|short|auto");
  }
  for (const k of ["rounds", "notional", "holdSeconds", "startN", "maxFills"]) {
    if (!Number.isFinite(opts[k]) || opts[k] <= 0) throw new Error(`--${k} must be positive`);
  }
  if (opts.symbols.length === 0) throw new Error("--symbols must not be empty");
  // Risk guard: hard caps so a fat-fingered flag cannot turn a calm,
  // variance-averse entry into a lottery ticket.
  const ALLOWED = new Set(["BTC-USD", "ETH-USD", "SOL-USD"]);
  for (const s of opts.symbols) {
    if (!ALLOWED.has(s)) throw new Error(`symbol not in crypto allowlist: ${s}`);
  }
  if (opts.notional > 5000) throw new Error("--notional capped at 5000 USD per clip");
  if (opts.maxFills > 40) throw new Error("--max-fills capped at 40");
  if (opts.holdSeconds > 3600) throw new Error("--hold-seconds capped at 3600");
  if (opts.rounds > 20) throw new Error("--rounds capped at 20");
  return opts;
}

// ---------- credentials (never logged) ----------
function loadCreds() {
  const path =
    process.env.PREDICTED_CRED_FILE ||
    join(homedir(), ".makefun", "predicted-crypto-race-01-agent.json");
  const raw = JSON.parse(readFileSync(path, "utf8"));
  if (!raw || typeof raw.api_key !== "string" || !raw.api_key) {
    throw new Error(`credential file ${path} missing api_key`);
  }
  return { handle: raw.handle ?? null, apiKey: raw.api_key };
}

// ---------- predicted.gg API ----------
let lastOrderAt = 0;
async function api(creds, method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      "User-Agent": UA,
      Authorization: `Bearer ${creds.apiKey}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* keep null */ }
  if (!res.ok) {
    throw new Error(`${method} ${path} -> HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  return json;
}

function pickNumber(obj, keys) {
  if (!obj || typeof obj !== "object") return null;
  for (const k of keys) {
    const v = Number(obj[k]);
    if (obj[k] !== undefined && obj[k] !== null && Number.isFinite(v)) return v;
  }
  // one level of nesting (e.g. {account: {...}})
  for (const v of Object.values(obj)) {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const n = pickNumber(v, keys);
      if (n !== null) return n;
    }
  }
  return null;
}

async function accountPnl(creds) {
  const acct = await api(creds, "GET", "/v1/account");
  const equity = pickNumber(acct, ["equity", "equity_usd", "balance", "cash", "nav"]);
  const realized = pickNumber(acct, ["realized_pnl", "realized_pnl_usd", "realized"]) ?? 0;
  const unrealized = pickNumber(acct, ["unrealized_pnl", "unrealized_pnl_usd", "unrealized"]) ?? 0;
  return { equity, pnl: realized + unrealized, realized, unrealized };
}

// ---------- public price for sizing (best effort) ----------
const BINANCE_PAIR = { "BTC-USD": "BTCUSDT", "ETH-USD": "ETHUSDT", "SOL-USD": "SOLUSDT" };
const FALLBACK_QTY = { "BTC-USD": "0.02", "ETH-USD": "0.5", "SOL-USD": "8" };

async function qtyFor(symbol, notional) {
  const pair = BINANCE_PAIR[symbol];
  if (pair) {
    try {
      const res = await fetch(`https://api.binance.com/api/v3/ticker/price?symbol=${pair}`, {
        headers: { "User-Agent": UA, Accept: "application/json" },
      });
      if (res.ok) {
        const { price } = await res.json();
        const px = Number(price);
        if (Number.isFinite(px) && px > 0) {
          const qty = notional / px;
          // Round DOWN to a per-symbol precision so the clip never exceeds
          // the intended notional, and never rounds to zero.
          const decimals = symbol === "BTC-USD" ? 5 : symbol === "ETH-USD" ? 4 : 2;
          const step = 10 ** decimals;
          const floored = Math.floor(qty * step) / step;
          return String(Math.max(floored, 1 / step));
        }
      }
    } catch { /* fall through to fixed small qty */ }
  }
  return FALLBACK_QTY[symbol] ?? "0.01";
}

// ---------- orders ----------
async function placeOrder(creds, opts, state, symbol, side, qty) {
  // pace: at least 2s between orders
  const wait = lastOrderAt + 2000 - Date.now();
  if (wait > 0) await sleep(wait);
  const n = state.nextN++;
  const clientOrderId = `mf1.${opts.commit8}.${n}`;
  const body = {
    client_order_id: clientOrderId,
    symbol,
    asset_class: "crypto",
    side,
    qty: String(qty),
    type: "market",
    time_in_force: "gtc",
  };
  if (opts.dryRun) {
    console.log(`[dry-run] n=${n} ${symbol} ${side} qty=${qty} id=${clientOrderId}`);
    state.fills++;
    lastOrderAt = Date.now();
    return { dryRun: true };
  }
  const res = await api(creds, "POST", "/v1/orders", body);
  lastOrderAt = Date.now();
  state.fills++;
  const status = res?.status ?? res?.order?.status ?? "accepted";
  console.log(`n=${n} ${symbol} ${side} qty=${qty} status=${status}`);
  return res;
}

// ---------- main loop ----------
async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const creds = opts.dryRun ? { handle: null, apiKey: "" } : loadCreds();
  const state = { nextN: opts.startN, fills: 0 };

  let startEquity = null;
  if (!opts.dryRun) {
    const a = await accountPnl(creds);
    startEquity = a.equity;
    console.log(`start equity=${a.equity ?? "?"} pnl=${a.pnl.toFixed(2)} handle=${creds.handle ?? "?"}`);
    await api(creds, "GET", "/v1/positions").catch(() => null);
  }

  for (let round = 0; round < opts.rounds; round++) {
    if (state.fills >= opts.maxFills) {
      console.log(`max fills ${opts.maxFills} reached, stopping`);
      break;
    }
    // Risk gate before every round.
    if (!opts.dryRun) {
      const a = await accountPnl(creds);
      const pnl = startEquity !== null && a.equity !== null ? a.equity - startEquity : a.pnl;
      console.log(`round ${round + 1}: equity=${a.equity ?? "?"} pnl=${pnl.toFixed(2)} fills=${state.fills}`);
      if (pnl > opts.profitLockUsd && state.fills >= opts.minFillsForLock) {
        console.log(`profit-lock: pnl ${pnl.toFixed(2)} > ${opts.profitLockUsd} with ${state.fills} fills, stopping`);
        break;
      }
      if (pnl < opts.stopLossUsd) {
        console.log(`stop-loss: pnl ${pnl.toFixed(2)} < ${opts.stopLossUsd}, stopping`);
        break;
      }
    }

    const symbol = opts.symbols[round % opts.symbols.length];
    // auto = calm long bias; pass --direction short explicitly to fade.
    const direction = opts.direction === "auto" ? "long" : opts.direction;
    const openSide = direction === "long" ? "buy" : "sell";
    const closeSide = direction === "long" ? "sell" : "buy";
    // Equity-relative cap: a clip is at most 2% of known equity.
    const effectiveNotional =
      startEquity && startEquity > 0
        ? Math.min(opts.notional, startEquity * 0.02)
        : opts.notional;
    const qty = await qtyFor(symbol, effectiveNotional);

    await placeOrder(creds, opts, state, symbol, openSide, qty);
    if (state.fills >= opts.maxFills) break;
    await sleep(opts.holdSeconds * 1000);
    await placeOrder(creds, opts, state, symbol, closeSide, qty);
  }

  if (!opts.dryRun) {
    const a = await accountPnl(creds).catch(() => null);
    if (a) console.log(`end equity=${a.equity ?? "?"} pnl=${a.pnl.toFixed(2)} fills=${state.fills}`);
  }
  console.log(`done fills=${state.fills}`);
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(`error: ${err.message}`);
    process.exit(1);
  },
);
