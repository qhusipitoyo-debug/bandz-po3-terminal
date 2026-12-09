/**
 * CyclePro AI v14.8 — Dedicated Interactive Chart
 * Renders the CyclePro engine result: candles, EMA 21/61/200, pattern /
 * liquidity-sweep / cycle markers, estimated DCH-DCL target zone and
 * active/fresh order levels. Wheel = zoom, drag = pan, dblclick = auto-fit.
 *
 * UMD export: module.exports (Node) / window.CycleProChart (browser).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.CycleProChart = factory().CycleProChart;
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const EMA_COLORS = {
    e21: 'rgba(242, 184, 75, 0.95)',
    e61: 'rgba(93, 183, 232, 0.95)',
    e200: 'rgba(180, 190, 205, 0.75)'
  };

  class CycleProChart {
    constructor(canvas, opts) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.analysis = null;
      this.digits = Number.isFinite(opts && opts.digits) ? opts.digits : 2;
      this.viewCount = 150;
      this.offset = 0;
      this.cross = null;
      this.drag = null;
      this._bind();
      if (typeof ResizeObserver !== 'undefined') {
        this._ro = new ResizeObserver(() => this.render());
        this._ro.observe(canvas.parentElement || canvas);
      }
    }

    setData(opts) {
      const o = opts || {};
      this.analysis = o.analysis || null;
      if (Number.isFinite(o.digits)) this.digits = o.digits;
      this.render();
    }

    resetView() {
      this.viewCount = 150;
      this.offset = 0;
      this.render();
    }

    _bind() {
      const c = this.canvas;
      c.addEventListener('wheel', e => {
        e.preventDefault();
        this.viewCount = clamp(Math.round(this.viewCount * (e.deltaY > 0 ? 1.12 : 0.89)), 30, 500);
        this.offset = 0;
        this.render();
      }, { passive: false });
      c.addEventListener('mousedown', e => {
        this.drag = { x: e.clientX, offset: this.offset };
      });
      window.addEventListener('mouseup', () => { this.drag = null; });
      c.addEventListener('mousemove', e => {
        const r = c.getBoundingClientRect();
        const x = e.clientX - r.left, y = e.clientY - r.top;
        if (this.drag) {
          const dpr = Math.min(window.devicePixelRatio || 1, 2);
          const W = c.width / dpr;
          const bw = Math.max(1, (W - 94) / Math.max(1, this.viewCount));
          const maxOff = Math.max(0, (this.analysis && this.analysis.bars ? this.analysis.bars.length : 0) - this.viewCount);
          this.offset = clamp(this.drag.offset + Math.round((e.clientX - this.drag.x) / bw), 0, maxOff);
        }
        this.cross = { x, y };
        this.render();
      });
      c.addEventListener('mouseleave', () => { this.cross = null; this.drag = null; this.render(); });
      c.addEventListener('dblclick', () => this.resetView());
    }

    render() {
      const c = this.canvas, ctx = this.ctx;
      if (!ctx) return;
      const parent = c.parentElement || c;
      const rect = parent.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const W = Math.max(320, Math.floor(rect.width));
      const H = Math.max(260, Math.floor(rect.height));
      if (c.width !== Math.floor(W * dpr) || c.height !== Math.floor(H * dpr)) {
        c.width = Math.floor(W * dpr);
        c.height = Math.floor(H * dpr);
      }
      c.style.width = '100%';
      c.style.height = '100%';
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Background
      ctx.fillStyle = '#040c13';
      ctx.fillRect(0, 0, W, H);
      const glow = ctx.createRadialGradient(W * 0.25, H * 0.12, 10, W * 0.25, H * 0.12, W * 0.7);
      glow.addColorStop(0, 'rgba(29, 116, 145, 0.16)');
      glow.addColorStop(1, 'rgba(4, 12, 19, 0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, W, H);

      const an = this.analysis;
      const bars = an && Array.isArray(an.bars) ? an.bars : [];
      if (!bars.length) {
        ctx.fillStyle = '#91aeb8';
        ctx.font = '600 14px "DM Sans", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('CyclePro AI · Menunggu data market...', W / 2, H / 2);
        return;
      }

      const n = bars.length;
      const count = Math.min(this.viewCount, n);
      this.offset = clamp(this.offset, 0, Math.max(0, n - count));
      const end = n - 1 - this.offset;
      const start = Math.max(0, end - count + 1);

      const padL = 10, padR = 84, padT = 38, padB = 28;
      const plotL = padL, plotR = W - padR, plotT = padT, plotB = H - padB;
      const plotW = Math.max(100, plotR - plotL), plotH = Math.max(100, plotB - plotT);
      const bw = plotW / Math.max(1, count);
      const barToX = i => plotL + (i - start + 0.5) * bw;

      // Price range from visible candles + EMA + cycle target
      let lo = Infinity, hi = -Infinity;
      for (let i = start; i <= end; i++) {
        if (bars[i].l < lo) lo = bars[i].l;
        if (bars[i].h > hi) hi = bars[i].h;
      }
      for (const arr of [an.ema21, an.ema61, an.ema200]) {
        if (!Array.isArray(arr)) continue;
        for (let i = start; i <= end; i++) {
          const v = arr[i];
          if (!Number.isFinite(v)) continue;
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
      const ct = an.cycleTargets || {};
      const hasCt = Number.isFinite(ct.t1) && Number.isFinite(ct.t2);
      if (hasCt) {
        const mid = (ct.t1 + ct.t2) / 2;
        if (mid > lo * 0.7 && mid < hi * 1.3) {
          lo = Math.min(lo, Math.min(ct.t1, ct.t2));
          hi = Math.max(hi, Math.max(ct.t1, ct.t2));
        }
      }
      if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) { lo = 0; hi = 1; }
      const pad = (hi - lo) * 0.06;
      lo -= pad; hi += pad;
      const priceToY = p => plotB - (p - lo) / (hi - lo) * plotH;
      const fmt = v => Number.isFinite(v) ? v.toFixed(this.digits) : '–';

      // ── Grid + price axis ──
      ctx.save();
      ctx.strokeStyle = 'rgba(120, 165, 180, 0.12)';
      ctx.fillStyle = '#7896a2';
      ctx.font = '10px monospace';
      ctx.textAlign = 'left';
      ctx.lineWidth = 1;
      for (let g = 0; g <= 5; g++) {
        const y = plotT + g * plotH / 5;
        ctx.beginPath(); ctx.moveTo(plotL, y); ctx.lineTo(plotR, y); ctx.stroke();
        const p = hi - g * (hi - lo) / 5;
        ctx.fillText(fmt(p), plotR + 6, y + 3);
      }
      const step = Math.max(1, Math.floor(count / 8));
      for (let i = start; i <= end; i += step) {
        const x = barToX(i);
        ctx.beginPath(); ctx.moveTo(x, plotT); ctx.lineTo(x, plotB); ctx.stroke();
        const d = new Date(bars[i].t);
        const label = `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
        ctx.fillText(label, x + 3, plotB + 14);
      }
      ctx.strokeStyle = 'rgba(120, 165, 180, 0.28)';
      ctx.strokeRect(plotL, plotT, plotW, plotH);
      ctx.restore();

      // ── Cycle target zone ──
      if (hasCt) {
        const yTop = priceToY(Math.max(ct.t1, ct.t2));
        const yBot = priceToY(Math.min(ct.t1, ct.t2));
        ctx.save();
        ctx.fillStyle = ct.bull ? 'rgba(255, 100, 125, 0.10)' : 'rgba(24, 209, 154, 0.10)';
        ctx.fillRect(plotL, yTop, plotW, Math.max(5, yBot - yTop));
        ctx.strokeStyle = ct.bull ? 'rgba(255, 100, 125, 0.55)' : 'rgba(24, 209, 154, 0.55)';
        ctx.setLineDash([5, 4]);
        ctx.strokeRect(plotL, yTop, plotW, Math.max(5, yBot - yTop));
        ctx.setLineDash([]);
        ctx.fillStyle = ct.bull ? '#ff8a9e' : '#5ce0bb';
        ctx.font = '700 10px "DM Sans", sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(`${ct.label}  ${fmt(Math.max(ct.t1, ct.t2))} / ${fmt(Math.min(ct.t1, ct.t2))}`, plotL + 6, yTop - 5);
        ctx.restore();
      }

      // ── EMA lines ──
      const emaDefs = [['e200', an.ema200], ['e61', an.ema61], ['e21', an.ema21]];
      for (const [key, arr] of emaDefs) {
        if (!Array.isArray(arr)) continue;
        ctx.save();
        ctx.strokeStyle = EMA_COLORS[key];
        ctx.lineWidth = key === 'e21' ? 1.8 : 1.4;
        ctx.beginPath();
        let started = false;
        for (let i = start; i <= end; i++) {
          const v = arr[i];
          if (!Number.isFinite(v)) continue;
          const x = barToX(i), y = priceToY(v);
          if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
        }
        ctx.stroke();
        ctx.restore();
      }

      // ── Candles ──
      const bodyW = Math.max(1.5, Math.min(15, bw * 0.62));
      for (let i = start; i <= end; i++) {
        const b = bars[i];
        const x = barToX(i);
        const bull = b.c >= b.o;
        const col = bull ? '#18d19a' : '#ff647d';
        const yH = priceToY(b.h), yL = priceToY(b.l);
        const yO = priceToY(b.o), yC = priceToY(b.c);
        ctx.strokeStyle = col; ctx.lineWidth = 1.1;
        ctx.beginPath(); ctx.moveTo(x, yH); ctx.lineTo(x, yL); ctx.stroke();
        ctx.fillStyle = col;
        ctx.fillRect(x - bodyW / 2, Math.min(yO, yC), bodyW, Math.max(1.5, Math.abs(yC - yO)));
      }

      // ── Markers (patterns, sweeps, cycle, fresh entries) ──
      const allMk = [];
      if (Array.isArray(an.markers)) allMk.push(...an.markers);
      if (Array.isArray(an.signalMarkers)) allMk.push(...an.signalMarkers);
      for (const mk of allMk) {
        if (mk.bar < start || mk.bar > end || !Number.isFinite(mk.price)) continue;
        const x = barToX(mk.bar), y = priceToY(mk.price);
        const isEntry = mk.kind === 'CyclePro';
        const isCycle = mk.kind === 'DCL' || mk.kind === 'WCL LOW';
        const col = isCycle ? '#c792ea' : mk.side === 1 ? '#18d19a' : mk.side === -1 ? '#ff647d' : '#f2b84b';
        ctx.save();
        ctx.fillStyle = col;
        ctx.strokeStyle = 'rgba(4,12,19,0.9)';
        ctx.lineWidth = 1;
        const off = isEntry ? 17 : 10;
        const up = mk.side !== -1;
        ctx.beginPath();
        if (isCycle || mk.kind === 'SWEEP') {
          ctx.arc(x, up ? y + off : y - off, isEntry ? 5 : 3.2, 0, Math.PI * 2);
        } else {
          const yy = up ? y + off : y - off;
          ctx.moveTo(x, yy - (up ? -6 : 6));
          ctx.lineTo(x - 5, yy + (up ? 6 : -6));
          ctx.lineTo(x + 5, yy + (up ? 6 : -6));
        }
        ctx.closePath();
        ctx.fill(); ctx.stroke();
        if (isEntry) {
          ctx.fillStyle = '#fff';
          ctx.font = '700 9px "DM Sans", sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText(mk.side === 1 ? 'BUY' : 'SELL', x, up ? y + 30 : y - 28);
        }
        ctx.restore();
      }

      // ── Order levels ──
      const od = an.displayOrder || {};
      if (od.valid) {
        const lines = [
          { p: od.entry, col: '#5db7e8', label: 'ENTRY', dash: [7, 4] },
          { p: od.sl, col: '#ff647d', label: od.be ? 'SL (BE)' : 'SL', dash: [7, 4] },
          { p: od.tp1, col: '#18d19a', label: 'TP1', dash: [2, 3] },
          { p: od.tp2, col: '#27d5e0', label: `TP2 1:${od.rr}`, dash: [2, 3] }
        ];
        ctx.save();
        ctx.font = '700 10px monospace';
        ctx.textAlign = 'left';
        for (const ln of lines) {
          if (!Number.isFinite(ln.p)) continue;
          const y = priceToY(ln.p);
          if (y < 0 || y > H) continue;
          ctx.strokeStyle = ln.col;
          ctx.lineWidth = ln.label === 'ENTRY' ? 1.7 : 1.2;
          ctx.setLineDash(ln.dash);
          ctx.beginPath(); ctx.moveTo(plotL, y); ctx.lineTo(plotR, y); ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = ln.col;
          ctx.fillText(`${ln.label} ${fmt(ln.p)}`, plotL + 6, y - 4);
        }
        ctx.restore();
      }

      // ── Crosshair + OHLC readout ──
      if (this.cross && this.cross.x >= plotL && this.cross.x <= plotR && this.cross.y >= plotT && this.cross.y <= plotB) {
        const idx = clamp(start + Math.floor((this.cross.x - plotL) / bw), start, end);
        const b = bars[idx];
        const x = barToX(idx), y = this.cross.y;
        ctx.save();
        ctx.strokeStyle = 'rgba(200, 225, 235, 0.45)';
        ctx.setLineDash([3, 3]);
        ctx.beginPath(); ctx.moveTo(x, plotT); ctx.lineTo(x, plotB); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(plotL, y); ctx.lineTo(plotR, y); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = '#dff5fb';
        ctx.fillText(fmt(lo + (plotB - y) / plotH * (hi - lo)), plotR + 6, y + 3);
        const d = new Date(b.t);
        const stamp = `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')} UTC`;
        const e21 = Array.isArray(an.ema21) ? an.ema21[idx] : NaN;
        const e61 = Array.isArray(an.ema61) ? an.ema61[idx] : NaN;
        ctx.font = '700 11px monospace';
        ctx.textAlign = 'left';
        ctx.fillText(`${stamp}  O ${fmt(b.o)}  H ${fmt(b.h)}  L ${fmt(b.l)}  C ${fmt(b.c)}  |  E21 ${fmt(e21)}  E61 ${fmt(e61)}`, plotL + 8, plotT - 12);
        ctx.restore();
      }

      // ── Legend ──
      ctx.save();
      ctx.font = '10px "DM Sans", sans-serif';
      ctx.textAlign = 'left';
      let lx = plotL + 8;
      const ly = plotB - 7;
      const legend = [
        ['EMA 21', EMA_COLORS.e21], ['EMA 61', EMA_COLORS.e61], ['EMA 200', EMA_COLORS.e200],
        ['▲ Entry', '#18d19a'], ['◆ Sweep', '#f2b84b'], ['● DCL/WCL', '#c792ea']
      ];
      for (const [txt, col] of legend) {
        ctx.fillStyle = col;
        ctx.fillRect(lx, ly - 7, 7, 7);
        ctx.fillStyle = '#91aeb8';
        ctx.fillText(txt, lx + 10, ly);
        lx += ctx.measureText(txt).width + 30;
      }
      ctx.restore();
    }
  }

  return { CycleProChart };
}));
