/**
 * CyclePro AI v14.8 — Multi-Market Auto-Optimized + Winrate Validator
 * JavaScript port of the TradingView Pine Script indicator for the
 * Bandz Po3 Profiler Web Trading Terminal.
 *
 * The engine mirrors the Pine logic: EMA 21/61/200, ATR, DMI/ADX,
 * DSS Bressert, HTF trend (4H / Daily), SMC OB + FVG zones, chart
 * patterns, liquidity sweeps, DCL/WCL cycle tracker, AI buy/sell
 * scoring, market-profile adaptive filters, and a non-repainting
 * backtest order engine with full winrate statistics.
 *
 * UMD export: module.exports (Node tests) / window.CycleProEngine (browser).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CycleProEngine = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ── Pine input defaults ─────────────────────────────────────────────────────
  const DEFAULT_SETTINGS = {
    cpProfile: 'Auto-Detect (Gold/Index/Crypto/Forex)',
    cpTradeDirMode: 'Both (Buy & Sell)',
    cpHtfFilterMode: 'Auto (< 4H pakai Tren 4H)',
    cpEmaFastLen: 21,
    cpEmaSlowLen: 61,
    cpEmaMacroLen: 200,
    cpUseAdxFilter: true,
    cpDssPeriod: 13,
    cpDssSmooth: 8,
    cpDssOsLevel: 35,
    cpDssObLevel: 65,
    cpUseDailyCycle: true,
    cpDchTargetDays: 15,
    cpDclTargetDays: 40,
    cpWclTargetDays: 120,
    cpUseSmc: true,
    cpSwingLen: 5,
    cpSignalMemoryBars: 6,
    cpMinSetupScore: 60,
    cpMaxDistEmaAtr: 1.8,
    cpAtrLen: 14,
    cpBtExitMode: 'Auto by Market Profile',
    cpUseFlipExit: true,
    cpBtCostR: 0.05,
    cpRiskPerTradePct: 1.0,
    cpMinBtSample: 30,
    cpCooldownBars: 3,
    cpShowOrderLabels: true,
    cpShowBtMarkers: false,
    cpShowBullishPatterns: true,
    cpShowBearishPatterns: true,
    cpShowNeutralPatterns: true,
    mintick: 0.01,
    digits: 2
  };

  const EXIT_MODES = [
    'Auto by Market Profile', 'RR 1:1.25 (Forex/Scalp)', 'RR 1:1.5 (Balanced)',
    'RR 1:2 (Trend/Crypto)', 'Partial TP1 (BE) + TP2', 'TP1 (1:1 RR)'
  ];

  const DAY_MS = 86400000;
  const TF_SEC = {
    '1m': 60, '3m': 180, '5m': 300, '15m': 900, '30m': 1800, '45m': 2700,
    '1h': 3600, '60': 3600, '2h': 7200, '3h': 10800, '4h': 14400, '240': 14400,
    '6h': 21600, '8h': 28800, '12h': 43200, '1d': 86400, 'D': 86400, '1w': 604800
  };

  function tfSeconds(tf) {
    if (typeof tf === 'number') return tf;
    const key = String(tf || '').toLowerCase();
    if (TF_SEC[key] != null) return TF_SEC[key];
    if (key === 'd') return 86400;
    const m = key.match(/^(\d+)([smhdw])$/);
    if (!m) return 300;
    return parseInt(m[1], 10) * ({ s: 1, m: 60, h: 3600, d: 86400, w: 604800 }[m[2]] || 60);
  }

  const finite = v => typeof v === 'number' && Number.isFinite(v);
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const nz = (v, d) => finite(v) ? v : d;
  const dayKey = t => Math.floor(Number(t) / DAY_MS);
  const dateStr = dt => `${dt.getUTCDate()}/${dt.getUTCMonth() + 1}/${dt.getUTCFullYear()}`;

  // ── Series helpers (Pine-compatible seeding) ────────────────────────────────
  function smaSeries(vals, len) {
    const out = new Array(vals.length).fill(NaN);
    let sum = 0, valid = 0;
    for (let i = 0; i < vals.length; i++) {
      if (!finite(vals[i])) continue;
      sum += vals[i]; valid++;
      if (valid > len) sum -= vals[valid - len - 1];
      if (valid >= len) out[i] = sum / len;
    }
    return out;
  }

  function emaSeries(vals, len) {
    const out = new Array(vals.length).fill(NaN);
    const idx = [];
    for (let i = 0; i < vals.length; i++) if (finite(vals[i])) idx.push(i);
    if (idx.length < len) return out;
    let sum = 0;
    for (let k = 0; k < len; k++) sum += vals[idx[k]];
    let prev = sum / len;
    out[idx[len - 1]] = prev;
    const alpha = 2 / (len + 1);
    for (let k = len; k < idx.length; k++) {
      prev = vals[idx[k]] * alpha + prev * (1 - alpha);
      out[idx[k]] = prev;
    }
    return out;
  }

  function rmaSeries(vals, len) {
    const out = new Array(vals.length).fill(NaN);
    const idx = [];
    for (let i = 0; i < vals.length; i++) if (finite(vals[i])) idx.push(i);
    if (idx.length < len) return out;
    let sum = 0;
    for (let k = 0; k < len; k++) sum += vals[idx[k]];
    let prev = sum / len;
    out[idx[len - 1]] = prev;
    for (let k = len; k < idx.length; k++) {
      prev = (prev * (len - 1) + vals[idx[k]]) / len;
      out[idx[k]] = prev;
    }
    return out;
  }

  function rollingMax(vals, len) {
    const out = new Array(vals.length).fill(NaN);
    for (let i = len - 1; i < vals.length; i++) {
      let m = -Infinity, ok = true;
      for (let j = i - len + 1; j <= i; j++) {
        if (!finite(vals[j])) { ok = false; break; }
        if (vals[j] > m) m = vals[j];
      }
      if (ok) out[i] = m;
    }
    return out;
  }

  function rollingMin(vals, len) {
    const out = new Array(vals.length).fill(NaN);
    for (let i = len - 1; i < vals.length; i++) {
      let m = Infinity, ok = true;
      for (let j = i - len + 1; j <= i; j++) {
        if (!finite(vals[j])) { ok = false; break; }
        if (vals[j] < m) m = vals[j];
      }
      if (ok) out[i] = m;
    }
    return out;
  }

  function atrSeries(bars, len) {
    const tr = new Array(bars.length).fill(NaN);
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      if (i === 0) tr[i] = b.h - b.l;
      else {
        const pc = bars[i - 1].c;
        tr[i] = Math.max(b.h - b.l, Math.abs(b.h - pc), Math.abs(b.l - pc));
      }
    }
    return rmaSeries(tr, len);
  }

  function dmiSeries(bars, len) {
    const n = bars.length;
    const plus = new Array(n).fill(0), minus = new Array(n).fill(0);
    const tr = new Array(n).fill(NaN);
    for (let i = 0; i < n; i++) {
      const b = bars[i];
      tr[i] = i === 0 ? b.h - b.l : Math.max(b.h - b.l, Math.abs(b.h - bars[i - 1].c), Math.abs(b.l - bars[i - 1].c));
      if (i > 0) {
        const up = b.h - bars[i - 1].h, dn = bars[i - 1].l - b.l;
        plus[i] = (up > dn && up > 0) ? up : 0;
        minus[i] = (dn > up && dn > 0) ? dn : 0;
      }
    }
    const sp = new Array(n).fill(NaN), sm = new Array(n).fill(NaN), st = new Array(n).fill(NaN);
    let ps = 0, ms = 0, ts = 0;
    for (let i = 1; i <= len && i < n; i++) { ps += plus[i]; ms += minus[i]; ts += tr[i]; }
    if (n > len) {
      sp[len] = ps; sm[len] = ms; st[len] = ts;
      for (let i = len + 1; i < n; i++) {
        ps = ps - ps / len + plus[i];
        ms = ms - ms / len + minus[i];
        ts = ts - ts / len + tr[i];
        sp[i] = ps; sm[i] = ms; st[i] = ts;
      }
    }
    const dp = new Array(n).fill(NaN), dm = new Array(n).fill(NaN), dx = new Array(n).fill(NaN);
    for (let i = len; i < n; i++) {
      if (!st[i] || st[i] === 0) continue;
      dp[i] = 100 * sp[i] / st[i];
      dm[i] = 100 * sm[i] / st[i];
      const den = dp[i] + dm[i];
      dx[i] = den > 0 ? 100 * Math.abs(dp[i] - dm[i]) / den : 0;
    }
    return { diPlus: dp, diMinus: dm, adx: rmaSeries(dx, len) };
  }

  function dssSeries(closes, highs, lows, pLen, sLen) {
    const n = closes.length;
    const k = new Array(n).fill(NaN);
    for (let i = pLen - 1; i < n; i++) {
      let lo = Infinity, hi = -Infinity, ok = true;
      for (let j = i - pLen + 1; j <= i; j++) {
        if (!finite(lows[j]) || !finite(highs[j])) { ok = false; break; }
        if (lows[j] < lo) lo = lows[j];
        if (highs[j] > hi) hi = highs[j];
      }
      if (!ok) continue;
      const den = (hi - lo) || 1;
      k[i] = (closes[i] - lo) / den * 100;
    }
    const x = emaSeries(k, sLen);
    const kx = new Array(n).fill(NaN);
    for (let i = pLen - 1; i < n; i++) {
      let lo = Infinity, hi = -Infinity, ok = true;
      for (let j = i - pLen + 1; j <= i; j++) {
        if (!finite(x[j])) { ok = false; break; }
        if (x[j] < lo) lo = x[j];
        if (x[j] > hi) hi = x[j];
      }
      if (!ok) continue;
      const den = (hi - lo) || 1;
      kx[i] = (x[i] - lo) / den * 100;
    }
    return emaSeries(kx, sLen);
  }

  function pivotSeries(bars, len) {
    const n = bars.length;
    const hi = new Array(n).fill(NaN), lo = new Array(n).fill(NaN);
    for (let i = len * 2; i < n; i++) {
      const c = i - len;
      let isHi = true, isLo = true;
      for (let j = c - len; j <= c + len; j++) {
        if (j === c || j < 0 || j >= n) continue;
        if (bars[c].h <= bars[j].h) isHi = false;
        if (bars[c].l >= bars[j].l) isLo = false;
      }
      if (isHi) hi[i] = bars[c].h;
      if (isLo) lo[i] = bars[c].l;
    }
    return { pHigh: hi, pLow: lo };
  }

  function resampleBars(bars, intervalSec) {
    const ms = intervalSec * 1000;
    const map = new Map();
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      const key = Math.floor(Number(b.t) / ms) * ms;
      let r = map.get(key);
      if (!r) { r = { t: key, o: b.o, h: b.h, l: b.l, c: b.c, bars: 1 }; map.set(key, r); }
      else {
        if (b.h > r.h) r.h = b.h;
        if (b.l < r.l) r.l = b.l;
        r.c = b.c; r.bars++;
      }
    }
    const arr = Array.from(map.values()).sort((a, b) => a.t - b.t);
    for (let i = 0; i < arr.length; i++) arr[i].closed = i < arr.length - 1;
    return arr;
  }

  function htfTrend(bars, fastLen, slowLen, intervalSec) {
    const r = resampleBars(bars, intervalSec);
    if (r.length < slowLen + 3) return { dir: 0, ready: false, buckets: r.length };
    const closes = r.map(x => x.c);
    const f = emaSeries(closes, fastLen), s = emaSeries(closes, slowLen);
    const dirs = new Array(r.length).fill(0);
    for (let j = 1; j < r.length; j++) {
      if (!finite(f[j]) || !finite(s[j])) continue;
      const f2 = finite(f[j - 2]) ? f[j - 2] : f[j];
      const s2 = finite(s[j - 2]) ? s[j - 2] : s[j];
      dirs[j] = (f[j] > s[j] && f[j] >= f2) ? 1 : (f[j] < s[j] && f[j] <= s2) ? -1 : 0;
    }
    const lastComplete = r.length - 2;
    const idx = lastComplete - 1 >= 1 ? lastComplete - 1 : lastComplete;
    return { dir: dirs[idx] || 0, ready: true, buckets: r.length };
  }

  // Arah HTF per bar: hanya memakai candle HTF yang sudah close sebelum bar tsb.
  function htfDirPerBar(bars, fastLen, slowLen, sec) {
    const r = resampleBars(bars, sec), ms = sec * 1000;
    const c = r.map(x => x.c), f = emaSeries(c, fastLen), sl = emaSeries(c, slowLen);
    let j = -1;
    return bars.map(b => {
      while (j + 1 < r.length && r[j + 1].t + ms <= b.t) j++;
      if (j < slowLen + 1) return null;
      return (f[j] > sl[j] && f[j] >= f[j - 2]) ? 1 : (f[j] < sl[j] && f[j] <= sl[j - 2]) ? -1 : 0;
    });
  }

  function dailyCrossMap(bars, dssPeriod, dssSmooth) {
    const r = resampleBars(bars, 86400);
    const map = new Map();
    if (r.length < dssPeriod + dssSmooth + 3) return { map, ready: false };
    const d = dssSeries(r.map(x => x.c), r.map(x => x.h), r.map(x => x.l), dssPeriod, dssSmooth);
    for (let j = 1; j < r.length; j++) {
      if (finite(d[j]) && finite(d[j - 1]) && d[j] > 20 && d[j - 1] <= 20) {
        map.set(dayKey(r[j].t), 1);
      }
    }
    return { map, ready: true };
  }

  function detectProfile(symbol, assetClass) {
    const tkr = String(symbol || '').toUpperCase();
    if (/XAU|GOLD/.test(tkr)) return 'GOLD';
    if (assetClass === 'crypto' || /BTC|ETH|SOL|XRP|BNB|DOGE|PAXG/.test(tkr)) return 'CRYPTO';
    if (/US30|NAS|US100|NDX|SPX|US500|US2000|DJI|DAX|GER|UK100|JP225|HK50|NQ1!|ES1!|YM1!/.test(tkr)) return 'INDEX';
    if (assetClass === 'fx' || /EUR|GBP|JPY|AUD|NZD|CAD|CHF/.test(tkr)) return 'FOREX';
    return 'GOLD';
  }

  const cell = (text, tone) => ({ text: String(text ?? '–'), tone: tone || 'muted' });

  function pushMarker(result, mk) {
    result.markers.push(mk);
    if (result.markers.length > 400) result.markers.shift();
  }

  // ── Main analysis ───────────────────────────────────────────────────────────
  function analyze(params) {
    const p = params || {};
    const bars = Array.isArray(p.bars) ? p.bars : [];
    const cfg = Object.assign({}, DEFAULT_SETTINGS, p.settings || {});
    const tfSec = tfSeconds(p.chartTf || cfg.chartTf || '5m');
    const n = bars.length;
    const mt = finite(cfg.mintick) && cfg.mintick > 0 ? cfg.mintick : 0.01;
    const fmt = v => finite(v) ? v.toFixed(Math.min(8, Math.max(2, Number(cfg.digits) || 2))) : '–';

    const result = {
      cfg, bars, symbol: p.symbol || '', chartTf: p.chartTf || '5m',
      profile: detectProfile(p.symbol, p.assetClass),
      ema21: [], ema61: [], ema200: [], atr: [], adx: [], diPlus: [], diMinus: [], dss: [],
      signalMarkers: [], markers: [], cycleTargets: {}, alertLog: [], trades: [], equityCurve: [0],
      stats: {}, signalPanel: {}, header: {}, setupQuality: {}, displayOrder: {},
      cardSummary: {}, htf: {}
    };

    if (n < 30) {
      return emptyResult(result, cfg, tfSec);
    }

    const O = bars.map(b => Number(b.o)), H = bars.map(b => Number(b.h));
    const L = bars.map(b => Number(b.l)), C = bars.map(b => Number(b.c));
    const ema21 = emaSeries(C, Math.max(2, cfg.cpEmaFastLen));
    const ema61 = emaSeries(C, Math.max(3, cfg.cpEmaSlowLen));
    const ema200 = emaSeries(C, Math.max(5, cfg.cpEmaMacroLen));
    const atr = atrSeries(bars, Math.max(2, cfg.cpAtrLen));
    const avgAtr50 = smaSeries(atr, 50);
    const dmi = dmiSeries(bars, 14);
    const dss = dssSeries(C, H, L, Math.max(3, cfg.cpDssPeriod), Math.max(2, cfg.cpDssSmooth));
    const piv = pivotSeries(bars, Math.max(2, cfg.cpSwingLen));

    const high15 = rollingMax(H, 15), low15 = rollingMin(L, 15);
    const high10 = rollingMax(H, 10), low10 = rollingMin(L, 10);
    const high8 = rollingMax(H, 8), low8 = rollingMin(L, 8);
    const high5 = rollingMax(H, 5), low5 = rollingMin(L, 5);
    const low3 = rollingMin(L, 3), high3 = rollingMax(H, 3);
    const smaHigh10 = smaSeries(H, 10), smaLow10 = smaSeries(L, 10);

    result.ema21 = ema21; result.ema61 = ema61; result.ema200 = ema200;
    result.atr = atr; result.adx = dmi.adx; result.diPlus = dmi.diPlus;
    result.diMinus = dmi.diMinus; result.dss = dss;

    const profile = result.profile;
    const profMinAdx = profile === 'CRYPTO' ? 21 : profile === 'FOREX' ? 14 : 17;
    const profMinEmaSepAtr = profile === 'CRYPTO' ? 0.35 : profile === 'FOREX' ? 0.15 : 0.20;
    const profMaxGapAtr = profile === 'INDEX' ? 1.2 : profile === 'FOREX' ? 1.2 : profile === 'GOLD' ? 1.5 : 2.0;

    let effExitMode = cfg.cpBtExitMode;
    if (!effExitMode || effExitMode === 'Auto by Market Profile') {
      effExitMode = profile === 'CRYPTO' ? 'RR 1:2 (Trend/Crypto)'
        : profile === 'FOREX' ? 'RR 1:1.25 (Forex/Scalp)' : 'RR 1:1.5 (Balanced)';
    }
    const effRR = effExitMode === 'TP1 (1:1 RR)' ? 1.0
      : effExitMode === 'RR 1:1.25 (Forex/Scalp)' ? 1.25
        : effExitMode === 'RR 1:1.5 (Balanced)' ? 1.5 : 2.0;

    const isBelow4H = tfSec < 14400;
    const isSub1H = tfSec < 3600;
    const isSubDaily = tfSec < 86400;
    const useHtfNow = cfg.cpHtfFilterMode === 'Selalu Aktif (HTF)'
      || (cfg.cpHtfFilterMode === 'Auto (< 4H pakai Tren 4H)' && isBelow4H);
    const htf4h = htfTrend(bars, cfg.cpEmaFastLen, cfg.cpEmaSlowLen, 14400);
    const htf1d = htfTrend(bars, cfg.cpEmaFastLen, cfg.cpEmaSlowLen, 86400);
    const htfActive = isBelow4H ? htf4h : htf1d;
    result.htf = { tf: isBelow4H ? '4H' : '1D', dir: htfActive.dir, ready: htfActive.ready, buckets: htfActive.buckets };
    const htfBuyOk = !useHtfNow || !htfActive.ready || htfActive.dir === 1;
    const htfSellOk = !useHtfNow || !htfActive.ready || htfActive.dir === -1;

    const htfBar = htfDirPerBar(bars, cfg.cpEmaFastLen, cfg.cpEmaSlowLen, isBelow4H ? 14400 : 86400);
    const dayCross = cfg.cpUseDailyCycle ? dailyCrossMap(bars, cfg.cpDssPeriod, cfg.cpDssSmooth) : { map: new Map(), ready: false };
    const allowBuy = cfg.cpTradeDirMode === 'Both (Buy & Sell)' || cfg.cpTradeDirMode === 'Buy Only';
    const allowSell = cfg.cpTradeDirMode === 'Both (Buy & Sell)' || cfg.cpTradeDirMode === 'Sell Only';

    // Persistent state (mirrors Pine `var`)
    let lastSH = NaN, lastSL = NaN;
    let bullFvgTop = NaN, bullFvgBot = NaN, bullFvgActive = false;
    let bearFvgTop = NaN, bearFvgBot = NaN, bearFvgActive = false;
    let bullObTop = NaN, bullObBot = NaN, bullObActive = false;
    let bearObTop = NaN, bearObBot = NaN, bearObActive = false;
    let invL = NaN, invH = NaN, invR = NaN;
    let db1 = NaN, db2 = NaN, dbBar1 = NaN, dbBar2 = NaN;
    let hsL = NaN, hsH = NaN, hsR = NaN;
    let dt1 = NaN, dt2 = NaN, dtBar1 = NaN, dtBar2 = NaN;
    let lastPatternName = 'None', lastPatternDir = 0, lastPatternAge = 999;
    let bullSweepAge = 999, bullSweepLow = NaN, bearSweepAge = 999, bearSweepHigh = NaN;
    let dclAge = 10, wclAge = 10, prevDay = NaN;
    let tradeDir = 0, tradeEntry = NaN, tradeSL = NaN, tradeRiskR = NaN;
    let tradeTP1 = NaN, tradeTP2 = NaN, tradeTp1Hit = false;
    let barsSinceTradeClose = 999, justEnteredThisBar = false;
    let totalTrades = 0, winTrades = 0, lossTrades = 0, beTrades = 0;
    let buyTrades = 0, buyWins = 0, sellTrades = 0, sellWins = 0;
    let grossProfitR = 0, grossLossR = 0, netProfitR = 0, peakEquityR = 0, maxDrawdownR = 0;
    let curLossStreak = 0, maxLossStreak = 0;
    let prevFreshBuy = false, prevFreshSell = false;
    let estDclDate = new Date(0), estWclDate = new Date(0), inDchWindow = false;

    const effCooldown = isBelow4H ? Math.max(cfg.cpCooldownBars, 4) : cfg.cpCooldownBars;
    const mem = Math.max(1, cfg.cpSignalMemoryBars);
    const osLevel = cfg.cpDssOsLevel, obLevel = cfg.cpDssObLevel;

    let display = { side: 0, entry: NaN, sl: NaN, tp1: NaN, tp2: NaN, fresh: false, active: false };
    let latestHeader = {}, latestPanel = {}, latestQuality = {}, latestCard = {};

    for (let i = 0; i < n; i++) {
      const b = bars[i];
      const c = C[i], o = O[i], h = H[i], l = L[i];
      const a = finite(atr[i]) ? atr[i] : 0;
      const d = dss[i];
      const e21 = ema21[i], e61 = ema61[i], e200 = ema200[i];
      const adx = dmi.adx[i], adx2 = i >= 2 ? dmi.adx[i - 2] : NaN;
      const aPrev = i > 0 ? atr[i - 1] : a;
      const isLast = i === n - 1;

      if (tradeDir === 0) barsSinceTradeClose++;
      justEnteredThisBar = false;

      // ── SMC zones ──
      const bullFVG = i >= 2 && l > H[i - 2];
      const bearFVG = i >= 2 && h < L[i - 2];
      if (bullFVG) { bullFvgTop = l; bullFvgBot = H[i - 2]; bullFvgActive = true; }
      if (bullFvgActive && !bullFVG && finite(bullFvgBot) && c < bullFvgBot) bullFvgActive = false;
      if (bearFVG) { bearFvgTop = L[i - 2]; bearFvgBot = h; bearFvgActive = true; }
      if (bearFvgActive && !bearFVG && finite(bearFvgTop) && c > bearFvgTop) bearFvgActive = false;
      const inBullFVG = bullFvgActive && l <= bullFvgTop && h >= bullFvgBot;
      const inBearFVG = bearFvgActive && h >= bearFvgBot && l <= bearFvgTop;

      if (finite(piv.pLow[i])) {
        const bodyTop = Math.max(O[i - cfg.cpSwingLen], C[i - cfg.cpSwingLen]);
        bullObBot = piv.pLow[i];
        bullObTop = Math.min(Math.max(bodyTop, bullObBot + a * 0.3), bullObBot + a * 1.5);
        bullObActive = true;
      }
      if (bullObActive && finite(bullObBot) && c < bullObBot) bullObActive = false;
      if (finite(piv.pHigh[i])) {
        const bodyBot = Math.min(O[i - cfg.cpSwingLen], C[i - cfg.cpSwingLen]);
        bearObTop = piv.pHigh[i];
        bearObBot = Math.max(Math.min(bodyBot, bearObTop - a * 0.3), bearObTop - a * 1.5);
        bearObActive = true;
      }
      if (bearObActive && finite(bearObTop) && c > bearObTop) bearObActive = false;
      const inBullOB = bullObActive && l <= bullObTop && c >= bullObBot;
      const inBearOB = bearObActive && h >= bearObBot && c <= bearObTop;

      // ── Patterns ──
      const bullEngulf = i > 0 && C[i - 1] < O[i - 1] && c > o && c >= O[i - 1] && o <= C[i - 1] && (c - o) > (O[i - 1] - C[i - 1]);
      const bearEngulf = i > 0 && C[i - 1] > O[i - 1] && c < o && c <= O[i - 1] && o >= C[i - 1] && (o - c) > (C[i - 1] - O[i - 1]);

      let isInvHs = false;
      if (finite(piv.pLow[i])) {
        invL = invH; invH = invR; invR = piv.pLow[i];
        if (finite(invL) && finite(invH) && finite(invR) && invH < invL && invH < invR && Math.abs(invL - invR) / Math.max(invL, mt) < 0.03) isInvHs = true;
      }
      let isDoubleBottom = false;
      if (finite(piv.pLow[i])) {
        db1 = db2; db2 = piv.pLow[i]; dbBar1 = dbBar2; dbBar2 = i - cfg.cpSwingLen;
        if (finite(db1) && finite(db2) && finite(dbBar1) && Math.abs(db1 - db2) <= a * 0.75 && (dbBar2 - dbBar1) >= 10) isDoubleBottom = true;
      }
      let isHs = false;
      if (finite(piv.pHigh[i])) {
        hsL = hsH; hsH = hsR; hsR = piv.pHigh[i];
        if (finite(hsL) && finite(hsH) && finite(hsR) && hsH > hsL && hsH > hsR && Math.abs(hsL - hsR) / Math.max(hsL, mt) < 0.03) isHs = true;
      }
      let isDoubleTop = false;
      if (finite(piv.pHigh[i])) {
        dt1 = dt2; dt2 = piv.pHigh[i]; dtBar1 = dtBar2; dtBar2 = i - cfg.cpSwingLen;
        if (finite(dt1) && finite(dt2) && finite(dtBar1) && Math.abs(dt1 - dt2) <= a * 0.75 && (dtBar2 - dtBar1) >= 10) isDoubleTop = true;
      }
      const crossUpHigh15 = i >= 2 && finite(high15[i - 1]) && finite(high15[i - 2]) && c > high15[i - 1] && C[i - 1] <= high15[i - 2];
      const crossDownLow15 = i >= 2 && finite(low15[i - 1]) && finite(low15[i - 2]) && c < low15[i - 1] && C[i - 1] >= low15[i - 2];
      const crossUpSmaHigh = i > 0 && finite(smaHigh10[i]) && finite(smaHigh10[i - 1]) && c > smaHigh10[i] && C[i - 1] <= smaHigh10[i - 1];
      const crossDownSmaLow = i > 0 && finite(smaLow10[i]) && finite(smaLow10[i - 1]) && c < smaLow10[i] && C[i - 1] >= smaLow10[i - 1];

      const isAscTriangle = finite(high10[i]) && finite(high15[i]) && finite(low5[i]) && finite(low15[i]) && high10[i] === high15[i] && low5[i] > low15[i] && crossUpHigh15;
      const isBullFlag = i >= 15 && finite(C[i - 5]) && finite(C[i - 15]) && finite(high10[i]) && finite(low10[i]) && (C[i - 5] - C[i - 15] > a * 2.0) && ((high10[i] - low10[i]) < a * 2.5) && crossUpHigh15;
      const isFallingWedge = i >= 10 && finite(high15[i - 10]) && finite(low15[i - 10]) && high15[i] < high15[i - 10] && low15[i] < low15[i - 10] && crossUpSmaHigh;
      const isBullPennant = isBullFlag && finite(high5[i]) && finite(high15[i]) && high5[i] < high15[i];
      const isDescTriangle = finite(low10[i]) && finite(low15[i]) && finite(high5[i]) && finite(high15[i]) && low10[i] === low15[i] && high5[i] < high15[i] && crossDownLow15;
      const isBearFlag = i >= 15 && finite(C[i - 5]) && finite(C[i - 15]) && finite(high10[i]) && finite(low10[i]) && (C[i - 15] - C[i - 5] > a * 2.0) && ((high10[i] - low10[i]) < a * 2.5) && crossDownLow15;
      const isRisingWedge = i >= 10 && finite(high15[i - 10]) && finite(low15[i - 10]) && high15[i] > high15[i - 10] && low15[i] > low15[i - 10] && crossDownSmaLow;
      const isBearPennant = isBearFlag && finite(low5[i]) && finite(low15[i]) && low5[i] > low15[i];
      const isSymTriangle = finite(high10[i]) && finite(high15[i]) && finite(low10[i]) && finite(low15[i]) && high10[i] < high15[i] && low10[i] > low15[i] && (crossUpHigh15 || crossDownLow15);

      const hasBullPattern = isInvHs || isDoubleBottom || isAscTriangle || isFallingWedge || isBullFlag || isBullPennant || bullEngulf;
      const hasBearPattern = isHs || isDoubleTop || isDescTriangle || isRisingWedge || isBearFlag || isBearPennant || bearEngulf;
      if (hasBullPattern) {
        lastPatternDir = 1; lastPatternAge = 0;
        lastPatternName = isInvHs ? 'INV H&S' : isDoubleBottom ? 'DBL BOTTOM' : isAscTriangle ? 'ASC TRI' : isFallingWedge ? 'FALL WEDGE' : isBullPennant ? 'BULL PENNANT' : isBullFlag ? 'BULL FLAG' : 'BULL ENGULF';
        pushMarker(result, { bar: i, t: b.t, side: 1, kind: lastPatternName, price: l });
      } else if (hasBearPattern) {
        lastPatternDir = -1; lastPatternAge = 0;
        lastPatternName = isHs ? 'H&S' : isDoubleTop ? 'DBL TOP' : isDescTriangle ? 'DESC TRI' : isRisingWedge ? 'RISE WEDGE' : isBearPennant ? 'BEAR PENNANT' : isBearFlag ? 'BEAR FLAG' : 'BEAR ENGULF';
        pushMarker(result, { bar: i, t: b.t, side: -1, kind: lastPatternName, price: h });
      } else if (isSymTriangle) {
        lastPatternDir = 0; lastPatternAge = 0; lastPatternName = 'SYM TRI';
      } else lastPatternAge++;
      const recentBullPattern = lastPatternDir === 1 && lastPatternAge <= mem;
      const recentBearPattern = lastPatternDir === -1 && lastPatternAge <= mem;

      // ── Sweeps ──
      const prevLow = i > 0 ? low10[i - 1] : NaN;
      const prevHigh = i > 0 ? high10[i - 1] : NaN;
      const isBullSweep = finite(prevLow) && l < prevLow && c > prevLow;
      const isBearSweep = finite(prevHigh) && h > prevHigh && c < prevHigh;
      if (isBullSweep) { bullSweepAge = 0; bullSweepLow = l; pushMarker(result, { bar: i, t: b.t, side: 1, kind: 'SWEEP', price: l }); } else bullSweepAge++;
      if (isBearSweep) { bearSweepAge = 0; bearSweepHigh = h; pushMarker(result, { bar: i, t: b.t, side: -1, kind: 'SWEEP', price: h }); } else bearSweepAge++;
      const recentBullSweep = bullSweepAge <= mem && (!finite(bullSweepLow) || c >= bullSweepLow);
      const recentBearSweep = bearSweepAge <= mem && (!finite(bearSweepHigh) || c <= bearSweepHigh);

      // ── DSS / cycle ──
      const isOversold = finite(d) && d <= osLevel;
      const isOverbought = finite(d) && d >= obLevel;
      const isBullishEma = finite(e21) && finite(e61) && e21 > e61;
      const isAbove200 = finite(e200) && c > e200;
      const buySignal = i > 0 && finite(d) && finite(dss[i - 1]) && d > 20 && dss[i - 1] <= 20;
      const sellSignal = i > 0 && finite(d) && finite(dss[i - 1]) && d < 80 && dss[i - 1] >= 80;

      const dk = dayKey(b.t);
      const isNewDay = finite(prevDay) && dk !== prevDay;
      const dailyCross = isNewDay && dayCross.map.get(prevDay) === 1;
      const cycleReset = (cfg.cpUseDailyCycle && dayCross.ready && isSubDaily) ? dailyCross : buySignal;
      if (cycleReset) {
        dclAge = 1;
        pushMarker(result, { bar: i, t: b.t, side: 0, kind: isBullishEma ? 'DCL' : 'WCL LOW', price: l });
      } else if (isNewDay) dclAge++;
      if (cycleReset && isBullishEma) wclAge = 1; else if (isNewDay) wclAge++;
      prevDay = dk;
      inDchWindow = dclAge >= 8 && dclAge <= cfg.cpDchTargetDays;
      estDclDate = new Date(Number(b.t) + (cfg.cpDclTargetDays - dclAge) * DAY_MS);
      estWclDate = new Date(Number(b.t) + (cfg.cpWclTargetDays - wclAge) * DAY_MS);

      // ── AI scores ──
      const dPrev = i > 0 ? dss[i - 1] : NaN;
      let barsSinceOS = -1, barsSinceOB = -1;
      for (let j = i; j >= 0 && j >= i - 60; j--) {
        if (barsSinceOS < 0 && finite(dss[j]) && dss[j] <= osLevel) barsSinceOS = i - j;
        if (barsSinceOB < 0 && finite(dss[j]) && dss[j] >= obLevel) barsSinceOB = i - j;
        if (barsSinceOS >= 0 && barsSinceOB >= 0) break;
      }
      const recentDssBull = barsSinceOS >= 0 && barsSinceOS <= mem + 2 && finite(d) && finite(dPrev) && d > dPrev && d < 70;
      const recentDssBear = barsSinceOB >= 0 && barsSinceOB <= mem + 2 && finite(d) && finite(dPrev) && d < dPrev && d > 30;

      let buyScore = 0;
      if (recentDssBull) buyScore += 30;
      else if (isOversold) buyScore += 20;
      else if (finite(d) && finite(dPrev) && d > dPrev && d < 60) buyScore += 15;
      if (isBullishEma) buyScore += 15;
      if (isAbove200) buyScore += 15;
      if (finite(e21) && c > e21) buyScore += 10;
      if (recentBullSweep) buyScore += 10;
      if (cfg.cpUseSmc && (bullFVG || inBullFVG || inBullOB)) buyScore += 15;
      if (recentBullPattern) buyScore += 10;
      if (recentBearPattern) buyScore -= 15;
      buyScore = clamp(buyScore, 0, 100);

      let sellScore = 0;
      if (recentDssBear) sellScore += 30;
      else if (isOverbought) sellScore += 20;
      else if (finite(d) && finite(dPrev) && d < dPrev && d > 40) sellScore += 15;
      if (!isBullishEma) sellScore += 15;
      if (!isAbove200) sellScore += 15;
      if (finite(e21) && c < e21) sellScore += 10;
      if (recentBearSweep) sellScore += 10;
      if (cfg.cpUseSmc && (bearFVG || inBearFVG || inBearOB)) sellScore += 15;
      if (recentBearPattern) sellScore += 10;
      if (recentBullPattern) sellScore -= 15;
      sellScore = clamp(sellScore, 0, 100);

      // ── Filters ──
      const hd = htfBar[i];
      const htfBuyOk = !useHtfNow || hd === null || hd === 1;
      const htfSellOk = !useHtfNow || hd === null || hd === -1;
      const trendSepOk = finite(e21) && finite(e61) && a > 0 && Math.abs(e21 - e61) >= a * profMinEmaSepAtr;
      const adxOk = !cfg.cpUseAdxFilter || ((finite(adx) && (adx >= profMinAdx || (finite(adx2) && adx > adx2 && adx >= profMinAdx - 3))) && trendSepOk);
      const volOk = !isBelow4H || !finite(avgAtr50[i]) || a >= avgAtr50[i] * 0.75;

      let buyTrendOk = false, sellTrendOk = false;
      const ema21Rising = finite(e21) && i >= 2 && finite(ema21[i - 2]) && e21 >= ema21[i - 2];
      const ema21Falling = finite(e21) && i >= 2 && finite(ema21[i - 2]) && e21 <= ema21[i - 2];
      if (profile === 'FOREX') {
        buyTrendOk = isBullishEma && ema21Rising && htfBuyOk;
        sellTrendOk = !isBullishEma && ema21Falling && htfSellOk;
      } else if (profile === 'INDEX') {
        buyTrendOk = isBullishEma && isAbove200 && ema21Rising && htfBuyOk;
        sellTrendOk = !isBullishEma && !isAbove200 && finite(e200) && i >= 5 && finite(ema200[i - 5]) && e200 < ema200[i - 5] && ema21Falling && htfSellOk;
      } else {
        buyTrendOk = isBullishEma && isAbove200 && ema21Rising && htfBuyOk;
        sellTrendOk = !isBullishEma && !isAbove200 && ema21Falling && htfSellOk;
      }
      const effMinScore = profile === 'FOREX' ? Math.max(50, cfg.cpMinSetupScore - 5) : cfg.cpMinSetupScore;
      const buyValueOk = finite(low3[i]) && finite(e21) && low3[i] <= e21 + a * 0.65 && (c - e21) <= a * cfg.cpMaxDistEmaAtr;
      const sellValueOk = finite(high3[i]) && finite(e21) && high3[i] >= e21 - a * 0.65 && (e21 - c) <= a * cfg.cpMaxDistEmaAtr;
      const candleRange = Math.max(h - l, mt);
      const bodyMinMult = profile === 'CRYPTO' ? 0.25 : isBelow4H ? 0.20 : 0.10;
      const buyCandleOk = i > 0 && finite(e21) && (c - o) >= a * bodyMinMult && (c - l) / candleRange >= 0.52 && c > C[i - 1] && c > e21 && (!finite(d) || d < 75);
      const sellCandleOk = i > 0 && finite(e21) && (o - c) >= a * bodyMinMult && (h - c) / candleRange >= 0.52 && c < C[i - 1] && c < e21 && (!finite(d) || d > 25);

      const isBuyRaw = buyScore >= effMinScore && buyScore > sellScore;
      const isSellRaw = sellScore >= effMinScore && sellScore > buyScore;
      const isBuySetup = allowBuy && isBuyRaw && buyTrendOk && adxOk && volOk && buyValueOk && buyCandleOk && finite(e21);
      const isSellSetup = allowSell && isSellRaw && sellTrendOk && adxOk && volOk && sellValueOk && sellCandleOk && finite(e21);

      // ── Cycle Fib targets ──
      let cycleTarget1 = NaN, cycleTarget2 = NaN;
      if (finite(e21) && finite(e61)) {
        if (isBullishEma) {
          const refHigh = Math.max(nz(lastSH, high15[i]), high15[i]);
          const refLow = nz(lastSL, low15[i]);
          const wave = Math.max(refHigh - refLow, a * 2);
          cycleTarget1 = refLow + wave * 1.272;
          cycleTarget2 = refLow + wave * 1.618;
        } else {
          const refHigh = nz(lastSH, high15[i]);
          const refLow = Math.min(nz(lastSL, low15[i]), low15[i]);
          const wave = Math.max(refHigh - refLow, a * 2);
          cycleTarget1 = refHigh - wave * 1.272;
          cycleTarget2 = refHigh - wave * 1.618;
        }
      }

      // ── Risk / SL / TP ──
      const slMinAtr = profile === 'CRYPTO' ? (isSub1H ? 1.5 : 1.8)
        : profile === 'FOREX' ? 1.0 : profile === 'INDEX' ? 1.3 : (isSub1H ? 1.2 : 1.5);
      const slMaxAtr = profile === 'CRYPTO' ? (isSub1H ? 2.8 : 3.5)
        : profile === 'FOREX' ? (isBelow4H ? 1.8 : 2.2) : profile === 'INDEX' ? 3.0 : (isSub1H ? 2.8 : 3.6);
      const buyAnchor = profile === 'FOREX' ? low8[i] : profile === 'CRYPTO' ? Math.min(e61, low10[i]) : isSub1H ? low10[i] : Math.min(e61, low10[i]);
      const sellAnchor = profile === 'FOREX' ? high8[i] : profile === 'CRYPTO' ? Math.max(e61, high10[i]) : isSub1H ? high10[i] : Math.max(e61, high10[i]);
      const slBuf = profile === 'CRYPTO' ? 1.0 : profile === 'FOREX' ? 0.5 : 0.8;
      const useBuyAnchor = finite(buyAnchor), useSellAnchor = finite(sellAnchor);
      const rawBuySL = Math.min(Math.max(useBuyAnchor ? buyAnchor - a * slBuf : c - a * slMaxAtr, c - a * slMaxAtr), c - a * slMinAtr);
      const rawSellSL = Math.max(Math.min(useSellAnchor ? sellAnchor + a * slBuf : c + a * slMaxAtr, c + a * slMaxAtr), c + a * slMinAtr);

      let simEntry = c, simSL = NaN, simTP1 = NaN, simTP2 = NaN;
      if (isBuySetup) {
        simSL = rawBuySL;
        const r = Math.max(simEntry - simSL, a * 0.5);
        simTP1 = simEntry + r; simTP2 = simEntry + effRR * r;
      } else if (isSellSetup) {
        simSL = rawSellSL;
        const r = Math.max(simSL - simEntry, a * 0.5);
        simTP1 = simEntry - r; simTP2 = simEntry - effRR * r;
      }

      // ── Fresh signals & non-repainting entry ──
      const freshBuy = isBuySetup && tradeDir === 0 && barsSinceTradeClose >= effCooldown
        && i >= cfg.cpEmaMacroLen && a > 0 && rawBuySL < c - a * 0.3;
      const freshSell = isSellSetup && tradeDir === 0 && barsSinceTradeClose >= effCooldown
        && i >= cfg.cpEmaMacroLen && a > 0 && rawSellSL > c + a * 0.3;

      if (freshBuy || freshSell) {
        const side = freshBuy ? 1 : -1;
        const mk = { bar: i, t: b.t, side, kind: 'CyclePro', price: c };
        result.signalMarkers.push(mk);
        result.alertLog.push({
          t: b.t, bar: i, side, kind: freshBuy ? 'FreshBuy' : 'FreshSell', price: c,
          text: side === 1 ? 'CyclePro AI: Sinyal Entry BUY Baru!' : 'CyclePro AI: Sinyal Entry SELL Baru!'
        });
      }

      if (tradeDir === 0 && i >= cfg.cpEmaMacroLen && finite(aPrev) && aPrev > 0) {
        const noGapShock = Math.abs(o - C[i - 1]) <= aPrev * profMaxGapAtr;
        if (prevFreshBuy && noGapShock && finite(result._prevRawBuySL) && result._prevRawBuySL < o - aPrev * 0.3) {
          tradeDir = 1; tradeEntry = o; tradeSL = result._prevRawBuySL;
          tradeRiskR = tradeEntry - tradeSL;
          tradeTP1 = tradeEntry + tradeRiskR; tradeTP2 = tradeEntry + effRR * tradeRiskR;
          tradeTp1Hit = false; justEnteredThisBar = true;
        } else if (prevFreshSell && noGapShock && finite(result._prevRawSellSL) && result._prevRawSellSL > o + aPrev * 0.3) {
          tradeDir = -1; tradeEntry = o; tradeSL = result._prevRawSellSL;
          tradeRiskR = tradeSL - tradeEntry;
          tradeTP1 = tradeEntry - tradeRiskR; tradeTP2 = tradeEntry - effRR * tradeRiskR;
          tradeTp1Hit = false; justEnteredThisBar = true;
        }
      }

      // ── Exit state machine ──
      let closedThisBar = false, barPnlR = 0;
      const flipBuy = cfg.cpUseFlipExit && !justEnteredThisBar && i > 0 && finite(ema21[i - 1]) && finite(ema61[i - 1])
        && ema21[i - 1] < ema61[i - 1] && C[i - 1] < ema61[i - 1];
      const flipSell = cfg.cpUseFlipExit && !justEnteredThisBar && i > 0 && finite(ema21[i - 1]) && finite(ema61[i - 1])
        && ema21[i - 1] > ema61[i - 1] && C[i - 1] > ema61[i - 1];

      if (tradeDir === 1 && tradeRiskR > 0) {
        if (flipBuy) { barPnlR = (o - tradeEntry) / tradeRiskR - cfg.cpBtCostR; closedThisBar = true; }
        else if (effExitMode === 'TP1 (1:1 RR)') {
          if (l <= tradeSL) { barPnlR = -1 - cfg.cpBtCostR; closedThisBar = true; }
          else if (h >= tradeTP1) { barPnlR = 1 - cfg.cpBtCostR; closedThisBar = true; }
        } else if (effExitMode === 'Partial TP1 (BE) + TP2') {
          if (!tradeTp1Hit) {
            if (l <= tradeSL) { barPnlR = -1 - cfg.cpBtCostR; closedThisBar = true; }
            else if (h >= tradeTP1) {
              tradeTp1Hit = true; tradeSL = tradeEntry;
              if (l > tradeEntry && h >= tradeTP2) { barPnlR = 1.5 - cfg.cpBtCostR; closedThisBar = true; }
            }
          } else {
            if (l <= tradeSL) { barPnlR = 0.5 - cfg.cpBtCostR; closedThisBar = true; }
            else if (h >= tradeTP2) { barPnlR = 1.5 - cfg.cpBtCostR; closedThisBar = true; }
          }
        } else {
          if (l <= tradeSL) { barPnlR = -1 - cfg.cpBtCostR; closedThisBar = true; }
          else if (h >= tradeTP2) { barPnlR = effRR - cfg.cpBtCostR; closedThisBar = true; }
        }
      } else if (tradeDir === -1 && tradeRiskR > 0) {
        if (flipSell) { barPnlR = (tradeEntry - o) / tradeRiskR - cfg.cpBtCostR; closedThisBar = true; }
        else if (effExitMode === 'TP1 (1:1 RR)') {
          if (h >= tradeSL) { barPnlR = -1 - cfg.cpBtCostR; closedThisBar = true; }
          else if (l <= tradeTP1) { barPnlR = 1 - cfg.cpBtCostR; closedThisBar = true; }
        } else if (effExitMode === 'Partial TP1 (BE) + TP2') {
          if (!tradeTp1Hit) {
            if (h >= tradeSL) { barPnlR = -1 - cfg.cpBtCostR; closedThisBar = true; }
            else if (l <= tradeTP1) {
              tradeTp1Hit = true; tradeSL = tradeEntry;
              if (h < tradeEntry && l <= tradeTP2) { barPnlR = 1.5 - cfg.cpBtCostR; closedThisBar = true; }
            }
          } else {
            if (h >= tradeSL) { barPnlR = 0.5 - cfg.cpBtCostR; closedThisBar = true; }
            else if (l <= tradeTP2) { barPnlR = 1.5 - cfg.cpBtCostR; closedThisBar = true; }
          }
        } else {
          if (h >= tradeSL) { barPnlR = -1 - cfg.cpBtCostR; closedThisBar = true; }
          else if (l <= tradeTP2) { barPnlR = effRR - cfg.cpBtCostR; closedThisBar = true; }
        }
      }

      if (closedThisBar) {
        totalTrades++;
        if (tradeDir === 1) buyTrades++; else sellTrades++;
        if (barPnlR > 0) {
          winTrades++; grossProfitR += barPnlR; curLossStreak = 0;
          if (tradeDir === 1) buyWins++; else sellWins++;
        } else if (barPnlR < 0) {
          lossTrades++; grossLossR += Math.abs(barPnlR); curLossStreak++;
          maxLossStreak = Math.max(maxLossStreak, curLossStreak);
        } else { beTrades++; curLossStreak = 0; }
        netProfitR += barPnlR;
        peakEquityR = Math.max(peakEquityR, netProfitR);
        maxDrawdownR = Math.max(maxDrawdownR, peakEquityR - netProfitR);
        result.equityCurve.push(Number(netProfitR.toFixed(4)));
        result.trades.push({
          side: tradeDir, entry: tradeEntry, sl: tradeSL, tp1: tradeTP1, tp2: tradeTP2,
          exitBar: i, exitTime: b.t, pnlR: Number(barPnlR.toFixed(4)),
          outcome: barPnlR > 0 ? 'W' : barPnlR < 0 ? 'L' : 'BE'
        });
        tradeDir = 0; tradeTp1Hit = false; barsSinceTradeClose = 0;
      }

      result._prevRawBuySL = rawBuySL;
      result._prevRawSellSL = rawSellSL;
      prevFreshBuy = freshBuy; prevFreshSell = freshSell;

      // ── Display / HUD snapshot ──
      const hasActive = tradeDir !== 0;
      const hasFresh = (freshBuy || freshSell) && !hasActive;
      const hasDisplay = hasActive || hasFresh;
      const dispDir = hasActive ? tradeDir : freshBuy ? 1 : freshSell ? -1 : 0;
      const dispEntry = hasActive ? tradeEntry : simEntry;
      const dispSL = hasActive ? tradeSL : simSL;
      const dispTP1 = hasActive ? tradeTP1 : simTP1;
      const dispTP2 = hasActive ? tradeTP2 : simTP2;
      if (hasDisplay) {
        display = { side: dispDir, entry: dispEntry, sl: dispSL, tp1: dispTP1, tp2: dispTP2, fresh: hasFresh, active: hasActive, be: hasActive && tradeTp1Hit };
      } else if (isLast) display = { side: 0, entry: NaN, sl: NaN, tp1: NaN, tp2: NaN, fresh: false, active: false, be: false };

      if (isLast || i === n - 2) {
        result.cycleTargets = {
          t1: cycleTarget1, t2: cycleTarget2, bull: isBullishEma,
          label: isBullishEma ? 'ESTIMASI DCH (PUNCAK)' : 'ESTIMASI DCL (BOTTOM)'
        };
        let smcStatus = cfg.cpUseSmc ? 'Out of Zone' : 'Disabled', smcTone = 'muted';
        if (cfg.cpUseSmc && (inBullFVG || bullFVG)) { smcStatus = 'Bull FVG Zone'; smcTone = 'bull'; }
        else if (cfg.cpUseSmc && inBullOB) { smcStatus = 'Bullish OB'; smcTone = 'bull'; }
        else if (cfg.cpUseSmc && (inBearFVG || bearFVG)) { smcStatus = 'Bear FVG Zone'; smcTone = 'bear'; }
        else if (cfg.cpUseSmc && inBearOB) { smcStatus = 'Bearish OB'; smcTone = 'bear'; }

        let recText = 'NO TRADE', recTone = 'muted';
        if (freshBuy) { recText = 'A+ BUY SETUP'; recTone = 'bull'; }
        else if (freshSell) { recText = 'A+ SELL SETUP'; recTone = 'bear'; }
        else if (tradeDir === 1) { recText = tradeTp1Hit ? 'ACTIVE BUY (BE)' : 'ACTIVE BUY'; recTone = 'bull'; }
        else if (tradeDir === -1) { recText = tradeTp1Hit ? 'ACTIVE SELL (BE)' : 'ACTIVE SELL'; recTone = 'bear'; }
        else if ((allowBuy && isBuyRaw && buyTrendOk && !buyValueOk) || (allowSell && isSellRaw && sellTrendOk && !sellValueOk)) { recText = 'WAIT PULLBACK'; recTone = 'accent'; }

        const htfTag = useHtfNow ? (htfActive.ready ? ` | HTF:${htfActive.dir === 1 ? 'BULL' : htfActive.dir === -1 ? 'BEAR' : 'NET'}` : ' | HTF:n/a') : '';
        latestHeader = {
          engineTxt: `Engine [${profile}]`,
          biasTxt: isBullishEma ? 'BULL' : 'BEAR',
          htfTag,
          phaseTxt: `${isBullishEma ? 'Markup' : 'Markdown'} (ADX ${finite(adx) ? Math.round(adx) : '–'}/${profMinAdx})`,
          dchTxt: inDchWindow ? 'JENDELA PUNCAK DCH!' : 'Mencari Puncak'
        };
        latestQuality = {
          tier: freshBuy || freshSell ? 'A+' : recText === 'WAIT PULLBACK' ? 'WAIT' : 'NONE',
          badge: recText, tone: recTone, score: Math.max(buyScore, sellScore),
          buyScore, sellScore, noFake: adxOk && volOk,
          reasons: [adxOk ? 'ADX OK' : 'ADX filter', volOk ? 'Vol OK' : 'Vol filter', htfBuyOk || htfSellOk ? 'HTF OK' : 'HTF filter']
        };
        latestCard = {
          side: dispDir, statusText: recText, tone: recTone,
          entry: dispEntry, sl: dispSL, tp1: dispTP1, tp2: dispTP2,
          fresh: hasFresh, active: hasActive, profile, rr: effRR
        };
        latestPanel = {
          action: cell(`ACTION: ${recText}`, recTone),
          quality: cell(`${profile} · ${recText}`, recTone),
          phase: cell(latestHeader.phaseTxt, adxOk ? 'muted' : 'accent'),
          dch: cell(latestHeader.dchTxt, inDchWindow ? 'bear' : 'accent'),
          smc: cell(smcStatus, smcTone),
          pattern: cell(lastPatternAge <= mem ? `${lastPatternName}${lastPatternAge === 0 ? ' (Now)' : ` (${lastPatternAge}b)`}` : 'None', lastPatternDir === 1 ? 'bull' : lastPatternDir === -1 ? 'bear' : 'muted'),
          dclAge: cell(`Hari ke-${dclAge} / ${cfg.cpDclTargetDays}`, 'bull'),
          estDcl: cell(dateStr(estDclDate), 'accent'),
          wclAge: cell(`Hari ke-${wclAge} / ${cfg.cpWclTargetDays}`, 'accent'),
          estWcl: cell(dateStr(estWclDate), 'accent'),
          dss: cell(finite(d) ? d.toFixed(1) : '–', 'muted'),
          scores: cell(`${buyScore}% / ${sellScore}%`, isBuySetup ? 'bull' : isSellSetup ? 'bear' : 'muted'),
          levels: cell(`${profile} | ${slMinAtr.toFixed(1)}-${slMaxAtr.toFixed(1)} ATR`, 'accent'),
          target: cell(finite(cycleTarget1) ? `${fmt(cycleTarget1)} - ${fmt(cycleTarget2)}` : '–', isBullishEma ? 'bear' : 'bull'),
          entry: cell(hasDisplay ? fmt(dispEntry) : '–', 'accent'),
          sl: cell(hasDisplay ? `${fmt(dispSL)}${display.be ? ' (BE)' : ''}` : '–', 'bear'),
          tp: cell(hasDisplay ? `${fmt(dispTP1)} / ${fmt(dispTP2)}` : '–', 'bull')
        };
      }
      if (finite(piv.pHigh[i])) lastSH = piv.pHigh[i];
      if (finite(piv.pLow[i])) lastSL = piv.pLow[i];
    }

    // ── Statistics / verdict ──
    const winRate = totalTrades > 0 ? winTrades * 100 / totalTrades : 0;
    const expectancyR = totalTrades > 0 ? netProfitR / totalTrades : 0;
    const profitFactor = grossLossR > 0 ? grossProfitR / grossLossR : (grossProfitR > 0 ? 99.9 : 0);
    const netReturnPct = netProfitR * cfg.cpRiskPerTradePct;
    const maxDDPct = maxDrawdownR * cfg.cpRiskPerTradePct;
    const reqWR = effExitMode === 'TP1 (1:1 RR)' ? 55
      : effExitMode === 'RR 1:1.25 (Forex/Scalp)' ? 48
        : effExitMode === 'RR 1:1.5 (Balanced)' ? 46 : 40;
    const hasEnoughSample = totalTrades >= cfg.cpMinBtSample;
    const passPF = grossLossR === 0 ? grossProfitR > 0 : profitFactor >= 1.30;
    const passExp = expectancyR >= 0.15;
    const passWR = winRate >= reqWR;
    const passDD = maxDrawdownR <= 12.0;

    let verdictText = 'SAMPEL KURANG', verdictTone = 'muted', verdictReason = `Baru ${totalTrades} trade (min ${cfg.cpMinBtSample})`;
    if (hasEnoughSample && passPF && passExp && passWR && passDD) {
      verdictText = 'SIAP REAL TRADING'; verdictTone = 'bull';
      verdictReason = 'Lolos PF>=1.3 | Exp>=0.15R | DD<=12R | WR>=req';
    } else if (hasEnoughSample && (grossLossR === 0 ? grossProfitR > 0 : profitFactor >= 1.05) && expectancyR > 0 && maxDrawdownR <= 15.0) {
      verdictText = 'PERLU OPTIMASI / DEMO'; verdictTone = 'accent';
      const fails = [];
      if (!passPF) fails.push('PF<1.3');
      if (!passWR) fails.push(`WR<${reqWR}%`);
      if (!passExp) fails.push('Exp<0.15R');
      if (!passDD) fails.push('DD>12R');
      verdictReason = fails.join(' | ');
    } else if (hasEnoughSample) {
      verdictText = 'TIDAK LAYAK REAL'; verdictTone = 'bear';
      verdictReason = expectancyR <= 0 ? 'Expectancy negatif/0 (Rugi)' : 'PF rendah atau DD terlalu besar';
    }

    result.stats = {
      totalTrades, winTrades, lossTrades, beTrades, buyTrades, buyWins, sellTrades, sellWins,
      winRate: Number(winRate.toFixed(2)), profitFactor: Number(profitFactor.toFixed(3)),
      pfTxt: totalTrades === 0 ? '-' : grossLossR === 0 ? (grossProfitR > 0 ? 'INF' : '0.00') : profitFactor.toFixed(2),
      expectancyR: Number(expectancyR.toFixed(3)), netProfitR: Number(netProfitR.toFixed(3)),
      grossProfitR: Number(grossProfitR.toFixed(3)), grossLossR: Number(grossLossR.toFixed(3)),
      maxDrawdownR: Number(maxDrawdownR.toFixed(3)), maxLossStreak,
      netReturnPct: Number(netReturnPct.toFixed(2)), maxDDPct: Number(maxDDPct.toFixed(2)),
      reqWR, hasEnoughSample, passPF, passExp, passWR, passDD,
      verdict: { text: verdictText, tone: verdictTone, reason: verdictReason },
      effExitMode, effRR, sampleMinimum: cfg.cpMinBtSample
    };
    result.header = latestHeader;
    result.signalPanel = latestPanel;
    result.setupQuality = latestQuality;
    result.cardSummary = latestCard;
    result.displayOrder = {
      side: display.side, entry: display.entry, sl: display.sl, tp1: display.tp1, tp2: display.tp2,
      fresh: display.fresh, active: display.active, be: display.be, rr: effRR,
      valid: hasFiniteOrder(display)
    };
    result.totals = { estDcl: dateStr(estDclDate), estWcl: dateStr(estWclDate), dclAge, wclAge, inDchWindow };
    result.helpers = { fmtPrice: fmt };
    delete result._prevRawBuySL;
    delete result._prevRawSellSL;
    return result;
  }

  function hasFiniteOrder(d) {
    return d && d.side !== 0 && finite(d.entry) && finite(d.sl) && finite(d.tp1) && finite(d.tp2);
  }

  function emptyResult(result, cfg, tfSec) {
    result.stats = {
      totalTrades: 0, winTrades: 0, lossTrades: 0, beTrades: 0, winRate: 0,
      profitFactor: 0, pfTxt: '-', expectancyR: 0, netProfitR: 0, maxDrawdownR: 0, maxLossStreak: 0,
      hasEnoughSample: false, verdict: { text: 'SAMPEL KURANG', tone: 'muted', reason: 'Data tidak cukup' }
    };
    result.signalPanel = {}; result.header = {}; result.setupQuality = {};
    result.markers = []; result.cycleTargets = {};
    result.displayOrder = { side: 0, valid: false }; result.cardSummary = {};
    result.totals = { dclAge: 0, wclAge: 0, inDchWindow: false, estDcl: '–', estWcl: '–' };
    result.helpers = { fmtPrice: v => finite(v) ? v.toFixed(2) : '–' };
    result.note = `Minimal 30 bar dibutuhkan (dapat ${result.bars.length} bar, TF ${tfSec}s).`;
    return result;
  }

  return {
    DEFAULT_SETTINGS, EXIT_MODES, TF_SEC,
    tfSeconds, detectProfile, analyze,
    emaSeries, smaSeries, rmaSeries, atrSeries, dmiSeries, dssSeries, pivotSeries,
    resampleBars, htfTrend, dailyCrossMap
  };
}));
