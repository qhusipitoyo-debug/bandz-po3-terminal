/**
 * Bandz Po3 Web Trading Terminal — Interactive Order Execution & Paper Trade Desk
 * Handles Market / Limit / Stop Buy & Sell orders with SL, TP1 (partial + Auto-BE), TP2,
 * live tick execution, unrealized PnL, R-Multiple tracking, and localStorage persistence.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.BandzTradeDesk = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const STORAGE_KEY = 'bandz_po3_trade_desk_v1';

  // Per-instrument contract size: PnL per 1.0 price move for 1 qty unit.
  // XAUUSD is quoted in lots where 1 lot = 100 oz (MT5/COMEX standard), crypto is 1 unit = 1 coin.
  const FALLBACK_CONTRACT_SIZE = {
    XAUUSD: 100, PAXGUSDT: 1, BTCUSDT: 1, ETHUSDT: 1, SOLUSDT: 1, XRPUSDT: 1
  };

  const GLOBAL_SCOPE = typeof self !== 'undefined' ? self
    : (typeof globalThis !== 'undefined' ? globalThis : null);

  function contractSizeFor(symbol) {
    // Prefer the shared instrument registry published by feed-manager.js so sizing has a
    // single source of truth; fall back to the built-in map when the desk runs standalone.
    let spec = null;
    try {
      const reg = GLOBAL_SCOPE && (GLOBAL_SCOPE.BandzInstrumentSpec
        || (GLOBAL_SCOPE.BandzFeedManager && GLOBAL_SCOPE.BandzFeedManager.MARKETS));
      spec = reg ? reg[symbol] : null;
    } catch (_) { spec = null; }
    const cs = Number(spec && spec.contractSize);
    if (Number.isFinite(cs) && cs > 0) return cs;
    const fb = FALLBACK_CONTRACT_SIZE[symbol];
    return Number.isFinite(fb) && fb > 0 ? fb : 1;
  }

  class TradeDesk {
    constructor(opts = {}) {
      this.onUpdate = opts.onUpdate || (() => {});
      this.onEvent = opts.onEvent || (() => {});
      this.state = this._load() || {
        initialBalance: 10000,
        balance: 10000,
        orders: [], // active + closed manual trades
        nextId: 1
      };
    }

    _load() {
      try {
        if (typeof localStorage === 'undefined') return null;
        const raw = localStorage.getItem(STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.orders) && Number.isFinite(parsed.balance)) {
          return parsed;
        }
      } catch (_) { /* ignore */ }
      return null;
    }

    _save() {
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state));
        }
      } catch (_) { /* ignore */ }
    }

    resetAccount(initialBalance = 10000) {
      const bal = Math.max(100, Number(initialBalance) || 10000);
      this.state = {
        initialBalance: bal,
        balance: bal,
        orders: [],
        nextId: 1
      };
      this._save();
      this.onUpdate();
    }

    placeOrder({
      symbol,
      side, // 'BUY' | 'SELL'
      orderType, // 'MARKET' | 'LIMIT' | 'STOP'
      qty,
      entryPrice,
      sl,
      tp1,
      tp2,
      partialPct = 50,
      autoBe = true,
      currentBid,
      currentAsk,
      sourceTag = 'MANUAL'
    }) {
      const cleanSide = String(side).toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
      const cleanType = ['LIMIT', 'STOP'].includes(String(orderType).toUpperCase()) ? String(orderType).toUpperCase() : 'MARKET';
      const size = Number(qty);
      if (!Number.isFinite(size) || size <= 0) {
        return { ok: false, error: 'Ukuran posisi (Qty / Lot) harus lebih dari 0.' };
      }

      const marketExecPx = cleanSide === 'BUY' ? Number(currentAsk || entryPrice) : Number(currentBid || entryPrice);
      const entry = cleanType === 'MARKET' ? marketExecPx : Number(entryPrice);
      if (!Number.isFinite(entry) || entry <= 0) {
        return { ok: false, error: 'Harga Entry tidak valid.' };
      }

      const slVal = Number.isFinite(Number(sl)) && Number(sl) > 0 ? Number(sl) : null;
      const tp1Val = Number.isFinite(Number(tp1)) && Number(tp1) > 0 ? Number(tp1) : null;
      const tp2Val = Number.isFinite(Number(tp2)) && Number(tp2) > 0 ? Number(tp2) : null;

      if (slVal !== null) {
        if (cleanSide === 'BUY' && slVal >= entry) return { ok: false, error: 'Untuk BUY, Stop Loss harus di bawah Entry.' };
        if (cleanSide === 'SELL' && slVal <= entry) return { ok: false, error: 'Untuk SELL, Stop Loss harus di atas Entry.' };
      }
      if (tp1Val !== null) {
        if (cleanSide === 'BUY' && tp1Val <= entry) return { ok: false, error: 'Untuk BUY, TP1 harus di atas Entry.' };
        if (cleanSide === 'SELL' && tp1Val >= entry) return { ok: false, error: 'Untuk SELL, TP1 harus di bawah Entry.' };
      }
      if (tp2Val !== null) {
        if (cleanSide === 'BUY' && tp2Val <= entry) return { ok: false, error: 'Untuk BUY, TP2 harus di atas Entry.' };
        if (cleanSide === 'SELL' && tp2Val >= entry) return { ok: false, error: 'Untuk SELL, TP2 harus di bawah Entry.' };
      }

      const now = Date.now();
      const contractSize = contractSizeFor(symbol);
      const order = {
        id: `ORD-${String(this.state.nextId++).padStart(4, '0')}`,
        symbol,
        side: cleanSide,
        orderType: cleanType,
        qty: size,
        remainingQty: size,
        contractSize,
        entry,
        sl: slVal,
        initialSl: slVal,
        tp1: tp1Val,
        tp2: tp2Val,
        partialPct: Math.max(0, Math.min(100, Number(partialPct) || 50)),
        autoBe: Boolean(autoBe),
        status: cleanType === 'MARKET' ? 'OPEN' : 'PENDING',
        createdAt: now,
        filledAt: cleanType === 'MARKET' ? now : null,
        tp1HitAt: null,
        closedAt: null,
        closePrice: null,
        realizedPnl: 0,
        unrealizedPnl: 0,
        lastMark: marketExecPx || entry,
        sourceTag
      };

      this.state.orders.unshift(order);
      if (this.state.orders.length > 200) this.state.orders.pop();
      this._save();
      this.onEvent({
        t: now,
        kind: cleanType === 'MARKET' ? 'MANUAL_OPEN' : 'MANUAL_PENDING',
        side: cleanSide === 'BUY' ? 1 : -1,
        price: entry,
        text: `${cleanSide} ${cleanType} ${symbol} (${size}) @ ${entry}${slVal ? ` | SL ${slVal}` : ''}${tp1Val ? ` | TP1 ${tp1Val}` : ''}`
      });
      this.onUpdate();
      return { ok: true, order };
    }

    onTick(symbol, bid, ask, mid, nowMs = Date.now()) {
      const b = Number.isFinite(bid) ? bid : mid;
      const a = Number.isFinite(ask) ? ask : mid;
      if (!Number.isFinite(b) || !Number.isFinite(a)) return;

      let dirty = false;
      for (const o of this.state.orders) {
        if (o.symbol !== symbol) continue;
        const isBuy = o.side === 'BUY';

        if (o.status === 'PENDING') {
          let trigger = false;
          if (o.orderType === 'LIMIT') {
            trigger = isBuy ? a <= o.entry : b >= o.entry;
          } else if (o.orderType === 'STOP') {
            trigger = isBuy ? a >= o.entry : b <= o.entry;
          }
          if (trigger) {
            o.status = 'OPEN';
            o.filledAt = nowMs;
            o.lastMark = isBuy ? b : a;
            dirty = true;
            this.onEvent({
              t: nowMs,
              kind: 'MANUAL_FILL',
              side: isBuy ? 1 : -1,
              price: o.entry,
              text: `${o.id} ${o.side} ${o.orderType} ${o.symbol} TERISI @ ${o.entry}`
            });
          }
          continue;
        }

        if (o.status === 'OPEN' || o.status === 'RUNNER') {
          const exitMark = isBuy ? b : a;
          o.lastMark = exitMark;
          const dir = isBuy ? 1 : -1;
          // Contract multiplier: 1 lot XAU = 100 oz, crypto 1 unit = 1 coin
          const cs = Number(o.contractSize) > 0 ? Number(o.contractSize) : contractSizeFor(o.symbol);
          o.unrealizedPnl = (exitMark - o.entry) * dir * o.remainingQty * cs;

          // Check SL
          if (o.sl !== null && (isBuy ? exitMark <= o.sl : exitMark >= o.sl)) {
            const pnl = (o.sl - o.entry) * dir * o.remainingQty * cs;
            o.realizedPnl += pnl;
            this.state.balance += pnl;
            o.unrealizedPnl = 0;
            o.remainingQty = 0;
            o.closePrice = o.sl;
            o.closedAt = nowMs;
            const atBe = o.status === 'RUNNER' && Math.abs(o.sl - o.entry) < 1e-8;
            o.status = atBe ? 'CLOSED_BE' : 'CLOSED_SL';
            dirty = true;
            this.onEvent({
              t: nowMs,
              kind: atBe ? 'BE' : 'SL',
              side: dir,
              price: o.sl,
              text: `${o.id} ${o.symbol} ${atBe ? 'Breakeven' : 'Stop Loss'} @ ${o.sl} (${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)})`
            });
            continue;
          }

          // Check TP2
          if (o.tp2 !== null && (isBuy ? exitMark >= o.tp2 : exitMark <= o.tp2)) {
            const pnl = (o.tp2 - o.entry) * dir * o.remainingQty * cs;
            o.realizedPnl += pnl;
            this.state.balance += pnl;
            o.unrealizedPnl = 0;
            o.remainingQty = 0;
            o.closePrice = o.tp2;
            o.closedAt = nowMs;
            if (!o.tp1HitAt) o.tp1HitAt = nowMs;
            o.status = 'CLOSED_TP2';
            dirty = true;
            this.onEvent({
              t: nowMs,
              kind: 'TP2',
              side: dir,
              price: o.tp2,
              text: `${o.id} ${o.symbol} TP2 ✓ @ ${o.tp2} (Total ${o.realizedPnl >= 0 ? '+' : ''}$${o.realizedPnl.toFixed(2)})`
            });
            continue;
          }

          // Check TP1 (partial close + Auto-BE)
          if (o.status === 'OPEN' && o.tp1 !== null && (isBuy ? exitMark >= o.tp1 : exitMark <= o.tp1)) {
            const closeFraction = o.tp2 !== null ? (o.partialPct / 100.0) : 1.0;
            const closeQty = Math.min(o.remainingQty, o.qty * closeFraction);
            const pnl = (o.tp1 - o.entry) * dir * closeQty * cs;
            o.realizedPnl += pnl;
            this.state.balance += pnl;
            o.remainingQty = Math.max(0, o.remainingQty - closeQty);
            o.tp1HitAt = nowMs;
            if (o.remainingQty <= 1e-8) {
              o.remainingQty = 0;
              o.unrealizedPnl = 0;
              o.closePrice = o.tp1;
              o.closedAt = nowMs;
              o.status = 'CLOSED_TP1';
            } else {
              o.status = 'RUNNER';
              if (o.autoBe) o.sl = o.entry;
              o.unrealizedPnl = (exitMark - o.entry) * dir * o.remainingQty * cs;
            }
            dirty = true;
            this.onEvent({
              t: nowMs,
              kind: 'TP1',
              side: dir,
              price: o.tp1,
              text: `${o.id} ${o.symbol} TP1 ✓ @ ${o.tp1} (+$${pnl.toFixed(2)})${o.status === 'RUNNER' && o.autoBe ? ' · SL → BE' : ''}`
            });
          }
        }
      }

      if (dirty) {
        this._save();
        this.onUpdate();
      }
    }

    cancelOrder(id) {
      const o = this.state.orders.find(x => x.id === id);
      if (!o || o.status !== 'PENDING') return false;
      o.status = 'CANCELLED';
      o.closedAt = Date.now();
      this._save();
      this.onUpdate();
      return true;
    }

    moveSlToBe(id) {
      const o = this.state.orders.find(x => x.id === id);
      if (!o || (o.status !== 'OPEN' && o.status !== 'RUNNER')) return false;
      o.sl = o.entry;
      this._save();
      this.onUpdate();
      return true;
    }

    closePartial(id, fraction = 0.5) {
      const o = this.state.orders.find(x => x.id === id);
      if (!o || (o.status !== 'OPEN' && o.status !== 'RUNNER')) return false;
      const closeQty = Math.min(o.remainingQty, o.remainingQty * fraction);
      const dir = o.side === 'BUY' ? 1 : -1;
      const cs = Number(o.contractSize) > 0 ? Number(o.contractSize) : contractSizeFor(o.symbol);
      const mark = o.lastMark || o.entry;
      const pnl = (mark - o.entry) * dir * closeQty * cs;
      o.realizedPnl += pnl;
      this.state.balance += pnl;
      o.remainingQty = Math.max(0, o.remainingQty - closeQty);
      if (o.remainingQty <= 1e-8) {
        o.remainingQty = 0;
        o.unrealizedPnl = 0;
        o.closePrice = mark;
        o.closedAt = Date.now();
        o.status = 'CLOSED_MANUAL';
      } else {
        o.unrealizedPnl = (mark - o.entry) * dir * o.remainingQty * cs;
      }
      this._save();
      this.onUpdate();
      return true;
    }

    closePosition(id, currentPrice) {
      const o = this.state.orders.find(x => x.id === id);
      if (!o || (o.status !== 'OPEN' && o.status !== 'RUNNER')) return false;
      const dir = o.side === 'BUY' ? 1 : -1;
      const cs = Number(o.contractSize) > 0 ? Number(o.contractSize) : contractSizeFor(o.symbol);
      const mark = Number.isFinite(currentPrice) ? currentPrice : (o.lastMark || o.entry);
      const pnl = (mark - o.entry) * dir * o.remainingQty * cs;
      o.realizedPnl += pnl;
      this.state.balance += pnl;
      o.unrealizedPnl = 0;
      o.remainingQty = 0;
      o.closePrice = mark;
      o.closedAt = Date.now();
      o.status = 'CLOSED_MANUAL';
      this._save();
      this.onEvent({
        t: Date.now(),
        kind: 'MANUAL_CLOSE',
        side: dir,
        price: mark,
        text: `${o.id} ${o.symbol} Closed @ ${mark} (${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)})`
      });
      this.onUpdate();
      return true;
    }

    updateLevels(id, sl, tp1, tp2) {
      const o = this.state.orders.find(x => x.id === id);
      if (!o || !['PENDING', 'OPEN', 'RUNNER'].includes(o.status)) return false;
      if (sl !== undefined) o.sl = Number.isFinite(Number(sl)) && Number(sl) > 0 ? Number(sl) : null;
      if (tp1 !== undefined) o.tp1 = Number.isFinite(Number(tp1)) && Number(tp1) > 0 ? Number(tp1) : null;
      if (tp2 !== undefined) o.tp2 = Number.isFinite(Number(tp2)) && Number(tp2) > 0 ? Number(tp2) : null;
      this._save();
      this.onUpdate();
      return true;
    }

    getSummary() {
      let unrealized = 0;
      let activeCount = 0;
      let pendingCount = 0;
      let closedCount = 0;
      let wins = 0;
      let totalRealized = 0;

      for (const o of this.state.orders) {
        if (o.status === 'OPEN' || o.status === 'RUNNER') {
          activeCount += 1;
          unrealized += o.unrealizedPnl || 0;
        } else if (o.status === 'PENDING') {
          pendingCount += 1;
        } else if (o.status.startsWith('CLOSED_')) {
          closedCount += 1;
          totalRealized += o.realizedPnl || 0;
          if ((o.realizedPnl || 0) > 0) wins += 1;
        }
      }

      return {
        initialBalance: this.state.initialBalance,
        balance: this.state.balance,
        equity: this.state.balance + unrealized,
        unrealized,
        totalRealized,
        activeCount,
        pendingCount,
        closedCount,
        winRate: closedCount > 0 ? Math.round((wins * 100) / closedCount) : 0
      };
    }

    getActiveForSymbol(symbol) {
      return this.state.orders.filter(o => o.symbol === symbol && ['PENDING', 'OPEN', 'RUNNER'].includes(o.status));
    }
  }

  return { TradeDesk, contractSizeFor };
}));
