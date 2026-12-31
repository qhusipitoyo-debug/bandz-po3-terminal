(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.BandzPo3Macro = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  /**
   * Aligns asset and factor closing series by timestamp proximity and computes
   * trailing Pearson correlation (r) and regression beta of log-returns.
   *
   * @param {Array<{t:number, c:number}>} assetBars
   * @param {Array<{t:number, c:number}>} factorBars
   * @param {number} windowSize Number of matched return pairs to sample
   * @param {number} maxGapMs Maximum timestamp delta between asset and factor bars
   */
  function computeRollingCorrAndBeta(assetBars, factorBars, windowSize = 24, maxGapMs = 5400000) {
    if (!Array.isArray(assetBars) || !Array.isArray(factorBars) || assetBars.length < 10 || factorBars.length < 10) {
      return { available: false, corr: 0, beta: 0, samples: 0, sign: 'n/a', strength: 'n/a' };
    }

    const aSorted = assetBars.filter(b => b && Number.isFinite(b.t) && Number.isFinite(b.c) && b.c > 0)
      .slice()
      .sort((x, y) => x.t - y.t);
    const fSorted = factorBars.filter(b => b && Number.isFinite(b.t) && Number.isFinite(b.c) && b.c > 0)
      .slice()
      .sort((x, y) => x.t - y.t);

    if (aSorted.length < 10 || fSorted.length < 10) {
      return { available: false, corr: 0, beta: 0, samples: 0, sign: 'n/a', strength: 'n/a' };
    }

    // Two-pointer nearest-time alignment (O(N + M))
    const matched = [];
    let j = 0;
    for (let i = 0; i < fSorted.length; i++) {
      const ft = fSorted[i].t;
      while (j + 1 < aSorted.length && Math.abs(aSorted[j + 1].t - ft) <= Math.abs(aSorted[j].t - ft)) {
        j += 1;
      }
      const gap = Math.abs(aSorted[j].t - ft);
      if (gap <= maxGapMs) {
        matched.push({ t: ft, ac: aSorted[j].c, fc: fSorted[i].c });
      }
    }

    if (matched.length < 9) {
      return { available: false, corr: 0, beta: 0, samples: 0, sign: 'n/a', strength: 'n/a' };
    }

    const retsA = [];
    const retsF = [];
    for (let i = 1; i < matched.length; i++) {
      const ra = Math.log(matched[i].ac / matched[i - 1].ac);
      const rf = Math.log(matched[i].fc / matched[i - 1].fc);
      if (Number.isFinite(ra) && Number.isFinite(rf)) {
        retsA.push(ra);
        retsF.push(rf);
      }
    }

    const nTotal = retsA.length;
    if (nTotal < 8) {
      return { available: false, corr: 0, beta: 0, samples: nTotal, sign: 'n/a', strength: 'n/a' };
    }

    const start = Math.max(0, nTotal - windowSize);
    const n = nTotal - start;
    let sumA = 0, sumF = 0;
    for (let i = start; i < nTotal; i++) {
      sumA += retsA[i];
      sumF += retsF[i];
    }
    const meanA = sumA / n;
    const meanF = sumF / n;

    let cov = 0, varA = 0, varF = 0;
    for (let i = start; i < nTotal; i++) {
      const da = retsA[i] - meanA;
      const df = retsF[i] - meanF;
      cov += da * df;
      varA += da * da;
      varF += df * df;
    }

    const denom = Math.sqrt(varA * varF);
    const corr = denom > 1e-12 ? clamp(cov / denom, -1, 1) : 0;
    const beta = varF > 1e-12 ? clamp(cov / varF, -4, 4) : 0;
    const absR = Math.abs(corr);

    return {
      available: true,
      corr: Number(corr.toFixed(2)),
      beta: Number(beta.toFixed(2)),
      samples: n,
      sign: corr > 0.15 ? 'Positif (+)' : corr < -0.15 ? 'Negatif (-)' : 'Netral',
      strength: absR >= 0.60 ? 'Kuat' : absR >= 0.30 ? 'Moderat' : 'Lemah'
    };
  }

  const NEWS_RULES = {
    shockTerms: /\b(fomc|cpi|pce|nfp|nonfarm|payrolls|powell|rate hikes?|rate cuts?|emergency|tariffs?|war|escalation|sanctions?|flash crash|liquidation|sec|shutdown|delays?)\b/i,
    categories: [
      { tag: 'AI/IPO', re: /\b(anthropic|claude|openai|ipo|nvidia|nasdaq|ai valuation|tech stock|semiconductor|listing)\b/i },
      { tag: 'FED/YIELD', re: /\b(fed|fomc|powell|treasury|yield|10-year|cpi|inflation|pce|payrolls|nfp|rate)\b/i },
      { tag: 'USD/DXY', re: /\b(dollar|dxy|greenback|usd|fx)\b/i },
      { tag: 'GOLD', re: /\b(gold|xau|bullion|precious metal|silver|safe haven)\b/i },
      { tag: 'CRYPTO', re: /\b(bitcoin|btc|ethereum|eth|solana|sol|xrp|crypto|etf|stablecoin|binance)\b/i }
    ],
    riskOnTerms: /\b(rate cuts?|dovish|cooling inflation|cpi slows?|inflows?|etf approval|rall(?:y|ies|ying)|surges?|rebounds?|breakouts?|stimulus|record high|optimism|soft landing|dollar weakness|weak dollar|yields? (?:drop|drops|fall|falls|ease|eases))\b/i,
    riskOffTerms: /\b(rate hikes?|hawkish|hot inflation|yield surges?|dxy rall(?:y|ies)|strong dollar|dollar surges?|crashes?|selloffs?|sell-offs?|plunges?|outflows?|fear|recession|war|tariffs?|bans?|lawsuits?|hacks?|delays?)\b/i,
    aiCatalystTerms: /\b(anthropic|claude|openai|ipo|ai startup|mega ipo|tech ipo|valuation)\b/i
  };

  /**
   * Categorizes and scores genuine news headlines without fabricating events.
   */
  function classifyNewsItems(rawItems) {
    const items = Array.isArray(rawItems) ? rawItems : [];
    let bullishCount = 0;
    let bearishCount = 0;
    let shockCount = 0;
    let aiIpoCount = 0;
    let scoreSum = 0;

    const enriched = items.map(item => {
      const title = String(item && item.title ? item.title : '').trim();
      const text = `${title} ${item && item.source ? item.source : ''}`;
      let category = 'MACRO';
      for (let i = 0; i < NEWS_RULES.categories.length; i++) {
        if (NEWS_RULES.categories[i].re.test(text)) {
          category = NEWS_RULES.categories[i].tag;
          break;
        }
      }

      const isShock = NEWS_RULES.shockTerms.test(title);
      const isAiIpo = NEWS_RULES.aiCatalystTerms.test(title);
      const bullHit = NEWS_RULES.riskOnTerms.test(title);
      const bearHit = NEWS_RULES.riskOffTerms.test(title);

      let sentiment = 'NEUTRAL';
      let weight = 0;
      if (bullHit && !bearHit) {
        sentiment = 'BULLISH';
        weight = isShock ? 2 : 1;
        bullishCount += 1;
      } else if (bearHit && !bullHit) {
        sentiment = 'BEARISH';
        weight = isShock ? -2 : -1;
        bearishCount += 1;
      }
      if (isShock) shockCount += 1;
      if (isAiIpo) aiIpoCount += 1;
      scoreSum += weight;

      return {
        title,
        link: item.link || item.url || '',
        source: item.source || 'Feed',
        pubDate: item.pubDate || '',
        category,
        sentiment,
        isShock,
        isAiIpo
      };
    }).filter(x => x.title.length > 0);

    const total = enriched.length;
    const normScore = total > 0 ? clamp(Math.round((scoreSum / (total * 1.5)) * 100), -100, 100) : 0;
    const label = normScore >= 20
      ? 'RISK-ON NEWS'
      : normScore <= -20
      ? 'RISK-OFF / HAWKISH'
      : shockCount >= 2
      ? 'HIGH IMPACT MIXED'
      : 'NETRAL';

    return {
      items: enriched,
      summary: {
        total,
        bullishCount,
        bearishCount,
        neutralCount: Math.max(0, total - bullishCount - bearishCount),
        shockCount,
        aiIpoCount,
        score: normScore,
        label
      }
    };
  }

  /**
   * Evaluates AI / Anthropic IPO narrative impact and Nasdaq equity-crypto decoupling.
   * Adapted from the macro-signal-terminal Anthropic Beta decoupling clamp:
   * high equity/AI beta only drives crypto returns when rolling correlation is statistically active.
   */
  function evaluateAnthropicAndAiCatalyst(opts) {
    const nasdaqChg = Number.isFinite(opts && opts.nasdaqChgPct) ? opts.nasdaqChgPct : NaN;
    const corrNasdaq = Number.isFinite(opts && opts.corrNasdaq) ? opts.corrNasdaq : 0;
    const betaNasdaq = Number.isFinite(opts && opts.betaNasdaq) ? opts.betaNasdaq : 0;
    const aiIpoCount = opts && Number.isFinite(opts.aiIpoCount) ? opts.aiIpoCount : 0;
    const fngVal = opts && Number.isFinite(opts.fngValue) ? opts.fngValue : 50;

    // Decoupling check: if Nasdaq correlation |r| < 0.25, clamp active AI/Nasdaq beta contribution
    const decoupled = Math.abs(corrNasdaq) < 0.25;
    const effectiveBeta = decoupled ? 0 : clamp(betaNasdaq, -2.5, 2.5);
    const betaDrive = Number.isFinite(nasdaqChg) ? effectiveBeta * nasdaqChg : 0;

    let regime = 'NEUTRAL';
    let title = 'AI / Anthropic IPO Netral';
    let detail = 'Belum ada rotasi likuiditas ekstrem dari narasi AI/IPO.';
    let tone = 'muted';

    if (aiIpoCount >= 1 && Number.isFinite(nasdaqChg) && nasdaqChg > 0.6 && decoupled) {
      regime = 'IPO_ROTATION';
      title = 'AI / Anthropic IPO Rotation';
      detail = `${aiIpoCount} berita AI/IPO terdeteksi saat Nasdaq +${nasdaqChg.toFixed(2)}%, namun aset ter-decouple (r=${corrNasdaq.toFixed(2)}): waspada rotasi likuiditas sementara keluar dari kripto ke ekuitas AI.`;
      tone = 'accent';
    } else if (aiIpoCount >= 1 && corrNasdaq >= 0.25 && Number.isFinite(nasdaqChg) && nasdaqChg > 0.2) {
      regime = 'RISK_ON_AI_BETA';
      title = 'AI / Tech Beta Tailwind';
      detail = `Beta Nasdaq aktif (β=${effectiveBeta.toFixed(2)}, r=${corrNasdaq.toFixed(2)}) + ${aiIpoCount} kabar AI/Anthropic mendukung selera risiko tech & kripto.`;
      tone = 'bull';
    } else if (Number.isFinite(nasdaqChg) && nasdaqChg <= -0.8 && corrNasdaq >= 0.25) {
      regime = 'TECH_DERISK';
      title = 'Nasdaq / AI De-Risking';
      detail = `Nasdaq turun ${nasdaqChg.toFixed(2)}% dengan korelasi r=${corrNasdaq.toFixed(2)} → tekanan deleveraging pada aset berisiko.`;
      tone = 'bear';
    } else if (fngVal <= 25 && aiIpoCount >= 1) {
      regime = 'DEFENSIVE_ROTATION';
      title = 'AI Hype vs Crypto Fear';
      detail = `Sentimen kripto F&G ${fngVal} (Extreme Fear) kontras dengan berita AI/IPO (${aiIpoCount} item) → modal defensif cenderung parkir ke USD/Gold.`;
      tone = 'accent';
    } else if (aiIpoCount >= 1) {
      regime = 'AI_WATCH';
      title = `Anthropic / AI Watch (${aiIpoCount} kabar)`;
      detail = `Terpantau ${aiIpoCount} berita AI/Anthropic aktif · beta Nasdaq efektif ${effectiveBeta.toFixed(2)} (${decoupled ? 'Decoupled clamp aktif' : 'Beta aktif'}).`;
      tone = 'accent';
    }

    return {
      regime,
      title,
      detail,
      tone,
      aiIpoCount,
      decoupled,
      effectiveBeta: Number(effectiveBeta.toFixed(2)),
      betaDrivePct: Number(betaDrive.toFixed(2))
    };
  }

  /**
   * Computes asset-specific macro alignment tag & actionable guidance given live factors & Po3 direction.
   */
  function evaluateAssetMacroBias(symbol, indicators, corrs, regime, aiCatalyst, poSide = 0) {
    const dxyChg = indicators && indicators.dxy && Number.isFinite(indicators.dxy.chgPct) ? indicators.dxy.chgPct : NaN;
    const yieldBps = indicators && indicators.us10y && Number.isFinite(indicators.us10y.chgBps) ? indicators.us10y.chgBps : NaN;
    const nasdaqChg = indicators && indicators.nasdaq && Number.isFinite(indicators.nasdaq.chgPct) ? indicators.nasdaq.chgPct : NaN;
    const isGold = symbol === 'XAUUSD' || symbol === 'PAXGUSDT';

    let macroSide = 0; // +1 bullish tailwind, -1 bearish headwind, 0 neutral
    const drivers = [];

    if (Number.isFinite(dxyChg)) {
      if (dxyChg <= -0.20) { macroSide += 1; drivers.push(`DXY ${dxyChg.toFixed(2)}%`); }
      else if (dxyChg >= 0.20) { macroSide -= 1; drivers.push(`DXY +${dxyChg.toFixed(2)}%`); }
    }

    if (isGold) {
      if (Number.isFinite(yieldBps)) {
        if (yieldBps <= -3) { macroSide += 1; drivers.push(`US10Y ${yieldBps.toFixed(1)}bps`); }
        else if (yieldBps >= 3) { macroSide -= 1; drivers.push(`US10Y +${yieldBps.toFixed(1)}bps`); }
      }
      if (indicators && indicators.vix && Number.isFinite(indicators.vix.price) && indicators.vix.price >= 22) {
        macroSide += 1;
        drivers.push(`VIX ${indicators.vix.price.toFixed(1)} Safe-Haven`);
      }
    } else {
      if (Number.isFinite(nasdaqChg)) {
        if (nasdaqChg >= 0.4 && (!corrs.nasdaq || corrs.nasdaq.corr >= 0.2)) {
          macroSide += 1;
          drivers.push(`NDX +${nasdaqChg.toFixed(2)}%`);
        } else if (nasdaqChg <= -0.4 && (!corrs.nasdaq || corrs.nasdaq.corr >= 0.2)) {
          macroSide -= 1;
          drivers.push(`NDX ${nasdaqChg.toFixed(2)}%`);
        }
      }
      if (aiCatalyst && aiCatalyst.regime === 'IPO_ROTATION') {
        macroSide -= 1;
        drivers.push('AI IPO Drain');
      }
    }

    const biasDir = macroSide > 0 ? 1 : macroSide < 0 ? -1 : 0;
    const alignedWithPo3 = poSide === 0 || biasDir === 0 ? null : poSide === biasDir;
    const corrDxyTxt = corrs.dxy && corrs.dxy.available ? `r=${corrs.dxy.corr}` : 'r=n/a';
    const baseTag = biasDir === 1
      ? `Tailwind BUY (${drivers.join(' · ') || regime.label})`
      : biasDir === -1
      ? `Headwind/Bear (${drivers.join(' · ') || regime.label})`
      : `Netral (${corrDxyTxt} DXY)`;

    let verdict = baseTag;
    let tone = biasDir === 1 ? 'bull' : biasDir === -1 ? 'bear' : 'muted';
    if (poSide !== 0 && biasDir !== 0) {
      verdict = alignedWithPo3
        ? `Makro Searah (${drivers.join(' · ')})`
        : `Konflik Makro vs Po3 (${drivers.join(' · ')})`;
      tone = alignedWithPo3 ? 'bull' : 'bear';
    }

    return {
      symbol,
      biasDir,
      alignedWithPo3,
      tone,
      verdict,
      drivers,
      corrs
    };
  }

  /**
   * Human-readable triggers behind regime.newsGuardRecommended, so the UI can show
   * *why* the news guard should be armed instead of only a yes/no flag.
   * Triggers: >= 2 shock headlines, VIX >= 25, or |DXY daily change| >= 0.80%.
   */
  function newsGuardReasons(payload) {
    const p = payload || {};
    const reasons = [];
    const shock = Number.isFinite(p.shockCount) ? p.shockCount : 0;
    const vix = Number.isFinite(p.vix) ? p.vix : NaN;
    const dxy = Number.isFinite(p.dxyChg) ? p.dxyChg : NaN;
    if (shock >= 2) reasons.push(`${shock}x berita shock`);
    if (Number.isFinite(vix) && vix >= 25) reasons.push(`VIX ${vix.toFixed(1)}`);
    if (Number.isFinite(dxy) && Math.abs(dxy) >= 0.8) {
      reasons.push(`DXY ${dxy >= 0 ? '+' : ''}${dxy.toFixed(2)}%`);
    }
    return reasons;
  }

  /**
   * Main evaluation entrypoint producing regime, correlations, news classification,
   * Anthropic/AI IPO catalyst state, and per-asset macro matrix.
   */
  function evaluateMacroSentiment(payload) {
    const p = payload || {};
    const ind = p.indicators || {};
    const assetSeries = p.assetSeries || {};
    const newsRes = classifyNewsItems(p.news || []);

    const dxyHist = ind.dxy && Array.isArray(ind.dxy.history) ? ind.dxy.history : [];
    const yieldHist = ind.us10y && Array.isArray(ind.us10y.history) ? ind.us10y.history : [];
    const ndxHist = ind.nasdaq && Array.isArray(ind.nasdaq.history) ? ind.nasdaq.history : [];

    const correlations = {};
    const symbols = Object.keys(assetSeries);
    for (let i = 0; i < symbols.length; i++) {
      const sym = symbols[i];
      const bars = assetSeries[sym];
      correlations[sym] = {
        dxy: computeRollingCorrAndBeta(bars, dxyHist, 24),
        us10y: computeRollingCorrAndBeta(bars, yieldHist, 24),
        nasdaq: computeRollingCorrAndBeta(bars, ndxHist, 24)
      };
    }

    // Macro risk regime scoring
    let score = 0;
    const dxyChg = ind.dxy && Number.isFinite(ind.dxy.chgPct) ? ind.dxy.chgPct : 0;
    const yieldBps = ind.us10y && Number.isFinite(ind.us10y.chgBps) ? ind.us10y.chgBps : 0;
    const vixPrice = ind.vix && Number.isFinite(ind.vix.price) ? ind.vix.price : 18;
    const fngVal = ind.fng && Number.isFinite(ind.fng.value) ? ind.fng.value : 50;
    const mcapChg = ind.cryptoGlobal && Number.isFinite(ind.cryptoGlobal.totalMcapChgPct)
      ? ind.cryptoGlobal.totalMcapChgPct
      : 0;

    if (dxyChg <= -0.25) score += 25;
    else if (dxyChg >= 0.25) score -= 25;

    if (yieldBps <= -3) score += 20;
    else if (yieldBps >= 3) score -= 20;

    if (vixPrice >= 24) score -= 20;
    else if (vixPrice <= 16) score += 10;

    if (fngVal <= 25) score -= 15;
    else if (fngVal >= 60) score += 15;

    if (mcapChg >= 1.0) score += 15;
    else if (mcapChg <= -1.0) score -= 15;

    score += Math.round(newsRes.summary.score * 0.2);
    score = clamp(score, -100, 100);

    let regimeKey = 'NEUTRAL';
    let regimeLabel = '🟡 MIXED / TRANSISI MAKRO';
    let regimeTone = 'accent';
    if (dxyChg >= 0.4 && yieldBps >= 4) {
      regimeKey = 'DOLLAR_SQUEEZE';
      regimeLabel = '💵 DOLLAR & YIELD SQUEEZE';
      regimeTone = 'bear';
    } else if (score >= 25) {
      regimeKey = 'RISK_ON';
      regimeLabel = '🟢 RISK-ON · LIKUIDITAS MENDUKUNG';
      regimeTone = 'bull';
    } else if (score <= -25) {
      regimeKey = 'RISK_OFF';
      regimeLabel = '🔴 RISK-OFF · DEFENSIF';
      regimeTone = 'bear';
    }

    const newsGuardReasonsList = newsGuardReasons({
      shockCount: newsRes.summary.shockCount,
      vix: vixPrice,
      dxyChg
    });
    const newsGuardRecommended = newsGuardReasonsList.length > 0;
    const regime = {
      key: regimeKey,
      label: regimeLabel,
      tone: regimeTone,
      score,
      newsGuardRecommended,
      newsGuardReasons: newsGuardReasonsList
    };

    const btcNdxCorr = correlations.BTCUSDT && correlations.BTCUSDT.nasdaq ? correlations.BTCUSDT.nasdaq : { corr: 0, beta: 0 };
    const aiCatalyst = evaluateAnthropicAndAiCatalyst({
      nasdaqChgPct: ind.nasdaq && Number.isFinite(ind.nasdaq.chgPct) ? ind.nasdaq.chgPct : NaN,
      corrNasdaq: btcNdxCorr.corr,
      betaNasdaq: btcNdxCorr.beta,
      aiIpoCount: newsRes.summary.aiIpoCount,
      fngValue: fngVal
    });

    const assetBias = {};
    for (let i = 0; i < symbols.length; i++) {
      const sym = symbols[i];
      assetBias[sym] = evaluateAssetMacroBias(sym, ind, correlations[sym], regime, aiCatalyst, 0);
    }

    return {
      sourceMode: p.sourceMode || 'static',
      updatedAt: p.updatedAt || Date.now(),
      indicators: ind,
      correlations,
      regime,
      aiCatalyst,
      news: newsRes,
      calendar: p.calendar,
      assetBias
    };
  }

  return {
    computeRollingCorrAndBeta,
    classifyNewsItems,
    evaluateAnthropicAndAiCatalyst,
    evaluateAssetMacroBias,
    newsGuardReasons,
    evaluateMacroSentiment
  };
}));
