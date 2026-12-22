import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const fs = require('node:fs');
const path = require('node:path');
const Engine = require('../po3-engine.js');
const Stats = require('../po3-stats.js');
const Macro = require('../po3-macro.js');
const { TradeDesk, contractSizeFor } = require('../trade-desk.js');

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

  // Verify 1W boundary in poHtfSpan opens Monday 00:00 UTC (not Thursday epoch day 0)
  const wedT = Date.UTC(2026, 11, 2, 12, 0, 0); // Wednesday Dec 2, 2026
  const [wkO, wkC] = Engine.poHtfSpan(wedT, '1W', NaN, 'America/New_York', 18, true);
  assert.equal(new Date(wkO).getUTCDay(), 1, '1W open must align to Monday 00:00 UTC');
  assert.equal(wkC - wkO, 604800000);
  console.log('✓ testTimeframeAndBuckets passed');
}

function testLastBarConfirmationAndFeedGuards() {
  const { LiveFeedManager } = require('../feed-manager.js');

  // Verify CISD on final closed bar confirms when nowMs > bar.tc even without lastBarConfirmed
  const t0 = Date.UTC(2026, 6, 15, 22, 0, 0);
  const bars = [
    makeBar(t0, 100, 101, 99.5, 99.8),
    makeBar(t0 + 300000, 99.8, 100, 98.5, 98.8),
    makeBar(t0 + 600000, 98.8, 101.2, 98.6, 101.0) // closes above 100 -> bull CISD
  ];
  const unconfirmed = Engine.analyze({ bars, assetClass: 'crypto', chartTf: '5m', nowMs: bars[2].t + 10000 });
  const closedByTime = Engine.analyze({ bars, assetClass: 'crypto', chartTf: '5m', nowMs: bars[2].tc + 1000 });
  assert.equal(unconfirmed.poCisds.length, 0, 'Live forming bar must not confirm CISD prematurely');
  assert.equal(closedByTime.poCisds.length, 1, 'Closed final bar (nowMs > tc) must confirm CISD immediately');

  // Verify FeedManager._syncXauLiveCandle locks quoteBasis without mutating prior closed bars
  const fm = new LiveFeedManager({});
  fm.activeTf = '5m';
  const nowBucket = Math.floor(Date.now() / 300000) * 300000;
  const xauBnd = {
    bars: [{ t: nowBucket - 300000, tc: nowBucket - 1, o: 3680, h: 3682, l: 3679, c: 3681, v: 10 }]
  };
  const rolled = fm._syncXauLiveCandle('XAUUSD', xauBnd, 3661); // $20 spot-vs-futures basis
  assert.equal(rolled, true);
  assert.equal(xauBnd.bars.length, 2);
  assert.equal(xauBnd.bars[0].c, 3681, 'Previous closed bar must remain untouched');
  assert.equal(xauBnd.bars[1].c, 3681, 'Locked quoteBasis must keep futures+spot continuous without fake spike');

  // Verify non-XAU closed bar is never overwritten if nowBucket > last.t while WS is connected
  fm.binanceConnected = true;
  const btcBnd = {
    bars: [{ t: nowBucket - 300000, tc: nowBucket - 1, o: 60000, h: 60100, l: 59900, c: 60050, v: 5 }]
  };
  const btcRes = fm._syncXauLiveCandle('BTCUSDT', btcBnd, 61000);
  assert.equal(btcRes, null);
  assert.equal(btcBnd.bars[0].c, 60050);

  // Verify XAUEUR cross construction helper
  const cross = fm._buildXauEurCross(
    [{ t: 1000, tc: 2000, o: 3600, h: 3630, l: 3590, c: 3620, v: 1 }],
    [{ t: 1000, tc: 2000, o: 1.1, h: 1.11, l: 1.09, c: 1.1, v: 1 }]
  );
  assert.equal(cross.length, 1);
  assert.ok(cross[0].o > 3270 && cross[0].o < 3275);
  console.log('✓ testLastBarConfirmationAndFeedGuards passed');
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
      ...Engine.VANILLA_SETTINGS,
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

  // Contract sizing: XAUUSD is quoted in lots where 1 lot = 100 oz (MT5/COMEX)
  assert.equal(contractSizeFor('XAUUSD'), 100, 'XAUUSD contract size must be 100 (1 lot = 100 oz)');
  assert.equal(contractSizeFor('BTCUSDT'), 1, 'Crypto contract size must be 1 unit = 1 coin');
  assert.equal(contractSizeFor('UNKNOWNPAIR'), 1, 'Unknown symbols must default to contract size 1');

  // Market BUY with invalid SL above entry should fail
  const bad = desk.placeOrder({
    symbol: 'XAUUSD', side: 'BUY', orderType: 'MARKET', qty: 1,
    sl: 3700, tp1: 3720, currentBid: 3670, currentAsk: 3670.3
  });
  assert.equal(bad.ok, false);

  // Valid LIMIT BUY — 2 lots = 200 oz
  const okOrd = desk.placeOrder({
    symbol: 'XAUUSD', side: 'BUY', orderType: 'LIMIT', qty: 2,
    entryPrice: 3660, sl: 3650, tp1: 3680, tp2: 3700,
    partialPct: 50, autoBe: true,
    currentBid: 3670, currentAsk: 3670.3
  });
  assert.equal(okOrd.ok, true);
  assert.equal(okOrd.order.status, 'PENDING');
  assert.equal(okOrd.order.contractSize, 100, 'Order must carry its instrument contract size');

  // Tick fills limit
  desk.onTick('XAUUSD', 3659.7, 3660.0, 3659.85, 1000);
  assert.equal(okOrd.order.status, 'OPEN');

  // Tick hits TP1 (3680) -> closes 50% = 1 lot = 100 oz * $20 = +$2000, SL -> entry (3660)
  desk.onTick('XAUUSD', 3680.1, 3680.4, 3680.25, 2000);
  assert.equal(okOrd.order.status, 'RUNNER');
  assert.equal(okOrd.order.remainingQty, 1);
  assert.equal(okOrd.order.sl, 3660);
  assert.equal(desk.state.balance, 12000, 'TP1 partial must use the 100 oz contract multiplier');

  // Tick hits TP2 (3700) -> closes remaining 1 lot = 100 oz * $40 = +$4000 -> balance 16000
  desk.onTick('XAUUSD', 3700.2, 3700.5, 3700.35, 3000);
  assert.equal(okOrd.order.status, 'CLOSED_TP2');
  assert.equal(desk.state.balance, 16000, 'TP2 must use the 100 oz contract multiplier');
  console.log('✓ testTradeDeskExecution passed (Final Balance: $' + desk.state.balance + ')');
}

function testStatisticalAuditAndReadiness() {
  // Wilson CI sanity check
  const ci = Stats.wilsonCi95(30, 50);
  assert.ok(ci.low > 45 && ci.high < 74, `Unexpected CI: ${JSON.stringify(ci)}`);

  // Construct 70 synthetic trades with genuine 2:1/4:1 edge (60% win rate) -> READY
  const makeTrade = (idx, status) => ({
    side: 1, kind: 'C3', entry: 100, sl: 95, tp1: 110, tp2: 120, sigTime: idx * 3600000, status
  });
  const goodTrades = [];
  for (let i = 0; i < 70; i++) {
    const st = (i % 5 === 0 || i % 5 === 1) ? -1 : (i % 5 === 2 ? 4 : 3); // 40% SL, 20% TP1+BE (+1R), 40% TP2 (+3R)
    goodTrades.push(makeTrade(i, st));
  }
  const split = Math.floor(goodTrades.length * 0.7);
  const fullG = Stats.computeTradeMetrics(goodTrades, 50, 0.05);
  const isG = Stats.computeTradeMetrics(goodTrades.slice(0, split), 50, 0.05);
  const oosG = Stats.computeTradeMetrics(goodTrades.slice(split), 50, 0.05);
  const ready = Stats.evaluateReadiness(fullG, isG, oosG);
  assert.equal(ready.status, 'READY', `Expected READY, got ${ready.status}`);
  // Gate critical gagal (OOS n=18 < 20) -> tidak boleh READY
  const few = goodTrades.slice(0, 60);
  const m = l => Stats.computeTradeMetrics(l, 50, 0.05);
  assert.notEqual(Stats.evaluateReadiness(m(few), m(few.slice(0, 42)), m(few.slice(42))).status, 'READY');
  assert.ok(fullG.pValue < 0.05, 'Expected statistically significant p-value < 0.05');

  // Construct losing sequence (70% SL) -> NOT_READY
  const badTrades = [];
  for (let i = 0; i < 40; i++) {
    badTrades.push(makeTrade(i, i % 10 < 7 ? -1 : 4));
  }
  const bSplit = Math.floor(badTrades.length * 0.7);
  const fullB = Stats.computeTradeMetrics(badTrades, 50, 0.05);
  const isB = Stats.computeTradeMetrics(badTrades.slice(0, bSplit), 50, 0.05);
  const oosB = Stats.computeTradeMetrics(badTrades.slice(bSplit), 50, 0.05);
  const notReady = Stats.evaluateReadiness(fullB, isB, oosB);
  assert.equal(notReady.status, 'NOT_READY');
  console.log('✓ testStatisticalAuditAndReadiness passed (Good PF OOS:', oosG.profitFactor, '| Bad PF OOS:', oosB.profitFactor + ')');
}

function testInstitutionalTrendCalibration() {
  const t0 = Date.UTC(2026, 6, 15, 22, 0, 0);
  // Long downtrend warmup (1200 -> 1010 over 180 bars) so EMA(200) finishes its SMA seed
  // well above the later Po3 sweep, then bullish sweep C2/C3 BELOW EMA200 so EMA200 blocks counter-trend BUY
  const barsDown = [], peersDown = [];
  const WARMUP = 180;
  for (let i = 0; i < WARMUP; i++) {
    const px = 1200 - i * (190 / (WARMUP - 1)); // steady downtrend, EMA200 stays > 1050
    barsDown.push(makeBar(t0 + i * 300000, px + 2, px + 5, px - 5, px));
    peersDown.push(makeBar(t0 + i * 300000, px + 2, px + 5, px - 5, px));
  }
  // C1 range [1000..1030], C2 sweeps 997 & closes 1003, C3 triggers below EMA200 -> must be filtered!
  for (let j = 0; j < 36; j++) {
    const i = WARMUP + j;
    const t = t0 + i * 300000;
    let o = 1003, h = 1005, l = 1001, c = 1003.5;
    if (j < 18) {
      o = 1005; h = j === 4 ? 1030 : 1007; l = j === 7 ? 1000 : 1002; c = 1004.5;
    } else if (j === 20) { o = 1002.5; h = 1003; l = 999; c = 999.5; }
    else if (j === 21) { o = 999.5; h = 1000; l = 997; c = 998; }
    else if (j === 22) { o = 998; h = 1004; l = 997.8; c = 1003.5; }
    const pLow = j === 21 ? 1000.5 : l;
    barsDown.push(makeBar(t, o, h, l, c));
    peersDown.push(makeBar(t, o, h, pLow, c));
  }
  const filteredRes = Engine.analyze({
    bars: barsDown,
    peers: [{ name: 'ETHUSDT', logo: 'eth', invert: false, bars: peersDown }],
    assetClass: 'crypto',
    chartTf: '5m',
    settings: { ...Engine.DEFAULT_SETTINGS, poPreset: '6H / 90m', poSourceSel: 'HTF 2', mintick: 0.01, digits: 2 },
    lastBarConfirmed: true,
    nowMs: barsDown[barsDown.length - 1].t
  });
  const counterBuys = filteredRes.poTrades.filter(t => t.side === 1);
  assert.equal(counterBuys.length, 0, 'EMA200 trend filter must block counter-trend BUY when price < EMA200');
  assert.ok(Array.isArray(filteredRes.ema200) && filteredRes.ema200.length === barsDown.length);
  assert.equal(filteredRes.setupQuality.tier, 'FAKE_RISK', 'Counter-trend Po3 setup must classify as FAKE_RISK');
  assert.equal(filteredRes.setupQuality.noFake, false);
  assert.ok(filteredRes.cardSummary && typeof filteredRes.cardSummary.expClock === 'string');
  console.log('✓ testInstitutionalTrendCalibration passed');
}

function testSpikeAndNewsGuardAndSetupQuality() {
  // 08:30 EDT = 12:30 UTC on Wednesday Jul 15, 2026
  const cpiTime = Date.UTC(2026, 6, 15, 12, 30, 0);
  assert.ok(Engine.isNyNewsWindow(cpiTime).includes('08:30 NY'), 'Expected NY 08:30 macro release window');
  // Saturday 08:30 NY must return null
  const satTime = Date.UTC(2026, 6, 18, 12, 30, 0);
  assert.equal(Engine.isNyNewsWindow(satTime), null);

  // Build steady bars then a huge 5x ATR spike bar
  const bars = [];
  const t0 = Date.UTC(2026, 6, 15, 22, 0, 0);
  for (let i = 0; i < 30; i++) {
    bars.push(makeBar(t0 + i * 300000, 100, 101, 99, 100.2));
  }
  bars.push(makeBar(t0 + 30 * 300000, 100, 114, 98, 113)); // 16pt spike vs ~2pt ATR = ~8x ATR!
  const atr = Engine.computeAtr14(bars);
  const spProfile = Engine.computeSpikeProfile(bars, atr, 3.0);
  assert.equal(spProfile[spProfile.length - 1].isSpike, true, 'Spike detector must flag extreme volatility bar');

  const res = Engine.analyze({
    bars,
    peers: [],
    assetClass: 'crypto',
    chartTf: '5m',
    settings: { ...Engine.DEFAULT_SETTINGS, poSpikeFilter: true, poSpikeMaxZ: 3.0 },
    lastBarConfirmed: true,
    nowMs: bars[bars.length - 1].t
  });
  assert.equal(res.spikeStatus.isSpike, true);
  assert.equal(res.spikeStatus.blocked, true);
  assert.ok(res.setupQuality.score >= 0 && res.setupQuality.score <= 100);
  console.log('✓ testSpikeAndNewsGuardAndSetupQuality passed (Spike Z:', res.spikeStatus.curZ + 'x ATR)');
}

function testMacroSentimentAndCorrelations() {
  const t0 = Date.UTC(2026, 10, 2, 0, 0, 0);
  const dxyBars = [];
  const goldBars = [];
  const btcBars = [];
  const ndxBars = [];

  for (let i = 0; i < 30; i++) {
    const t = t0 + i * 3600000;
    const step = (i % 2 === 0 ? 1 : -0.6) * 0.005 * (i + 1);
    const dxyC = 104 * Math.exp(step);
    const goldC = 2700 * Math.exp(-step * 1.4); // strong inverse correlation with DXY
    const ndxC = 20500 * Math.exp(Math.sin(i * 0.5) * 0.012);
    const btcC = 92000 * Math.exp(Math.cos(i * 0.7) * 0.002); // orthogonal/decoupled from Nasdaq sin()
    dxyBars.push({ t, c: dxyC });
    goldBars.push({ t, c: goldC });
    ndxBars.push({ t, c: ndxC });
    btcBars.push({ t, c: btcC });
  }

  const goldDxy = Macro.computeRollingCorrAndBeta(goldBars, dxyBars, 24);
  assert.ok(goldDxy.available && goldDxy.corr < -0.9, `Expected strong negative Gold-DXY corr, got ${goldDxy.corr}`);

  const newsRes = Macro.classifyNewsItems([
    { title: 'Anthropic valuation surges ahead of rumored AI IPO', source: 'Reuters' },
    { title: 'Fed signals dovish rate cut as Treasury yield drops sharply', source: 'Bloomberg' },
    { title: 'Gold rebounds as US Dollar weakness accelerates', source: 'Kitco' }
  ]);
  assert.equal(newsRes.summary.aiIpoCount, 1);
  assert.equal(newsRes.items[0].category, 'AI/IPO');
  assert.equal(newsRes.items[0].isShock, false, 'Benign Anthropic IPO article without shock words must not force SHOCK flag');
  assert.ok(newsRes.summary.bullishCount >= 2);

  // Decoupling clamp test: Nasdaq rallies +1.2% with Anthropic IPO buzz while r_ndx is low (0.10)
  const aiDecoupled = Macro.evaluateAnthropicAndAiCatalyst({
    nasdaqChgPct: 1.25,
    corrNasdaq: 0.10,
    betaNasdaq: 1.8,
    aiIpoCount: 1,
    fngValue: 55
  });
  assert.equal(aiDecoupled.decoupled, true);
  assert.equal(aiDecoupled.effectiveBeta, 0);
  assert.equal(aiDecoupled.regime, 'IPO_ROTATION');

  const macro = Macro.evaluateMacroSentiment({
    sourceMode: 'backend',
    indicators: {
      dxy: { available: true, price: 103.5, chgPct: -0.45, history: dxyBars },
      us10y: { available: true, price: 4.18, chgBps: -6.2, chgPct: -1.46, history: [] },
      vix: { available: true, price: 16.5, chgPct: -3.1 },
      nasdaq: { available: true, price: 20700, chgPct: 0.9, history: ndxBars },
      fng: { available: true, value: 58, label: 'Greed', delta: 4 },
      cryptoGlobal: { available: true, totalMcapChgPct: 1.6, btcDom: 57.5 }
    },
    assetSeries: { XAUUSD: goldBars, BTCUSDT: btcBars },
    news: newsRes.items
  });
  assert.equal(macro.regime.key, 'RISK_ON');
  assert.equal(macro.assetBias.XAUUSD.biasDir, 1, 'Weak DXY + falling yield must produce bullish macro tailwind for Gold');
  console.log('✓ testMacroSentimentAndCorrelations passed (Gold-DXY r:', goldDxy.corr + ', Regime:', macro.regime.key + ')');
}

function testAccuracyFixes() {
  // EMA warmup: NaN until `len` bars, then SMA-seeded
  const mkBars = n => Array.from({ length: n }, (_, i) => ({ t: i * 300000, tc: i * 300000 + 299999, o: 100, h: 101, l: 99, c: 100 + i * 0.01, v: 1 }));
  const shortEma = Engine.computeEma(mkBars(150), 200);
  assert.ok(shortEma.every(v => Number.isNaN(v)), 'EMA(200) must be NaN during warmup (no filter on short history)');
  const longEma = Engine.computeEma(mkBars(250), 200);
  assert.ok(Number.isNaN(longEma[198]) && Number.isFinite(longEma[199]), 'EMA(200) first value must appear at index len-1 (SMA seed)');
  assert.ok(Number.isFinite(longEma[249]), 'EMA(200) must stay defined after warmup');

  // Status-2 runner (TP1 banked, runner at BE) must be counted at p*rr1 R, not excluded
  const m = Stats.computeTradeMetrics([
    { side: 1, kind: 'C3', entry: 100, sl: 95, tp1: 110, tp2: 120, sigTime: 1000, status: 2 }
  ], 50, 0);
  assert.equal(m.n, 1, 'Status-2 runner must be included in the audit sample');
  assert.equal(m.netR, 1, `Status-2 must book the secured TP1 half (1.0R), got ${m.netR}`);
  assert.equal(m.runnerHits, 1, 'runnerHits must count status-2 trades');
  assert.equal(m.wins, 1, 'Status-2 with positive R must count as a win');

  // runAudit must drop a still-forming final candle (REST klines include the live bar)
  const past = Date.now() - 41 * 300000;
  const bars = Array.from({ length: 41 }, (_, i) => ({ t: past + i * 300000, tc: past + i * 300000 + 299999, o: 100, h: 101, l: 99, c: 100, v: 1 }));
  bars[bars.length - 1].tc = Date.now() + 600000; // still forming
  const audit = Stats.runAudit([{
    symbol: 'TST', label: 'TST', assetClass: 'crypto', tf: '5m', mintick: 0.01, digits: 2, bars, peers: []
  }], {});
  assert.equal(audit.bySymbol[0].barsCount, 40, 'Forming last candle must be excluded from the audit');
  assert.equal(audit.totalBars, 40, 'totalBars must exclude the forming candle');
  console.log('✓ testAccuracyFixes passed (EMA warmup / runner@BE accounting / forming-bar drop)');
}

async function testChecklistHardening() {
  // ── 1) Multiple-testing (Bonferroni) ───────────────────────────────────────
  assert.equal(Stats.bonferroniP(0.04, 1), 0.04);
  assert.ok(Math.abs(Stats.bonferroniP(0.04, 6) - 0.24) < 1e-9, 'Bonferroni must scale p by the number of hypotheses');
  assert.equal(Stats.bonferroniP(0.5, 6), 1, 'Corrected p-value must be capped at 1');

  const mkFull = pValue => ({
    n: 60, wins: 40, winRate: 66.7, pValue,
    ci95: { low: 52, high: 74, margin: 11 },
    breakevenWr: 50, profitFactor: 2.0, expectancyR: 0.4, netR: 24,
    maxDrawdownR: 5, maxLossStreak: 3, sqn: 2.1
  });
  const mkIs = { netR: 15 };
  const mkOos = { n: 18, profitFactor: 1.8, expectancyR: 0.3, netR: 9 };

  const single = Stats.evaluateReadiness(mkFull(0.04), mkIs, mkOos);
  const multi = Stats.evaluateReadiness(mkFull(0.04), mkIs, mkOos, { mTests: 6 });
  assert.equal(single.gates.find(g => g.id === 'stat_sig').passed, true, 'p=0.04 must pass a single uncorrected test');
  assert.equal(multi.gates.find(g => g.id === 'stat_sig').passed, false, 'p=0.04 must FAIL after Bonferroni over 6 markets');
  assert.equal(multi.mTests, 6);
  assert.equal(multi.pValueCorr, 0.24);
  assert.ok(multi.caveats.some(c => c.includes('Bonferroni')), 'Readiness must disclose the multiple-testing correction');
  assert.ok(multi.caveats.some(c => c.includes('quasi-OOS')), 'Readiness must disclose OOS calibration leakage');
  assert.ok(single.caveats.some(c => c.includes('quasi-OOS')), 'OOS leakage caveat must be present even for a single test');

  // ── 2) Trade independence (Wilson CI / binomial assume i.i.d. trials) ──────
  const mkT = (sig, end) => ({ side: 1, kind: 'C3', entry: 100, sl: 95, tp1: 110, tp2: 120, sigTime: sig, fillTime: sig, endTime: end, status: -1 });
  const overlap = Stats.independenceDiagnostics([mkT(1000, 5000), mkT(2000, 6000)]);
  assert.ok(overlap.overlapPct > 0 && overlap.maxConcurrent >= 2, 'Overlapping trades must be detected');
  assert.equal(overlap.independent, false, 'Overlapping trades must break the independence assumption');
  const disjoint = Stats.independenceDiagnostics([mkT(1000, 2000), mkT(3000, 4000)]);
  assert.equal(disjoint.independent, true, 'Disjoint trades must be treated as independent');
  assert.equal(disjoint.overlapPct, 0);

  // ── 3) runAudit over 6 markets must apply m = 6 ────────────────────────────
  const past = Date.now() - 41 * 300000;
  const mkBars = () => Array.from({ length: 41 }, (_, i) => ({ t: past + i * 300000, tc: past + i * 300000 + 299999, o: 100, h: 101, l: 99, c: 100, v: 1 }));
  const six = ['XAUUSD', 'PAXGUSDT', 'BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT'].map(sym => ({
    symbol: sym, label: sym, assetClass: 'crypto', tf: '5m', mintick: 0.01, digits: 2, bars: mkBars(), peers: []
  }));
  const audit6 = Stats.runAudit(six, {});
  assert.equal(audit6.testedCount, 6, 'All 6 markets must be counted as separate hypotheses');
  assert.equal(audit6.readiness.mTests, 6, 'Bonferroni m must equal the number of markets tested');
  assert.ok(audit6.readiness.gates.find(g => g.id === 'stat_sig').target.includes('Bonferroni'));

  // ── 4) Gold basis: XAU deep history is a PAXG/XAUT proxy, not broker price ─
  const { MARKETS, CONTRACT_SPEC } = require('../feed-manager.js');
  assert.equal(MARKETS.XAUUSD.contractSize, 100, 'XAUUSD must be sized as 1 lot = 100 oz');
  assert.equal(MARKETS.PAXGUSDT.contractSize, 1, 'PAXG must be sized as 1 token ≈ 1 oz');
  assert.equal(MARKETS.BTCUSDT.contractSize, 1);
  assert.ok(MARKETS.XAUUSD.contractLabel.includes('100 oz'));
  assert.ok(CONTRACT_SPEC.XAUUSD.contractSize === 100);

  const fm = new (require('../feed-manager.js').LiveFeedManager)({});
  fm.fetchBinanceCandlesDirect = async (sym) => {
    if (sym === 'EURUSDT') return [{ t: 1, tc: 2, o: 1.1, h: 1.11, l: 1.09, c: 1.1, v: 1 }];
    const px = sym === 'PAXGUSDT' ? 3600 : 3605;
    return [{ t: 1, tc: 2, o: px, h: px + 10, l: px - 10, c: px, v: 1 }];
  };
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ json: async () => ({ price: 3660 }) });
  let proxy;
  try {
    proxy = await fm._buildXauStaticBundle('5m', 10, 'test-proxy');
  } finally {
    globalThis.fetch = origFetch;
  }
  assert.equal(proxy.isProxy, true, 'Browser XAU deep history must be flagged as a proxy');
  assert.ok(proxy.basisNote && proxy.basisNote.includes('PAXG'), 'Proxy bundle must carry an explicit basis warning');
  assert.ok(proxy.basisNote.includes('MT5'), 'Basis warning must state the prices are not broker prices');
  assert.equal(proxy.basisPaxgUsd, 60, 'Spot-vs-PAXG basis must be reported');
  assert.equal(proxy.basisXautUsd, 55, 'Spot-vs-XAUT basis must be reported');
  assert.ok(proxy.bars[0].c > 3600 && proxy.bars[0].c < 3700, 'Proxy bars must be scaled toward spot');
  assert.ok(proxy.bars[0].c !== 3600, 'Scale factor must actually be applied');

  // ── 5) UI labels must not claim 21 days for gold and must disclose limits ──
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  assert.ok(!html.includes('(~6.000 bar / ~21 hari)'), 'TF label must distinguish crypto (24/7) from gold (weekend closure)');
  assert.ok(html.includes('kripto ~21 hari / emas ~30 hari'));
  assert.ok(html.includes('emas ~88 hari'), 'Gold 15m span must reflect weekend closure');
  assert.ok(html.includes('id="auditCaveats"'), 'Audit panel must have a caveats container');
  assert.ok(html.includes('quasi-OOS'), 'Audit panel must disclose OOS calibration leakage');
  assert.ok(html.includes('Bonferroni'), 'Audit panel must disclose multiple-testing correction');
  assert.ok(html.includes('id="qtyContractHint"'), 'Ticket must show the per-instrument contract size');

  // ── 6) News Guard recommendation must be surfaced with its triggers ────────
  assert.equal(Macro.newsGuardReasons({ shockCount: 0, vix: 18, dxyChg: 0.3 }).length, 0, 'Quiet macro must list no trigger');
  assert.ok(Macro.newsGuardReasons({ shockCount: 3, vix: 18, dxyChg: 0.1 })[0].includes('berita shock'));
  assert.ok(Macro.newsGuardReasons({ shockCount: 0, vix: 26.5, dxyChg: 0.1 })[0].includes('VIX 26.5'));
  assert.ok(Macro.newsGuardReasons({ shockCount: 0, vix: 18, dxyChg: -1.25 })[0].includes('-1.25%'));

  const macroRep = Macro.evaluateMacroSentiment({
    sourceMode: 'test',
    indicators: {
      dxy: { available: true, price: 103.5, chgPct: -0.9, history: [] },
      us10y: { available: true, price: 4.18, chgBps: -5, chgPct: -1.2, history: [] },
      vix: { available: true, price: 27.5, chgPct: 8 },
      nasdaq: { available: true, price: 20700, chgPct: -1.1, history: [] },
      fng: { available: true, value: 30, label: 'Fear', delta: -8 },
      cryptoGlobal: { available: true, totalMcapChgPct: -2.0 }
    },
    assetSeries: {},
    news: []
  });
  assert.equal(macroRep.regime.newsGuardRecommended, true, 'VIX 27.5 + |DXY| 0.9% must recommend the news guard');
  assert.ok(macroRep.regime.newsGuardReasons.length >= 2, 'Every trigger must be listed, not just a boolean');
  assert.ok(macroRep.regime.newsGuardReasons.some(r => r.includes('VIX')));
  assert.ok(macroRep.regime.newsGuardReasons.some(r => r.includes('DXY')));

  assert.ok(html.includes('id="macroNewsGuardBadge"'), 'Macro panel must render the News Guard badge');
  const appSrc = fs.readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  assert.ok(appSrc.includes('macroNewsGuardBadge'), 'app.js must populate the News Guard badge');

  console.log('✓ testChecklistHardening passed (Bonferroni m=6 / independence / gold basis / labels / news guard)');
}

testTimeframeAndBuckets();
testLastBarConfirmationAndFeedGuards();
testSyntheticBullishPo3AndOrderLifecycle();
testInstitutionalTrendCalibration();
testTradeDeskExecution();
testStatisticalAuditAndReadiness();
testSpikeAndNewsGuardAndSetupQuality();
testMacroSentimentAndCorrelations();
testAccuracyFixes();
await testChecklistHardening();
console.log('ALL TESTS PASSED');
