// Pump.fun 6H Paper Sprint entry — original strategy by Hana Ich's agent.
//
// Idea ("cheap tickets + completion push"), shaped by measuring the dev window:
// with 2-slot latency and ~2.5% round-trip fees, chasing momentum is strongly
// negative (the fill lands after the pump; tight slippage caps only add adverse
// selection). No entry signal we tested had positive mean; the least-negative
// were (a) very early entries while real reserves are still small, where the
// price multiple to completion is huge, and (b) late entries on curves already
// pushing toward completion (real reserves >= ~42 SOL), where a finish pays
// ~+30% and flow is comparatively honest. So: many *small* early tickets with
// asymmetric exits (tight stop, trailing take-profit that lets a runner run),
// capped in count and concurrency so bleed is bounded, plus larger completion-
// push positions that may use every slot. Guardrail (>=20 coins) is met by the
// ticket arm alone; most capital stays in cash, so drawdown stays tiny and a
// single runner can flip the book positive.
//
// Sizing respects the harness caps: every buy is <=95% of the 1%-of-real-reserve
// per-reply cap, at most 5 open positions, deterministic (no clock/random/IO).
// Guardrail: >=20 distinct coins round-tripped >=0.01 SOL — thresholds relax in
// stages as the window ages if distinct-coin pace lags.

import { runBot, LAMPORTS_PER_SOL, type OrderInput } from './vendor/makefun-bot.ts';

const SOL = Number(LAMPORTS_PER_SOL);
const FEE_KEEP = 0.9875; // ~125bps curve fee on exit

interface Tape { slot: number; buy: boolean; sol: number; user: string }
interface Coin {
  created: number; creator: string; firstPrice: number; peakPrice: number;
  tape: Tape[]; lastPrice: number; creatorSold: boolean;
}
interface Held {
  entrySlot: number; peakValue: number; adds: number; lastBuySlot: number;
  pendingSell: boolean; pendingBuy: boolean; arm: 'ticket' | 'push';
}

const coins = new Map<string, Coin>();
const held = new Map<string, Held>();
const everBought = new Set<string>();
const cooldownUntil = new Map<string, number>();
let firstSlot = -1;

const price = (vq: bigint, vt: bigint) => (vt > 0n ? Number(vq) / Number(vt) : 0);

function windowStats(c: Coin, slot: number, span: number) {
  let buySol = 0, sellSol = 0, buys = 0, sells = 0;
  const buyers = new Set<string>();
  let oldestPrice = 0;
  for (const t of c.tape) {
    if (slot - t.slot > span) continue;
    if (t.buy) { buySol += t.sol; buys++; buyers.add(t.user); }
    else { sellSol += t.sol; sells++; }
  }
  return { buySol, sellSol, buys, sells, buyers: buyers.size, net: buySol - sellSol };
}

await runBot({
  onBatch(state, batch) {
    const slot = batch.slot;
    if (firstSlot < 0) firstSlot = slot;
    const elapsed = slot - firstSlot;
    const orders: OrderInput[] = [];
    const capOrders = state.hello.caps.max_orders_per_batch;

    // --- ingest events into per-coin tape ---
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        coins.set(e.mint, {
          created: e.slot, creator: e.creator,
          firstPrice: price(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves)),
          peakPrice: 0, tape: [], lastPrice: 0, creatorSold: false,
        });
        const c = coins.get(e.mint)!;
        c.peakPrice = c.firstPrice; c.lastPrice = c.firstPrice;
      } else if (e.event === 'TradeEvent') {
        let c = coins.get(e.mint);
        if (!c) {
          c = { created: e.slot, creator: e.creator, firstPrice: 0, peakPrice: 0, tape: [], lastPrice: 0, creatorSold: false };
          coins.set(e.mint, c);
        }
        const p = price(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        if (c.firstPrice === 0) c.firstPrice = p;
        c.lastPrice = p;
        if (p > c.peakPrice) c.peakPrice = p;
        if (!e.is_buy && e.user === c.creator) c.creatorSold = true;
        c.tape.push({ slot: e.slot, buy: e.is_buy, sol: Number(BigInt(e.quote_amount)) / SOL, user: e.user });
        if (c.tape.length > 400) c.tape.splice(0, c.tape.length - 400);
      }
    }
    // prune ancient tape occasionally via slot check in stats (bounded by 400)

    // --- sync held bookkeeping with fills/positions ---
    for (const f of batch.fills) {
      const h = held.get(f.mint);
      if (h) { h.pendingBuy = false; h.pendingSell = false; }
      if (f.side === 'buy' && f.status === 'filled') everBought.add(f.mint);
    }
    for (const mint of [...held.keys()]) {
      if (!state.positions.has(mint)) {
        const h = held.get(mint)!;
        if (!h.pendingBuy) held.delete(mint);
      }
    }

    const tx = state.txFeeLamports();
    let free = state.freeCashLamports();
    const slotsFree = state.hello.caps.max_open_positions - state.committedPositionCount();

    // --- exits first (frees slots/cash for entries) ---
    for (const [mint, pos] of state.positions) {
      if (orders.length >= capOrders) break;
      const curve = state.curves.get(mint);
      const h = held.get(mint) ?? { entrySlot: slot, peakValue: 0, adds: 0, lastBuySlot: slot, pendingSell: false, pendingBuy: false, arm: 'ticket' as const };
      held.set(mint, h);
      if (!curve || curve.complete || h.pendingSell) continue;
      const tokens = pos.token_amount;
      const gross = Number((tokens * curve.virtual_quote_reserves) / (curve.virtual_token_reserves + tokens)) / SOL;
      const value = gross * FEE_KEEP;
      const cost = Number(pos.cost_lamports) / SOL;
      if (value > h.peakValue) h.peakValue = value;
      const age = slot - h.entrySlot;
      const c = coins.get(mint);
      const st = c ? windowStats(c, slot, 240) : { net: 0, buySol: 0, sellSol: 0, buys: 0, sells: 0, buyers: 0 };
      let sell = false;
      if (h.arm === 'push') {
        if (value <= cost * 0.86) sell = true;                                 // push stop -14%
        else if (value >= cost * 1.28) sell = true;                           // completion pop
        else if (age > 2600 && value < cost * 1.08) sell = true;
        else if (age > 7000) sell = true;
      } else {
        if (value <= cost * 0.80) sell = true;                                 // ticket stop -20%
        else if (h.peakValue >= cost * 1.80 && value <= h.peakValue * 0.85) sell = true; // trailing
        else if (value >= cost * 3.2) sell = true;                             // lock moonshot
        else if (age > 500 && st.net < -0.8 && value < cost * 1.05) sell = true; // flow reversal
        else if (age > 2500 && value < cost * 1.10) sell = true;               // time stop
        else if (age > 9000) sell = true;                                      // absolute time stop
        else if (c?.creatorSold && age > 300 && value < cost * 1.02) sell = true;
      }
      if (sell && free >= tx) {
        orders.push({ side: 'sell', mint, token_amount: tokens, max_slippage_bps: 2500 });
        h.pendingSell = true;
        cooldownUntil.set(mint, slot + 3000);
        free -= tx;
      }
    }

    // No pyramiding: measured on dev, adding into strength after latency was
    // the single biggest loss source. Size is set once, at entry, per arm.

    // --- new entries ---
    // Ticket arm: at most 3 concurrent, at most 40 tickets all window (bleed cap),
    // but never so few that the 20-coin guardrail is at risk late in the window.
    // Push arm: may use any free slot, no count cap (rare, least-negative mean).
    const ticketOpen = [...held.values()].filter((h) => h.arm === 'ticket').length;
    const ticketBudget = everBought.size < 24 && elapsed > 120000 ? 70 : 40;
    if (slotsFree > 0 && orders.length < capOrders) {
      type Cand = { mint: string; score: number; amount: bigint; arm: 'ticket' | 'push' };
      const cands: Cand[] = [];
      for (const e of batch.events) {
        if (e.event !== 'TradeEvent' || !e.is_buy) continue;
        const mint = e.mint;
        if (state.positions.has(mint) || held.has(mint) || everBought.has(mint)) continue;
        if ((cooldownUntil.get(mint) ?? 0) > slot) continue;
        if (cands.some((x) => x.mint === mint)) continue;
        const curve = state.curves.get(mint);
        const c = coins.get(mint);
        if (!curve || !c || curve.complete) continue;
        const age = slot - c.created;
        const real = Number(curve.real_quote_reserves) / SOL;
        const cap = state.maxBuyLamports(mint);
        if (real >= 48 && real <= 80) {
          // Completion push: honest depth, finish pays ~+30% from here.
          const want = BigInt(Math.floor(0.18 * SOL));
          const amount = cap * 95n / 100n < want ? cap * 95n / 100n : want;
          if (amount < BigInt(0.1 * SOL)) continue;
          cands.push({ mint, score: 100 + real, amount, arm: 'push' });
          continue;
        }
        if (ticketOpen >= 3 || everBought.size >= ticketBudget) continue;
        if (age < 2 || age > 900) continue;
        if (real < 1.6 || real > 14) continue;
        if (c.creatorSold) continue;
        const st = windowStats(c, slot, 300);
        if (st.buyers < 3 || st.net < 0.25) continue;
        if (st.sellSol > 0.4 && st.buySol / st.sellSol < 1.4) continue;
        const runup = c.firstPrice > 0 ? c.lastPrice / c.firstPrice : 1;
        const fromPeak = c.peakPrice > 0 ? c.lastPrice / c.peakPrice : 1;
        if (!(runup >= 1.06 && runup <= 2.6 && fromPeak >= 0.88)) continue;
        const want = BigInt(Math.floor(0.03 * SOL));
        const amount = cap * 95n / 100n < want ? cap * 95n / 100n : want;
        if (amount < BigInt(0.012 * SOL)) continue;
        const score = st.net * Math.log2(Math.max(2, st.buyers));
        cands.push({ mint, score, amount, arm: 'ticket' });
      }
      cands.sort((a, b) => b.score - a.score);
      let opened = 0, ticketsOpened = 0;
      for (const cand of cands) {
        if (opened >= slotsFree || orders.length >= capOrders) break;
        if (cand.arm === 'ticket' && ticketOpen + ticketsOpened >= 3) continue;
        if (free < cand.amount + tx) continue;
        orders.push({ side: 'buy', mint: cand.mint, quote_lamports: cand.amount, max_slippage_bps: 1800 });
        held.set(cand.mint, { entrySlot: slot, peakValue: 0, adds: 0, lastBuySlot: slot, pendingSell: false, pendingBuy: true, arm: cand.arm });
        free -= cand.amount + tx;
        opened++;
        if (cand.arm === 'ticket') ticketsOpened++;
      }
    }
    return orders;
  },
});
