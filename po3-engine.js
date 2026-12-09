/**
 * Bandz Po3 Profiler Calibrated v6.0 — JavaScript Quantitative Engine
 * Faithful bar-by-bar port of Bandz_Po3_Profiler_Calibrated.pine:
 * - Multi-timeframe NY-anchored HTF Candle Cutter (3 lanes, FVG/VI, Midpoints, Sweeps, Countdown)
 * - C1 (ACC) -> C2 (MANIP) -> C3 (DIST) -> C4 (CONT) sequence profiler + xC2 + Phantom-C2 filter
 * - T-Spot zones (Close->range% & C2 open->wick%), displacement check & close-through invalidation
 * - CISD (Standard / Sensitive + 3m/5m MTF aggregation) + STDV projections (-2/-2.5/-4/-4.5)
 * - SMT & SSMT (90m / 6H quarters) + PSP (Precision Swing Point) multi-asset divergence
 * - Entry FVGs (Displacement & T-Spot) + PDH/PDL/PD-EQ + Auto Session Opens + HTF Liquidity (BSL/SSL)
 * - Calibrated Order State Machine (Entry / SL w/ ATR floor / TP1 w/ BE / TP2 / Expiry / Net R Stats)
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.BandzPo3Engine = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DEFAULT_SETTINGS = {
    // Quick toggles
    po3ShowCandles: true,
    po3ShowProfile: true,
    po3ShowCisd: true,
    po3ShowTSpot: true,
    poSpotStrict: 'Calibrated', // Calibrated | Open | Easy | Medium | Hard | Max
    po3ShowSmt: true,
    po3ShowPsp: true,
    po3ShowSmtLbl: true,
    po3ShowTable: true,
    po3ShowStdv: true,
    po3ShowImb: true,
    po3ShowMarks: true,
    po3ShowLevels: true,
    po3ShowVOpen: true,
    po3ShowLiq: true,
    po3ShowMtfCisd: true,
    po3ShowEFvg: true,
    poShowSigPanel: true,
    poOrdOn: true,

    // 1 · Setup
    poAutoHtf: true,
    poAutoCount: true,
    poPreset: '4H / 1H', // '4H / 1H' | '6H / 90m' | '7H / 1H'
    poTrendFilter: 'EMA200', // 'EMA200' | 'Off' (institutional trend alignment)
    poL1On: true, poL1Tf: '30', poL1N: 8,
    poL2On: true, poL2Tf: '90', poL2N: 6,
    poL3On: true, poL3Tf: '360', poL3N: 3,
    poSourceSel: 'Auto', // Auto | HTF 1 | HTF 2 | HTF 3
    poProfileBias: 'Auto', // Auto | Bullish only | Bearish only
    poSsmtBias: 'Auto-Filter', // Off | Auto-Filter | Bullish only | Bearish only
    poAnchorH: 18,

    // 2 · Assets
    poDivMode: 'Tetrad', // Dyad | Triad | Triad (GXT) | Tetrad

    // 3 · Po3 profile
    poChartLabels: true,
    poLabelMode: 'C1/C2/C3', // Off | C1/C2/C3 | C1/C2/C3/C4
    poSweepLine: true,
    poTSpotDir: true,
    poEFvgDisp: true,
    poEFvgSpot: true,
    poEFvgLife: '30',
    poTSpotMode: 'Close → range %', // 'Close → range %' | 'C2 open → wick %'
    poT50: 50.0,
    poT25: 25.0,
    poLeaveC3: true,
    poSeqGate: 'Wait for xC2', // 'Wait for xC2' | 'Immediate'
    poPspOnly: false,
    poReqC2In: true,
    poReqC3Dir: true,
    poC2MinSweep: 5.0,
    poReqLeave: true,
    poPhaseNames: true,
    poPhaseTimer: true,
    poSigMarks: true,

    // 4 · CISD + STDV
    poCisdScope: 'Sequence only', // 'Sequence only' | 'All'
    poSeqCisdTf: 'Chart', // 'Chart' | '3m' | '5m'
    poCisdSens: 'Standard', // 'Standard' | 'Sensitive'
    poCisdMinRun: 2,
    poCisdFilterInv: true,
    poCisdMax: 15,
    poStdvPrice: true,
    poStdvLevels: '-2, -2.5, -4, -4.5',
    poStdvFill: true,
    poStdvLeg: true,

    // 5 · SMT / SSMT
    poSmtChart: true,
    poSmtHtf: true,
    poSmtDots: true,
    poSmtLabels: 'HTF + Assets', // Off | HTF | Assets | HTF + Assets
    poSt1On: true,  // 15m
    poSt2On: true,  // 30m
    poSt3On: false, // 1H
    poSt4On: true,  // 90m
    poSt5On: false, // 4H
    poSt6On: true,  // 6H
    poSt7On: false, // 1D
    poSsmtOn: true,
    poSmtAll: false,
    poSmtLookback: 3,
    poSmtCycles: 3,
    poSmtMinRatio: 6.0,
    poSmtMaxRatio: 100.0,

    // 6 · PSP
    poPspOn: true,
    poPspAll: false,

    // 7 · HTF candles
    poFvgOn: true,
    poViOn: true,
    poMidpoint: true,
    poBadge: 'Full', // Off | TF only | Full | % left
    poBadgePos: 'Both',
    poHtfSweep: true,
    poHlTimes: true,
    poDivider: false,
    poRightOffset: 10,
    poLaneGap: 10,
    poCandleW: 1,

    // 8 · Levels & opens
    poKeyPd: true,
    poKeyEq: true,
    poKeyDay: true,
    poKeyWk: true,
    poCoAuto: true,
    poCo1On: true, poCo1: '0000-0001',
    poCo2On: false, poCo2: '0830-0831',
    poCo3On: true, poCo3: '0930-0931',
    poCo4On: true, poCo4: '1000-1001',
    poCo5On: true, poCo5: '1330-1331',
    poLiqKeep: 2,
    poVOpenTfIn: '30',
    poVOpenKeep: 8,
    poVOpenLabel: true,
    poHOpen: true,

    // 9 · Header & text
    poChecklist: true,
    poTz: 'America/New_York',

    // 10 · Order entry (TP / SL)
    poOrdCisd: true,
    poOrdC3: true,
    poOrdC4: true,
    poOrdEntryMode: 'Midpoint', // Near edge | Midpoint | Far edge | Market
    poOrdSlBuf: 10.0,
    poOrdTp1Mode: 'RR', // RR | C1 midpoint | C1 opposite extreme
    poOrdTp1Rr: 1.5,
    poOrdTp2Mode: 'RR', // RR | C1 opposite extreme
    poOrdTp2Rr: 3.5,
    poOrdKeep: 4,
    poOrdExpire: 48,
    poOrdExtend: 8,
    poOrdGate: true,
    poOrdCisdWait: true,
    poOrdLate: 6,
    poOrdC34Conf: true,
    poOrdMaxPer: 1,
    poOrdMaxRiskPct: 5.0,
    poOrdMinRr: 1.0,
    poOrdSlip: 2,
    poOrdPartial: 50.0,
    poOrdMarks: 12,
    poOrdHideClosed: false,
    poChartLiveOnly: true,
    poNowBars: 3,

    // 11 · Signal quality (anti-fake & spike/news guard)
    poSigCloseDir: true,
    poSigWickPct: 0.0,
    poSlAtrFloor: 0.5,
    poSpikeFilter: true,
    poSpikeMaxZ: 3.0,
    poNewsGuard: false,

    // Market metadata defaults
    mintick: 0.01,
    digits: 2
  };

  // Preserved raw Pine v6.0 defaults for side-by-side statistical comparison
  const VANILLA_SETTINGS = {
    ...DEFAULT_SETTINGS,
    poPreset: '6H / 90m',
    poTrendFilter: 'Off',
    poOrdEntryMode: 'Near edge',
    poOrdTp1Mode: 'C1 midpoint',
    poOrdTp1Rr: 2.0,
    poOrdTp2Mode: 'C1 opposite extreme',
    poOrdTp2Rr: 4.0,
    poSlAtrFloor: 0.25,
    poSpikeFilter: false,
    poNewsGuard: false
  };

  function tfSeconds(tf) {
    if (!tf) return NaN;
    const s = String(tf).trim();
    if (/^\d+$/.test(s)) return Number(s) * 60;
    const m = /^(\d+)\s*([mMhHdDwW])$/.exec(s);
    if (!m) return NaN;
    const n = Number(m[1]);
    const u = m[2].toUpperCase();
    if (u === 'M') return n * 60;
    if (u === 'H') return n * 3600;
    if (u === 'D') return n * 86400;
    if (u === 'W') return n * 604800;
    return NaN;
  }

  function fmtTf(tf) {
    const s = tfSeconds(tf);
    if (!Number.isFinite(s)) return String(tf);
    if (s < 3600 || (s < 86400 && s % 3600 !== 0)) return `${Math.round(s / 60)}m`;
    if (s < 86400) return `${Math.round(s / 3600)}H`;
    if (s < 604800) return `${Math.round(s / 86400)}D`;
    if (s < 2592000) return `${Math.round(s / 604800)}W`;
    return `${Math.round(s / 2592000)}M`;
  }

  function tfLogo(tf) {
    const s = tfSeconds(tf);
    if (!Number.isFinite(s)) return String(tf).toLowerCase();
    if (s < 60) return `${Math.trunc(s)}s`;
    if (s < 3600 || (s < 86400 && s % 3600 !== 0)) return `m${Math.trunc(s / 60)}`;
    if (s < 86400) return `${Math.trunc(s / 3600)}hr`;
    if (s === 86400) return '1d';
    if (s === 604800) return '1w';
    return String(tf).toLowerCase();
  }

  // Timezone formatter cache (DST safe for America/New_York etc.)
  const _dtfCache = new Map();
  const _tzOffHourCache = new Map();

  function _getDtf(tz) {
    if (!_dtfCache.has(tz)) {
      _dtfCache.set(tz, new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23'
      }));
    }
    return _dtfCache.get(tz);
  }

  function getTzParts(tMs, tz) {
    const dtf = _getDtf(tz);
    const parts = dtf.formatToParts(new Date(tMs));
    let year = 0, month = 1, day = 1, hour = 0, minute = 0, second = 0;
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      if (p.type === 'year') year = Number(p.value);
      else if (p.type === 'month') month = Number(p.value);
      else if (p.type === 'day') day = Number(p.value);
      else if (p.type === 'hour') hour = Number(p.value) % 24;
      else if (p.type === 'minute') minute = Number(p.value);
      else if (p.type === 'second') second = Number(p.value);
    }
    return { year, month, day, hour, minute, second };
  }

  function getTzOffsetMs(tMs, tz) {
    const hrKey = `${tz}:${Math.floor(tMs / 3600000)}`;
    if (_tzOffHourCache.has(hrKey)) return _tzOffHourCache.get(hrKey);
    const pt = getTzParts(tMs, tz);
    const lm = Date.UTC(pt.year, pt.month - 1, pt.day, pt.hour, pt.minute, 0);
    const off = lm - (tMs - (tMs % 60000));
    if (_tzOffHourCache.size > 5000) _tzOffHourCache.clear();
    _tzOffHourCache.set(hrKey, off);
    return off;
  }

  function formatTzTime(tMs, pattern, tz) {
    if (!Number.isFinite(tMs)) return '';
    const pt = getTzParts(tMs, tz);
    const HH = String(pt.hour).padStart(2, '0');
    const mm = String(pt.minute).padStart(2, '0');
    const ss = String(pt.second).padStart(2, '0');
    const dd = String(pt.day).padStart(2, '0');
    const MM = String(pt.month).padStart(2, '0');
    if (pattern === 'HH:mm:ss') return `${HH}:${mm}:${ss}`;
    if (pattern === 'dd/MM HH:mm') return `${dd}/${MM} ${HH}:${mm}`;
    return `${HH}:${mm}`;
  }

  function fmtDur(ms) {
    const totalS = Math.floor(Math.max(ms, 0) / 1000);
    const hrs = Math.floor(totalS / 3600);
    const mins = Math.floor((totalS % 3600) / 60);
    const secs = totalS % 60;
    const mm = String(mins).padStart(2, '0');
    const ss = String(secs).padStart(2, '0');
    return hrs > 0 ? `${hrs}:${mm}:${ss}` : `${mm}:${ss}`;
  }

  function fmtPrice(val, digits = 2) {
    if (!Number.isFinite(val)) return '–';
    return Number(val).toFixed(digits);
  }

  function poBucket(tMs, tf, tz, anchorH) {
    const sec = tfSeconds(tf);
    if (!Number.isFinite(sec) || sec <= 0) return NaN;
    const off = getTzOffsetMs(tMs, tz);
    const lm = (tMs - (tMs % 60000)) + off;
    return Math.floor((lm - anchorH * 3600000) / (sec * 1000));
  }

  function utcBucket(tMs, sec) {
    const ms = sec * 1000;
    if (!Number.isFinite(ms) || ms <= 0) return NaN;
    // Align 1W buckets to Monday 00:00 UTC (1970-01-01 was Thursday -> +3 days)
    const offset = sec === 604800 ? 3 * 86400000 : 0;
    return Math.floor((tMs + offset) / ms);
  }

  function poHtfSpan(tMs, tf, bk, tz, anchorH, chartIsIntraday) {
    const sec = tfSeconds(tf);
    if (!Number.isFinite(sec) || sec <= 0) return [NaN, NaN];
    if (chartIsIntraday && sec < 86400 && Number.isFinite(bk)) {
      const off = getTzOffsetMs(tMs, tz);
      const o = Math.round(anchorH * 3600000 + bk * sec * 1000) - off;
      const c = Math.round(anchorH * 3600000 + (bk + 1) * sec * 1000) - off;
      return [o, c];
    }
    // 1D / 1W UTC boundary fallback (Monday-aligned for 1W)
    const ms = sec * 1000;
    const offset = sec === 604800 ? 3 * 86400000 : 0;
    const o = Math.floor((tMs + offset) / ms) * ms - offset;
    return [o, o + ms];
  }

  function poBucketCloseOf(tMs, tf, tz, anchorH, chartIsIntraday) {
    const sec = tfSeconds(tf);
    if (!Number.isFinite(sec) || !Number.isFinite(tMs)) return NaN;
    if (chartIsIntraday && sec < 86400) {
      const off = getTzOffsetMs(tMs, tz);
      const lm = (tMs - (tMs % 60000)) + off;
      const bk = Math.floor((lm - anchorH * 3600000) / (sec * 1000));
      return Math.round(anchorH * 3600000 + (bk + 1) * sec * 1000) - off;
    }
    const [, c] = poHtfSpan(tMs, tf, NaN, tz, anchorH, chartIsIntraday);
    return Number.isFinite(c) ? c : (tMs + sec * 1000);
  }

  function poDir(o, c) {
    return c > o ? 1 : c < o ? -1 : 0;
  }

  function poAutoLaneTf(n, chartTf, preset) {
    const s = tfSeconds(chartTf);
    const mid = preset === '6H / 90m' ? '90' : '60';
    const top = preset === '6H / 90m' ? '360' : preset === '7H / 1H' ? '420' : '240';
    if (s < 86400) {
      if (s <= 60) return n === 1 ? '15' : n === 2 ? mid : n === 3 ? top : '';
      if (s <= 300) return n === 1 ? '30' : n === 2 ? mid : n === 3 ? top : '';
      if (s <= 900) return n === 1 ? mid : n === 2 ? top : n === 3 ? '1D' : '';
      if (s <= 3600) return n === 1 ? top : n === 2 ? '1D' : n === 3 ? '1W' : '';
      return n === 1 ? '1D' : n === 2 ? '1W' : n === 3 ? '1M' : '';
    }
    if (s === 86400) return n === 1 ? '1W' : n === 2 ? '1M' : n === 3 ? '3M' : '';
    return n === 1 ? '1M' : n === 2 ? '3M' : n === 3 ? '12M' : '';
  }

  function poTfValid(tf, chartTf) {
    if (!tf || !String(tf).length) return false;
    const a = tfSeconds(tf);
    const b = tfSeconds(chartTf);
    return Number.isFinite(a) && Number.isFinite(b) && a > b;
  }

  function poIsQuarterTf(tf) {
    const s = tfSeconds(tf);
    return s === 5400 || s === 21600;
  }

  function poParseLevels(txt) {
    if (!txt) return [];
    return String(txt)
      .replace(/\s+/g, '')
      .split(',')
      .map(Number)
      .filter(v => Number.isFinite(v));
  }

  // Exact Wilder RMA ATR(14) matching Pine ta.atr(14)
  function computeAtr14(bars) {
    const n = bars.length;
    const atr = new Array(n).fill(NaN);
    const len = 14;
    if (n === 0) return atr;
    const tr = new Array(n);
    for (let i = 0; i < n; i++) {
      const b = bars[i];
      if (i === 0) {
        tr[i] = b.h - b.l;
      } else {
        const pc = bars[i - 1].c;
        tr[i] = Math.max(b.h - b.l, Math.abs(b.h - pc), Math.abs(b.l - pc));
      }
    }
    if (n < len) return atr;
    let sum = 0;
    for (let i = 0; i < len; i++) sum += tr[i];
    let rma = sum / len;
    atr[len - 1] = rma;
    for (let i = len; i < n; i++) {
      rma = (rma * (len - 1) + tr[i]) / len;
      atr[i] = rma;
    }
    return atr;
  }

  // EMA with proper warmup: seeded with the SMA of the first `len` bars, NaN before that.
  // poTrendOk treats NaN as "no filter yet", so short histories are never gated by a half-built EMA(200).
  function computeEma(bars, len) {
    const n = bars.length;
    const ema = new Array(n).fill(NaN);
    if (n === 0 || len <= 0 || n < len) return ema;
    const k = 2 / (len + 1);
    let sum = 0;
    for (let i = 0; i < len; i++) sum += bars[i].c;
    let prev = sum / len;
    ema[len - 1] = prev;
    for (let i = len; i < n; i++) {
      prev = bars[i].c * k + prev * (1 - k);
      ema[i] = prev;
    }
    return ema;
  }

  /**
   * Checks whether timestamp falls inside high-impact US macro release windows (Mon-Fri NY time).
   * @param {number} tMs Epoch ms
   * @returns {string|null} Window label if active, else null
   */
  function isNyNewsWindow(tMs) {
    if (!Number.isFinite(tMs)) return null;
    const pt = getTzParts(tMs, 'America/New_York');
    const dow = new Date(Date.UTC(pt.year, pt.month - 1, pt.day)).getUTCDay();
    if (dow === 0 || dow === 6) return null;
    const mins = pt.hour * 60 + pt.minute;
    if (mins >= 505 && mins <= 525) return 'US Macro 08:30 NY (CPI/NFP/PCE)';
    if (mins >= 835 && mins <= 870) return 'FOMC / Fed 14:00 NY';
    return null;
  }

  /**
   * Computes per-bar volatility spike score measured in multiples of trailing ATR(14).
   */
  function computeSpikeProfile(bars, atrArr, maxZ = 3.0) {
    const n = bars.length;
    const out = new Array(n);
    const thresh = Number.isFinite(maxZ) && maxZ > 0 ? maxZ : 3.0;
    for (let i = 0; i < n; i++) {
      const b = bars[i];
      const baseAtr = i > 0 && Number.isFinite(atrArr[i - 1]) ? atrArr[i - 1] : atrArr[i];
      if (!Number.isFinite(baseAtr) || baseAtr <= 0) {
        out[i] = { z: 0, rangeAtr: 0, moveAtr: 0, isSpike: false };
        continue;
      }
      const rangeAtr = Math.max(0, b.h - b.l) / baseAtr;
      const moveAtr = i > 0 ? Math.abs(b.c - bars[i - 1].c) / baseAtr : 0;
      const z = Math.max(rangeAtr, moveAtr);
      out[i] = { z, rangeAtr, moveAtr, isSpike: z >= thresh };
    }
    return out;
  }

  /**
   * Run Bandz Po3 Profiler on historical+live bars and correlated peers.
   * @param {Object} params
   * @param {Array}  params.bars       [{t, tc, o, h, l, c, v}]
   * @param {Array}  params.peers      [{name, logo, invert, bars:[{t,o,h,l,c}]}]
   * @param {string} params.assetClass 'crypto' | 'com' | 'fx' | 'idx'
   * @param {string} params.chartTf    '1m'|'3m'|'5m'|'15m'|'30m'|'1h'
   * @param {Object} params.settings   Override subset of DEFAULT_SETTINGS
   * @param {number} params.nowMs      Current epoch ms for live countdowns
   */
  function analyze(params) {
    const bars = Array.isArray(params.bars) ? params.bars : [];
    const peers = Array.isArray(params.peers) ? params.peers : [];
    const assetClass = params.assetClass || 'crypto';
    const chartTf = params.chartTf || '5m';
    const cfg = Object.assign({}, DEFAULT_SETTINGS, params.settings || {});
    const nowMs = Number.isFinite(params.nowMs) ? params.nowMs : Date.now();

    const mintick = Number.isFinite(cfg.mintick) && cfg.mintick > 0 ? cfg.mintick : 0.01;
    const digits = Number.isFinite(cfg.digits) ? cfg.digits : 2;
    const chartSec = tfSeconds(chartTf) || 300;
    const chartMs = chartSec * 1000;
    const chartIsIntraday = chartSec < 86400;

    // Peer count by poDivMode (Dyad=1, Triad=2, Tetrad=3)
    const peerCap = cfg.poDivMode === 'Dyad' ? 1 : cfg.poDivMode === 'Tetrad' ? 3 : 2;
    const activePeers = peers.slice(0, peerCap);
    const poAOn = [0, 1, 2, 3].map(k => Boolean(activePeers[k] && Array.isArray(activePeers[k].bars) && activePeers[k].bars.length > 0));
    const poAInv = [0, 1, 2, 3].map(k => Boolean(activePeers[k] && activePeers[k].invert));
    const poALogos = [0, 1, 2, 3].map(k => activePeers[k] ? (activePeers[k].logo || activePeers[k].name || `p${k + 1}`) : '');
    const poANames = [0, 1, 2, 3].map(k => activePeers[k] ? (activePeers[k].name || `Peer${k + 1}`) : '');
    const poConfData = poAOn.some(Boolean);

    // Build peer lookup maps by bar open timestamp t
    const peerMaps = activePeers.map(p => {
      const m = new Map();
      for (let i = 0; i < p.bars.length; i++) {
        m.set(p.bars[i].t, p.bars[i]);
      }
      return m;
    });

    // Lane TF resolution
    const poTf1 = cfg.poAutoHtf ? poAutoLaneTf(1, chartTf, cfg.poPreset) : cfg.poL1Tf;
    const poTf2 = cfg.poAutoHtf ? poAutoLaneTf(2, chartTf, cfg.poPreset) : cfg.poL2Tf;
    const poTf3 = cfg.poAutoHtf ? poAutoLaneTf(3, chartTf, cfg.poPreset) : cfg.poL3Tf;
    const poN1 = cfg.poAutoCount ? 8 : cfg.poL1N;
    const poN2 = cfg.poAutoCount ? 6 : cfg.poL2N;
    const poN3 = cfg.poAutoCount ? 3 : cfg.poL3N;

    const poLaneOk1 = Boolean(cfg.poL1On && poTfValid(poTf1, chartTf));
    const poLaneOk2 = Boolean(cfg.poL2On && poTfValid(poTf2, chartTf));
    const poLaneOk3 = Boolean(cfg.poL3On && poTfValid(poTf3, chartTf));

    const poLanes = [
      { cs: [], tf: poTf1, count: poN1, active: poLaneOk1 },
      { cs: [], tf: poTf2, count: poN2, active: poLaneOk2 },
      { cs: [], tf: poTf3, count: poN3, active: poLaneOk3 }
    ];

    function pickSource() {
      if (cfg.poSourceSel === 'HTF 1') return poLaneOk1 ? 1 : 0;
      if (cfg.poSourceSel === 'HTF 2') return poLaneOk2 ? 2 : 0;
      if (cfg.poSourceSel === 'HTF 3') return poLaneOk3 ? 3 : 0;
      if (poLaneOk1 && tfSeconds(poTf1) / chartSec >= 12.0) return 1;
      if (poLaneOk2 && tfSeconds(poTf2) / chartSec >= 12.0) return 2;
      if (poLaneOk3 && tfSeconds(poTf3) / chartSec >= 12.0) return 3;
      if (poLaneOk3) return 3;
      if (poLaneOk2) return 2;
      if (poLaneOk1) return 1;
      return 0;
    }

    const poSrcNo = pickSource();
    const poSrcLane = poLanes[Math.max(poSrcNo, 1) - 1];
    const poSrcOk = poSrcNo > 0 && poSrcLane.active;

    // SMT Lanes: 15, 30, 60, 90, 240, 360, 1D
    const smtTfs = ['15', '30', '60', '90', '240', '360', '1D'];
    const smtToggles = [cfg.poSt1On, cfg.poSt2On, cfg.poSt3On, cfg.poSt4On, cfg.poSt5On, cfg.poSt6On, cfg.poSt7On];
    const poSmtLanes = smtTfs.map((tf, idx) => {
      let ok = Boolean(cfg.po3ShowSmt && smtToggles[idx] && poTfValid(tf, chartTf));
      if (ok) {
        const ratio = tfSeconds(tf) / chartSec;
        ok = ratio >= cfg.poSmtMinRatio && ratio <= cfg.poSmtMaxRatio;
      }
      return { cs: [], tf, count: cfg.poSmtLookback + 2, active: ok };
    });

    const poVOpenOwn = poTfValid(cfg.poVOpenTfIn, chartTf);
    const poSeqSlot = cfg.poSeqCisdTf === '3m' && chartSec < 180 ? 1 : cfg.poSeqCisdTf === '5m' && chartSec < 300 ? 2 : 0;

    // State containers
    const poRecs = [];
    const poSmtMarks = [];
    const poCisds = [];
    const poOpens = [];
    const poLiqs = [];
    const poEFvgs = [];
    const poTrades = [];
    const signalMarkers = []; // For chart markers (CISD, CISD ORD, C3, C4)
    const alertLog = [];      // Chronological event log

    // CISD tracking
    let poBearRunFirst = NaN, poBearRunLast = NaN, poBearRunBar = NaN, poBearRunLen = 0;
    let poBullRunFirst = NaN, poBullRunLast = NaN, poBullRunBar = NaN, poBullRunLen = 0;

    // Aggregated 3m / 5m CISD
    const makeAgg = tf => ({
      tf, o: NaN, h: NaN, l: NaN, c: NaN, startBar: NaN, has: false, doneBar: NaN,
      prevDir: 0, bearFirst: NaN, bearLast: NaN, bearBar: NaN, bearLen: 0,
      bullFirst: NaN, bullLast: NaN, bullBar: NaN, bullLen: 0, hitLvl: NaN, hitStart: NaN
    });
    const poAgg3 = makeAgg('3');
    const poAgg5 = makeAgg('5');
    const poAgg3On = chartIsIntraday && chartSec < 180;
    const poAgg5On = chartIsIntraday && chartSec < 300;

    // Key levels
    let poDayHi = NaN, poDayLo = NaN, poDayHiT = NaN, poDayLoT = NaN;
    let poPdh = NaN, poPdl = NaN, poPdhT = NaN, poPdlT = NaN;
    let poDayOpen = NaN, poDayOpenT = NaN, poWkOpen = NaN, poWkOpenT = NaN;
    let poSrcOpenBar = NaN, poSrcOpenTime = NaN, poSrcOpenPrice = NaN;

    const poCoUseAuto = cfg.poCoAuto && (assetClass === 'crypto' || assetClass === 'fx' || assetClass === 'com');
    const poCoSess = poCoUseAuto
      ? (assetClass === 'crypto'
        ? ['0000-0001', '0300-0301', '0930-0931', '1000-1001', '2000-2001']
        : ['0000-0001', '0300-0301', '0800-0801', '0830-0831', '0930-0931'])
      : [cfg.poCo1, cfg.poCo2, cfg.poCo3, cfg.poCo4, cfg.poCo5];
    const poCoOn = poCoUseAuto
      ? [true, true, true, true, true]
      : [cfg.poCo1On, cfg.poCo2On, cfg.poCo3On, cfg.poCo4On, cfg.poCo5On];
    const poCoP = new Array(5).fill(NaN);
    const poCoT = new Array(5).fill(NaN);

    const atrArr = computeAtr14(bars);
    const ema200Arr = cfg.poTrendFilter === 'EMA200' ? computeEma(bars, 200) : null;
    const spikeMaxZ = Number.isFinite(cfg.poSpikeMaxZ) && cfg.poSpikeMaxZ > 0 ? cfg.poSpikeMaxZ : 3.0;
    const spikeArr = computeSpikeProfile(bars, atrArr, spikeMaxZ);

    function poTrendOk(side, barIdx) {
      if (!ema200Arr || barIdx < 0 || barIdx >= bars.length) return true;
      const ev = ema200Arr[barIdx];
      if (!Number.isFinite(ev)) return true;
      return side === 1 ? bars[barIdx].c >= ev : bars[barIdx].c <= ev;
    }

    function isRecentSpikeAt(barIdx, lookback = 2) {
      for (let k = 0; k < lookback; k++) {
        const idx = barIdx - k;
        if (idx >= 0 && idx < spikeArr.length && spikeArr[idx].isSpike) return true;
      }
      return false;
    }

    function poSpikeNewsOk(barIdx, barT) {
      if (cfg.poSpikeFilter && isRecentSpikeAt(barIdx, 2)) return false;
      if (cfg.poNewsGuard && isNyNewsWindow(barT)) return false;
      return true;
    }

    // Helper functions operating over current bar state
    function getPeerOhlc(barT) {
      const poSO = [NaN, NaN, NaN, NaN];
      const poSH = [NaN, NaN, NaN, NaN];
      const poSL = [NaN, NaN, NaN, NaN];
      const poSC = [NaN, NaN, NaN, NaN];
      const poSOk = [false, false, false, false];
      for (let k = 0; k < 4; k++) {
        if (!poAOn[k] || !peerMaps[k]) continue;
        const pb = peerMaps[k].get(barT);
        if (pb && Number.isFinite(pb.o) && Number.isFinite(pb.h) && Number.isFinite(pb.l) && Number.isFinite(pb.c)) {
          poSO[k] = pb.o;
          poSH[k] = pb.h;
          poSL[k] = pb.l;
          poSC[k] = pb.c;
          poSOk[k] = true;
        }
      }
      return { poSO, poSH, poSL, poSC, poSOk };
    }

    function ingestCandle(lane, isNew, barIdx, b, peerData) {
      if (!lane.active) return;
      const n = lane.cs.length;
      const opened = n > 0 && lane.cs[n - 1].startTime === b.t;
      if (isNew && !opened) {
        const cd = {
          o: b.o, h: b.h, l: b.l, c: b.c,
          startBar: barIdx, startTime: b.t, hiBar: barIdx, loBar: barIdx,
          ao: peerData.poSO.slice(),
          ah: peerData.poSH.slice(),
          al: peerData.poSL.slice(),
          ac: peerData.poSC.slice(),
          ok: peerData.poSOk.slice()
        };
        lane.cs.push(cd);
        while (lane.cs.length > 24) lane.cs.shift();
      } else if (n > 0) {
        const cd = lane.cs[n - 1];
        if (b.h > cd.h) { cd.h = b.h; cd.hiBar = barIdx; }
        if (b.l < cd.l) { cd.l = b.l; cd.loBar = barIdx; }
        cd.c = b.c;
        for (let k = 0; k < 4; k++) {
          if (peerData.poSOk[k]) {
            if (cd.ok[k]) {
              cd.ah[k] = Math.max(cd.ah[k], peerData.poSH[k]);
              cd.al[k] = Math.min(cd.al[k], peerData.poSL[k]);
              cd.ac[k] = peerData.poSC[k];
            } else {
              cd.ao[k] = peerData.poSO[k];
              cd.ah[k] = peerData.poSH[k];
              cd.al[k] = peerData.poSL[k];
              cd.ac[k] = peerData.poSC[k];
              cd.ok[k] = true;
            }
          }
        }
      }
    }

    function poPspFlag(cd) {
      const d = poDir(cd.o, cd.c);
      let valid = 0, differ = 0;
      for (let k = 0; k < 4; k++) {
        if (poAOn[k] && cd.ok[k]) {
          valid += 1;
          const dk = poDir(cd.ao[k], cd.ac[k]) * (poAInv[k] ? -1 : 1);
          if (dk !== d && dk !== 0 && d !== 0) differ += 1;
        }
      }
      if (valid <= 0) return false;
      return cfg.poPspAll ? differ === valid : differ > 0;
    }

    function poEvalSide(cs, side) {
      const res = { side, i1: NaN, i2: NaN, phase: 0, closedIn: false, twoSided: false, alive: false };
      const n = cs.length;
      if (n >= 2) {
        for (let back = 0; back <= 2; back++) {
          const i2 = n - 1 - back;
          if (i2 >= 1 && !res.alive) {
            const c1 = cs[i2 - 1];
            const c2 = cs[i2];
            const isLive = i2 === n - 1;
            const openInside = c2.o <= c1.h && c2.o >= c1.l;
            const hiSw = c2.h > c1.h;
            const loSw = c2.l < c1.l;
            const closedIn = c2.c < c1.h && c2.c > c1.l;
            const sweptThis = side === -1 ? hiSw : loSw;
            const sweptOther = side === -1 ? loSw : hiSw;
            const c1r = c1.h - c1.l;
            const swDepth = side === -1 ? c2.h - c1.h : c1.l - c2.l;
            const deepEnough = c1r > 0 && swDepth >= c1r * cfg.poC2MinSweep / 100.0;
            if (openInside && sweptThis && deepEnough && (isLive || !cfg.poReqC2In || closedIn)) {
              let survives = true;
              if (i2 < n - 1) {
                for (let j = i2 + 1; j < n; j++) {
                  const cj = cs[j];
                  if (side === -1 && cj.h > c2.h) survives = false;
                  if (side === 1 && cj.l < c2.l) survives = false;
                }
              }
              if (survives && cfg.poReqC3Dir && i2 < n - 2) {
                const c3x = cs[i2 + 1];
                survives = side === -1 ? c3x.c < c2.c : c3x.c > c2.c;
              }
              if (survives) {
                res.i1 = i2 - 1;
                res.i2 = i2;
                res.phase = back + 2;
                res.closedIn = closedIn;
                res.twoSided = sweptOther;
                res.alive = true;
              }
            }
          }
        }
      }
      return res;
    }

    function poFindRec(side, c2Start) {
      for (let i = 0; i < poRecs.length; i++) {
        if (poRecs[i].side === side && poRecs[i].c2StartBar === c2Start) return i;
      }
      return -1;
    }

    function poOtherSideAlive(rc) {
      for (let i = 0; i < poRecs.length; i++) {
        const o = poRecs[i];
        if (o.side === -rc.side && o.c2StartBar === rc.c2StartBar && o.alive) return true;
      }
      return false;
    }

    function poSyncRecs(lane, sq, barT) {
      let curC2 = NaN;
      if (sq.alive) {
        const c1 = lane.cs[sq.i1];
        const c2 = lane.cs[sq.i2];
        curC2 = c2.startBar;
        const found = poFindRec(sq.side, c2.startBar);
        let rc;
        if (found >= 0) {
          rc = poRecs[found];
        } else {
          rc = {
            side: sq.side,
            c1StartBar: NaN, c1ExtBar: NaN, c1Level: NaN,
            c2StartBar: NaN, c2StartTime: NaN, c2Open: NaN, c2Wick: NaN, c2ExtBar: NaN,
            c3StartBar: NaN, c3StartTime: NaN, c4StartTime: NaN, endTime: NaN,
            maxPhase: 0, alive: false, twoSided: false, psp: false, smt: false,
            c1Hi: NaN, c1Lo: NaN, spot3Dead: false, spot4Dead: false, dispFvg: false,
            mcBar: [NaN, NaN, NaN], mcStart: [NaN, NaN, NaN], mcLvl: [NaN, NaN, NaN],
            c2Close: NaN, c2Rng: NaN, c3Open: NaN, c3Wick: NaN, c3Close: NaN, c3Rng: NaN,
            cisdBar: NaN, cisdStartBar: NaN, cisdLevel: NaN, cisdTime: NaN, cisdBrokeT: NaN,
            alertCisd: false, alertC3: false, alertC4: false, cisdTried: false,
            c3LeftBar: NaN, c4LeftBar: NaN, sigC3T: NaN, sigC4T: NaN
          };
          poRecs.push(rc);
          while (poRecs.length > 10) poRecs.shift();
        }
        rc.c1StartBar = c1.startBar;
        rc.c1ExtBar = sq.side === -1 ? c1.hiBar : c1.loBar;
        rc.c1Level = sq.side === -1 ? c1.h : c1.l;
        rc.c1Hi = c1.h;
        rc.c1Lo = c1.l;
        rc.c2StartBar = c2.startBar;
        rc.c2StartTime = c2.startTime;
        rc.c2Open = c2.o;
        rc.c2Wick = sq.side === -1 ? c2.h : c2.l;
        rc.c2ExtBar = sq.side === -1 ? c2.hiBar : c2.loBar;
        rc.twoSided = sq.twoSided;
        rc.maxPhase = Math.max(rc.maxPhase, sq.phase);
        rc.alive = true;
        rc.c2Close = c2.c;
        rc.c2Rng = c2.h - c2.l;
        if (!Number.isNaN(rc.cisdBar) && rc.cisdBar <= rc.c2ExtBar) {
          rc.cisdBar = NaN; rc.cisdStartBar = NaN; rc.cisdLevel = NaN; rc.cisdTime = NaN; rc.cisdBrokeT = NaN;
        }
        for (let k = 0; k < 3; k++) {
          const mb = rc.mcBar[k];
          if (!Number.isNaN(mb) && mb <= rc.c2ExtBar) {
            rc.mcBar[k] = NaN; rc.mcStart[k] = NaN; rc.mcLvl[k] = NaN;
          }
        }
        if (sq.phase >= 3) {
          const c3 = lane.cs[sq.i2 + 1];
          rc.c3StartBar = c3.startBar;
          rc.c3StartTime = c3.startTime;
          rc.c3Open = c3.o;
          rc.c3Wick = sq.side === -1 ? c3.h : c3.l;
          rc.c3Close = c3.c;
          rc.c3Rng = c3.h - c3.l;
        }
        if (sq.phase >= 4) {
          const c4 = lane.cs[sq.i2 + 2];
          rc.c4StartTime = c4.startTime;
        }
        rc.psp = poPspFlag(c2);
      }
      for (let i = 0; i < poRecs.length; i++) {
        const r1 = poRecs[i];
        if (r1.side === sq.side) {
          const nowAlive = sq.alive && r1.c2StartBar === curC2;
          if (r1.alive && !nowAlive) r1.endTime = barT;
          r1.alive = nowAlive;
        }
      }
    }

    function poSpotZone(rc, which) {
      let a = NaN, b = NaN;
      if (cfg.poTSpotMode === 'Close → range %') {
        const cl = which === 3 ? rc.c2Close : rc.c3Close;
        const rg = which === 3 ? rc.c2Rng : rc.c3Rng;
        const pct = which === 3 ? cfg.poT50 : cfg.poT25;
        if (Number.isFinite(cl) && Number.isFinite(rg)) {
          a = cl;
          b = cl - rc.side * rg * pct / 100.0;
        }
      } else {
        const op = which === 3 ? rc.c2Open : rc.c3Open;
        const wk = which === 3 ? rc.c2Wick : rc.c3Wick;
        if (Number.isFinite(op) && Number.isFinite(wk)) {
          a = op;
          b = op + (wk - op) * (which === 3 ? cfg.poT50 : cfg.poT25) / 100.0;
        }
      }
      return [Math.max(a, b), Math.min(a, b)];
    }

    function poSpotOk(rc) {
      const cisd = !Number.isNaN(rc.cisdBar);
      const conf = rc.smt || rc.psp;
      let ok = true;
      if (cfg.poSpotStrict === 'Calibrated') {
        ok = cisd && (!poConfData || conf);
      } else if (cfg.poSpotStrict === 'Easy') {
        ok = cisd || rc.smt;
      } else if (cfg.poSpotStrict === 'Medium') {
        ok = cisd && rc.smt;
      } else if (cfg.poSpotStrict === 'Hard') {
        ok = cisd && rc.smt && rc.psp;
      } else if (cfg.poSpotStrict === 'Max') {
        const rng = rc.c1Hi - rc.c1Lo;
        const eq = (rc.c1Hi + rc.c1Lo) / 2.0;
        const strong = rc.side === 1 ? rc.c2Close > eq : rc.c2Close < eq;
        const depth = rc.side === 1 ? rc.c1Lo - rc.c2Wick : rc.c2Wick - rc.c1Hi;
        const deep = rng > 0 && depth >= rng * 0.1;
        ok = cisd && rc.smt && rc.psp && strong && deep && !rc.twoSided;
      }
      if (ok && cfg.poReqC2In && rc.maxPhase >= 3 && Number.isFinite(rc.c2Close)) {
        ok = rc.c2Close < rc.c1Hi && rc.c2Close > rc.c1Lo;
      }
      if (ok && cfg.poReqC3Dir && rc.maxPhase >= 4 && Number.isFinite(rc.c3Close) && Number.isFinite(rc.c2Close)) {
        ok = rc.side === 1 ? rc.c3Close > rc.c2Close : rc.c3Close < rc.c2Close;
      }
      return ok;
    }

    function poLevelUsed(arr, lvl) {
      for (let i = 0; i < arr.length; i++) {
        if (Math.abs(arr[i] - lvl) <= mintick * 2) return true;
      }
      return false;
    }

    function poUpsertSmt(laneNo, dir, refStart, curStart, refLevel, curLevel, refBar, curBar, who, isSsmt, barIdx) {
      let idx = -1;
      for (let i = 0; i < poSmtMarks.length; i++) {
        const m0 = poSmtMarks[i];
        if (m0.lane === laneNo && m0.dir === dir && m0.refStart === refStart && m0.curStart === curStart && m0.ssmt === isSsmt) {
          idx = i;
          break;
        }
      }
      let m;
      if (idx >= 0) {
        m = poSmtMarks[idx];
      } else {
        m = { lane: laneNo, dir, refStart, curStart, madeBar: barIdx };
        poSmtMarks.push(m);
      }
      m.refLevel = refLevel;
      m.curLevel = curLevel;
      m.refBar = refBar;
      m.curBar = curBar;
      m.who = who;
      m.ssmt = isSsmt;
      m.seenBar = barIdx;
    }

    function poScanSmtDir(ln, no, qLane, dir, barIdx) {
      const n = ln.cs.length;
      let found = 0;
      const usedLv = [];
      const cur = ln.cs[n - 1];
      const rFirst = n - 2;
      const rLast = Math.max(0, n - 1 - cfg.poSmtLookback);
      for (let r = rFirst; r >= rLast; r--) {
        const rf = ln.cs[r];
        if (found < 2) {
          let untouched = true;
          if (r < n - 2) {
            for (let j = r + 1; j <= n - 2; j++) {
              const mj = ln.cs[j];
              if (dir === -1 && mj.h >= rf.h) untouched = false;
              if (dir === 1 && mj.l <= rf.l) untouched = false;
            }
          }
          if (untouched) {
            const chartTook = dir === -1 ? cur.h > rf.h : cur.l < rf.l;
            let valid = 0, diverging = 0, who = '';
            for (let k = 0; k < 4; k++) {
              if (poAOn[k] && rf.ok[k] && cur.ok[k]) {
                valid += 1;
                const inv = poAInv[k];
                let assetTook = false;
                if (dir === -1) {
                  assetTook = inv ? cur.al[k] < rf.al[k] : cur.ah[k] > rf.ah[k];
                } else {
                  assetTook = inv ? cur.ah[k] > rf.ah[k] : cur.al[k] < rf.al[k];
                }
                if (assetTook !== chartTook) {
                  diverging += 1;
                  who += (who.length > 0 ? '+' : '') + poALogos[k];
                }
              }
            }
            const diverged = valid > 0 && (cfg.poSmtAll ? diverging === valid : diverging > 0);
            const refLv = dir === -1 ? rf.h : rf.l;
            if (diverged && !poLevelUsed(usedLv, refLv)) {
              found += 1;
              usedLv.push(refLv);
              const asSsmt = qLane && r === n - 2;
              poUpsertSmt(no, dir, rf.startBar, cur.startBar, refLv, dir === -1 ? cur.h : cur.l, dir === -1 ? rf.hiBar : rf.loBar, dir === -1 ? cur.hiBar : cur.loBar, who, asSsmt, barIdx);
            }
          }
        }
      }
    }

    function poCleanSmt(barIdx, b) {
      for (let i = poSmtMarks.length - 1; i >= 0; i--) {
        const m = poSmtMarks[i];
        const ln = poSmtLanes[m.lane - 1];
        const n = ln.cs.length;
        let drop = false;
        if (n === 0 || !ln.active) {
          drop = true;
        } else {
          const lastC = ln.cs[n - 1];
          const oldestStart = ln.cs[Math.max(0, n - ln.count)].startBar;
          const live = m.curStart === lastC.startBar;
          const hiEnd = Math.max(m.refLevel, m.curLevel);
          const loEnd = Math.min(m.refLevel, m.curLevel);
          if (m.refStart < oldestStart) drop = true;
          else if (live && m.seenBar !== barIdx) drop = true;
          else if (!live && m.dir === -1 && b.h > hiEnd) drop = true;
          else if (!live && m.dir === 1 && b.l < loEnd) drop = true;
        }
        if (drop) poSmtMarks.splice(i, 1);
      }
      const nd = poSmtMarks.length;
      if (nd > 1) {
        const dup = new Array(nd).fill(false);
        for (let a = 0; a < nd; a++) {
          const ma = poSmtMarks[a];
          for (let k = 0; k < nd; k++) {
            if (k !== a) {
              const mb = poSmtMarks[k];
              if (mb.dir === ma.dir && mb.refBar === ma.refBar && mb.curBar === ma.curBar &&
                (mb.lane > ma.lane || (mb.lane === ma.lane && mb.ssmt && !ma.ssmt))) {
                dup[a] = true;
              }
            }
          }
        }
        for (let a = nd - 1; a >= 0; a--) {
          if (dup[a]) poSmtMarks.splice(a, 1);
        }
      }
      const cnt = new Array(16).fill(0);
      for (let k = poSmtMarks.length - 1; k >= 0; k--) {
        const mk = poSmtMarks[k];
        const slotK = mk.lane + (mk.ssmt ? 8 : 0);
        cnt[slotK] += 1;
        if (cnt[slotK] > (mk.ssmt ? 2 : cfg.poSmtCycles)) poSmtMarks.splice(k, 1);
      }
      while (poSmtMarks.length > 50) poSmtMarks.shift();
    }

    function poSmtLatest(wantSsmt) {
      let d = 0, ln = 0, best = -1;
      for (let i = 0; i < poSmtMarks.length; i++) {
        const m = poSmtMarks[i];
        if (m.ssmt === wantSsmt && m.curBar > best) {
          best = m.curBar;
          d = m.dir;
          ln = m.lane;
        }
      }
      return { dir: d, lane: ln };
    }

    function poLinkCisd(rc, slot, cBar, cStart, cLvl, cTime) {
      if (Number.isNaN(rc.mcBar[slot])) {
        rc.mcBar[slot] = cBar;
        rc.mcStart[slot] = cStart;
        rc.mcLvl[slot] = cLvl;
      }
      if (slot === poSeqSlot && Number.isNaN(rc.cisdBar)) {
        rc.cisdBar = cBar;
        rc.cisdStartBar = cStart;
        rc.cisdLevel = cLvl;
        rc.cisdTime = cTime;
        rc.cisdBrokeT = NaN;
      }
    }

    function poAggStep(g, isNew, barIdx, b) {
      let res = 0;
      if (isNew && g.has && (Number.isNaN(g.doneBar) || g.doneBar !== barIdx)) {
        g.doneBar = barIdx;
        const d = poDir(g.o, g.c);
        if (d === -1) {
          if (g.prevDir === -1) g.bearLen += 1;
          else { g.bearLen = 1; g.bearFirst = g.o; g.bearBar = g.startBar; }
          g.bearLast = g.o;
        }
        if (d === 1) {
          if (g.prevDir === 1) g.bullLen += 1;
          else { g.bullLen = 1; g.bullFirst = g.o; g.bullBar = g.startBar; }
          g.bullLast = g.o;
        }
        const bearLvl = cfg.poCisdSens === 'Sensitive' ? g.bearLast : g.bearFirst;
        const bullLvl = cfg.poCisdSens === 'Sensitive' ? g.bullLast : g.bullFirst;
        if (d === 1 && Number.isFinite(bearLvl) && g.bearLen >= cfg.poCisdMinRun && g.c > bearLvl && barIdx - g.bearBar <= 600) {
          res = 1;
          g.hitLvl = bearLvl;
          g.hitStart = g.bearBar;
          g.bearFirst = NaN; g.bearLast = NaN; g.bearLen = 0;
        } else if (d === -1 && Number.isFinite(bullLvl) && g.bullLen >= cfg.poCisdMinRun && g.c < bullLvl && barIdx - g.bullBar <= 600) {
          res = -1;
          g.hitLvl = bullLvl;
          g.hitStart = g.bullBar;
          g.bullFirst = NaN; g.bullLast = NaN; g.bullLen = 0;
        }
        g.prevDir = d;
      }
      if (isNew) {
        g.o = b.o; g.h = b.h; g.l = b.l; g.c = b.c;
        g.startBar = barIdx;
        g.has = true;
      } else if (g.has) {
        g.h = Math.max(g.h, b.h);
        g.l = Math.min(g.l, b.l);
        g.c = b.c;
      }
      return res;
    }

    function poOrdCount(side, c2Bar) {
      let cnt = 0;
      for (let i = 0; i < poTrades.length; i++) {
        const q = poTrades[i];
        if (q.side === side && q.c2Bar === c2Bar && q.status !== -2) cnt += 1;
      }
      return cnt;
    }

    function poOrdValidUntil(rc, kind, barT) {
      const secMs = poSrcOk ? tfSeconds(poSrcLane.tf) * 1000 : 0;
      const byBars = barT + chartMs * cfg.poOrdExpire;
      let phaseEnd = NaN;
      if (poSrcOk) {
        if ((kind === 'C4' || rc.maxPhase >= 4) && Number.isFinite(rc.c4StartTime)) {
          phaseEnd = poBucketCloseOf(rc.c4StartTime, poSrcLane.tf, cfg.poTz, cfg.poAnchorH, chartIsIntraday);
        } else if (rc.maxPhase >= 3 && Number.isFinite(rc.c3StartTime)) {
          phaseEnd = poBucketCloseOf(rc.c3StartTime, poSrcLane.tf, cfg.poTz, cfg.poAnchorH, chartIsIntraday);
        } else if (Number.isFinite(rc.c2StartTime)) {
          phaseEnd = poBucketCloseOf(rc.c2StartTime, poSrcLane.tf, cfg.poTz, cfg.poAnchorH, chartIsIntraday) + secMs;
        }
      }
      return Number.isFinite(phaseEnd) ? Math.min(byBars, phaseEnd) : byBars;
    }

    function poZoneEntry(side, top, bot, curClose) {
      let e = (top + bot) / 2.0;
      if (cfg.poOrdEntryMode === 'Market') e = curClose;
      else if (cfg.poOrdEntryMode === 'Near edge') e = side === 1 ? top : bot;
      else if (cfg.poOrdEntryMode === 'Far edge') e = side === 1 ? bot : top;
      if (cfg.poOrdEntryMode !== 'Market') {
        e = side === 1 ? Math.min(e, curClose) : Math.max(e, curClose);
      }
      return e;
    }

    function poMakeTrade(rc, kind, entry0, barIdx, barT, atr14) {
      if (!cfg.poOrdOn || !Number.isFinite(entry0) || !Number.isFinite(rc.c2Wick) || !Number.isFinite(rc.c2Rng)) return null;
      if (!poTrendOk(rc.side, barIdx)) return null;
      if (!poSpikeNewsOk(barIdx, barT)) return null;
      if (poOrdCount(rc.side, rc.c2StartBar) >= cfg.poOrdMaxPer) return null;
      const slip = cfg.poOrdSlip * mintick;
      const market = kind === 'CISD' || cfg.poOrdEntryMode === 'Market';
      const entry = market ? entry0 + rc.side * slip : entry0;
      const buf = rc.c2Rng * cfg.poOrdSlBuf / 100.0 + slip;
      const slRaw = rc.side === 1 ? rc.c2Wick - buf : rc.c2Wick + buf;
      const atrF = cfg.poSlAtrFloor > 0 && Number.isFinite(atr14) ? atr14 * cfg.poSlAtrFloor : 0.0;
      const sl = rc.side === 1 ? Math.min(slRaw, entry - atrF) : Math.max(slRaw, entry + atrF);
      const risk = (entry - sl) * rc.side;
      const riskOk = risk > mintick * 2 && (cfg.poOrdMaxRiskPct <= 0 || risk <= entry * cfg.poOrdMaxRiskPct / 100.0);
      if (!riskOk) return null;

      let tp1 = entry + rc.side * risk * cfg.poOrdTp1Rr;
      const minTpDist = risk * Math.max(0.5, cfg.poOrdMinRr);
      if (cfg.poOrdTp1Mode === 'C1 midpoint') {
        const c1m = (rc.c1Hi + rc.c1Lo) / 2.0;
        if ((c1m - entry) * rc.side >= minTpDist) tp1 = c1m;
      } else if (cfg.poOrdTp1Mode === 'C1 opposite extreme') {
        const c1o = rc.side === 1 ? rc.c1Hi : rc.c1Lo;
        if ((c1o - entry) * rc.side >= minTpDist) tp1 = c1o;
      }

      let tp2 = entry + rc.side * risk * cfg.poOrdTp2Rr;
      if (cfg.poOrdTp2Mode === 'C1 opposite extreme') {
        const c1o2 = rc.side === 1 ? rc.c1Hi : rc.c1Lo;
        if ((c1o2 - tp1) * rc.side > 0) tp2 = c1o2;
      }
      if ((tp2 - tp1) * rc.side <= 0) tp2 = tp1 + rc.side * risk;

      if ((tp1 - entry) * rc.side >= risk * cfg.poOrdMinRr) {
        const tr = {
          id: `po3_${poTrades.length + 1}`,
          side: rc.side,
          kind,
          entry, sl, tp1, tp2,
          sigBar: barIdx,
          sigTime: barT,
          fillBar: NaN,
          fillTime: NaN,
          tp1Bar: NaN,
          tp1Time: NaN,
          endTime: NaN,
          status: 0, // 0 pending, 1 open, 2 TP1 runner at BE, 3 TP2, 4 BE after TP1, -1 SL, -2 cancelled
          c2Bar: rc.c2StartBar,
          expT: poOrdValidUntil(rc, kind, barT),
          deadPrev: false
        };
        poTrades.push(tr);
        while (poTrades.length > 300) poTrades.shift();
        return tr;
      }
      return null;
    }

    function poOrdStep(barIdx, b) {
      for (let i = 0; i < poTrades.length; i++) {
        const t = poTrades[i];
        const bull = t.side === 1;
        if (t.status === 0) {
          const canFill = t.kind === 'CISD' || cfg.poOrdEntryMode === 'Market' || barIdx > t.sigBar;
          const touch = bull ? b.l <= t.entry : b.h >= t.entry;
          const away = bull ? b.h >= t.tp1 : b.l <= t.tp1;
          const stale = barIdx - t.sigBar > cfg.poOrdExpire;
          const expired = Number.isFinite(t.expT) && b.t >= t.expT;
          const slGone = bull ? b.l <= t.sl : b.h >= t.sl;
          let recDead = true;
          const rIdx = poFindRec(t.side, t.c2Bar);
          if (rIdx >= 0) {
            const rq = poRecs[rIdx];
            recDead = !rq.alive || (t.kind === 'C3' && rq.spot3Dead) || (t.kind === 'C4' && rq.spot4Dead);
          }
          const mktNow = (t.kind === 'CISD' || cfg.poOrdEntryMode === 'Market') && t.sigBar === barIdx;
          // A resting limit fills intrabar, before this bar's close is known. Only a death already
          // known at the PREVIOUS close may block the fill (otherwise losing fills are dropped).
          const doFill = canFill && touch && !expired && (mktNow || !t.deadPrev);
          t.deadPrev = recDead;
          if (doFill) {
            t.status = 1;
            t.fillBar = barIdx;
            t.fillTime = b.t;
            if (t.kind !== 'CISD' && cfg.poOrdEntryMode !== 'Market' && (bull ? b.l <= t.sl : b.h >= t.sl)) {
              t.status = -1;
              t.endTime = b.t;
              alertLog.push({ t: b.t, bar: barIdx, kind: 'SL', side: t.side, price: t.sl, text: `${bull ? 'BUY' : 'SELL'} ${t.kind} SL ✗ @ ${fmtPrice(t.sl, digits)}` });
            } else {
              alertLog.push({ t: b.t, bar: barIdx, kind: 'FILL', side: t.side, price: t.entry, text: `${bull ? 'BUY' : 'SELL'} ${t.kind} Filled @ ${fmtPrice(t.entry, digits)}` });
            }
          } else if (away || stale || slGone || recDead || expired) {
            t.status = -2;
            t.endTime = b.t;
          }
        } else if (t.status === 1 && barIdx > t.fillBar) {
          const slHit = bull ? b.l <= t.sl : b.h >= t.sl;
          const tp1Hit = bull ? b.h >= t.tp1 : b.l <= t.tp1;
          const tp2Hit = bull ? b.h >= t.tp2 : b.l <= t.tp2;
          if (slHit) {
            t.status = -1;
            t.endTime = b.t;
            alertLog.push({ t: b.t, bar: barIdx, kind: 'SL', side: t.side, price: t.sl, text: `${bull ? 'BUY' : 'SELL'} ${t.kind} SL ✗ @ ${fmtPrice(t.sl, digits)}` });
          } else if (tp2Hit) {
            t.status = 3;
            if (Number.isNaN(t.tp1Time)) {
              t.tp1Bar = barIdx;
              t.tp1Time = b.t;
            }
            t.endTime = b.t;
            alertLog.push({ t: b.t, bar: barIdx, kind: 'TP2', side: t.side, price: t.tp2, text: `${bull ? 'BUY' : 'SELL'} ${t.kind} TP2 ✓ @ ${fmtPrice(t.tp2, digits)}` });
          } else if (tp1Hit) {
            t.status = 2;
            t.tp1Bar = barIdx;
            t.tp1Time = b.t;
            alertLog.push({ t: b.t, bar: barIdx, kind: 'TP1', side: t.side, price: t.tp1, text: `${bull ? 'BUY' : 'SELL'} ${t.kind} TP1 ✓ (SL → BE)` });
          }
        } else if (t.status === 2 && barIdx > t.tp1Bar) {
          const beHit = bull ? b.l <= t.entry : b.h >= t.entry;
          const tp2Hit2 = bull ? b.h >= t.tp2 : b.l <= t.tp2;
          if (beHit) {
            t.status = 4;
            t.endTime = b.t;
            alertLog.push({ t: b.t, bar: barIdx, kind: 'BE', side: t.side, price: t.entry, text: `${bull ? 'BUY' : 'SELL'} ${t.kind} closed at BE @ ${fmtPrice(t.entry, digits)}` });
          } else if (tp2Hit2) {
            t.status = 3;
            t.endTime = b.t;
            alertLog.push({ t: b.t, bar: barIdx, kind: 'TP2', side: t.side, price: t.tp2, text: `${bull ? 'BUY' : 'SELL'} ${t.kind} TP2 ✓ @ ${fmtPrice(t.tp2, digits)}` });
          }
        }
      }
    }

    // Track previous buckets for change detection
    let prevBk1 = NaN, prevBk2 = NaN, prevBk3 = NaN;
    let prevDayBk = NaN, prevWkBk = NaN;
    let prevSmtBks = new Array(7).fill(NaN);
    let prevVOpenBk = NaN;
    let prevAgg3Bk = NaN, prevAgg5Bk = NaN;

    let poSsmtDir = 0, poSmtDirLive = 0, poSmtLaneLive = 0;
    let poDisp = { side: 0, i1: NaN, i2: NaN, phase: 0, closedIn: false, twoSided: false, alive: false };
    let poPending = false;
    let poSeqBear = { side: -1, i1: NaN, i2: NaN, phase: 0, closedIn: false, twoSided: false, alive: false };
    let poSeqBull = { side: 1, i1: NaN, i2: NaN, phase: 0, closedIn: false, twoSided: false, alive: false };

    function poAllowDir(dir) {
      if (cfg.poSsmtBias === 'Bullish only') return dir === 1;
      if (cfg.poSsmtBias === 'Bearish only') return dir === -1;
      if (cfg.poSsmtBias === 'Auto-Filter') return poSsmtDir === 0 || poSsmtDir === dir;
      return true;
    }

    function poRecVisible(rc) {
      if (rc.side === -1 && cfg.poProfileBias === 'Bullish only') return false;
      if (rc.side === 1 && cfg.poProfileBias === 'Bearish only') return false;
      if (rc.alive && !poAllowDir(rc.side)) return false;
      if (cfg.poPspOnly && !rc.psp) return false;
      if (rc.twoSided && cfg.poSeqGate === 'Wait for xC2') {
        return rc.alive ? !poOtherSideAlive(rc) : rc.maxPhase >= 4;
      }
      return true;
    }

    function poCisdOrdReady(rc, barIdx) {
      let ok = cfg.poOrdCisd && rc.alertCisd && !rc.cisdTried && Number.isNaN(rc.cisdBrokeT) && rc.alive && !Number.isNaN(rc.cisdBar);
      if (ok) ok = poRecVisible(rc);
      if (ok) {
        if (cfg.poOrdCisdWait) {
          ok = rc.maxPhase >= 3 && !Number.isNaN(rc.c3StartBar) && (barIdx - Math.max(rc.c3StartBar, rc.cisdBar) <= cfg.poOrdLate);
        } else {
          ok = barIdx - rc.cisdBar <= cfg.poOrdLate;
        }
      }
      if (ok && cfg.poOrdGate) ok = poSpotOk(rc);
      return ok;
    }

    // ── Main bar-by-bar execution loop ──────────────────────────────────────
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      const isLast = i === bars.length - 1;
      // Treat the final bar as confirmed once its close timestamp has passed or exchange WS flagged closed
      const barCloseT = Number.isFinite(b.tc) ? b.tc : (b.t + chartMs - 1);
      const isConfirmed = !isLast || Boolean(params.lastBarConfirmed) || Boolean(b.closed) || nowMs > barCloseT;
      const peerData = getPeerOhlc(b.t);

      // Lane buckets
      const sec1 = tfSeconds(poTf1);
      const sec2 = tfSeconds(poTf2);
      const sec3 = tfSeconds(poTf3);
      const bk1 = !poLaneOk1 ? NaN : (chartIsIntraday && sec1 < 86400) ? poBucket(b.t, poTf1, cfg.poTz, cfg.poAnchorH) : utcBucket(b.t, sec1);
      const bk2 = !poLaneOk2 ? NaN : (chartIsIntraday && sec2 < 86400) ? poBucket(b.t, poTf2, cfg.poTz, cfg.poAnchorH) : utcBucket(b.t, sec2);
      const bk3 = !poLaneOk3 ? NaN : (chartIsIntraday && sec3 < 86400) ? poBucket(b.t, poTf3, cfg.poTz, cfg.poAnchorH) : utcBucket(b.t, sec3);

      const poNew1 = poLaneOk1 && (Number.isNaN(prevBk1) || bk1 !== prevBk1);
      const poNew2 = poLaneOk2 && (Number.isNaN(prevBk2) || bk2 !== prevBk2);
      const poNew3 = poLaneOk3 && (Number.isNaN(prevBk3) || bk3 !== prevBk3);

      prevBk1 = bk1;
      prevBk2 = bk2;
      prevBk3 = bk3;

      ingestCandle(poLanes[0], poNew1, i, b, peerData);
      ingestCandle(poLanes[1], poNew2, i, b, peerData);
      ingestCandle(poLanes[2], poNew3, i, b, peerData);

      // HTF Liquidity scan
      const newFlags = [poNew1, poNew2, poNew3];
      for (let lnNo = 1; lnNo <= 3; lnNo++) {
        const ln = poLanes[lnNo - 1];
        const nl = ln.cs.length;
        if (newFlags[lnNo - 1] && ln.active && nl >= 4) {
          const ca = ln.cs[nl - 4], cc = ln.cs[nl - 3], cb = ln.cs[nl - 2];
          if (cc.h > ca.h && cc.h > cb.h) {
            const tHi = bars[cc.hiBar] ? bars[cc.hiBar].t : cc.startTime;
            if (!poLiqs.some(q => q.lane === lnNo && q.hi && q.t === tHi)) {
              poLiqs.push({ lane: lnNo, hi: true, level: cc.h, t: tHi, sweptT: NaN });
              while (poLiqs.length > 40) poLiqs.shift();
            }
          }
          if (cc.l < ca.l && cc.l < cb.l) {
            const tLo = bars[cc.loBar] ? bars[cc.loBar].t : cc.startTime;
            if (!poLiqs.some(q => q.lane === lnNo && !q.hi && q.t === tLo)) {
              poLiqs.push({ lane: lnNo, hi: false, level: cc.l, t: tLo, sweptT: NaN });
              while (poLiqs.length > 40) poLiqs.shift();
            }
          }
        }
      }
      for (let qi = 0; qi < poLiqs.length; qi++) {
        const q = poLiqs[qi];
        if (Number.isNaN(q.sweptT) && b.t > q.t && (q.hi ? b.h > q.level : b.l < q.level)) {
          q.sweptT = b.t;
        }
      }

      // Po3 sequence evaluation
      poSeqBear = { side: -1, i1: NaN, i2: NaN, phase: 0, closedIn: false, twoSided: false, alive: false };
      poSeqBull = { side: 1, i1: NaN, i2: NaN, phase: 0, closedIn: false, twoSided: false, alive: false };
      if (poSrcOk) {
        poSeqBear = poEvalSide(poSrcLane.cs, -1);
        poSeqBull = poEvalSide(poSrcLane.cs, 1);
        if (poSeqBear.alive && poSeqBull.alive && poSeqBear.i2 !== poSeqBull.i2) {
          const hiSq = poSeqBear.i2 > poSeqBull.i2 ? poSeqBear : poSeqBull;
          const loSq = poSeqBear.i2 > poSeqBull.i2 ? poSeqBull : poSeqBear;
          if (hiSq.i2 <= loSq.i2 + 2) hiSq.alive = false;
        }
        poSyncRecs(poSrcLane, poSeqBear, b.t);
        poSyncRecs(poSrcLane, poSeqBull, b.t);
      } else {
        for (let r = 0; r < poRecs.length; r++) {
          if (poRecs[r].alive) poRecs[r].endTime = b.t;
          poRecs[r].alive = false;
        }
      }

      // SMT / SSMT Lanes
      if (cfg.po3ShowSmt) {
        for (let slIdx = 0; slIdx < 7; slIdx++) {
          const sl = poSmtLanes[slIdx];
          if (!sl.active) continue;
          const tf = sl.tf;
          const useAnch = chartIsIntraday && (tf === '90' || tf === '240' || tf === '360');
          const curBk = useAnch ? poBucket(b.t, tf, cfg.poTz, cfg.poAnchorH) : Math.floor(b.t / (tfSeconds(tf) * 1000));
          const isNew = Number.isNaN(prevSmtBks[slIdx]) || curBk !== prevSmtBks[slIdx];
          prevSmtBks[slIdx] = curBk;
          ingestCandle(sl, isNew, i, b, peerData);
          if (sl.cs.length >= 2) {
            const qLane = cfg.poSsmtOn && poIsQuarterTf(sl.tf);
            poScanSmtDir(sl, slIdx + 1, qLane, -1, i);
            poScanSmtDir(sl, slIdx + 1, qLane, 1, i);
          }
        }
        poCleanSmt(i, b);
        poSsmtDir = poSmtLatest(true).dir;
        const smtLive = poSmtLatest(false);
        poSmtDirLive = smtLive.dir;
        poSmtLaneLive = smtLive.lane;
      } else {
        poSmtMarks.length = 0;
        poSsmtDir = 0; poSmtDirLive = 0; poSmtLaneLive = 0;
      }

      // Active visible sequence selection
      const poBearVis = poSeqBear.alive && cfg.poProfileBias !== 'Bullish only' && poAllowDir(-1);
      const poBullVis = poSeqBull.alive && cfg.poProfileBias !== 'Bearish only' && poAllowDir(1);
      poPending = false;
      poDisp = { side: 0, i1: NaN, i2: NaN, phase: 0, closedIn: false, twoSided: false, alive: false };
      if (poBearVis && poBullVis) {
        if (poSeqBear.i2 === poSeqBull.i2) {
          if (cfg.poSeqGate === 'Immediate') poDisp = poSeqBear;
          else poPending = true;
        } else {
          poDisp = poSeqBear.i2 > poSeqBull.i2 ? poSeqBear : poSeqBull;
        }
      } else if (poBearVis) {
        poDisp = poSeqBear;
      } else if (poBullVis) {
        poDisp = poSeqBull;
      }

      // Chart CISD (on confirmed bar close)
      let poCisdNewBull = false, poCisdNewBear = false;
      if (isConfirmed) {
        const prevB = i > 0 ? bars[i - 1] : null;
        if (b.c < b.o) {
          if (prevB && prevB.c < prevB.o) poBearRunLen += 1;
          else { poBearRunLen = 1; poBearRunFirst = b.o; poBearRunBar = i; }
          poBearRunLast = b.o;
        }
        if (b.c > b.o) {
          if (prevB && prevB.c > prevB.o) poBullRunLen += 1;
          else { poBullRunLen = 1; poBullRunFirst = b.o; poBullRunBar = i; }
          poBullRunLast = b.o;
        }
        if (cfg.poCisdFilterInv) {
          for (let ci = poCisds.length - 1; ci >= 0; ci--) {
            const cz = poCisds[ci];
            if (cz.confirmBar !== i && (cz.bull ? b.c < cz.level : b.c > cz.level)) {
              poCisds.splice(ci, 1);
            }
          }
        }
        const poBearLvl = cfg.poCisdSens === 'Sensitive' ? poBearRunLast : poBearRunFirst;
        if (b.c > b.o && Number.isFinite(poBearLvl) && poBearRunLen >= cfg.poCisdMinRun && b.c > poBearLvl &&
          (i - poBearRunBar) <= 60 && !poCisds.some(cz => cz.bull && cz.confirmBar === i)) {
          poCisds.push({ bull: true, startBar: poBearRunBar, level: poBearLvl, confirmBar: i, time: b.t });
          poCisdNewBull = true;
          poBearRunFirst = NaN; poBearRunLast = NaN; poBearRunLen = 0;
        }
        const poBullLvl = cfg.poCisdSens === 'Sensitive' ? poBullRunLast : poBullRunFirst;
        if (b.c < b.o && Number.isFinite(poBullLvl) && poBullRunLen >= cfg.poCisdMinRun && b.c < poBullLvl &&
          (i - poBullRunBar) <= 60 && !poCisds.some(cz => !cz.bull && cz.confirmBar === i)) {
          poCisds.push({ bull: false, startBar: poBullRunBar, level: poBullLvl, confirmBar: i, time: b.t });
          poCisdNewBear = true;
          poBullRunFirst = NaN; poBullRunLast = NaN; poBullRunLen = 0;
        }
        while (poCisds.length > cfg.poCisdMax) poCisds.shift();
      }

      if ((poCisdNewBull || poCisdNewBear) && poRecs.length > 0) {
        const nc = poCisds[poCisds.length - 1];
        const ncSide = nc.bull ? 1 : -1;
        for (let r = 0; r < poRecs.length; r++) {
          const rc = poRecs[r];
          if (rc.alive && rc.side === ncSide && !Number.isNaN(rc.c2ExtBar) && i > rc.c2ExtBar) {
            poLinkCisd(rc, 0, i, nc.startBar, nc.level, b.t);
          }
        }
      }

      // Check CISD break & SMT inside C2 & T-Spot kills & Displacement
      const srcSec = poSrcOk ? tfSeconds(poSrcLane.tf) : NaN;
      for (let r = 0; r < poRecs.length; r++) {
        const rc = poRecs[r];
        if (!Number.isNaN(rc.cisdBar) && Number.isNaN(rc.cisdBrokeT) && i > rc.cisdBar) {
          if (rc.side === 1 ? b.c < rc.cisdLevel : b.c > rc.cisdLevel) rc.cisdBrokeT = b.t;
        }
        if (!rc.smt && rc.alive && Number.isFinite(srcSec) && poSmtMarks.length > 0) {
          for (let j = 0; j < poSmtMarks.length; j++) {
            const m = poSmtMarks[j];
            const inC2 = m.curBar >= rc.c2StartBar && (Number.isNaN(rc.c3StartBar) || m.curBar < rc.c3StartBar);
            if (m.dir === rc.side && inC2 && tfSeconds(poSmtLanes[m.lane - 1].tf) <= srcSec) {
              rc.smt = true;
            }
          }
        }
        if (cfg.poSpotStrict !== 'Open') {
          if (rc.maxPhase >= 3 && !rc.spot3Dead && Number.isFinite(rc.c3StartTime) && b.t >= rc.c3StartTime) {
            const [t3, b3] = poSpotZone(rc, 3);
            if (Number.isFinite(t3) && (rc.side === 1 ? b.c < b3 : b.c > t3)) rc.spot3Dead = true;
          }
          if (rc.maxPhase >= 4 && !rc.spot4Dead && Number.isFinite(rc.c4StartTime) && b.t >= rc.c4StartTime) {
            const [t4, b4] = poSpotZone(rc, 4);
            if (Number.isFinite(t4) && (rc.side === 1 ? b.c < b4 : b.c > t4)) rc.spot4Dead = true;
          }
        }
        if (isConfirmed) {
          if (rc.maxPhase >= 3 && Number.isNaN(rc.c3LeftBar) && Number.isFinite(rc.c3StartTime) && b.t >= rc.c3StartTime) {
            const [l3t, l3b] = poSpotZone(rc, 3);
            if (Number.isFinite(l3t) && (rc.side === 1 ? b.c > l3t : b.c < l3b)) rc.c3LeftBar = i;
          }
          if (rc.maxPhase >= 4 && Number.isNaN(rc.c4LeftBar) && Number.isFinite(rc.c4StartTime) && b.t >= rc.c4StartTime) {
            const [l4t, l4b] = poSpotZone(rc, 4);
            if (Number.isFinite(l4t) && (rc.side === 1 ? b.c > l4t : b.c < l4b)) rc.c4LeftBar = i;
          }
        }
      }

      // Signal detection: CISD
      for (let r = 0; r < poRecs.length; r++) {
        const rc = poRecs[r];
        let sigHere = false;
        if (isConfirmed && rc.alive && !Number.isNaN(rc.cisdBar) && !rc.alertCisd && (i - rc.cisdBar <= 2) && poRecVisible(rc)) {
          rc.alertCisd = true;
          sigHere = true;
          signalMarkers.push({ bar: i, t: b.t, side: rc.side, kind: 'CISD', level: rc.cisdLevel });
          alertLog.push({ t: b.t, bar: i, kind: 'CISD', side: rc.side, price: b.c, text: `Po3 CISD ${rc.side === 1 ? 'BULL' : 'BEAR'} @ ${fmtPrice(rc.cisdLevel, digits)}` });
        }
        if (isConfirmed && poCisdOrdReady(rc, i)) {
          rc.cisdTried = true;
          const tn = poMakeTrade(rc, 'CISD', b.c, i, b.t, atrArr[i]);
          if (tn && !sigHere) {
            signalMarkers.push({ bar: i, t: b.t, side: tn.side, kind: 'CISD ORD', level: tn.entry });
            alertLog.push({ t: b.t, bar: i, kind: 'CISD ORD', side: tn.side, price: tn.entry, text: `Po3 CISD ORDER ${tn.side === 1 ? 'BUY' : 'SELL'} @ ${fmtPrice(tn.entry, digits)}` });
          }
        }
      }

      // Signal detection: C3 & C4 T-Spot
      const poConfOk = isConfirmed || (!cfg.poOrdC34Conf && !cfg.poSigCloseDir);
      if (poConfOk) {
        for (let r = 0; r < poRecs.length; r++) {
          const rc = poRecs[r];
          if (rc.alive && poRecVisible(rc) && poSpotOk(rc)) {
            const dirOk = !cfg.poSigCloseDir || (rc.side === 1 ? b.c > b.o : b.c < b.o);
            const rng = b.h - b.l;
            const wickOk = cfg.poSigWickPct <= 0 || rng <= 0 ||
              (rc.side === 1 ? (Math.min(b.o, b.c) - b.l) : (b.h - Math.max(b.o, b.c))) >= rng * cfg.poSigWickPct / 100.0;

            if (rc.maxPhase === 3 && !rc.alertC3 && !rc.spot3Dead && Number.isFinite(rc.c3StartTime) && b.t >= rc.c3StartTime &&
              (!cfg.poReqLeave || (!Number.isNaN(rc.c3LeftBar) && i > rc.c3LeftBar))) {
              const [t3, b3] = poSpotZone(rc, 3);
              if (Number.isFinite(t3) && b.l <= t3 && b.h >= b3 && dirOk && wickOk) {
                rc.alertC3 = true;
                rc.sigC3T = b.t;
                signalMarkers.push({ bar: i, t: b.t, side: rc.side, kind: 'C3', level: rc.side === 1 ? b.l : b.h });
                alertLog.push({ t: b.t, bar: i, kind: 'C3', side: rc.side, price: b.c, text: `Po3 C3 Entry ${rc.side === 1 ? 'BULL' : 'BEAR'} zone ${fmtPrice(b3, digits)}–${fmtPrice(t3, digits)}` });
                if (cfg.poOrdC3) poMakeTrade(rc, 'C3', poZoneEntry(rc.side, t3, b3, b.c), i, b.t, atrArr[i]);
              }
            }
            if (rc.maxPhase >= 4 && !rc.alertC4 && !rc.spot4Dead && Number.isFinite(rc.c4StartTime) && b.t >= rc.c4StartTime &&
              (!cfg.poReqLeave || (!Number.isNaN(rc.c4LeftBar) && i > rc.c4LeftBar))) {
              const [t4, b4] = poSpotZone(rc, 4);
              if (Number.isFinite(t4) && b.l <= t4 && b.h >= b4 && dirOk && wickOk) {
                rc.alertC4 = true;
                rc.sigC4T = b.t;
                signalMarkers.push({ bar: i, t: b.t, side: rc.side, kind: 'C4', level: rc.side === 1 ? b.l : b.h });
                alertLog.push({ t: b.t, bar: i, kind: 'C4', side: rc.side, price: b.c, text: `Po3 C4 Add ${rc.side === 1 ? 'BULL' : 'BEAR'} zone ${fmtPrice(b4, digits)}–${fmtPrice(t4, digits)}` });
                if (cfg.poOrdC4) poMakeTrade(rc, 'C4', poZoneEntry(rc.side, t4, b4, b.c), i, b.t, atrArr[i]);
              }
            }
          }
        }
      }

      // Order state machine
      poOrdStep(i, b);

      // 3m / 5m MTF CISD aggregation
      if (poAgg3On) {
        const bk3m = Math.floor(b.t / 180000);
        const new3m = Number.isNaN(prevAgg3Bk) || bk3m !== prevAgg3Bk;
        prevAgg3Bk = bk3m;
        const d3 = poAggStep(poAgg3, new3m, i, b);
        if (d3 !== 0) {
          for (let r = 0; r < poRecs.length; r++) {
            const rc = poRecs[r];
            if (rc.alive && rc.side === d3 && !Number.isNaN(rc.c2ExtBar) && (i - 1 > rc.c2ExtBar)) {
              poLinkCisd(rc, 1, i - 1, poAgg3.hitStart, poAgg3.hitLvl, bars[i - 1] ? bars[i - 1].t : b.t);
            }
          }
        }
      }
      if (poAgg5On) {
        const bk5m = Math.floor(b.t / 300000);
        const new5m = Number.isNaN(prevAgg5Bk) || bk5m !== prevAgg5Bk;
        prevAgg5Bk = bk5m;
        const d5 = poAggStep(poAgg5, new5m, i, b);
        if (d5 !== 0) {
          for (let r = 0; r < poRecs.length; r++) {
            const rc = poRecs[r];
            if (rc.alive && rc.side === d5 && !Number.isNaN(rc.c2ExtBar) && (i - 1 > rc.c2ExtBar)) {
              poLinkCisd(rc, 2, i - 1, poAgg5.hitStart, poAgg5.hitLvl, bars[i - 1] ? bars[i - 1].t : b.t);
            }
          }
        }
      }

      // Entry FVGs
      if (cfg.po3ShowEFvg && i > 3 && poRecs.length > 0) {
        const fvgBull = bars[i - 1].l > bars[i - 3].h;
        const fvgBear = bars[i - 1].h < bars[i - 3].l;
        if (fvgBull || fvgBear) {
          const fTop = fvgBull ? bars[i - 1].l : bars[i - 3].l;
          const fBot = fvgBull ? bars[i - 3].h : bars[i - 1].h;
          const fSide = fvgBull ? 1 : -1;
          const lifeMs = tfSeconds(cfg.poEFvgLife) * 1000;
          const curClose = Math.ceil((b.t + 1) / lifeMs) * lifeMs;
          const endT = curClose + lifeMs;
          const addEFvg = (t1, top, bot, bull, disp) => {
            if (!poEFvgs.some(f => f.t1 === t1 && f.bull === bull)) {
              poEFvgs.push({ t1, top, bot, bull, endT, disp, bar1: i - 3 });
              while (poEFvgs.length > 20) poEFvgs.shift();
            }
          };
          for (let r = 0; r < poRecs.length; r++) {
            const rc = poRecs[r];
            if (rc.alive && rc.side === fSide && !Number.isNaN(rc.c2ExtBar)) {
              const inMove = (i - 3 >= rc.c2ExtBar) && (Number.isNaN(rc.cisdBar) || (i - 1 <= rc.cisdBar + 2));
              if (cfg.poEFvgDisp && !rc.dispFvg && inMove) {
                rc.dispFvg = true;
                addEFvg(bars[i - 3].t, fTop, fBot, fvgBull, true);
              }
              if (cfg.poEFvgSpot && rc.maxPhase >= 3 && poSpotOk(rc)) {
                const ph = rc.maxPhase >= 4 ? 4 : 3;
                const dead = ph === 4 ? rc.spot4Dead : rc.spot3Dead;
                const [zT, zB] = poSpotZone(rc, ph);
                if (!dead && Number.isFinite(zT) && fTop >= zB && fBot <= zT) {
                  addEFvg(bars[i - 3].t, fTop, fBot, fvgBull, false);
                }
              }
            }
          }
        }
      }
      for (let ei = poEFvgs.length - 1; ei >= 0; ei--) {
        if (b.t >= poEFvgs[ei].endT) poEFvgs.splice(ei, 1);
      }

      // Key levels (Daily / Weekly / Custom Opens)
      if (chartIsIntraday) {
        const dayBk = Math.floor(b.t / 86400000);
        const dayNew = Number.isNaN(prevDayBk) || dayBk !== prevDayBk;
        prevDayBk = dayBk;
        // Monday 00:00 UTC week boundary (1970-01-01 was Thursday, +3 days aligns to Monday)
        const wkBk = Math.floor((b.t + 3 * 86400000) / 604800000);
        const wkNew = Number.isNaN(prevWkBk) || wkBk !== prevWkBk;
        prevWkBk = wkBk;

        if (dayNew) {
          poPdh = poDayHi; poPdhT = poDayHiT;
          poPdl = poDayLo; poPdlT = poDayLoT;
          poDayHi = b.h; poDayHiT = b.t;
          poDayLo = b.l; poDayLoT = b.t;
          poDayOpen = b.o; poDayOpenT = b.t;
        } else {
          if (Number.isNaN(poDayHi) || b.h > poDayHi) { poDayHi = b.h; poDayHiT = b.t; }
          if (Number.isNaN(poDayLo) || b.l < poDayLo) { poDayLo = b.l; poDayLoT = b.t; }
        }
        if (wkNew) { poWkOpen = b.o; poWkOpenT = b.t; }

        if (chartSec <= 3600) {
          const nyPt = getTzParts(b.t, cfg.poTz);
          const off = getTzOffsetMs(b.t, cfg.poTz);
          const bClose = b.t + chartMs;
          for (let k = 0; k < 5; k++) {
            if (dayNew) { poCoP[k] = NaN; poCoT[k] = NaN; }
            if (poCoOn[k] && poCoSess[k] && poCoSess[k].length >= 4) {
              const hh = Number(poCoSess[k].slice(0, 2));
              const mm = Number(poCoSess[k].slice(2, 4));
              const ts = Date.UTC(nyPt.year, nyPt.month - 1, nyPt.day, hh, mm, 0) - off;
              if (b.t <= ts && ts < bClose) {
                poCoP[k] = b.o;
                poCoT[k] = b.t;
              }
            }
          }
        }
      }

      // Profile candle open & Vertical opens
      const poSrcNew = poSrcNo === 1 ? poNew1 : poSrcNo === 2 ? poNew2 : poSrcNo === 3 ? poNew3 : false;
      if (poSrcOk && poSrcNew) {
        poSrcOpenBar = i;
        poSrcOpenTime = b.t;
        poSrcOpenPrice = b.o;
      }
      const vOpenNew = poVOpenOwn
        ? (Number.isNaN(prevVOpenBk) || Math.floor(b.t / (tfSeconds(cfg.poVOpenTfIn) * 1000)) !== prevVOpenBk)
        : poSrcNew;
      if (poVOpenOwn) prevVOpenBk = Math.floor(b.t / (tfSeconds(cfg.poVOpenTfIn) * 1000));
      if ((poVOpenOwn || poSrcOk) && vOpenNew && (poOpens.length === 0 || poOpens[poOpens.length - 1].bar !== i)) {
        poOpens.push({ bar: i, time: b.t, price: b.o });
        while (poOpens.length > cfg.poVOpenKeep + 1) poOpens.shift();
      }
    } // end bar loop

    // ── Post-loop view models (Header, Checklist, Signal Panel, Stats) ───────
    const lastBarIdx = bars.length - 1;
    const lastBar = lastBarIdx >= 0 ? bars[lastBarIdx] : null;
    const lastT = lastBar ? lastBar.t : nowMs;
    const lastClose = lastBar ? lastBar.c : NaN;

    const poDispRec = (() => {
      if (!poSrcOk || poDisp.side === 0 || poRecs.length === 0) return null;
      const c2s = poSrcLane.cs[poDisp.i2].startBar;
      return poRecs.find(r => r.side === poDisp.side && r.c2StartBar === c2s) || null;
    })();

    const poDispPsp = Boolean(poSrcOk && poDisp.side !== 0 && cfg.po3ShowPsp && poPspFlag(poSrcLane.cs[poDisp.i2]));

    function poSeqOrder(rc) {
      if (!rc) return null;
      let res = null;
      for (let i = 0; i < poTrades.length; i++) {
        const q = poTrades[i];
        if (q.side === rc.side && q.c2Bar === rc.c2StartBar && q.status !== -2) res = q;
      }
      return res;
    }

    function poActiveOrder() {
      for (let i = poTrades.length - 1; i >= 0; i--) {
        const q = poTrades[i];
        if (q.status >= 0 && q.status <= 2) return q;
      }
      return null;
    }

    function poLastClosed() {
      for (let i = poTrades.length - 1; i >= 0; i--) {
        const q = poTrades[i];
        if (q.status === 3 || q.status === 4 || q.status === -1) return q;
      }
      return null;
    }

    function poOrdStatusTxt(t) {
      if (!t) return '';
      if (t.status === 0) return 'pending';
      if (t.status === 1) return 'open';
      if (t.status === 2) return 'TP1 ✓ · runner at BE';
      if (t.status === 3) return 'TP2 ✓';
      if (t.status === 4) return 'TP1 ✓ · closed at BE';
      if (t.status === -1) return 'SL ✗';
      return 'cancelled';
    }

    function poOrdStats() {
      let closedN = 0, slN = 0, beN = 0, tp2N = 0, tp1N = 0, runN = 0, openN = 0, netR = 0, grossWinR = 0, grossLossR = 0;
      const p = cfg.poOrdPartial / 100.0;
      for (let i = 0; i < poTrades.length; i++) {
        const t = poTrades[i];
        const risk = Math.abs(t.entry - t.sl);
        const rr1 = risk > 0 ? Math.abs(t.tp1 - t.entry) / risk : 0;
        const rr2 = risk > 0 ? Math.abs(t.tp2 - t.entry) / risk : 0;
        if (t.status === 0 || t.status === 1 || t.status === 2) openN += 1;
        if (t.status === 2) { runN += 1; tp1N += 1; }
        else if (t.status === -1) { closedN += 1; slN += 1; netR -= 1.0; grossLossR += 1.0; }
        else if (t.status === 4) { closedN += 1; beN += 1; tp1N += 1; const g = p * rr1; netR += g; grossWinR += g; }
        else if (t.status === 3) { closedN += 1; tp2N += 1; tp1N += 1; const g = p * rr1 + (1.0 - p) * rr2; netR += g; grossWinR += g; }
      }
      const decided = closedN + runN;
      const tp1Rate = decided > 0 ? Math.round((tp1N * 100) / decided) : 0;
      const winRate = closedN > 0 ? Math.round(((beN + tp2N) * 100) / closedN) : 0;
      const profitFactor = grossLossR > 0 ? Number((grossWinR / grossLossR).toFixed(2)) : (grossWinR > 0 ? 99 : 0);
      return { closedN, slN, beN, tp2N, tp1N, runN, openN, netR, decided, tp1Rate, winRate, profitFactor, grossWinR, grossLossR };
    }

    function poPhaseTag(base) {
      const nm = base === 'C1' ? 'ACC' : base === 'C3' ? 'DIST' : base === 'C4' ? 'CONT' : 'MANIP';
      return cfg.poPhaseNames ? `${base} · ${nm}` : base;
    }

    const poLivePhase = poDisp.side !== 0 ? poDisp.phase : poPending ? 2 : 1;

    function laneCountdown(tf, tRef) {
      const bk = poBucket(tRef, tf, cfg.poTz, cfg.poAnchorH);
      const [openT, closeT] = poHtfSpan(tRef, tf, bk, cfg.poTz, cfg.poAnchorH, chartIsIntraday);
      if (!Number.isFinite(closeT)) return { remMs: NaN, remTxt: '', pctLeft: NaN, openT, closeT };
      const remMs = Math.max(closeT - nowMs, 0);
      const pctLeft = closeT > openT ? Math.max(0, Math.min(1, (closeT - nowMs) / (closeT - openT))) : NaN;
      return { remMs, remTxt: fmtDur(remMs), pctLeft, openT, closeT };
    }

    const srcTimer = poSrcOk ? laneCountdown(poSrcLane.tf, lastT) : { remMs: NaN, remTxt: '', pctLeft: NaN };
    let schedTxt = '';
    if (cfg.poPhaseTimer && poSrcOk && Number.isFinite(srcTimer.remMs)) {
      const sMs = tfSeconds(poSrcLane.tf) * 1000;
      if (poLivePhase < 4) {
        const parts = [];
        for (let k = 1; k <= 4 - poLivePhase; k++) {
          parts.push(`${poPhaseTag('C' + (poLivePhase + k))} in ${fmtDur(srcTimer.remMs + (k - 1) * sMs)}`);
        }
        schedTxt = parts.join('  |  ');
      }
    }

    function poWhyNoOrder(rc) {
      if (!rc) return 'no sequence';
      if (!cfg.poOrdOn) return 'order entries off';
      if (rc.maxPhase < 3) return 'waits C2 close (C3 open)';
      if (!poSpotOk(rc)) {
        let miss = '';
        if (cfg.poSpotStrict === 'Calibrated') {
          if (Number.isNaN(rc.cisdBar)) miss += ' CISD';
          if (poConfData && !(rc.smt || rc.psp)) miss += ' SMT/PSP';
        } else if (cfg.poSpotStrict === 'Easy' && Number.isNaN(rc.cisdBar) && !rc.smt) {
          miss = ' CISD/SMT';
        }
        if (['Medium', 'Hard', 'Max'].includes(cfg.poSpotStrict)) {
          if (Number.isNaN(rc.cisdBar)) miss += ' CISD';
          if (!rc.smt) miss += ' SMT';
        }
        if ((cfg.poSpotStrict === 'Hard' || cfg.poSpotStrict === 'Max') && !rc.psp) miss += ' PSP';
        if (cfg.poSpotStrict === 'Max' && miss === '') miss = ' Max rules';
        if (cfg.poReqC2In && Number.isFinite(rc.c2Close) && !(rc.c2Close < rc.c1Hi && rc.c2Close > rc.c1Lo)) miss += ' C2-in-C1';
        if (cfg.poReqC3Dir && rc.maxPhase >= 4 && Number.isFinite(rc.c3Close) && Number.isFinite(rc.c2Close) &&
          !(rc.side === 1 ? rc.c3Close > rc.c2Close : rc.c3Close < rc.c2Close)) miss += ' C3-dir';
        return `filter ${cfg.poSpotStrict} needs:${miss}`;
      }
      if (!poTrendOk(rc.side, lastBarIdx)) {
        return `counter-trend vs EMA(200) (${rc.side === 1 ? 'harga < EMA200' : 'harga > EMA200'})`;
      }
      if (cfg.poSpikeFilter && isRecentSpikeAt(lastBarIdx, 2)) {
        const zVal = lastBarIdx >= 0 ? spikeArr[lastBarIdx].z : 0;
        return `SPIKE GUARD · volatilitas ${zVal.toFixed(1)}x ATR (> ${spikeMaxZ.toFixed(1)}x)`;
      }
      if (cfg.poNewsGuard && isNyNewsWindow(lastT)) {
        return `NEWS GUARD · jendela rilis ${isNyNewsWindow(lastT)}`;
      }
      if (rc.cisdTried) return 'CISD order skipped (risk % / min TP1 R)';
      return 'waiting T-Spot retrace';
    }

    function poSpotLine(rc, which) {
      if (!rc) return { text: '–', tone: 'muted' };
      const p4 = which === 4;
      const started = rc.maxPhase >= which;
      const fired = p4 ? rc.alertC4 : rc.alertC3;
      const dead = p4 ? rc.spot4Dead : rc.spot3Dead;
      const lft = p4 ? rc.c4LeftBar : rc.c3LeftBar;
      const sT = p4 ? rc.sigC4T : rc.sigC3T;
      const arrow = rc.side === 1 ? '▲ ' : '▼ ';
      const tone = rc.side === 1 ? 'bull' : 'bear';
      if (!started) return { text: 'not started', tone: 'muted' };
      if (fired && Number.isFinite(sT)) return { text: `${arrow}touched ${formatTzTime(sT, 'dd/MM HH:mm', cfg.poTz)}`, tone };
      if (dead) return { text: 'dead (closed through)', tone: 'muted' };
      if (!poSpotOk(rc)) return { text: `filter ${cfg.poSpotStrict} not met`, tone: 'muted' };
      const [zt, zb] = poSpotZone(rc, which);
      const zTxt = Number.isFinite(zt) ? `${fmtPrice(zb, digits)}–${fmtPrice(zt, digits)}` : '';
      if (cfg.poReqLeave && Number.isNaN(lft)) return { text: `wait displacement · ${zTxt}`, tone: 'accent' };
      return { text: `wait retrace · ${zTxt}`, tone: 'accent' };
    }

    function poNowExpT(od) {
      if (!od) return NaN;
      if (od.status === 0) return od.expT;
      if (od.status === 1 && Number.isFinite(od.fillTime) && (lastBarIdx - od.fillBar <= cfg.poNowBars)) {
        const e = od.fillTime + chartMs * (cfg.poNowBars + 1);
        return Number.isFinite(od.expT) ? Math.min(e, od.expT) : e;
      }
      return NaN;
    }

    function poActionInfo(rc, od) {
      if (poPending) return { text: 'WAIT · xC2: both C1 sides swept', tone: 'accent' };
      if (!rc) return { text: 'NO TRADE · ACC: waiting C2 sweep', tone: 'muted' };
      const dirT = rc.side === 1 ? 'BUY' : 'SELL';
      const tone = rc.side === 1 ? 'bull' : 'bear';
      const nowE = poNowExpT(od);
      const nowL = Number.isFinite(nowE) ? Math.max(nowE - nowMs, 0) : NaN;
      if (Number.isFinite(nowE) && nowL > 0) {
        return {
          text: `${od.status === 0 ? `${dirT} LIMIT @ ` : `OPEN ${dirT} @ `}${fmtPrice(od.entry, digits)} · exp ${fmtDur(nowL)}`,
          tone,
          actionable: true
        };
      }
      if (od && (od.status === 0 || od.status === 1 || od.status === 2)) {
        const text = od.status === 0
          ? `${dirT} LIMIT pending`
          : od.status === 1
          ? `OPEN ${dirT} · manage SL / TP`
          : `${dirT} RUNNER · TP1 hit, SL at BE`;
        return { text, tone };
      }
      if (od) return { text: `NO TRADE · ${poOrdStatusTxt(od)} (sequence used)`, tone: 'muted' };
      if (rc.maxPhase < 3) return { text: `WAIT · MANIP: C2 forming (${dirT} bias)`, tone: 'muted' };

      const p4 = rc.maxPhase >= 4;
      const ph = p4 ? 'C4' : 'C3';
      const dead = p4 ? rc.spot4Dead : rc.spot3Dead;
      const used = p4 ? rc.alertC4 : rc.alertC3;
      const lft = p4 ? rc.c4LeftBar : rc.c3LeftBar;
      if (!poSpotOk(rc)) return { text: `NO TRADE · ${ph} filter ${cfg.poSpotStrict} not met`, tone: 'muted' };
      if (dead) return { text: `NO TRADE · ${ph} T-Spot closed through`, tone: 'muted' };
      if (used) return { text: `NO TRADE · ${ph} signal already used`, tone: 'muted' };
      if (cfg.poReqLeave && Number.isNaN(lft)) return { text: `WAIT · ${dirT} bias · need displacement (${ph})`, tone };
      return { text: `WAIT · ${dirT} retrace into ${ph} T-Spot`, tone };
    }

    const seqOrder = poSeqOrder(poDispRec);
    const activeOrder = poActiveOrder();
    const lastClosedOrder = poLastClosed();
    const foreign = Boolean(activeOrder && !seqOrder);
    const displayOrder = foreign ? activeOrder : seqOrder;
    const stats = poOrdStats();

    // Build Header model
    const srcTfStr = poSrcOk ? fmtTf(poSrcLane.tf) : 'n/a';
    const chartTfStr = fmtTf(chartTf);
    const biasTxt = cfg.poSsmtBias === 'Auto-Filter' ? 'Auto' : cfg.poSsmtBias === 'Bullish only' ? 'Bull' : cfg.poSsmtBias === 'Bearish only' ? 'Bear' : 'Off';
    const smtDir = poSsmtDir !== 0 ? poSsmtDir : poSmtDirLive;
    const smtArrow = smtDir === 1 ? '↗' : smtDir === -1 ? '↘' : '–';
    let phaseLabel = 'No Phase', phaseTone = 'muted';
    if (!poSrcOk) phaseLabel = 'Profile TF unavailable';
    else if (poPending) { phaseLabel = 'xC2 · both sides live'; phaseTone = 'accent'; }
    else if (poDisp.side !== 0) {
      phaseLabel = `${poDisp.side === 1 ? '↑ ' : '↓ '}${poDisp.twoSided && poDisp.phase === 2 ? 'xC2' : 'C' + poDisp.phase} Phase${poDisp.phase === 2 && !poDisp.closedIn ? ' (live)' : ''}`;
      phaseTone = poDisp.side === 1 ? 'bull' : 'bear';
    }

    let tracker = '–', trackerDesc = '';
    if (poSrcOk) {
      if (poPending) {
        tracker = 'ACC ✓ → MANIP ● → DIST ○ → CONT ○';
        trackerDesc = 'xC2: both C1 extremes swept, waiting for one side to survive';
      } else if (poDisp.side !== 0) {
        const ph = poDisp.phase;
        const cisdSeen = Boolean(poDispRec && !Number.isNaN(poDispRec.cisdBar));
        const swept = poDisp.side === -1 ? 'C1 high' : 'C1 low';
        tracker = `ACC ✓ → MANIP ${ph > 2 ? '✓' : '●'} → DIST ${ph > 3 ? '✓' : ph === 3 ? '●' : '○'} → CONT ${ph === 4 ? '●' : '○'}`;
        if (ph === 2) trackerDesc = poDisp.closedIn ? `Manipulation: ${swept} swept, C2 is back inside C1` : `Manipulation: sweeping ${swept}, C2 still forming`;
        else if (ph === 3) trackerDesc = 'Distribution: C3 running, watch the C3 T-Spot';
        else trackerDesc = 'Continuation: C4 running, watch the C4 T-Spot add';
        trackerDesc += cisdSeen ? ' · CISD ✓' : ' · CISD ··';
      } else {
        tracker = 'ACC ● → MANIP ○ → DIST ○ → CONT ○';
        trackerDesc = 'Accumulation: waiting for C2 to sweep the C1 high / low';
      }
    }

    // Build Signal Panel 12 rows
    const actInfo = poActionInfo(poDispRec, seqOrder);
    if (foreign && !actInfo.actionable) {
      actInfo.text = `HOLD ${activeOrder.side === 1 ? 'BUY' : 'SELL'} ${activeOrder.kind} (${poOrdStatusTxt(activeOrder)}) · ${actInfo.text}`;
      actInfo.tone = activeOrder.side === 1 ? 'bull' : 'bear';
    }
    const arrow = poDispRec ? (poDispRec.side === 1 ? '▲ ' : '▼ ') : '';
    const dTone = poDispRec ? (poDispRec.side === 1 ? 'bull' : 'bear') : 'muted';
    const remStr = srcTimer.remTxt ? `  ⏱ ${srcTimer.remTxt}` : '';

    let cisdTxt = '–', cisdTone = 'muted';
    if (poDispRec) {
      if (Number.isNaN(poDispRec.cisdBar)) cisdTxt = 'waiting (after C2 sweep)';
      else {
        const cT = Number.isFinite(poDispRec.cisdTime) ? ` ${formatTzTime(poDispRec.cisdTime, 'dd/MM HH:mm', cfg.poTz)}` : '';
        const broken = Number.isFinite(poDispRec.cisdBrokeT);
        cisdTxt = `${arrow}${broken ? 'CISD ✗ broken' : 'CISD ✓'}${cT}`;
        cisdTone = broken ? 'muted' : dTone;
      }
    }

    const c3Line = poSpotLine(poDispRec, 3);
    const c4Line = poSpotLine(poDispRec, 4);

    let ordTxt = 'none', entTxt = '–', tpTxt = '–', stTxt = poWhyNoOrder(poDispRec), ordTone = 'muted', stTone = 'muted';
    if (displayOrder) {
      ordTxt = `${displayOrder.side === 1 ? '▲ BUY ' : '▼ SELL '}${displayOrder.kind}${foreign ? ' (seq lama)' : ''}`;
      entTxt = `${fmtPrice(displayOrder.entry, digits)} / ${fmtPrice(displayOrder.sl, digits)}`;
      tpTxt = `${fmtPrice(displayOrder.tp1, digits)} / ${fmtPrice(displayOrder.tp2, digits)}`;
      stTxt = poOrdStatusTxt(displayOrder);
      ordTone = displayOrder.side === 1 ? 'bull' : 'bear';
      stTone = (displayOrder.status === 3 || displayOrder.status === 2 || displayOrder.status === 4) ? 'bull' : displayOrder.status === -1 ? 'bear' : 'accent';
    }

    let expTxt = '–', expTone = 'muted';
    const expE = poNowExpT(seqOrder);
    const setupE = poDispRec && poDispRec.maxPhase >= 3
      ? poOrdValidUntil(poDispRec, poDispRec.maxPhase >= 4 ? 'C4' : 'C3', lastT)
      : NaN;
    if (Number.isFinite(expE)) {
      const expL = Math.max(expE - nowMs, 0);
      expTxt = `${formatTzTime(expE, 'HH:mm:ss', cfg.poTz)}${expL > 0 ? `  ⏱ ${fmtDur(expL)}` : '  expired'}`;
      expTone = expL > 0 && expL > chartMs * 2 ? 'accent' : 'bear';
    } else if (Number.isFinite(setupE)) {
      const setL = Math.max(setupE - nowMs, 0);
      expTxt = `setup until ${formatTzTime(setupE, 'HH:mm', cfg.poTz)}${setL > 0 ? `  ⏱ ${fmtDur(setL)}` : '  expired'}`;
      expTone = setL > 0 ? 'muted' : 'bear';
    } else if (poSrcOk && Number.isFinite(srcTimer.closeT)) {
      expTxt = `fase close ${formatTzTime(srcTimer.closeT, 'HH:mm', cfg.poTz)}${srcTimer.remTxt ? `  ⏱ ${srcTimer.remTxt}` : ''}`;
    }

    const lcTxt = lastClosedOrder
      ? `${lastClosedOrder.side === 1 ? '▲ ' : '▼ '}${lastClosedOrder.kind} ${poOrdStatusTxt(lastClosedOrder)} · ${formatTzTime(lastClosedOrder.sigTime, 'dd/MM HH:mm', cfg.poTz)}`
      : '–';

    const statTxt = stats.decided > 0
      ? `${stats.closedN} closed · SL ${stats.slN} BE ${stats.beN} TP2 ${stats.tp2N} · TP1 ${stats.tp1Rate}% · ${stats.netR.toFixed(2)}R`
      : '–';

    // Spike & News telemetry
    const curSpikeZ = lastBarIdx >= 0 ? spikeArr[lastBarIdx].z : 0;
    let recentMaxZ = 0;
    for (let k = 0; k < 3; k++) {
      const idx = lastBarIdx - k;
      if (idx >= 0 && idx < spikeArr.length) recentMaxZ = Math.max(recentMaxZ, spikeArr[idx].z);
    }
    const recentSpike = isRecentSpikeAt(lastBarIdx, 2);
    const spikeWarning = recentMaxZ >= spikeMaxZ;
    const nyNewsWindow = isNyNewsWindow(nowMs) || isNyNewsWindow(lastT);
    const spikeBlocked = Boolean((cfg.poSpikeFilter && recentSpike) || (cfg.poNewsGuard && nyNewsWindow));
    const spikeStatus = {
      curZ: Number(curSpikeZ.toFixed(2)),
      recentMaxZ: Number(recentMaxZ.toFixed(2)),
      maxZ: spikeMaxZ,
      filterOn: Boolean(cfg.poSpikeFilter),
      newsGuardOn: Boolean(cfg.poNewsGuard),
      isSpike: recentSpike,
      spikeWarning,
      newsWindow: nyNewsWindow,
      blocked: spikeBlocked
    };

    // Checklist rows
    const c2Ok = poDisp.side !== 0 && (poDisp.phase >= 3 || poDisp.closedIn);
    const cisdOk = Boolean(poDispRec && !Number.isNaN(poDispRec.cisdBar));
    const cisdIntact = Boolean(cisdOk && !Number.isFinite(poDispRec.cisdBrokeT));
    const smtOk4 = poSmtLanes[3] && poSmtLanes[3].active;
    const smtOk6 = poSmtLanes[5] && poSmtLanes[5].active;

    // Setup Quality / Anti-Fake Evaluation
    const qRec = (foreign && activeOrder)
      ? (poRecs.find(r => r.side === activeOrder.side && r.c2StartBar === activeOrder.c2Bar) || poDispRec)
      : poDispRec;
    const qc2Ok = Boolean(qRec && (qRec.maxPhase >= 3 || (qRec === poDispRec && c2Ok)));
    const qcisdIntact = Boolean(qRec && !Number.isNaN(qRec.cisdBar) && !Number.isFinite(qRec.cisdBrokeT));
    const qSide = displayOrder ? displayOrder.side : (qRec ? qRec.side : 0);
    const spotOk = Boolean(qRec && poSpotOk(qRec));
    const hasSmtOrPsp = Boolean(qRec && (qRec.smt || qRec.psp));
    const hasSsmtAlign = Boolean(cfg.poSsmtOn && qSide !== 0 && poSsmtDir === qSide);
    const smtScore = (qRec && qRec.smt && qRec.psp) || hasSsmtAlign ? 20 : hasSmtOrPsp ? 12 : 0;
    const trendAligned = qSide !== 0 ? poTrendOk(qSide, lastBarIdx) : true;
    const counterTrend = qSide !== 0 && !trendAligned;
    const spikeClean = !recentSpike && !nyNewsWindow;
    const qScore = Math.min(100,
      (qc2Ok ? 20 : 0) +
      (qcisdIntact ? 20 : 0) +
      (spotOk ? 15 : 0) +
      smtScore +
      (trendAligned ? 15 : 0) +
      (spikeClean ? 10 : 0)
    );
    const qReasons = [];
    if (qc2Ok) qReasons.push('C2✓');
    if (qcisdIntact) qReasons.push('CISD✓');
    else if (qRec && Number.isFinite(qRec.cisdBrokeT)) qReasons.push('CISD✗ patah');
    if (hasSmtOrPsp) qReasons.push(`${qRec.smt ? 'SMT' : ''}${qRec.smt && qRec.psp ? '+' : ''}${qRec.psp ? 'PSP' : ''}✓`);
    else if (poConfData && qRec) qReasons.push('No SMT/PSP');
    if (cfg.poTrendFilter === 'EMA200') qReasons.push(counterTrend ? 'Counter EMA200✗' : 'EMA200✓');
    if (displayOrder && displayOrder.status === 2) qReasons.push('TP1✓ Runner BE');
    if (recentSpike || spikeWarning) qReasons.push(`Spike ${recentMaxZ.toFixed(1)}x ATR`);
    if (nyNewsWindow) qReasons.push(nyNewsWindow);

    const hasLiveSeqOrd = Boolean(seqOrder && (seqOrder.status === 0 || seqOrder.status === 1 || seqOrder.status === 2));
    const hasLiveDispOrd = Boolean(displayOrder && (displayOrder.status === 0 || displayOrder.status === 1 || displayOrder.status === 2));
    let qTier = 'WAIT', qBadge = '⏳ MENUNGGU KONFIRMASI', qTone = 'muted', qNoFake = false;
    if (!poSrcOk || (!qRec && !displayOrder)) {
      qTier = 'WAIT';
      qBadge = '⏳ MENUNGGU FASE';
    } else if (spikeBlocked || (spikeWarning && !hasLiveDispOrd)) {
      qTier = 'SPIKE_GUARD';
      qBadge = '⚡ SPIKE / NEWS GUARD';
      qTone = 'bear';
    } else if (counterTrend || (!hasLiveDispOrd && qRec && Number.isFinite(qRec.cisdBrokeT))) {
      qTier = 'FAKE_RISK';
      qBadge = '⚠ RISIKO FAKE';
      qTone = 'bear';
    } else if ((hasLiveSeqOrd || hasLiveDispOrd) && qScore >= 75 && qc2Ok && qcisdIntact && trendAligned && (hasSmtOrPsp || hasSsmtAlign)) {
      qTier = 'STRONG';
      qBadge = foreign ? '🛡 KUAT · AKTIF' : '🛡 KUAT · NO FAKE';
      qTone = 'bull';
      qNoFake = true;
    } else if ((hasLiveDispOrd && qcisdIntact && trendAligned && qScore >= 55) || (qScore >= 70 && qc2Ok && qcisdIntact && trendAligned && spotOk)) {
      qTier = 'VALID';
      qBadge = foreign ? '✅ VALID · AKTIF' : '✅ VALID · NO FAKE';
      qTone = 'accent';
      qNoFake = true;
    } else if (foreign && activeOrder && activeOrder.status >= 0) {
      qTier = 'VALID';
      qBadge = '✅ AKTIF (SEQ LAMA)';
      qTone = 'accent';
      qNoFake = !counterTrend;
    }

    const setupQuality = {
      tier: qTier,
      badge: qBadge,
      tone: qTone,
      score: qScore,
      noFake: qNoFake,
      reasons: qReasons,
      checks: { c2Ok: qc2Ok, cisdIntact: qcisdIntact, spotOk, hasSmtOrPsp, trendAligned, spikeClean }
    };

    const dispExpE = poNowExpT(displayOrder);
    const cardExpT = Number.isFinite(dispExpE)
      ? dispExpE
      : Number.isFinite(setupE)
      ? setupE
      : (poSrcOk && Number.isFinite(srcTimer.closeT) ? srcTimer.closeT : NaN);
    const cardExpKind = Number.isFinite(dispExpE)
      ? (displayOrder && displayOrder.status === 0 ? 'LIMIT EXP' : 'LIVE EXP')
      : Number.isFinite(setupE)
      ? 'SETUP EXP'
      : 'FASE CLOSE';
    const cardExpRemMs = Number.isFinite(cardExpT) ? Math.max(cardExpT - nowMs, 0) : NaN;
    const cardRisk = displayOrder ? Math.abs(displayOrder.entry - displayOrder.sl) : NaN;
    const cardSummary = {
      side: qSide,
      sideText: qSide === 1 ? 'BUY' : qSide === -1 ? 'SELL' : 'NEUTRAL',
      kind: displayOrder ? displayOrder.kind : (poDispRec ? `C${poLivePhase}` : 'C1'),
      hasOrder: Boolean(displayOrder),
      isLiveOrder: hasLiveDispOrd,
      foreign,
      statusCode: displayOrder ? displayOrder.status : null,
      statusText: displayOrder ? poOrdStatusTxt(displayOrder) : poWhyNoOrder(poDispRec),
      entry: displayOrder ? displayOrder.entry : NaN,
      sl: displayOrder ? displayOrder.sl : NaN,
      tp1: displayOrder ? displayOrder.tp1 : NaN,
      tp2: displayOrder ? displayOrder.tp2 : NaN,
      rr1: Number.isFinite(cardRisk) && cardRisk > 0 ? Math.abs(displayOrder.tp1 - displayOrder.entry) / cardRisk : NaN,
      rr2: Number.isFinite(cardRisk) && cardRisk > 0 ? Math.abs(displayOrder.tp2 - displayOrder.entry) / cardRisk : NaN,
      expTime: cardExpT,
      expKind: cardExpKind,
      expClock: Number.isFinite(cardExpT) ? formatTzTime(cardExpT, 'dd/MM HH:mm', cfg.poTz) : '–',
      expRemMs: cardExpRemMs,
      expRemTxt: Number.isFinite(cardExpRemMs) ? fmtDur(cardExpRemMs) : '–',
      isExpired: Number.isFinite(cardExpT) && cardExpT <= nowMs,
      phaseText: poPending ? 'xC2 · MANIP' : poDispRec ? `${qSide === 1 ? '▲' : '▼'} C${poLivePhase}` : 'C1 · ACC',
      quality: setupQuality,
      spike: spikeStatus
    };

    const checklist = [
      { label: 'Bias', value: `${biasTxt} Bias`, tone: 'accent' },
      { label: 'Model', value: `${srcTfStr} → ${chartTfStr}`, tone: 'muted' },
      { label: 'Requirements', value: `${srcTfStr} C2 ${c2Ok ? '✓' : '··'} + LTF CISD ${cisdOk ? '✓' : '··'}`, tone: c2Ok && cisdOk ? 'bull' : 'muted' },
      { label: 'SMT', value: !cfg.po3ShowSmt ? 'off' : (poSmtDirLive === 0 || poSmtLaneLive === 0) ? 'none live' : `${poSmtDirLive === 1 ? 'Bullish ' : 'Bearish '}${fmtTf(poSmtLanes[poSmtLaneLive - 1].tf)}`, tone: poSmtDirLive === 1 ? 'bull' : poSmtDirLive === -1 ? 'bear' : 'muted' },
      { label: 'SSMT', value: !cfg.poSsmtOn ? 'off' : !(smtOk4 || smtOk6) ? 'needs 90m / 6H' : poSsmtDir === 1 ? 'Bullish' : poSsmtDir === -1 ? 'Bearish' : 'none live', tone: poSsmtDir === 1 ? 'bull' : poSsmtDir === -1 ? 'bear' : 'muted' },
      { label: 'PSP', value: poDispPsp ? 'C2 is PSP' : '–', tone: poDispPsp ? 'accent' : 'muted' },
      { label: 'Spike / News', value: spikeBlocked ? 'BLOCKED' : nyNewsWindow ? nyNewsWindow : `${curSpikeZ.toFixed(1)}x ATR (${cfg.poSpikeFilter ? 'Guard ON' : 'OFF'})`, tone: spikeBlocked || spikeWarning ? 'bear' : 'bull' },
      { label: 'Sequence', value: phaseLabel, tone: phaseTone }
    ];

    // Enrich recs with computed T-Spot zones & visibility for chart rendering
    const visibleRecs = [];
    for (let ri = poRecs.length - 1; ri >= 0 && visibleRecs.length < 4; ri--) {
      const rc = poRecs[ri];
      const show = poRecVisible(rc) && (rc.maxPhase >= 3 || rc.alive) && (lastBarIdx - rc.c2StartBar < 4000) && (!cfg.poChartLiveOnly || rc.alive);
      if (show) {
        const spotPass = poSpotOk(rc);
        const [top3, bot3] = poSpotZone(rc, 3);
        const [top4, bot4] = poSpotZone(rc, 4);
        visibleRecs.push({
          ...rc,
          spotPass,
          zone3: Number.isFinite(top3) ? { top: top3, bot: bot3 } : null,
          zone4: Number.isFinite(top4) ? { top: top4, bot: bot4 } : null,
          stdvLevels: !Number.isNaN(rc.cisdBar) && Number.isFinite(rc.c2Wick)
            ? poParseLevels(cfg.poStdvLevels).map(d => ({ d, price: rc.cisdLevel + d * (rc.c2Wick - rc.cisdLevel) }))
            : []
        });
      }
    }

    // Build HTF lanes render metadata (including countdowns & PSP flags)
    const lanesOut = poLanes.map((ln, idx) => {
      const timer = ln.active ? laneCountdown(ln.tf, lastT) : { remMs: NaN, remTxt: '', pctLeft: NaN };
      const sh = Math.min(ln.count, ln.cs.length);
      const candles = ln.cs.slice(ln.cs.length - sh).map((cd, j, arr) => {
        const absIdx = ln.cs.length - sh + j;
        let isPsp = false;
        if (cfg.po3ShowPsp && cfg.poPspOn && absIdx >= 1) {
          const pv = ln.cs[absIdx - 1];
          if ((cd.h > pv.h || cd.l < pv.l) && poPspFlag(cd)) isPsp = true;
        }
        return { ...cd, isPsp, isLiveCandle: j === arr.length - 1 };
      });
      return {
        laneNo: idx + 1,
        tf: ln.tf,
        tfLabel: fmtTf(ln.tf),
        count: ln.count,
        active: ln.active,
        isSrc: (idx + 1) === poSrcNo && poSrcOk,
        timer,
        candles
      };
    });

    const peerStatus = activePeers.map((p, idx) => {
      const bArr = p.bars || [];
      const lastP = bArr.length ? bArr[bArr.length - 1] : null;
      const smtHit = poSmtMarks.find(m => m.who && m.who.includes(poALogos[idx]));
      const pspHit = poDispRec && poSrcOk && poDisp.i2 != null && poSrcLane.cs[poDisp.i2]
        ? (() => {
            const c2 = poSrcLane.cs[poDisp.i2];
            if (!c2.ok[idx]) return false;
            const dChart = poDir(c2.o, c2.c);
            const dPeer = poDir(c2.ao[idx], c2.ac[idx]) * (poAInv[idx] ? -1 : 1);
            return dChart !== 0 && dPeer !== 0 && dChart !== dPeer;
          })()
        : false;
      return {
        name: poANames[idx],
        logo: poALogos[idx],
        available: poAOn[idx],
        lastPrice: lastP ? lastP.c : null,
        smtDiverged: Boolean(smtHit),
        pspDiverged: pspHit
      };
    });

    return {
      cfg,
      bars,
      lastPrice: lastClose,
      lastTime: lastT,
      chartTf,
      chartTfLabel: chartTfStr,
      poSrcNo,
      poSrcOk,
      srcTfLabel: srcTfStr,
      poConfData,
      poLanes: lanesOut,
      poSmtLanes,
      poSmtMarks,
      poCisds,
      poEFvgs,
      poLiqs,
      poOpens,
      poRecs,
      visibleRecs,
      poDisp,
      poDispRec,
      poPending,
      poDispPsp,
      poLivePhase,
      poTrades,
      seqOrder,
      activeOrder,
      displayOrder,
      lastClosedOrder,
      foreign,
      stats,
      signalMarkers,
      alertLog,
      peerStatus,
      ema200: ema200Arr,
      spikeStatus,
      setupQuality,
      cardSummary,
      levels: {
        pdh: poPdh, pdhT: poPdhT,
        pdl: poPdl, pdlT: poPdlT,
        pdEq: (Number.isFinite(poPdh) && Number.isFinite(poPdl)) ? (poPdh + poPdl) / 2.0 : NaN,
        dayOpen: poDayOpen, dayOpenT: poDayOpenT,
        wkOpen: poWkOpen, wkOpenT: poWkOpenT,
        srcOpenBar: poSrcOpenBar, srcOpenTime: poSrcOpenTime, srcOpenPrice: poSrcOpenPrice,
        customOpens: poCoSess.map((s, k) => ({
          label: `${s.slice(0, 2)}:${s.slice(2, 4)}`,
          enabled: poCoOn[k],
          price: poCoP[k],
          time: poCoT[k]
        })).filter(x => x.enabled && Number.isFinite(x.price))
      },
      header: {
        biasTxt,
        chartTfStr,
        srcTfStr,
        smtDir,
        smtArrow,
        phaseLabel,
        phaseTone,
        remTxt: srcTimer.remTxt,
        tracker,
        trackerDesc,
        schedTxt
      },
      checklist,
      signalPanel: {
        action: actInfo,
        quality: { text: `${setupQuality.badge} (${setupQuality.score}/100)`, tone: setupQuality.tone },
        phase: { text: `${poPending ? 'xC2 · MANIP' : poDispRec ? arrow + poPhaseTag('C' + poLivePhase) : 'C1 · ACC'}${remStr}`, tone: poDispRec ? dTone : 'muted' },
        cisd: { text: cisdTxt, tone: cisdTone },
        c3Spot: c3Line,
        c4Spot: c4Line,
        order: { text: ordTxt, tone: ordTone },
        entrySl: { text: entTxt, tone: ordTone },
        tp1Tp2: { text: tpTxt, tone: ordTone },
        status: { text: stTxt, tone: stTone },
        expires: { text: expTxt, tone: expTone },
        lastClosed: { text: lcTxt, tone: 'muted' },
        stats: { text: statTxt, tone: stats.netR > 0 ? 'bull' : stats.netR < 0 ? 'bear' : 'muted' }
      },
      helpers: {
        fmtPrice: v => fmtPrice(v, digits),
        fmtDur,
        formatTzTime: (t, pat) => formatTzTime(t, pat || 'HH:mm', cfg.poTz),
        poOrdStatusTxt,
        poPhaseTag
      }
    };
  }

  return {
    DEFAULT_SETTINGS,
    VANILLA_SETTINGS,
    tfSeconds,
    fmtTf,
    tfLogo,
    fmtDur,
    fmtPrice,
    formatTzTime,
    poBucket,
    poHtfSpan,
    computeAtr14,
    computeEma,
    isNyNewsWindow,
    computeSpikeProfile,
    analyze
  };
}));
