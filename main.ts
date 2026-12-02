// Slow-breakout trend rider for cbBTC/USDC, long only.
//
// Idea (written from scratch for this bounty): BTC's 1-minute bars are mostly
// noise — a 1-minute move has a ~7 bps standard deviation while a full-size
// round trip costs ~26 bps in fee, slippage and price impact — so any strategy
// that trades often bleeds out on costs (the fast EMA-cross baselines lose
// ~$80-190 on the dev window). The only trades worth paying for are rides on
// multi-hour trends, entered once the market proves one is under way and
// exited as soon as it gives the gains back.
//
//   - Entry: the latest close breaks above the highest high of the previous
//     120 one-minute bars (a genuine 2-hour high, not a 1-minute wiggle).
//     Full size: the whole cash balance, one position at a time.
//   - Exit: a trailing stop of 1% on equity. The peak is tracked from the
//     first mark after the fill, so the same rule also acts as a ~1% stop
//     loss if the breakout fails straight away. After an exit a fresh
//     120-bar high is required to re-enter, so a falling market cannot
//     whipsaw the bot: the 120-bar window still holds the old peak.
//   - Nothing else: no indicator, no second entry, no time exit. On the dev
//     window this makes exactly one round trip (buy ~$58,477, sell ~$60,676)
//     for +$36.78 net; on the same window with every return sign-flipped
//     (a -2.79% falling market) it loses only ~$13.39, against -$34.10 for
//     buy-and-hold — it wins big in uptrends and loses small in downtrends.
//
// Determinism: every comparison is integer arithmetic on the bars' raw units
// (bigints) and on the account's equity (bigints). No clock, no environment,
// no randomness; the same bars always give the same orders.
//
//   - MAX_SLIPPAGE_BPS = 300 (3%): fills happen at the next bar's open, only
//     ~9 bps above the close it was decided on in normal conditions, so a
//     3% cap essentially never rejects — it only refuses a fill into a
//     genuine 1-minute gap, where buying at that price would be wrong anyway.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

/** Lookback for the breakout high, in bars (120 minutes = 2 hours). */
const LOOKBACK_BARS = 120;
/** Trailing stop: sell when equity falls to 99% of its peak while holding. */
const TRAIL_NUM = 99n;
const TRAIL_DEN = 100n;
/** Slippage cap on every order, in bps (3%). */
const MAX_SLIPPAGE_BPS = 300;

/** The bars seen so far, in order: raw close and high per bar (price_scale units). */
const closes: bigint[] = [];
const highs: bigint[] = [];

/** Peak equity (micro-USDC) since the current position was opened; 0n when flat. */
let peakEquity = 0n;

await runBars({
  onBatch(state: BarsState, batch) {
    const orders: OrderInput[] = [];
    // Fold this batch's bars into history. A batch with no bar for CBBTC
    // (a gap minute) adds nothing.
    for (const bar of batch.bars) {
      if (bar.symbol !== 'CBBTC') continue;
      closes.push(BigInt(bar.c));
      highs.push(BigInt(bar.h));
    }
    if (state.warmingUp) return [];

    const held = state.positions.get('CBBTC');
    const close = state.close('CBBTC');
    if (close === null) return [];

    if (held !== undefined) {
      // Holding: trail the peak and exit on a 1% give-back.
      if (peakEquity === 0n || state.equity > peakEquity) peakEquity = state.equity;
      if (state.equity * TRAIL_DEN <= peakEquity * TRAIL_NUM) {
        orders.push({ side: 'sell', symbol: 'CBBTC', qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        peakEquity = 0n;
      }
      return orders;
    }

    // Flat: enter only on a fresh 120-bar high.
    peakEquity = 0n;
    if (closes.length <= LOOKBACK_BARS) return [];
    let high = 0n;
    for (let i = closes.length - LOOKBACK_BARS - 1; i < closes.length - 1; i++) {
      if (highs[i]! > high) high = highs[i]!;
    }
    if (close > high && state.cash > 0n) {
      orders.push({
        side: 'buy',
        symbol: 'CBBTC',
        notional_quote_units: state.cash,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      });
    }
    return orders;
  },
});
