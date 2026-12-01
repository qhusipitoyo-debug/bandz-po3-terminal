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
      this.activeSymbol = 'XAUUSD';
      this.activeTf = '5m';

      this.binanceWs = null;
      this.binanceConnected = false;
      this.derivWs = null;
      this.derivConnected = false;
      this.derivSubs = new Map();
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
            bid: Math.round((px - 0.18) * 100) / 100,
            ask: Math.round((px + 0.18) * 100) / 100,
            changePct: (this.quotes.XAUUSD && Number.isFinite(this.quotes.XAUUSD.changePct)) ? this.quotes.XAUUSD.changePct : paxgChg,
            source: 'Gold-API Spot'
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
          bnd.quoteBasis = Math.abs(d) / Math.max(last.c, 1) < 0.02 ? d : 0;
        }
        adj = px + bnd.quoteBasis;
      }
      px = adj;
      if (sym === 'XAUUSD' && nowBucket > last.t) {
        // Bucket baru dimulai: buka SATU candle baru dari close sebelumnya (tanpa mengarang candle perantara,
        // karena candle palsu h=l=px menghasilkan sweep/CISD/fase palsu).
        // Bila gap lebih dari 6 candle (market tutup/weekend) jangan disambung; tunggu refresh REST.
        if ((nowBucket - last.t) > tfMs * 6) return null;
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
      // Harga quote (Gold-API spot) dan candle (Yahoo COMEX GC=F) beda basis. Jika dicampur langsung,
      // high/low candle live tercemar -> sweep C2 / CISD palsu. Kunci selisih basis sekali per bundle
      // (saat quote pertama masuk) lalu koreksi semua tick berikutnya.
      if (Math.abs(px - last.c) / Math.max(last.c, 1) < 0.05) {
        last.c = px;
        if (px > last.h) last.h = px;
        if (px < last.l) last.l = px;
        return false;
      }
      return null;
    }

    async fetchBinanceCandlesDirect(symbol, tf, limit = 720) {
      const iv = TF_TO_BINANCE[tf] || '5m';
      const url = `${BINANCE_REST}/klines?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(iv)}&limit=${limit}`;
      const r = await fetch(url, { cache: 'no-store' });
      if (!r.ok) throw new Error(`Binance HTTP ${r.status}`);
      const rows = await r.json();
      return rows.map(row => ({
        t: Number(row[0]),
        tc: Number(row[6]),
        o: parseFloat(row[1]),
        h: parseFloat(row[2]),
        l: parseFloat(row[3]),
        c: parseFloat(row[4]),
        v: parseFloat(row[5])
      }));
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

      // Static fallback for XAUUSD when no backend proxy: synthesize from PAXGUSDT * Gold Spot ratio
      try {
        const [paxgBars, btcBars, ethBars, xauSpotRes] = await Promise.all([
          this.fetchBinanceCandlesDirect('PAXGUSDT', tf, 720),
          this.fetchBinanceCandlesDirect('BTCUSDT', tf, 720).catch(() => []),
          this.fetchBinanceCandlesDirect('ETHUSDT', tf, 720).catch(() => []),
          fetch(`${GOLD_API}/XAU`, { cache: 'no-store' }).then(r => r.json()).catch(() => null)
        ]);
        let ratio = 1;
        if (xauSpotRes && Number.isFinite(Number(xauSpotRes.price)) && paxgBars.length) {
          ratio = Number(xauSpotRes.price) / paxgBars[paxgBars.length - 1].c;
        }
        const xauBars = paxgBars.map(b => ({
          ...b,
          o: Math.round(b.o * ratio * 100) / 100,
          h: Math.round(b.h * ratio * 100) / 100,
          l: Math.round(b.l * ratio * 100) / 100,
          c: Math.round(b.c * ratio * 100) / 100
        }));
        const bundle = {
          ok: true,
          symbol: 'XAUUSD',
          interval: tf,
          source: 'Gold-API Spot + PAXG Proxy (Static Mode)',
          bars: xauBars,
          peers: [
            { name: 'BTC', logo: 'btc', invert: false, bars: btcBars },
            { name: 'ETH', logo: 'eth', invert: false, bars: ethBars }
          ]
        };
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
      const syms = ['btcusdt', 'ethusdt', 'solusdt', 'xrpusdt', 'paxgusdt'];
      const streams = [
        ...syms.map(s => `${s}@ticker`),
        ...syms.map(s => `${s}@kline_${iv}`)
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
                v: parseFloat(k.v)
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
      const key = `${this.activeSymbol}:${this.activeTf}`;
      const bnd = this.bundles[key];
      if (!bnd) return;

      const updateArr = (arr) => {
        if (!Array.isArray(arr) || arr.length === 0) return false;
        const last = arr[arr.length - 1];
        if (bar.t === last.t) {
          arr[arr.length - 1] = bar;
          return false;
        }
        if (bar.t > last.t) {
          arr.push(bar);
          if (arr.length > 900) arr.shift();
          return true;
        }
        return false;
      };

      if (sym === this.activeSymbol) {
        const added = updateArr(bnd.bars);
        this.onBarUpdate(this.activeSymbol, this.activeTf, bnd, added || isClosed);
      } else if (Array.isArray(bnd.peers)) {
        const peer = bnd.peers.find(p => p.name === sym);
        if (peer) updateArr(peer.bars);
      }
    }

    connectDerivStream() {
      this.closeDerivStream();
      const url = `${DERIV_WS_BASE}?app_id=${encodeURIComponent(this.derivAppId)}`;
      let settled = false;

      const timeoutId = setTimeout(() => {
        if (!settled) {
          this.derivConnected = false;
          this._emitStatus('Deriv WS timeout (ISP/Firewall?) — fallback ke Auto Feed aktif');
          try { if (this.derivWs) this.derivWs.close(); } catch (_) {}
        }
      }, 5500);

      try {
        const ws = new WebSocket(url);
        this.derivWs = ws;
        ws.onopen = () => {
          settled = true;
          clearTimeout(timeoutId);
          this.derivConnected = true;
          this._emitStatus('Deriv WebSocket v3 Online');
          this.subscribeDerivActive();
        };
        ws.onmessage = ev => {
          try {
            const msg = JSON.parse(ev.data);
            if (msg.error) {
              this._emitStatus(`Deriv: ${msg.error.message}`);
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
        ws.onerror = () => {
          settled = true;
          clearTimeout(timeoutId);
          this.derivConnected = false;
          this._emitStatus('Deriv WS gagal terhubung — Auto Feed tetap aktif');
        };
        ws.onclose = () => {
          clearTimeout(timeoutId);
          this.derivConnected = false;
          this._emitStatus();
        };
      } catch (e) {
        clearTimeout(timeoutId);
        this.derivConnected = false;
        this._emitStatus();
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
      if (this.derivWs) {
        try { this.derivWs.onclose = null; this.derivWs.close(); } catch (_) {}
        this.derivWs = null;
      }
      this.derivConnected = false;
    }

    _emitStatus(customNote) {
      this.onStatus({
        provider: this.provider,
        binanceConnected: this.binanceConnected,
        derivConnected: this.derivConnected,
        hasBackendProxy: Boolean(this.hasBackendProxy),
        note: customNote || ''
      });
    }
  }

  root.BandzFeedManager = {
    MARKETS,
    TF_TO_SEC,
    LiveFeedManager
  };
}(typeof self !== 'undefined' ? self : this));
