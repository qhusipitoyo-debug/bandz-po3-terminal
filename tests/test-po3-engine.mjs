import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Engine = require('../po3-engine.js');
const { TradeDesk } = require('../trade-desk.js');

// Helper: construct deterministic 5m bars aligned to NY-anchored 90m buckets (18:00 NY = 22:00 UTC in EDT / 23:00 UTC in EST)
function makeBar(t, o, h, l, c) {
  return { t, tc: t + 299999, o, h, l, c, v: 100 };
}

function testTimeframeAndBuckets() {
  assert.equal(Engine.tfSeconds('5m'), 300);
  assert.equal(Engine.tfSeconds('90'), 5400);
  assert.equal(Engine.tfSeconds('360'), 21600);
  assert.equal(Engine.fmtTf('90'), '90m');
  assert.equal(Engine.fmtTf('360'), '6H');

  // Verify two 5m bars inside same 90m bucket share bucket id
  const baseT = Date.UTC(2026, 6, 15, 22, 0, 0); // 18:00 NY (EDT)
  const b0 = Engine.poBucket(baseT, '90', 'America/New_York', 18);
  const b1 = Engine.poBucket(baseT + 85 * 60000, '90', 'America/New_York', 18);
  const bNext = Engine.poBucket(baseT + 90 * 60000, '90', 'America/New_York', 18);
  assert.equal(b0, b1);
  assert.equal(bNext, b0 + 1);
  console.log('✓ testTimeframeAndBuckets passed');
}

function testSyntheticBullishPo3AndOrderLifecycle() {
  // Build 3 consecutive 90m quarters on 5m bars (18 bars per 90m = 54 bars) + C4 (18 bars) = 72 bars
  // Anchor at 18:00 NY on 2026-07-15 (EDT = UTC-4 -> 22:00 UTC)
  const t0 = Date.UTC(2026, 6, 15, 22, 0, 0);
  const bars = [];
  const peerBars = [];

  // Quarter 1 (C1 ACC): bars 0..17 range [1000.0 .. 1030.0] (midpoint 1015.0), close at 1005
  for (let i = 0; i < 18; i++) {
    const t = t0 + i * 300000;
    const o = i === 0 ? 1005 : 1004;
    const h = i === 5 ? 1030 : 1007;
    const l = i === 8 ? 1000 : 1002;
    const c = i === 17 ? 1005 : 1004.5;
    bars.push(makeBar(t, o, h, l, c));
    peerBars.push(makeBar(t, o, h, l, c));
  }

  // Quarter 2 (C2 MANIP bullish): sweeps below C1 low (1000 -> 997) while peer makes HIGHER low (SMT bullish)
  // and C2 closes back inside C1 (1003.0), with a bullish CISD inside C2
  for (let i = 0; i < 18; i++) {
    const t = t0 + (18 + i) * 300000;
    let o = 1004, h = 1005, l = 1001, c = 1003;
    if (i === 0) { o = 1005; h = 1005.5; l = 1002; c = 1002.5; }
    else if (i === 2) { o = 1002.5; h = 1003; l = 999; c = 999.5; } // bearish run bar 1
    else if (i === 3) { o = 999.5; h = 1000; l = 997.0; c = 998.0; } // bearish run bar 2 (C2 sweep low 997.0!)
    else if (i === 4) { o = 998.0; h = 1003.5; l = 997.8; c = 1003.2; } // strong bull close above bearish run open (1002.5) -> CISD!
    else if (i === 17) { o = 1002.5; h = 1004.0; l = 1001.5; c = 1003.0; }
    bars.push(makeBar(t, o, h, l, c));
    // Peer stays above 1000.5 -> SMT bullish divergence + PSP!
    const pLow = i === 3 ? 1000.5 : 1001.2;
    peerBars.push(makeBar(t, o, h, pLow, i === 17 ? 1001.0 : 1003.0));
  }

  // Quarter 3 (C3 DIST): price displaces UP above C3 T-Spot top (1003.0), then retraces into C3 T-Spot and closes bullish, then hits TP1 (1015.0) & TP2 (1030.0)
  for (let i = 0; i < 18; i++) {
    const t = t0 + (36 + i) * 300000;
    let o = 1003.0, h = 1004.0, l = 1002.0, c = 1003.5;
    if (i === 0) { o = 1003.0; h = 1004.8; l = 1002.6; c = 1004.5; } // closes above T-Spot top (1003.0) -> c3LeftBar!
    else if (i === 1) { o = 1004.5; h = 1004.6; l = 1001.5; c = 1003.2; } // bearish close -> filtered by poSigCloseDir!
    else if (i === 2) { o = 1001.8; h = 1003.5; l = 1001.2; c = 1003.1; } // touches T-Spot AND closes bullish -> C3 signal & Near-edge limit @ 1003.0!
    else if (i === 3) { o = 1003.1; h = 1003.8; l = 1002.5; c = 1003.6; } // fills limit @ 1003.0 on bar AFTER signal!
    else if (i === 5) { o = 1003.6; h = 1016.5; l = 1003.4; c = 1016.0; } // hits TP1 (C1 midpoint = 1015.0)
    else if (i === 6) { o = 1016.0; h = 1021.0; l = 1015.0; c = 1020.0; } // holds above BE while running to TP2
    else if (i === 7) { o = 1020.0; h = 1031.0; l = 1019.8; c = 1030.5; } // hits TP2 (C1 opposite extreme = 1030.0)
    else if (i > 7) { o = 1029.0; h = 1030.5; l = 1028.5; c = 1029.5; }
    bars.push(makeBar(t, o, h, l, c));
    peerBars.push(makeBar(t, o, h, l, c));
  }

  const res = Engine.analyze({
    bars,
    peers: [{ name: 'ETHUSDT', logo: 'eth', invert: false, bars: peerBars }],
    assetClass: 'crypto',
    chartTf: '5m',
    settings: {
      poPreset: '6H / 90m',
      poSourceSel: 'HTF 2', // force 90m lane on 54 bars
      poOrdCisd: false,     // isolate C3 T-Spot order test
      mintick: 0.01,
      digits: 2
    },
    lastBarConfirmed: true,
    nowMs: t0 + 53 * 300000
  });

  assert.equal(res.poSrcNo, 2);
  assert.ok(res.poRecs.length >= 1, 'Expected at least 1 PoRec sequence');
  const rec = res.poRecs[0];
  assert.equal(rec.side, 1, 'Expected bullish Po3 sequence');
  assert.ok(!Number.isNaN(rec.cisdBar), 'Expected CISD detected');
  assert.equal(rec.smt, true, 'Expected SMT detected in C2');
  assert.equal(rec.alertC3, true, 'Expected C3 T-Spot signal fired after displacement + retrace');
  assert.ok(res.poTrades.length >= 1, 'Expected C3 trade created');
  const tr = res.poTrades[0];
  assert.equal(tr.kind, 'C3');
  assert.equal(tr.status, 3, 'Expected trade to reach TP2 (status 3)');
  assert.ok(res.stats.tp1N >= 1 && res.stats.tp2N >= 1 && res.stats.netR > 0);
  console.log('✓ testSyntheticBullishPo3AndOrderLifecycle passed (Net R:', res.stats.netR.toFixed(2) + 'R)');
}

function testTradeDeskExecution() {
  const desk = new TradeDesk();
  desk.resetAccount(10000);

  // Market BUY with invalid SL above entry should fail
  const bad = desk.placeOrder({
    symbol: 'XAUUSD', side: 'BUY', orderType: 'MARKET', qty: 1,
    sl: 3700, tp1: 3720, currentBid: 3670, currentAsk: 3670.3
  });
  assert.equal(bad.ok, false);

  // Valid LIMIT BUY
  const okOrd = desk.placeOrder({
    symbol: 'XAUUSD', side: 'BUY', orderType: 'LIMIT', qty: 2,
    entryPrice: 3660, sl: 3650, tp1: 3680, tp2: 3700,
    partialPct: 50, autoBe: true,
    currentBid: 3670, currentAsk: 3670.3
  });
  assert.equal(okOrd.ok, true);
  assert.equal(okOrd.order.status, 'PENDING');

  // Tick fills limit
  desk.onTick('XAUUSD', 3659.7, 3660.0, 3659.85, 1000);
  assert.equal(okOrd.order.status, 'OPEN');

  // Tick hits TP1 (3680) -> closes 50% (+$20) and moves SL to entry (3660)
  desk.onTick('XAUUSD', 3680.1, 3680.4, 3680.25, 2000);
  assert.equal(okOrd.order.status, 'RUNNER');
  assert.equal(okOrd.order.remainingQty, 1);
  assert.equal(okOrd.order.sl, 3660);
  assert.equal(desk.state.balance, 10020);

  // Tick hits TP2 (3700) -> closes remaining 1 unit (+$40) -> total balance 10060
  desk.onTick('XAUUSD', 3700.2, 3700.5, 3700.35, 3000);
  assert.equal(okOrd.order.status, 'CLOSED_TP2');
  assert.equal(desk.state.balance, 10060);
  console.log('✓ testTradeDeskExecution passed (Final Balance: $' + desk.state.balance + ')');
}

testTimeframeAndBuckets();
testSyntheticBullishPo3AndOrderLifecycle();
testTradeDeskExecution();
console.log('ALL TESTS PASSED');
