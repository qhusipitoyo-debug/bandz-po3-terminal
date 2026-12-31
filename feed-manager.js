/**
 * Bandz Po3 Terminal — Multi-Source Live Market Feed Manager
 * Supports:
 * 1) Auto Live (Localhost Proxy for Gold Spot/COMEX + Binance Vision WS/REST for Crypto & PAXG)
 * 2) Binance Vision Direct WS & REST (works on localhost & GitHub Pages 24/7)
 * 3) Deriv WebSocket v3 (frxXAUUSD, frxXAGUSD, cryBTCUSD, cryETHUSD) with graceful timeout fallback
 */
(function (root) {
  'use strict';

  const BINANCE_REST = 'https://data-api.binance.vision/api/v3';
  const BINANCE_WS = 'wss://data-stream.binance.vision/stream';
  const GOLD_API = 'https://api.gold-api.com/price';
  const DERIV_WS_BASE = 'wss://ws.derivws.com/websockets/v3';
  const DERIV_CONNECT_TIMEOUT_MS = 5500;
  const DERIV_RETRY_MAX = 3;
  const DERIV_RETRY_DELAY_MS = 30000;
  // Fallback XAUUSD bid/ask di mode browser: spot ±0.18. Ini BUKAN spread broker/Deriv.
  const XAU_FALLBACK_HALF_SPREAD = 0.18;

  const MARKETS = {
    XAUUSD: {
      symbol: 'XAUUSD',
      label: 'XAU/USD (Emas Spot)',
      short: 'XAU/USD',
      assetClass: 'com',
      digits: 2,
      mintick: 0.01,
      unit: '$',
      derivSymbol: 'frxXAUUSD',
      derivPeers: [
        { name: 'XAGUSD', logo: 'si', derivSymbol: 'frxXAGUSD', invert: false },
        { name: 'EURUSD', logo: 'eu', derivSymbol: 'frxEURUSD', invert: true }
      ],
      peers: ['SI1!', 'XAUEUR', 'XAUGBP'],
      defaultSpread: 0.32
    },
    PAXGUSDT: {
      symbol: 'PAXGUSDT',
      label: 'PAXG/USDT (Gold 24/7)',
      short: 'PAXG/USDT',
      assetClass: 'crypto',
      digits: 2,
      mintick: 0.01,
      unit: '$',
      binanceSymbol: 'PAXGUSDT',
      peers: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'],
      defaultSpread: 0.80
    },
    BTCUSDT: {
      symbol: 'BTCUSDT',
      label: 'BTC/USDT (Bitcoin)',
      short: 'BTC/USDT',
      assetClass: 'crypto',
      digits: 2,
      mintick: 0.01,
      unit: '$',
      binanceSymbol: 'BTCUSDT',
      derivSymbol: 'cryBTCUSD',
      peers: ['ETHUSDT', 'SOLUSDT', 'XRPUSDT'],
      defaultSpread: 1.50
    },
    ETHUSDT: {
      symbol: 'ETHUSDT',
      label: 'ETH/USDT (Ethereum)',
      short: 'ETH/USDT',
      assetClass: 'crypto',
      digits: 2,
      mintick: 0.01,
      unit: '$',
      binanceSymbol: 'ETHUSDT',
      derivSymbol: 'cryETHUSD',
      peers: ['BTCUSDT', 'SOLUSDT', 'XRPUSDT'],
      defaultSpread: 0.25
    },
    SOLUSDT: {
      symbol: 'SOLUSDT',
      label: 'SOL/USDT (Solana)',
      short: 'SOL/USDT',
      assetClass: 'crypto',
      digits: 2,
      mintick: 0.01,
      unit: '$',
      binanceSymbol: 'SOLUSDT',
      peers: ['BTCUSDT', 'ETHUSDT', 'XRPUSDT'],
      defaultSpread: 0.04
    },
    XRPUSDT: {
      symbol: 'XRPUSDT',
      label: 'XRP/USDT (Ripple)',
      short: 'XRP/USDT',
      assetClass: 'crypto',
      digits: 4,
      mintick: 0.0001,
      unit: '$',
      binanceSymbol: 'XRPUSDT',
      peers: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'],
      defaultSpread: 0.0004
    }
  };

  /**
   * Ukuran kontrak per instrumen — titik rawan "satu ukuran untuk semua instrumen".
   * qty di ticket selalu dinyatakan dalam satuan `qtyUnit`; nilai PnL/risiko per 1.0
   * pergerakan harga = contractSize.
   *   XAUUSD  : 1 lot = 100 oz (kontrak standar MT5/COMEX) -> $100 per $1.00 emas
   *   PAXGUSDT: 1 token PAXG ≈ 1 oz emas                   -> $1 per $1.00
   *   Kripto  : 1 unit koin                                -> $1 per $1.00
   */
  const CONTRACT_SPEC = {
    XAUUSD: { contractSize: 100, qtyUnit: 'lot', label: '1 lot = 100 oz emas' },
    PAXGUSDT: { contractSize: 1, qtyUnit: 'token', label: '1 PAXG ≈ 1 oz emas' },
    BTCUSDT: { contractSize: 1, qtyUnit: 'unit', label: '1 BTC' },
    ETHUSDT: { contractSize: 1, qtyUnit: 'unit', label: '1 ETH' },
    SOLUSDT: { contractSize: 1, qtyUnit: 'unit', label: '1 SOL' },
    XRPUSDT: { contractSize: 1, qtyUnit: 'unit', label: '1 XRP' }
  };
  for (const k of Object.keys(MARKETS)) {
    const spec = CONTRACT_SPEC[k] || { contractSize: 1, qtyUnit: 'unit', label: '1 unit' };
    MARKETS[k].contractSize = spec.contractSize;
    MARKETS[k].qtyUnit = spec.qtyUnit;
    MARKETS[k].contractLabel = spec.label;
  }

  const TF_TO_BINANCE = {
    '1m': '1m',
    '3m': '3m',
    '5m': '5m',
    '15m': '15m',
    '30m': '30m',
    '1h': '1h',
    '60': '1h'
  };

  const TF_TO_SEC = {
    '1m': 60,
    '3m': 180,
    '5m': 300,
    '15m': 900,
    '30m': 1800,
    '1h': 3600,
    '60': 3600
  };

  class LiveFeedManager {
    constructor(opts = {}) {
      this.provider = opts.provider || 'auto'; // 'auto' | 'binance' | 'deriv'
      this.derivAppId = opts.derivAppId || '1089';
      this.onQuote = opts.onQuote || (() => {});
      this.onBarUpdate = opts.onBarUpdate || (() => {});
      this.onStatus = opts.onStatus || (() => {});
      this.onBundle = opts.onBundle || (() => {});

      this.quotes = {};
      this.bundles = {}; // keyed by `${symbol}:${tf}`
      this.macroCache = null;
      this.macroCacheTs = 0;
      this.activeSymbol = 'XAUUSD';
      this.activeTf = '5m';

      this.binanceWs = null;
      this.binanceConnected = false;
      this.derivWs = null;
      this.derivConnected = false;
      this.derivSubs = new Map();
      this.derivAttempt = 0;
      this.derivRetryTimer = null;
      this.derivLastError = '';
      this.quotePollTimer = null;
      this.bundlePollTimer = null;
      this.binanceReconnectTimer = null;
      this.hasBackendProxy = null;
    }

    async detectBackendProxy() {
      if (this.hasBackendProxy !== null) return this.hasBackendProxy;
      const host = typeof location !== 'undefined' ? location.hostname : '';
      if (host && host !== 'localhost' && host !== '127.0.0.1') {
        this.hasBackendProxy = false;
        return false;
      }
      try {
        const res = await fetch('/api/health', { cache: 'no-store' });
        if (res.ok) {
          const j = await res.json();
          this.hasBackendProxy = Boolean(j && j.ok);
          return this.hasBackendProxy;
        }
      } catch (_) { /* static mode */ }
      this.hasBackendProxy = false;
      return false;
    }

    async start(symbol, tf) {
      this.activeSymbol = symbol || this.activeSymbol;
      this.activeTf = tf || this.activeTf;
      await this.detectBackendProxy();

      await this.refreshQuotes();
      await this.loadBundle(this.activeSymbol, this.activeTf);

      this.connectBinanceStream();
      if (this.provider === 'deriv') {
        this.connectDerivStream();
      } else {
        this.closeDerivStream();
      }
      this.startPolling();
    }

    setProvider(provider, derivAppId) {
      this.provider = provider;
      if (derivAppId) this.derivAppId = String(derivAppId).trim() || '1089';
      if (this.provider === 'deriv') {
        this.connectDerivStream();
      } else {
        this.closeDerivStream();
      }
      this.loadBundle(this.activeSymbol, this.activeTf);
    }

    async switchMarket(symbol, tf) {
      const tfChanged = tf && tf !== this.activeTf;
      this.activeSymbol = symbol || this.activeSymbol;
      this.activeTf = tf || this.activeTf;
      await this.loadBundle(this.activeSymbol, this.activeTf);
      if (tfChanged) {
        this.connectBinanceStream();
      }
      if (this.provider === 'deriv' && this.derivConnected) {
        this.subscribeDerivActive();
      }
    }

    startPolling() {
      if (this.quotePollTimer) clearInterval(this.quotePollTimer);
      if (this.bundlePollTimer) clearInterval(this.bundlePollTimer);

      this.quotePollTimer = setInterval(() => {
        this.refreshQuotes();
      }, 2000);

      this.bundlePollTimer = setInterval(() => {
        // Refresh full bundle periodically so XAU/USD COMEX + peer candles stay synced
        if (this.activeSymbol === 'XAUUSD' || !this.binanceConnected) {
          this.loadBundle(this.activeSymbol, this.activeTf, true);
        }
      }, 25000);
    }

    async refreshQuotes() {
      const hasProxy = await this.detectBackendProxy();
      if (hasProxy) {
        try {
          const r = await fetch('/api/quotes', { cache: 'no-store' });
          if (r.ok) {
            const j = await r.json();
            if (j && j.ok && j.quotes) {
              for (const [sym, q] of Object.entries(j.quotes)) {
                // Skip overwriting live Binance WS crypto quotes unless not connected
                if (this.binanceConnected && MARKETS[sym] && MARKETS[sym].binanceSymbol) continue;
                this._applyQuote(sym, q);
              }
              return;
            }
          }
        } catch (_) { /* fall through */ }
      }

      // Direct browser fallback (GitHub Pages mode)
      try {
        const syms = encodeURIComponent('["BTCUSDT","ETHUSDT","SOLUSDT","XRPUSDT","PAXGUSDT"]');
        const [rBn, rXau, rXag] = await Promise.allSettled([
          fetch(`${BINANCE_REST}/ticker/24hr?symbols=${syms}`, { cache: 'no-store' }).then(r => r.json()),
          fetch(`${GOLD_API}/XAU`, { cache: 'no-store' }).then(r => r.json()),
          fetch(`${GOLD_API}/XAG`, { cache: 'no-store' }).then(r => r.json())
        ]);
        if (rBn.status === 'fulfilled' && Array.isArray(rBn.value)) {
          for (const item of rBn.value) {
            this._applyQuote(item.symbol, {
              price: parseFloat(item.lastPrice),
              bid: parseFloat(item.bidPrice || item.lastPrice),
              ask: parseFloat(item.askPrice || item.lastPrice),
              changePct: parseFloat(item.priceChangePercent || 0),
              source: 'Binance Vision'
            });
          }
        }
        if (rXau.status === 'fulfilled' && rXau.value && Number.isFinite(Number(rXau.value.price))) {
          const px = Number(rXau.value.price);
          const paxgChg = this.quotes.PAXGUSDT ? this.quotes.PAXGUSDT.changePct : 0;
          this._applyQuote('XAUUSD', {
            price: Math.round(px * 100) / 100,
            bid: Math.round((px - XAU_FALLBACK_HALF_SPREAD) * 100) / 100,
            ask: Math.round((px + XAU_FALLBACK_HALF_SPREAD) * 100) / 100,
            changePct: (this.quotes.XAUUSD && Number.isFinite(this.quotes.XAUUSD.changePct)) ? this.quotes.XAUUSD.changePct : paxgChg,
            source: 'Gold-API Spot (spread estimasi)',
            spreadEstimated: true,
            quoteNote: `Bid/ask simulasi spot ±${XAU_FALLBACK_HALF_SPREAD}; bukan spread Deriv/MT5`
          });
        }
        if (rXag.status === 'fulfilled' && rXag.value && Number.isFinite(Number(rXag.value.price))) {
          this._applyQuote('XAGUSD', {
            price: Number(rXag.value.price),
            source: 'Gold-API Spot'
          });
        }
      } catch (e) {
        console.warn('[FeedManager] Direct quote fallback error:', e);
      }
    }

    _applyQuote(sym, q) {
      if (!q || !Number.isFinite(Number(q.price))) return;
      // Deriv mode: while connected, Deriv WS owns the active symbol's quote —
      // never overwrite it with a Binance ticker / Gold-API price from another venue
      if (this.provider === 'deriv' && this.derivConnected && sym === this.activeSymbol) {
        const spec = MARKETS[sym];
        if (spec && spec.derivSymbol) return;
      }
      const prev = this.quotes[sym] ? this.quotes[sym].price : Number(q.price);
      const next = {
        ...this.quotes[sym],
        ...q,
        price: Number(q.price),
        prevPrice: prev,
        ts: Date.now()
      };
      this.quotes[sym] = next;
      this.onQuote(sym, next);

      // Update forming last candle of matching active bundle if applicable
      const key = `${this.activeSymbol}:${this.activeTf}`;
      const bnd = this.bundles[key];
      if (bnd && bnd.bars && bnd.bars.length > 0 && sym === this.activeSymbol) {
        // When Deriv WS is active for this symbol, Deriv ohlc messages update the bar directly
        if (this.provider === 'deriv' && this.derivConnected) return;
        const rolled = this._syncXauLiveCandle(sym, bnd, next.price);
        if (rolled !== null) {
          this.onBarUpdate(this.activeSymbol, this.activeTf, bnd, rolled);
        }
      }
    }

    _syncXauLiveCandle(sym, bnd, px) {
      if (!bnd || !Array.isArray(bnd.bars) || !bnd.bars.length || !Number.isFinite(px)) return null;
      const last = bnd.bars[bnd.bars.length - 1];
      const tfMs = (TF_TO_SEC[this.activeTf] || 300) * 1000;
      const nowBucket = Math.floor(Date.now() / tfMs) * tfMs;

      let adj = px;
      if (sym === 'XAUUSD') {
        if (!Number.isFinite(bnd.quoteBasis)) {
          const d = last.c - px;
          bnd.quoteBasis = Math.abs(d) / Math.max(last.c, 1) < 0.03 ? d : 0;
        }
        adj = px + bnd.quoteBasis;
      }
      px = adj;

      if (nowBucket > last.t) {
        if (sym === 'XAUUSD' && (nowBucket - last.t) <= tfMs * 6) {
          // Open ONE live candle at current bucket rather than synthesizing fake flat intermediate bars
          const prevC = last.c;
          bnd.bars.push({
            t: nowBucket,
            tc: nowBucket + tfMs - 1,
            o: prevC,
            h: Math.max(prevC, px),
            l: Math.min(prevC, px),
            c: px,
            v: 0,
            synthetic: true
          });
          if (bnd.bars.length > 900) bnd.bars.shift();
          return true;
        }
        if (sym !== 'XAUUSD' && !this.binanceConnected && nowBucket === last.t + tfMs) {
          const prevC = last.c;
          bnd.bars.push({
            t: nowBucket,
            tc: nowBucket + tfMs - 1,
            o: prevC,
            h: Math.max(prevC, px),
            l: Math.min(prevC, px),
            c: px,
            v: 0
          });
          if (bnd.bars.length > 900) bnd.bars.shift();
          return true;
        }
        // Never mutate an already-closed historical candle
        return null;
      }

      if (nowBucket === last.t && Math.abs(px - last.c) / Math.max(last.c, 1) < 0.05) {
        last.c = px;
        if (px > last.h) last.h = px;
        if (px < last.l) last.l = px;
        return false;
      }
      return null;
    }

    _buildXauEurCross(xauBars, eurBars) {
      if (!Array.isArray(xauBars) || !Array.isArray(eurBars) || !eurBars.length) return [];
      const eurMap = new Map();
      for (let i = 0; i < eurBars.length; i++) eurMap.set(eurBars[i].t, eurBars[i]);
      let lastEur = eurBars[0];
      const out = [];
      for (let i = 0; i < xauBars.length; i++) {
        const g = xauBars[i];
        const fx = eurMap.get(g.t) || lastEur;
        lastEur = fx;
        if (!fx || fx.c <= 0 || fx.o <= 0) continue;
        const midFx = (fx.o + fx.c) / 2.0;
        const o = g.o / fx.o;
        const c = g.c / fx.c;
        const h = Math.max(o, c, g.h / midFx);
        const l = Math.min(o, c, g.l / midFx);
        out.push({
          t: g.t,
          tc: g.tc,
          o: Math.round(o * 10000) / 10000,
          h: Math.round(h * 10000) / 10000,
          l: Math.round(l * 10000) / 10000,
          c: Math.round(c * 10000) / 10000,
          v: g.v || 0
        });
      }
      return out;
    }

    async _buildXauStaticBundle(tf, limit, sourceLabel) {
      const [paxgBars, xautBars, eurBars, xauSpotRes] = await Promise.all([
        this.fetchBinanceCandlesDirect('PAXGUSDT', tf, limit),
        this.fetchBinanceCandlesDirect('XAUTUSDT', tf, limit).catch(() => []),
        this.fetchBinanceCandlesDirect('EURUSDT', tf, limit).catch(() => []),
        fetch(`${GOLD_API}/XAU`, { cache: 'no-store' }).then(r => r.json()).catch(() => null)
      ]);
      // Both PAXG and XAUT trade at their own basis vs XAU spot. Average the two scale
      // factors so one token's premium/discount cannot shift the whole price series.
      const spotPx = xauSpotRes && Number.isFinite(Number(xauSpotRes.price)) ? Number(xauSpotRes.price) : NaN;
      const lastPaxg = paxgBars.length ? paxgBars[paxgBars.length - 1].c : NaN;
      const lastXaut = xautBars.length ? xautBars[xautBars.length - 1].c : NaN;
      const ratios = [];
      if (Number.isFinite(spotPx) && Number.isFinite(lastPaxg) && lastPaxg > 0) ratios.push(spotPx / lastPaxg);
      if (Number.isFinite(spotPx) && Number.isFinite(lastXaut) && lastXaut > 0) ratios.push(spotPx / lastXaut);
      let ratio = 1;
      if (ratios.length) {
        const mean = ratios.reduce((a, b) => a + b, 0) / ratios.length;
        if (mean > 0.95 && mean < 1.05) ratio = mean;
      }
      const basisPaxgUsd = Number.isFinite(spotPx) && Number.isFinite(lastPaxg) ? Math.round((spotPx - lastPaxg) * 100) / 100 : NaN;
      const basisXautUsd = Number.isFinite(spotPx) && Number.isFinite(lastXaut) ? Math.round((spotPx - lastXaut) * 100) / 100 : NaN;
      const scaleBars = arr => arr.map(b => ({
        ...b,
        o: Math.round(b.o * ratio * 100) / 100,
        h: Math.round(b.h * ratio * 100) / 100,
        l: Math.round(b.l * ratio * 100) / 100,
        c: Math.round(b.c * ratio * 100) / 100
      }));
      const xauBars = scaleBars(paxgBars);
      const xautScaled = scaleBars(xautBars);
      const xaueurBars = this._buildXauEurCross(xauBars, eurBars);
      return {
        ok: true,
        symbol: 'XAUUSD',
        interval: tf,
        source: sourceLabel,
        isProxy: true,
        staticRatio: ratio,
        basisSource: 'PAXG/USDT + XAUTUSDT (24/7) → Gold-API XAU spot',
        basisPaxgUsd,
        basisXautUsd,
        basisNote: 'Riwayat XAUUSD mode browser/GitHub Pages dibangun dari PAXG/USDT & XAUT (24/7) yang diskalakan ke spot XAU. Basis token→spot (lihat basisPaxgUsd/basisXautUsd) dan spread-nya BERBEDA dari XAU spot/COMEX maupun harga broker MT5 — jangan anggap level entry/SL historis ini sebagai harga broker. Quote & eksekusi live tetap memakai XAUUSD (Gold-API / Yahoo GC=F).',
        lastEurBars: eurBars,
        bars: xauBars,
        peers: [
          { name: 'XAUT', logo: 'xaut', invert: false, bars: xautScaled },
          { name: 'XAUEUR', logo: 'xaueur', invert: false, bars: xaueurBars }
        ]
      };
    }

    async fetchBinanceCandlesDirect(symbol, tf, limit = 720) {
      const iv = TF_TO_BINANCE[tf] || '5m';
      const target = Math.max(50, Math.min(Number(limit) || 720, 6000));
      let bars = [];
      let remaining = target;
      let endTime = null;

      while (remaining > 0) {
        const batch = Math.min(remaining, 1000);
        let url = `${BINANCE_REST}/klines?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(iv)}&limit=${batch}`;
        if (endTime !== null) url += `&endTime=${endTime}`;
        const r = await fetch(url, { cache: 'no-store' });
        if (!r.ok) throw new Error(`Binance HTTP ${r.status}`);
        const rows = await r.json();
        if (!Array.isArray(rows) || rows.length === 0) break;
        const chunk = rows.map(row => ({
          t: Number(row[0]),
          tc: Number(row[6]),
          o: parseFloat(row[1]),
          h: parseFloat(row[2]),
          l: parseFloat(row[3]),
          c: parseFloat(row[4]),
          v: parseFloat(row[5])
        }));
        bars = chunk.concat(bars);
        if (rows.length < batch) break;
        endTime = chunk[0].t - 1;
        remaining -= chunk.length;
      }
      return bars.slice(-target);
    }

    async loadDeepBundle(symbol, tf, limit = 6000) {
      const hasProxy = await this.detectBackendProxy();
      if (hasProxy) {
        try {
          const r = await fetch(`/api/bundle?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(tf)}&limit=${limit}`, { cache: 'no-store' });
          if (r.ok) {
            const j = await r.json();
            if (j && j.ok && Array.isArray(j.bars) && j.bars.length > 0) return j;
          }
        } catch (_) {}
      }

      const spec = MARKETS[symbol] || MARKETS.BTCUSDT;
      if (spec.binanceSymbol) {
        const peerList = spec.peers || [];
        const [mainBars, ...peerResults] = await Promise.all([
          this.fetchBinanceCandlesDirect(spec.binanceSymbol, tf, limit),
          ...peerList.map(ps => this.fetchBinanceCandlesDirect(ps, tf, limit).catch(() => []))
        ]);
        return {
          ok: true,
          symbol,
          interval: tf,
          source: 'Binance Vision Deep History',
          bars: mainBars,
          peers: peerList.map((ps, idx) => ({
            name: ps,
            logo: ps.replace('USDT', '').toLowerCase(),
            invert: false,
            bars: peerResults[idx] || []
          }))
        };
      }

      // Static XAUUSD deep fallback from PAXGUSDT + XAUTUSDT + XAUEUR
      return await this._buildXauStaticBundle(tf, limit, 'PAXG + XAUT + XAUEUR Proxy Deep History');
    }

    async loadBundle(symbol, tf, silent = false) {
      const key = `${symbol}:${tf}`;
      const hasProxy = await this.detectBackendProxy();

      if (hasProxy && !(this.provider === 'deriv' && this.derivConnected)) {
        try {
          const r = await fetch(`/api/bundle?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(tf)}&limit=720`, { cache: 'no-store' });
          if (r.ok) {
            const j = await r.json();
            if (j && j.ok && Array.isArray(j.bars) && j.bars.length > 0) {
              if (symbol === 'XAUUSD' && this.quotes.XAUUSD && Number.isFinite(this.quotes.XAUUSD.price)) {
                this._syncXauLiveCandle('XAUUSD', j, this.quotes.XAUUSD.price);
              }
              this.bundles[key] = j;
              if (j.bars.length) {
                const lc = j.bars[j.bars.length - 1].c;
                if (!this.quotes[symbol]) {
                  this._applyQuote(symbol, { price: lc, source: j.source });
                }
              }
              this.onBundle(symbol, tf, j, silent);
              return j;
            }
          }
        } catch (err) {
          console.warn('[FeedManager] Proxy bundle error, trying direct:', err);
        }
      }

      // Direct browser fallback (GitHub Pages or Binance direct)
      const spec = MARKETS[symbol] || MARKETS.BTCUSDT;
      if (spec.binanceSymbol) {
        const peerList = spec.peers || [];
        const [mainBars, ...peerResults] = await Promise.all([
          this.fetchBinanceCandlesDirect(spec.binanceSymbol, tf, 720),
          ...peerList.map(ps => this.fetchBinanceCandlesDirect(ps, tf, 720).catch(() => []))
        ]);
        const bundle = {
          ok: true,
          symbol,
          interval: tf,
          source: 'Binance Vision Direct',
          bars: mainBars,
          peers: peerList.map((ps, idx) => ({
            name: ps,
            logo: ps.replace('USDT', '').toLowerCase(),
            invert: false,
            bars: peerResults[idx] || []
          }))
        };
        this.bundles[key] = bundle;
        this.onBundle(symbol, tf, bundle, silent);
        return bundle;
      }

      // Static fallback for XAUUSD when no backend proxy: synthesize from PAXGUSDT * Gold Spot ratio + real Gold peers (XAUT, XAUEUR)
      try {
        const bundle = await this._buildXauStaticBundle(tf, 720, 'Gold-API Spot + PAXG / XAUT / XAUEUR (Static Mode)');
        this.bundles[key] = bundle;
        this.onBundle('XAUUSD', tf, bundle, silent);
        return bundle;
      } catch (err) {
        console.error('[FeedManager] Bundle load failed:', err);
        return null;
      }
    }

    connectBinanceStream() {
      if (this.binanceReconnectTimer) {
        clearTimeout(this.binanceReconnectTimer);
        this.binanceReconnectTimer = null;
      }
      if (this.binanceWs) {
        try { this.binanceWs.onclose = null; this.binanceWs.close(); } catch (_) {}
        this.binanceWs = null;
      }

      const iv = TF_TO_BINANCE[this.activeTf] || '5m';
      const tickerSyms = ['btcusdt', 'ethusdt', 'solusdt', 'xrpusdt', 'paxgusdt'];
      const klineSyms = ['btcusdt', 'ethusdt', 'solusdt', 'xrpusdt', 'paxgusdt', 'xautusdt', 'eurusdt'];
      const streams = [
        ...tickerSyms.map(s => `${s}@ticker`),
        ...klineSyms.map(s => `${s}@kline_${iv}`)
      ].join('/');

      try {
        const ws = new WebSocket(`${BINANCE_WS}?streams=${streams}`);
        this.binanceWs = ws;
        ws.onopen = () => {
          this.binanceConnected = true;
          this._emitStatus();
        };
        ws.onmessage = ev => {
          try {
            const msg = JSON.parse(ev.data);
            const data = msg && msg.data ? msg.data : msg;
            if (!data) return;
            if (data.e === '24hrTicker') {
              const sym = data.s;
              this._applyQuote(sym, {
                price: parseFloat(data.c),
                bid: parseFloat(data.b || data.c),
                ask: parseFloat(data.a || data.c),
                changePct: parseFloat(data.P),
                high24h: parseFloat(data.h),
                low24h: parseFloat(data.l),
                source: 'Binance Vision WS'
              });
            } else if (data.e === 'kline' && data.k) {
              const k = data.k;
              const sym = k.s;
              const bar = {
                t: Number(k.t),
                tc: Number(k.T),
                o: parseFloat(k.o),
                h: parseFloat(k.h),
                l: parseFloat(k.l),
                c: parseFloat(k.c),
                v: parseFloat(k.v),
                closed: Boolean(k.x)
              };
              this._ingestWsKline(sym, bar, Boolean(k.x));
            }
          } catch (_) { /* ignore malformed msg */ }
        };
        ws.onerror = () => {
          this.binanceConnected = false;
          this._emitStatus();
        };
        ws.onclose = () => {
          this.binanceConnected = false;
          this._emitStatus();
          this.binanceReconnectTimer = setTimeout(() => this.connectBinanceStream(), 5000);
        };
      } catch (e) {
        this.binanceConnected = false;
        this._emitStatus();
      }
    }

    _ingestWsKline(sym, bar, isClosed) {
      // Deriv mode: the active bundle is sourced from Deriv candles —
      // never mix Binance klines into it (switching back reloads a clean bundle)
      if (this.provider === 'deriv' && this.derivConnected) return;
      const key = `${this.activeSymbol}:${this.activeTf}`;
      const bnd = this.bundles[key];
      if (!bnd) return;

      const updateArr = (arr, item) => {
        if (!Array.isArray(arr) || arr.length === 0) return false;
        const last = arr[arr.length - 1];
        if (item.t === last.t) {
          arr[arr.length - 1] = item;
          return false;
        }
        if (item.t > last.t) {
          arr.push(item);
          if (arr.length > 900) arr.shift();
          return true;
        }
        return false;
      };

      if (sym === this.activeSymbol) {
        const added = updateArr(bnd.bars, bar);
        this.onBarUpdate(this.activeSymbol, this.activeTf, bnd, added || isClosed);
        return;
      }

      // Live updates for Static XAUUSD mode (PAXG main proxy, XAUT & XAUEUR peers)
      if (this.activeSymbol === 'XAUUSD' && !this.hasBackendProxy && Number.isFinite(bnd.staticRatio)) {
        const r = bnd.staticRatio;
        const scaleBar = b => ({
          ...b,
          o: Math.round(b.o * r * 100) / 100,
          h: Math.round(b.h * r * 100) / 100,
          l: Math.round(b.l * r * 100) / 100,
          c: Math.round(b.c * r * 100) / 100
        });
        if (sym === 'PAXGUSDT') {
          const sb = scaleBar(bar);
          const added = updateArr(bnd.bars, sb);
          if (Array.isArray(bnd.lastEurBars) && bnd.lastEurBars.length) {
            const xauEurPeer = (bnd.peers || []).find(p => p.name === 'XAUEUR');
            if (xauEurPeer) {
              const latestCross = this._buildXauEurCross([sb], bnd.lastEurBars);
              if (latestCross.length) updateArr(xauEurPeer.bars, latestCross[0]);
            }
          }
          this.onBarUpdate('XAUUSD', this.activeTf, bnd, added || isClosed);
          return;
        }
        if (sym === 'XAUTUSDT') {
          const p = (bnd.peers || []).find(x => x.name === 'XAUT');
          if (p) updateArr(p.bars, scaleBar(bar));
          return;
        }
        if (sym === 'EURUSDT' && Array.isArray(bnd.lastEurBars)) {
          updateArr(bnd.lastEurBars, bar);
          return;
        }
      }

      if (Array.isArray(bnd.peers)) {
        const peer = bnd.peers.find(p => p.name === sym);
        if (peer) updateArr(peer.bars, bar);
      }
    }

    connectDerivStream() {
      this.closeDerivStream();
      this._openDerivSocket(0);
    }

    _clearDerivRetry() {
      if (this.derivRetryTimer) {
        clearTimeout(this.derivRetryTimer);
        this.derivRetryTimer = null;
      }
    }

    _closeDerivSocket() {
      if (this.derivWs) {
        try { this.derivWs.onclose = null; this.derivWs.close(); } catch (_) {}
        this.derivWs = null;
      }
    }

    _openDerivSocket(attempt) {
      this._clearDerivRetry();
      this._closeDerivSocket();
      this.derivAttempt = attempt;
      const url = `${DERIV_WS_BASE}?app_id=${encodeURIComponent(this.derivAppId)}`;
      let settled = false;

      const fail = reason => {
        if (settled) return;
        settled = true;
        clearTimeout(timeoutId);
        this.derivConnected = false;
        this.derivLastError = reason;
        this._closeDerivSocket();
        if (attempt + 1 < DERIV_RETRY_MAX) {
          const next = attempt + 1;
          this._emitStatus(`Deriv ${reason} — retry ${next}/${DERIV_RETRY_MAX} dalam ${DERIV_RETRY_DELAY_MS / 1000}d, Auto Feed aktif`, { silent: true });
          this.derivRetryTimer = setTimeout(() => this._openDerivSocket(next), DERIV_RETRY_DELAY_MS);
        } else {
          this._emitStatus(`Deriv gagal ${DERIV_RETRY_MAX}x (${reason}) — Auto Feed aktif, spread XAU estimasi`);
        }
      };

      const timeoutId = setTimeout(() => fail('timeout / HTTP 530-1016?'), DERIV_CONNECT_TIMEOUT_MS);

      try {
        const ws = new WebSocket(url);
        this.derivWs = ws;
        ws.onopen = () => {
          if (settled) { try { ws.close(); } catch (_) {} return; }
          settled = true;
          clearTimeout(timeoutId);
          this.derivAttempt = 0;
          this.derivLastError = '';
          this.derivConnected = true;
          this._emitStatus('Deriv WebSocket v3 Online');
          this.subscribeDerivActive();
        };
        ws.onmessage = ev => {
          try {
            const msg = JSON.parse(ev.data);
            if (msg.error) {
              this.derivLastError = msg.error.message || JSON.stringify(msg.error);
              this._emitStatus(`Deriv: ${this.derivLastError}`);
              return;
            }
            if (msg.msg_type === 'candles' && Array.isArray(msg.candles)) {
              const sym = (msg.echo_req && msg.echo_req.ticks_history) || '';
              const gran = (msg.echo_req && msg.echo_req.granularity) || 300;
              const bars = msg.candles.map(c => ({
                t: Number(c.epoch) * 1000,
                tc: Number(c.epoch) * 1000 + gran * 1000 - 1,
                o: parseFloat(c.open),
                h: parseFloat(c.high),
                l: parseFloat(c.low),
                c: parseFloat(c.close),
                v: 0
              }));
              this._applyDerivHistory(sym, bars);
            } else if (msg.msg_type === 'ohlc' && msg.ohlc) {
              const o = msg.ohlc;
              const gran = Number(o.granularity || 300);
              const bar = {
                t: Number(o.open_time) * 1000,
                tc: Number(o.open_time) * 1000 + gran * 1000 - 1,
                o: parseFloat(o.open),
                h: parseFloat(o.high),
                l: parseFloat(o.low),
                c: parseFloat(o.close),
                v: 0
              };
              this._applyDerivOhlc(o.symbol, bar);
            }
          } catch (_) { /* ignore */ }
        };
        ws.onerror = e => {
          const detail = e && e.message ? `: ${e.message}` : '';
          fail(`WS error${detail}`);
        };
        ws.onclose = () => {
          clearTimeout(timeoutId);
          if (!settled) { fail('WS closed sebelum open'); return; }
          this.derivConnected = false;
          this._emitStatus('Deriv WS terputus — resync bundle dari Auto Feed');
          // Resync so the bundle never keeps a half-Deriv / half-Binance mix
          if (this.provider === 'deriv') this.loadBundle(this.activeSymbol, this.activeTf, true);
        };
      } catch (e) {
        fail(`WS construct error: ${e.message}`);
      }
    }

    subscribeDerivActive() {
      if (!this.derivWs || this.derivWs.readyState !== 1) return;
      const spec = MARKETS[this.activeSymbol];
      if (!spec || !spec.derivSymbol) return;
      const gran = TF_TO_SEC[this.activeTf] || 300;
      this.derivWs.send(JSON.stringify({ forget_all: 'candles' }));
      this.derivWs.send(JSON.stringify({
        ticks_history: spec.derivSymbol,
        adjust_start_time: 1,
        count: 720,
        end: 'latest',
        style: 'candles',
        granularity: gran,
        subscribe: 1
      }));
      if (Array.isArray(spec.derivPeers)) {
        for (const p of spec.derivPeers) {
          this.derivWs.send(JSON.stringify({
            ticks_history: p.derivSymbol,
            adjust_start_time: 1,
            count: 720,
            end: 'latest',
            style: 'candles',
            granularity: gran,
            subscribe: 1
          }));
        }
      }
    }

    _applyDerivHistory(derivSym, bars) {
      const spec = MARKETS[this.activeSymbol];
      if (!spec) return;
      const key = `${this.activeSymbol}:${this.activeTf}`;
      if (!this.bundles[key]) {
        this.bundles[key] = { ok: true, symbol: this.activeSymbol, interval: this.activeTf, source: 'Deriv WS v3', bars: [], peers: [] };
      }
      const bnd = this.bundles[key];
      if (spec.derivSymbol === derivSym) {
        bnd.bars = bars;
        bnd.source = 'Deriv WebSocket v3';
        if (bars.length) {
          this._applyQuote(this.activeSymbol, { price: bars[bars.length - 1].c, source: 'Deriv WS' });
        }
        this.onBundle(this.activeSymbol, this.activeTf, bnd, false);
      } else if (Array.isArray(spec.derivPeers)) {
        const dp = spec.derivPeers.find(x => x.derivSymbol === derivSym);
        if (dp) {
          const existing = bnd.peers.find(p => p.name === dp.name);
          if (existing) existing.bars = bars;
          else bnd.peers.push({ name: dp.name, logo: dp.logo, invert: dp.invert, bars });
          this.onBundle(this.activeSymbol, this.activeTf, bnd, true);
        }
      }
    }

    _applyDerivOhlc(derivSym, bar) {
      const spec = MARKETS[this.activeSymbol];
      if (!spec) return;
      const key = `${this.activeSymbol}:${this.activeTf}`;
      const bnd = this.bundles[key];
      if (!bnd) return;
      if (spec.derivSymbol === derivSym) {
        const last = bnd.bars[bnd.bars.length - 1];
        const added = !last || bar.t > last.t;
        if (added) {
          bnd.bars.push(bar);
          if (bnd.bars.length > 900) bnd.bars.shift();
        } else if (last && bar.t === last.t) {
          bnd.bars[bnd.bars.length - 1] = bar;
        }
        this._applyQuote(this.activeSymbol, { price: bar.c, source: 'Deriv WS' });
        this.onBarUpdate(this.activeSymbol, this.activeTf, bnd, added);
      }
    }

    closeDerivStream() {
      this._clearDerivRetry();
      this._closeDerivSocket();
      this.derivConnected = false;
      this.derivAttempt = 0;
      this.derivLastError = '';
    }

    async _fetch1hSeries(sym, hasProxy) {
      const cacheKey = `${sym}:1h`;
      const existing = this.bundles[cacheKey] && Array.isArray(this.bundles[cacheKey].bars) && this.bundles[cacheKey].bars.length >= 24
        ? this.bundles[cacheKey].bars
        : null;
      if (existing) {
        return existing.slice(-120).map(b => ({ t: b.t, c: b.c }));
      }
      if (sym === 'XAUUSD') {
        if (hasProxy) {
          try {
            const r = await fetch('/api/candles?symbol=XAUUSD&interval=1h&limit=120', { cache: 'no-store' });
            if (r.ok) {
              const j = await r.json();
              if (j && j.ok && Array.isArray(j.bars) && j.bars.length) {
                return j.bars.map(b => ({ t: b.t, c: b.c }));
              }
            }
          } catch (_) { /* fall through */ }
        }
        return null;
      }
      const spec = MARKETS[sym];
      if (!spec || !spec.binanceSymbol) return null;
      try {
        const r = await fetch(`${BINANCE_REST}/klines?symbol=${spec.binanceSymbol}&interval=1h&limit=120`, { cache: 'no-store' });
        if (!r.ok) return null;
        const raw = await r.json();
        return Array.isArray(raw) ? raw.map(row => ({ t: Number(row[0]), c: Number(row[4]) })) : null;
      } catch (_) {
        return null;
      }
    }

    /**
     * Loads live macro indicators (DXY, US 10Y Yield, VIX, Nasdaq, Fear & Greed, CoinGecko Global)
     * plus real news headlines and 1h asset return series for correlation calculation.
     * Uses localhost /api/macro when available and CORS-safe public APIs in static mode.
     */
    async loadMacroData(force = false) {
      const now = Date.now();
      if (!force && this.macroCache && (now - this.macroCacheTs) < 90000) {
        return this.macroCache;
      }

      const hasProxy = await this.detectBackendProxy();
      const assetSyms = ['XAUUSD', 'PAXGUSDT', 'BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT'];

      let basePayload = null;
      if (hasProxy) {
        try {
          const r = await fetch('/api/macro', { cache: 'no-store' });
          if (r.ok) {
            const j = await r.json();
            if (j && j.ok) basePayload = j;
          }
        } catch (_) { /* fall back to static CORS */ }
      }

      if (!basePayload) {
        try { // data dari GitHub Actions (branch "data")
          const r = await fetch('https://raw.githubusercontent.com/qhusipitoyo-debug/bandz-po3-terminal/data/macro.json', { cache: 'no-store' });
          const j = r.ok ? await r.json() : null;
          if (j && j.indicators && now - j.updatedAt < 30 * 60000) basePayload = j;
        } catch (_) { /* lanjut ke fallback lama */ }
      }

      if (!basePayload) {
        // Static GitHub Pages CORS-verified fallback
        const [rFng, rCg, rEurTk, rEurKl, rHn] = await Promise.allSettled([
          fetch('https://api.alternative.me/fng/?limit=2', { cache: 'no-store' }).then(r => r.json()),
          fetch('https://api.coingecko.com/api/v3/global', { cache: 'no-store' }).then(r => r.json()),
          fetch(`${BINANCE_REST}/ticker/24hr?symbol=EURUSDT`, { cache: 'no-store' }).then(r => r.json()),
          fetch(`${BINANCE_REST}/klines?symbol=EURUSDT&interval=1h&limit=120`, { cache: 'no-store' }).then(r => r.json()),
          fetch('https://hn.algolia.com/api/v1/search_by_date?query=Anthropic%20OR%20IPO%20OR%20Fed%20OR%20bitcoin&tags=story&hitsPerPage=12', { cache: 'no-store' }).then(r => r.json())
        ]);

        let fng = { available: false, value: null, label: 'n/a', prevValue: null, delta: 0 };
        if (rFng.status === 'fulfilled' && rFng.value && Array.isArray(rFng.value.data) && rFng.value.data.length) {
          const cur = rFng.value.data[0];
          const prv = rFng.value.data[1] || cur;
          const v = Number(cur.value);
          const pv = Number(prv.value);
          if (Number.isFinite(v)) {
            fng = {
              available: true,
              value: v,
              label: cur.value_classification || 'n/a',
              prevValue: Number.isFinite(pv) ? pv : v,
              delta: Number.isFinite(pv) ? v - pv : 0
            };
          }
        }

        let cryptoGlobal = { available: false, totalMcapChgPct: null, btcDom: null };
        if (rCg.status === 'fulfilled' && rCg.value && rCg.value.data) {
          const d = rCg.value.data;
          const chg = Number(d.market_cap_change_percentage_24h_usd);
          const dom = Number(d.market_cap_percentage && d.market_cap_percentage.btc);
          cryptoGlobal = {
            available: Number.isFinite(chg),
            totalMcapChgPct: Number.isFinite(chg) ? Number(chg.toFixed(2)) : null,
            btcDom: Number.isFinite(dom) ? Number(dom.toFixed(2)) : null
          };
        }

        let dxy = { symbol: 'EURUSD⁻¹', label: 'DXY Proxy (1/EUR)', available: false, isProxy: true, history: [] };
        if (rEurTk.status === 'fulfilled' && rEurTk.value && Number(rEurTk.value.lastPrice) > 0) {
          const eurPx = Number(rEurTk.value.lastPrice);
          const eurChg = Number(rEurTk.value.priceChangePercent || 0);
          const hist = (rEurKl.status === 'fulfilled' && Array.isArray(rEurKl.value))
            ? rEurKl.value.map(row => ({ t: Number(row[0]), c: Number(row[4]) > 0 ? Number((100 / Number(row[4])).toFixed(4)) : 0 }))
            : [];
          dxy = {
            symbol: 'EURUSDT⁻¹',
            label: 'DXY Proxy (USD vs EUR)',
            available: true,
            isProxy: true,
            price: Number((100 / eurPx).toFixed(2)),
            chgPct: Number((-eurChg).toFixed(3)),
            history: hist
          };
        }

        const news = [];
        if (rHn.status === 'fulfilled' && rHn.value && Array.isArray(rHn.value.hits)) {
          for (const h of rHn.value.hits) {
            if (h && h.title) {
              news.push({
                title: h.title,
                link: h.url || `https://news.ycombinator.com/item?id=${h.objectID}`,
                pubDate: h.created_at || '',
                source: 'HN Algolia Live'
              });
            }
          }
        }

        basePayload = {
          sourceMode: 'static',
          updatedAt: now,
          indicators: {
            dxy,
            us10y: { symbol: '^TNX', label: 'US 10Y Yield', available: false, reason: 'Butuh proxy /api/macro (Yahoo)', history: [] },
            vix: { symbol: '^VIX', label: 'VIX Volatility', available: false, reason: 'Butuh proxy /api/macro (Yahoo)', history: [] },
            nasdaq: { symbol: '^IXIC', label: 'Nasdaq Composite', available: false, reason: 'Butuh proxy /api/macro (Yahoo)', history: [] },
            spx: { symbol: '^GSPC', label: 'S&P 500', available: false, history: [] },
            fng,
            cryptoGlobal
          },
          news
        };
      }

      // Attach live 1h closing series for rolling correlation computation
      const seriesResults = await Promise.allSettled(assetSyms.map(s => this._fetch1hSeries(s, hasProxy)));
      const assetSeries = {};
      assetSyms.forEach((s, idx) => {
        const res = seriesResults[idx];
        if (res.status === 'fulfilled' && Array.isArray(res.value) && res.value.length) {
          assetSeries[s] = res.value;
        }
      });
      // For XAUUSD in static mode, gold return series matches PAXGUSDT (tokenized physical gold)
      if (!assetSeries.XAUUSD && assetSeries.PAXGUSDT) {
        assetSeries.XAUUSD = assetSeries.PAXGUSDT;
      }

      basePayload.assetSeries = assetSeries;
      this.macroCache = basePayload;
      this.macroCacheTs = Date.now();
      return basePayload;
    }

    _emitStatus(customNote, opts = {}) {
      this.onStatus({
        provider: this.provider,
        binanceConnected: this.binanceConnected,
        derivConnected: this.derivConnected,
        hasBackendProxy: Boolean(this.hasBackendProxy),
        note: customNote || '',
        silent: Boolean(opts.silent),
        derivLastError: this.derivLastError || ''
      });
    }
  }

  const exported = {
    MARKETS,
    CONTRACT_SPEC,
    TF_TO_SEC,
    LiveFeedManager
  };
  if (typeof module === 'object' && module.exports) {
    module.exports = exported;
  }
  root.BandzFeedManager = exported;
  // Single source of truth for position sizing (contract size per instrument)
  root.BandzInstrumentSpec = MARKETS;
}(typeof self !== 'undefined' ? self : globalThis));
