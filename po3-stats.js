/**
 * Bandz Po3 Profiler — Statistical Win-Rate & Real-Trading Readiness Engine
 * Performs Chronological Holdout (70% In-Sample / 30% Out-of-Sample) validation,
 * Wilson 95% Confidence Intervals, Exact Binomial p-value vs Breakeven Win Rate,
 * Van Tharp SQN, Drawdown / Loss Streak analysis, and Multi-Calibration comparison.
 *
 * Statistical honesty guards added for the "titik rawan" audit:
 *  - bonferroniP(): multiple-testing correction (6 markets / 6 calibration variants)
 *  - independenceDiagnostics(): flags overlapping trades that break the Wilson CI and
 *    binomial p-value independence assumption
 *  - readiness.caveats[]: discloses OOS calibration leakage and feed basis limits
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    const Engine = require('./po3-engine.js');
    module.exports = factory(Engine);
  } else {
    root.BandzPo3Stats = factory(root.BandzPo3Engine);
  }
}(typeof self !== 'undefined' ? self : this, function (Engine) {
  'use strict';

  function round(v, d = 2) {
    if (!Number.isFinite(v)) return 0;
    const f = Math.pow(10, d);
    return Math.round(v * f) / f;
  }

  // Round-trip spread per instrument. usd = price units, pct = % of entry price.
  // Edit these to match the spread shown by your own broker.
  const SPREADS = {
    XAUUSD: { usd: 0.43 },   // OANDA standard account (spready.io, Dec 2026)
    PAXGUSDT: { usd: 0.43 }, // ASSUMPTION: same as gold
    SOLUSDT: { usd: 0.5 },   // FOREX.com Solana CFD page
    BTCUSDT: { pct: 0.10 },  // ASSUMPTION, not a broker quote
    ETHUSDT: { pct: 0.15 },  // ASSUMPTION, not a broker quote
    XRPUSDT: { pct: 0.30 }   // ASSUMPTION, not a broker quote
  };

  // Spread cost of one trade expressed in R (spread / stop distance).
  function spreadCostR(symbol, entry, sl, spreads = SPREADS) {
    const s = spreads && spreads[symbol];
    const risk = Math.abs(entry - sl);
    if (!s || !Number.isFinite(risk) || risk <= 0) return 0;
    const cost = Number.isFinite(s.usd) ? s.usd : entry * (s.pct || 0) / 100;
    return cost / risk;
  }

  function wilsonCi95(wins, n) {
    if (!n || n <= 0) return { low: 0, high: 0, margin: 0 };
    const z = 1.959963984540054;
    const p = wins / n;
    const z2 = z * z;
    const denom = 1 + z2 / n;
    const center = (p + z2 / (2 * n)) / denom;
    const half = (z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n)) / denom;
    return {
      low: round(Math.max(0, center - half) * 100, 1),
      high: round(Math.min(1, center + half) * 100, 1),
      margin: round(half * 100, 1)
    };
  }

  // Log-gamma via Lanczos approximation for exact Binomial tail probability
  function logGamma(z) {
    const g = 7;
    const p = [
      0.99999999999980993, 676.5203681218851, -1259.1392167224028,
      771.32342877765313, -176.61502916214059, 12.507343278686905,
      -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7
    ];
    if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
    z -= 1;
    let x = p[0];
    for (let i = 1; i < g + 2; i++) x += p[i] / (z + i);
    const t = z + g + 0.5;
    return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x);
  }

  function binomialUpperTailPValue(k, n, p0) {
    if (n <= 0 || k <= 0) return 1.0;
    if (p0 <= 0) return 0.0;
    if (p0 >= 1) return k >= n ? 1.0 : 0.0;
    const logFactN = logGamma(n + 1);
    const logP = Math.log(p0);
    const logQ = Math.log(1 - p0);
    let sum = 0;
    for (let i = k; i <= n; i++) {
      const logComb = logFactN - logGamma(i + 1) - logGamma(n - i + 1);
      const term = Math.exp(logComb + i * logP + (n - i) * logQ);
      sum += term;
    }
    return Math.min(1.0, Math.max(0.0, sum));
  }

  /**
   * Bonferroni correction for multiple hypothesis testing.
   * When the same engine is fired at m markets / m calibration variants and the best
   * result is reported, the family-wise error rate inflates to ~m*alpha. The corrected
   * p-value is min(1, p*m) and the effective alpha becomes alpha/m.
   */
  function bonferroniP(pValue, mTests) {
    const m = Number.isFinite(mTests) && mTests > 1 ? Math.floor(mTests) : 1;
    if (!Number.isFinite(pValue)) return 1.0;
    return Math.min(1.0, Math.max(0.0, pValue * m));
  }

  /**
   * Trade-independence diagnostics. The Wilson CI and the exact binomial p-value both
   * assume independent Bernoulli trials. Concurrent/overlapping trades on the same
   * instrument share the same price path, so they are correlated -> the CI is optimistic.
   * Returns the share of trades that overlap another trade's holding window plus the
   * peak number of positions held at the same time.
   */
  function independenceDiagnostics(trades) {
    const list = (trades || []).filter(t => Number.isFinite(t.sigTime));
    const n = list.length;
    if (n < 2) return { n, overlapPct: 0, maxConcurrent: n, independent: true };
    const spans = list.map(t => {
      const start = Number.isFinite(t.fillTime) ? t.fillTime : t.sigTime;
      const end = Number.isFinite(t.endTime) && t.endTime > start ? t.endTime
        : (Number.isFinite(t.sigTime) ? t.sigTime : start);
      return [start, end];
    }).sort((a, b) => a[0] - b[0]);

    let overlapping = 0;
    let maxConcurrent = 1;
    let curEnd = -Infinity;
    for (const [s, e] of spans) {
      if (s < curEnd) overlapping += 1;
      if (e > curEnd) curEnd = e;
    }

    // Peak simultaneous open positions (event sweep, O(n log n))
    const events = [];
    for (const [s, e] of spans) { events.push([s, 1]); events.push([e + 1, -1]); }
    events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    let live = 0;
    for (const [, d] of events) { live += d; if (live > maxConcurrent) maxConcurrent = live; }

    const overlapPct = round((overlapping / n) * 100, 1);
    return { n, overlapPct, maxConcurrent, independent: overlapPct <= 5 };
  }

  function tradeOutcomeR(trade, partialPct = 50, feeR = 0) {
    const risk = Math.abs(trade.entry - trade.sl);
    if (!Number.isFinite(risk) || risk <= 0) return 0;
    const rr1 = Math.abs(trade.tp1 - trade.entry) / risk;
    const rr2 = Math.abs(trade.tp2 - trade.entry) / risk;
    const p = Math.max(0, Math.min(1, partialPct / 100));
    let rawR = 0;
    if (trade.status === -1) rawR = -1.0;
    // Status 2 = TP1 banked + runner still open at BE: book the secured TP1 half, runner worth 0R
    else if (trade.status === 2) rawR = p * rr1;
    else if (trade.status === 4) rawR = p * rr1;
    else if (trade.status === 3) rawR = p * rr1 + (1 - p) * rr2;
    return rawR - feeR - (trade.costR || 0);
  }

  function computeTradeMetrics(closedTrades, partialPct = 50, feeR = 0) {
    const sorted = closedTrades.slice().sort((a, b) => (a.sigTime || 0) - (b.sigTime || 0));
    const n = sorted.length;
    if (n === 0) {
      return {
        n: 0, wins: 0, tp2Hits: 0, beHits: 0, slHits: 0, tp1Hits: 0, runnerHits: 0,
        winRate: 0, tp2Rate: 0, tp1Rate: 0,
        ci95: { low: 0, high: 0, margin: 0 },
        grossWinR: 0, grossLossR: 0, netR: 0,
        profitFactor: 0, avgWinR: 0, avgLossR: 0, payoffRatio: 0,
        expectancyR: 0, maxDrawdownR: 0, maxLossStreak: 0,
        sqn: 0, breakevenWr: 50, pValue: 1.0, ruinPct20: 100,
        equityCurve: [], trades: []
      };
    }

    let wins = 0, tp2Hits = 0, beHits = 0, slHits = 0, tp1Hits = 0, runnerHits = 0;
    let grossWinR = 0, grossLossR = 0, netR = 0;
    let curEq = 0, peakEq = 0, maxDrawdownR = 0;
    let curLossStreak = 0, maxLossStreak = 0;
    const rList = [];
    const equityCurve = [0];
    const enriched = [];

    for (const t of sorted) {
      const r = tradeOutcomeR(t, partialPct, feeR);
      rList.push(r);
      netR += r;
      curEq += r;
      equityCurve.push(round(curEq, 3));
      if (curEq > peakEq) peakEq = curEq;
      const dd = peakEq - curEq;
      if (dd > maxDrawdownR) maxDrawdownR = dd;

      if (t.status === -1) {
        slHits += 1;
        curLossStreak += 1;
        if (curLossStreak > maxLossStreak) maxLossStreak = curLossStreak;
      } else {
        curLossStreak = 0;
        if (t.status === 3) { tp2Hits += 1; tp1Hits += 1; }
        else if (t.status === 4) { beHits += 1; tp1Hits += 1; }
        else if (t.status === 2) { runnerHits += 1; tp1Hits += 1; }
      }

      if (r > 0) {
        wins += 1;
        grossWinR += r;
      } else {
        grossLossR += Math.abs(r);
      }
      enriched.push({ ...t, netR: round(r, 3) });
    }

    const lossCount = n - wins;
    const avgWinR = wins > 0 ? grossWinR / wins : 0;
    const avgLossR = lossCount > 0 ? grossLossR / lossCount : 1.0;
    const payoffRatio = avgLossR > 0 ? avgWinR / avgLossR : (avgWinR > 0 ? 10 : 0);
    const winRate = (wins / n) * 100;
    const ci95 = wilsonCi95(wins, n);
    const profitFactor = grossLossR > 0 ? grossWinR / grossLossR : (grossWinR > 0 ? 99 : 0);
    const expectancyR = netR / n;

    // Sample standard deviation for SQN
    const variance = n > 1
      ? rList.reduce((acc, v) => acc + Math.pow(v - expectancyR, 2), 0) / (n - 1)
      : 0;
    const stdR = Math.sqrt(variance);
    const sqn = stdR > 0 ? (Math.sqrt(n) * expectancyR) / stdR : 0;

    // Breakeven win rate given payoff ratio b = avgWinR / avgLossR
    const breakevenP = payoffRatio > 0 ? 1 / (1 + payoffRatio) : 0.5;
    const pValue = binomialUpperTailPValue(wins, n, breakevenP);

    // Approximate Risk of Ruin for 20% drawdown at 1% risk per trade: ((1 - edge) / (1 + edge))^units
    const edgeNorm = expectancyR / Math.max(1, avgLossR);
    let ruinPct20 = 100;
    if (edgeNorm > 0 && edgeNorm < 1) {
      const units = 20; // 20% DD at 1% risk/trade
      ruinPct20 = round(Math.min(100, Math.pow((1 - edgeNorm) / (1 + edgeNorm), units) * 100), 2);
    } else if (edgeNorm >= 1) {
      ruinPct20 = 0;
    }

    return {
      n,
      wins,
      tp2Hits,
      beHits,
      slHits,
      tp1Hits,
      runnerHits,
      winRate: round(winRate, 1),
      tp2Rate: round((tp2Hits / n) * 100, 1),
      tp1Rate: round((tp1Hits / n) * 100, 1),
      ci95,
      grossWinR: round(grossWinR, 2),
      grossLossR: round(grossLossR, 2),
      netR: round(netR, 2),
      profitFactor: round(profitFactor, 2),
      avgWinR: round(avgWinR, 2),
      avgLossR: round(avgLossR, 2),
      payoffRatio: round(payoffRatio, 2),
      expectancyR: round(expectancyR, 3),
      maxDrawdownR: round(maxDrawdownR, 2),
      maxLossStreak,
      sqn: round(sqn, 2),
      breakevenWr: round(breakevenP * 100, 1),
      pValue: round(pValue, 4),
      ruinPct20,
      equityCurve,
      trades: enriched
    };
  }

  function evaluateReadiness(full, inSample, outSample, opts = {}) {
    // Multiple-testing correction: if the same engine was fired at m markets (or m
    // calibration variants) and the best result is reported, the family-wise error rate
    // inflates. Bonferroni keeps the gate honest by testing at alpha/m per hypothesis.
    const mTests = Number.isFinite(opts.mTests) && opts.mTests > 1 ? Math.floor(opts.mTests) : 1;
    const alpha = Number.isFinite(opts.alpha) && opts.alpha > 0 ? opts.alpha : 0.05;
    const pCorr = bonferroniP(full.pValue, mTests);
    const alphaEff = alpha / mTests;
    const indep = opts.independence || null;

    const gates = [
      {
        id: 'sample',
        name: 'Kecukupan Sampel Statistik',
        target: 'Total n ≥ 50 & OOS n ≥ 20',
        actual: `Total n=${full.n} · OOS n=${outSample.n}`,
        passed: full.n >= 50 && outSample.n >= 20,
        critical: true
      },
      {
        id: 'oos_pf',
        name: 'Profit Factor Out-of-Sample',
        target: 'PF OOS ≥ 1.25',
        actual: `OOS PF ${outSample.profitFactor.toFixed(2)} (Full: ${full.profitFactor.toFixed(2)})`,
        passed: outSample.n > 0 && outSample.profitFactor >= 1.25,
        critical: true
      },
      {
        id: 'oos_exp',
        name: 'Expectancy Positif per Trade',
        target: 'OOS E[R] ≥ +0.15R',
        actual: `OOS ${outSample.expectancyR >= 0 ? '+' : ''}${outSample.expectancyR.toFixed(2)}R`,
        passed: outSample.n > 0 && outSample.expectancyR >= 0.15,
        critical: true
      },
      {
        id: 'stat_sig',
        name: 'Signifikansi Statistik vs Kebetulan',
        target: mTests > 1
          ? `p < ${alphaEff.toFixed(4)} (Bonferroni, m=${mTests}) & 95% CI Low > Breakeven WR`
          : `p < ${alpha} & 95% CI Low > Breakeven WR`,
        actual: `p=${full.pValue.toFixed(4)}${mTests > 1 ? ` → p·m=${pCorr.toFixed(4)}` : ''} · CI Low ${full.ci95.low}% vs BE ${full.breakevenWr}%`,
        passed: full.n >= 20 && pCorr < alpha && full.ci95.low > full.breakevenWr,
        critical: false
      },
      {
        id: 'wf_cons',
        name: 'Konsistensi Holdout Kronologis (IS → OOS)',
        target: 'IS Net R > 0 & OOS Net R > 0',
        actual: `IS ${inSample.netR >= 0 ? '+' : ''}${inSample.netR}R → OOS ${outSample.netR >= 0 ? '+' : ''}${outSample.netR}R`,
        passed: inSample.netR > 0 && outSample.netR > 0,
        critical: true
      },
      {
        id: 'dd_risk',
        name: 'Kontrol Drawdown & Loss Streak',
        target: 'Max DD ≤ 8.0R & Loss Streak ≤ 6',
        actual: `Max DD -${full.maxDrawdownR.toFixed(2)}R · Streak ${full.maxLossStreak}x`,
        passed: full.n > 0 && full.maxDrawdownR <= 8.0 && full.maxLossStreak <= 6,
        critical: false
      }
    ];

    // Honest methodological disclosures (not gates: they describe limits of the evidence,
    // not properties of the strategy itself).
    const caveats = [];
    if (mTests > 1) {
      caveats.push(`Multiple-testing: ${mTests} hipotesis diuji pada data yang sama, jadi ambang efektif α = ${alphaEff.toFixed(4)} (Bonferroni). p mentah ${full.pValue.toFixed(4)} → p koreksi ${pCorr.toFixed(4)}.`);
    }
    if (opts.calibratedOnSameData !== false) {
      caveats.push('OOS leakage: parameter (preset/filter) sudah dikalibrasi pada rentang data yang menutupi holdout 30%, sehingga split ini bukan sampel independen murni (quasi-OOS). Perlakukan sebagai bukti awal, bukan bukti final.');
    }
    if (indep) {
      if (!indep.independent) {
        caveats.push(`Asumsi independensi trade TIDAK terpenuhi: ${indep.overlapPct}% trade saling tumpang tindih (peak ${indep.maxConcurrent} posisi bersamaan) → Wilson CI & p-value binomial cenderung terlalu optimis.`);
      }
    } else if (full.n > 1) {
      caveats.push('Wilson CI & p-value binomial mengasumsikan trade independen; trade yang beririsan waktu/market membuat interval lebih sempit dari kenyataan.');
    }

    const passedCount = gates.filter(g => g.passed).length;
    let status = 'NOT_READY';
    let badge = '🚫 BELUM LAYAK REAL TRADING';
    let summary = '';
    const recommendations = [];

    // Gate bertanda critical wajib lolos semua sebelum status READY
    const criticalFailed = gates.filter(g => g.critical && !g.passed);

    if (full.n === 0) {
      summary = 'Belum ada trade tertutup pada periode & filter ini. Naikkan jumlah bar historis, pindah ke timeframe 5m/15m, atau longgarkan filter T-Spot.';
    } else if (criticalFailed.length === 0 && passedCount >= 5 && outSample.profitFactor >= 1.25 && outSample.expectancyR >= 0.15 && full.n >= 30) {
      status = 'READY';
      badge = '✅ LAYAK REAL TRADING (Micro Lot / Bertahap)';
      summary = `Edge tervalidasi secara statistik (OOS PF ${outSample.profitFactor}, Expectancy +${outSample.expectancyR}R/trade, SQN ${full.sqn}). Gunakan risiko maksimal 0.5%–1% per posisi saat mulai real trading.`;
    } else if (full.netR > 0 && full.profitFactor > 1.0 && outSample.netR >= 0) {
      status = 'CONDITIONAL';
      badge = '⚠️ MARGINAL — UJI DEMO / FORWARD TEST DULU';
      summary = `Hasil gabungan positif (PF ${full.profitFactor}, Net ${full.netR >= 0 ? '+' : ''}${full.netR}R), namun belum memenuhi semua syarat kelayakan statistik/OOS untuk modal riil penuh.`;
    } else {
      status = 'NOT_READY';
      badge = '🚫 BELUM LAYAK UNTUK REAL TRADING';
      summary = `Performa historis saat ini masih negatif atau gagal pada Out-of-Sample (OOS PF ${outSample.profitFactor}, Net ${outSample.netR}R). Jangan gunakan uang riil sebelum parameter dikalibrasi.`;
    }

    if (!gates[0].passed) recommendations.push('Perbanyak sampel historis (target minimal 50 trade tertutup) dengan menguji TF 15m/5m lintas semua pair Emas & Kripto.');
    if (!gates[1].passed || !gates[2].passed) recommendations.push('Coba bandingkan filter Strictness (Easy / Calibrated / Medium) atau ubah Entry Mode (Near edge vs Market) dan SL ATR Floor (0.25–0.50).');
    if (!gates[3].passed && full.n > 0) recommendations.push(`Win rate (${full.winRate}%) masih terlalu dekat dengan batas breakeven (${full.breakevenWr}%) sehingga batas bawah 95% CI (${full.ci95.low}%) belum aman.`);
    if (!gates[5].passed && full.n > 0) recommendations.push(`Drawdown (-${full.maxDrawdownR}R) atau beruntun rugi (${full.maxLossStreak}x) masih tinggi — turunkan risiko per trade ke 0.5%.`);

    return {
      status, badge, summary, passedCount, totalGates: gates.length, gates, recommendations,
      caveats, mTests, alpha, pValueCorr: round(pCorr, 4)
    };
  }

  function runAudit(datasets, settings, opts = {}) {
    const feeR = Number.isFinite(opts.feeR) ? opts.feeR : 0;
    const cfg = Object.assign({}, Engine.DEFAULT_SETTINGS, settings || {});
    const partialPct = cfg.poOrdPartial ?? 50;

    const allClosed = [];
    const bySymbol = [];
    const basisNotes = [];
    let totalBars = 0;
    let testedCount = 0;

    for (const ds of datasets) {
      if (!ds || !Array.isArray(ds.bars) || ds.bars.length < 30) continue;
      // Drop the still-forming final candle: REST klines always include the live, unclosed bar
      let bars = ds.bars;
      const lastBar = bars[bars.length - 1];
      if (lastBar && Number.isFinite(lastBar.tc) && lastBar.tc > Date.now()) {
        bars = bars.slice(0, -1);
      }
      if (bars.length < 30) continue;
      totalBars += bars.length;
      testedCount += 1;
      if (ds.basisNote && !basisNotes.includes(ds.basisNote)) basisNotes.push(ds.basisNote);
      const res = Engine.analyze({
        bars,
        peers: ds.peers || [],
        assetClass: ds.assetClass || 'crypto',
        chartTf: ds.tf || '5m',
        settings: { ...cfg, mintick: ds.mintick || 0.01, digits: ds.digits ?? 2 },
        lastBarConfirmed: true,
        nowMs: bars[bars.length - 1].t
      });

      const closed = res.poTrades
        .filter(t => t.status === 3 || t.status === 4 || t.status === -1 || t.status === 2)
        // ASUMSI: slippage saat kena SL = slSlipMult x spread (default 0.5)
        .map(t => {
          const spreadR = spreadCostR(ds.symbol, t.entry, t.sl, opts.spreads || SPREADS);
          const slipMult = Number.isFinite(opts.slSlipMult) ? opts.slSlipMult : 0.5;
          return { ...t, symbol: ds.symbol, label: ds.label || ds.symbol, costR: spreadR * (t.status === -1 ? 1 + slipMult : 1) };
        });
      const openRun = res.poTrades.filter(t => t.status === 0 || t.status === 1).length;

      allClosed.push(...closed);
      const m = computeTradeMetrics(closed, partialPct, feeR);
      bySymbol.push({
        symbol: ds.symbol,
        label: ds.label || ds.symbol,
        barsCount: bars.length,
        openRun,
        ...m
      });
    }

    // Chronological Holdout 70% IS / 30% OOS across pooled trades
    allClosed.sort((a, b) => (a.sigTime || 0) - (b.sigTime || 0));
    const splitIdx = allClosed.length >= 4 ? Math.floor(allClosed.length * 0.7) : allClosed.length;
    const isTrades = allClosed.slice(0, splitIdx);
    const oosTrades = allClosed.length >= 4 ? allClosed.slice(splitIdx) : allClosed;

    const full = computeTradeMetrics(allClosed, partialPct, feeR);
    const inSample = computeTradeMetrics(isTrades, partialPct, feeR);
    const outSample = computeTradeMetrics(oosTrades, partialPct, feeR);

    // Independence check: Wilson CI / binomial p-value assume independent trials.
    const independence = independenceDiagnostics(allClosed);
    // Multiple-testing: one pooled hypothesis per market tested in this run.
    const mTests = Number.isFinite(opts.mTests) ? opts.mTests : Math.max(1, testedCount);
    const readiness = evaluateReadiness(full, inSample, outSample, {
      mTests,
      alpha: opts.alpha,
      independence,
      calibratedOnSameData: opts.calibratedOnSameData
    });

    return {
      tf: (datasets[0] && datasets[0].tf) || '5m',
      totalBars,
      testedCount,
      feeR,
      avgSpreadR: allClosed.length ? round(allClosed.reduce((a, t) => a + t.costR, 0) / allClosed.length, 3) : 0,
      strictness: cfg.poSpotStrict,
      entryMode: cfg.poOrdEntryMode,
      trendFilter: cfg.poTrendFilter || 'Off',
      preset: cfg.poPreset || '6H / 90m',
      full,
      inSample,
      outSample,
      bySymbol,
      independence,
      basisNotes,
      readiness
    };
  }

  function compareCalibrations(datasets, baseSettings, opts = {}) {
    const vanillaBase = Engine.VANILLA_SETTINGS || {};
    const scenarios = [
      {
        name: 'Ready v6.1 (4H/1H + EMA200 + Mid + RR 1.5/3.5)',
        patch: { poPreset: '4H / 1H', poTrendFilter: 'EMA200', poSpotStrict: 'Calibrated', poOrdEntryMode: 'Midpoint', poSlAtrFloor: 0.5, poOrdTp1Mode: 'RR', poOrdTp1Rr: 1.5, poOrdTp2Mode: 'RR', poOrdTp2Rr: 3.5 }
      },
      {
        name: '4H/1H + EMA200 + Midpoint + C1 Targets',
        patch: { poPreset: '4H / 1H', poTrendFilter: 'EMA200', poSpotStrict: 'Calibrated', poOrdEntryMode: 'Midpoint', poSlAtrFloor: 0.5, poOrdTp1Mode: 'C1 midpoint', poOrdTp1Rr: 2.0, poOrdTp2Mode: 'C1 opposite extreme', poOrdTp2Rr: 4.0 }
      },
      {
        name: 'Easy + 4H/1H + EMA200 + Mid + ATR 0.5',
        patch: { poPreset: '4H / 1H', poTrendFilter: 'EMA200', poSpotStrict: 'Easy', poOrdEntryMode: 'Midpoint', poSlAtrFloor: 0.5, poOrdTp1Mode: 'C1 midpoint', poOrdTp2Mode: 'C1 opposite extreme' }
      },
      {
        name: '4H/1H + EMA200 + Market + RR 1.5/3.5',
        patch: { poPreset: '4H / 1H', poTrendFilter: 'EMA200', poSpotStrict: 'Calibrated', poOrdEntryMode: 'Market', poSlAtrFloor: 0.5, poOrdTp1Mode: 'RR', poOrdTp1Rr: 1.5, poOrdTp2Mode: 'RR', poOrdTp2Rr: 3.5 }
      },
      {
        name: 'Medium + 4H/1H + EMA200 + Mid + ATR 0.5',
        patch: { poPreset: '4H / 1H', poTrendFilter: 'EMA200', poSpotStrict: 'Medium', poOrdEntryMode: 'Midpoint', poSlAtrFloor: 0.5, poOrdTp1Mode: 'RR', poOrdTp1Rr: 1.5, poOrdTp2Mode: 'RR', poOrdTp2Rr: 3.5 }
      },
      {
        name: 'Vanilla Pine v6.0 (Original Tanpa Trend Filter)',
        patch: { ...vanillaBase }
      }
    ];

    // Selecting the best of N calibration variants on the same data inflates the
    // false-positive rate: correct the reported p-value for that selection too.
    const mScen = scenarios.length;
    return scenarios.map(sc => {
      const merged = { ...baseSettings, ...sc.patch };
      const audit = runAudit(datasets, merged, opts);
      return {
        name: sc.name,
        patch: sc.patch,
        n: audit.full.n,
        winRate: audit.full.winRate,
        ciLow: audit.full.ci95.low,
        ciHigh: audit.full.ci95.high,
        pfFull: audit.full.profitFactor,
        pfOos: audit.outSample.profitFactor,
        netR: audit.full.netR,
        oosNetR: audit.outSample.netR,
        expR: audit.full.expectancyR,
        maxDd: audit.full.maxDrawdownR,
        pValue: audit.full.pValue,
        pValueCorr: bonferroniP(audit.full.pValue, mScen),
        mScenarios: mScen,
        status: audit.readiness.status,
        badge: audit.readiness.badge
      };
    });
  }

  return {
    SPREADS,
    spreadCostR,
    wilsonCi95,
    binomialUpperTailPValue,
    bonferroniP,
    independenceDiagnostics,
    tradeOutcomeR,
    computeTradeMetrics,
    evaluateReadiness,
    runAudit,
    compareCalibrations
  };
}));
