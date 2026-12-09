/**
 * Bandz Po3 Profiler — Interactive HiDPI Canvas Trading Chart
 * Renders live candlesticks, 3 right-side NY-anchored HTF candle lanes (FVG/VI/PSP/Countdown),
 * C1-C4 Po3 profile, T-Spot zones, CISD + 3m/5m MTF, STDV bands, diagonal SMT/SSMT,
 * PDH/PDL/Opens/HTF Liquidity, automated Po3 Orders & live Manual TradeDesk positions.
 */
(function (root) {
  'use strict';

  class BandzPo3Chart {
    constructor(canvas, opts = {}) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.onPickPrice = opts.onPickPrice || null;
      this.onCrosshair = opts.onCrosshair || null;

      this.analysis = null;
      this.manualOrders = [];
      this.quote = null;
      this.digits = 2;

      // Viewport state
      this.barWidth = 7.5;       // px per main chart bar slot
      this.scrollOffset = 0;     // bars scrolled left from right-edge default
      this.yZoom = 1.0;          // 1.0 = auto fit
      this.yShift = 0;           // price units manual pan offset
      this.autoScaleY = true;

      // Pointer interaction state
      this.hoverX = null;
      this.hoverY = null;
      this.isDragging = false;
      this.isYDragging = false;
      this.dragStartX = 0;
      this.dragStartY = 0;
      this.dragStartScroll = 0;
      this.dragStartYZoom = 1;
      this.pickMode = null; // null | 'entry' | 'sl' | 'tp1' | 'tp2'

      // Computed frame geometry (updated every render)
      this._geom = null;

      this._bindEvents();
      this._resizeObserver = new ResizeObserver(() => this.resize());
      this._resizeObserver.observe(this.canvas.parentElement || this.canvas);
      this.resize();
    }

    setPickMode(mode) {
      this.pickMode = mode;
      this.canvas.style.cursor = mode ? 'crosshair' : 'grab';
      this.render();
    }

    resetView() {
      this.barWidth = 7.5;
      this.scrollOffset = 0;
      this.yZoom = 1.0;
      this.yShift = 0;
      this.autoScaleY = true;
      this.render();
    }

    zoomBy(factor) {
      this.barWidth = Math.max(2.5, Math.min(28, this.barWidth * factor));
      this.render();
    }

    setData({ analysis, manualOrders, quote, digits, cpAnalysis, cpOverlay }) {
      this.analysis = analysis;
      this.manualOrders = Array.isArray(manualOrders) ? manualOrders : [];
      this.quote = quote || null;
      if (Number.isFinite(digits)) this.digits = digits;
      this.cpAnalysis = cpAnalysis || null;
      this.cpOverlay = Boolean(cpOverlay);
      this.render();
    }

    resize() {
      const parent = this.canvas.parentElement;
      if (!parent) return;
      const rect = parent.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(320, Math.floor(rect.width));
      const h = Math.max(420, Math.floor(rect.height));
      if (this.canvas.width !== w * dpr || this.canvas.height !== h * dpr) {
        this.canvas.width = w * dpr;
        this.canvas.height = h * dpr;
        this.canvas.style.width = `${w}px`;
        this.canvas.style.height = `${h}px`;
      }
      this.render();
    }

    _bindEvents() {
      const c = this.canvas;
      c.addEventListener('mousedown', e => {
        const rect = c.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        if (this.pickMode && this._geom && x < this._geom.plotRight) {
          const price = this._yToPrice(y);
          if (Number.isFinite(price) && this.onPickPrice) {
            this.onPickPrice(this.pickMode, Number(price.toFixed(this.digits)));
          }
          this.setPickMode(null);
          return;
        }
        if (this._geom && x >= this._geom.plotRight) {
          this.isYDragging = true;
          this.autoScaleY = false;
          this.dragStartY = y;
          this.dragStartYZoom = this.yZoom;
          c.style.cursor = 'ns-resize';
        } else {
          this.isDragging = true;
          this.dragStartX = x;
          this.dragStartScroll = this.scrollOffset;
          c.style.cursor = 'grabbing';
        }
      });

      window.addEventListener('mousemove', e => {
        const rect = c.getBoundingClientRect();
        const x = e.clientX - rect.left;
        const y = e.clientY - rect.top;
        if (this.isDragging) {
          const dx = x - this.dragStartX;
          this.scrollOffset = Math.max(-20, Math.min(600, this.dragStartScroll + dx / this.barWidth));
          this.render();
          return;
        }
        if (this.isYDragging) {
          const dy = y - this.dragStartY;
          this.yZoom = Math.max(0.35, Math.min(4.0, this.dragStartYZoom * (1 + dy * 0.004)));
          this.render();
          return;
        }
        if (x >= 0 && x <= rect.width && y >= 0 && y <= rect.height) {
          this.hoverX = x;
          this.hoverY = y;
          this.render();
        }
      });

      window.addEventListener('mouseup', () => {
        if (this.isDragging || this.isYDragging) {
          this.isDragging = false;
          this.isYDragging = false;
          c.style.cursor = this.pickMode ? 'crosshair' : 'grab';
        }
      });

      c.addEventListener('mouseleave', () => {
        this.hoverX = null;
        this.hoverY = null;
        this.render();
      });

      c.addEventListener('dblclick', () => this.resetView());

      c.addEventListener('wheel', e => {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.12 : 0.89;
        this.barWidth = Math.max(2.5, Math.min(28, this.barWidth * factor));
        this.render();
      }, { passive: false });
    }

    _yToPrice(y) {
      if (!this._geom) return NaN;
      const { plotTop, plotBot, minP, maxP } = this._geom;
      const ratio = 1 - (y - plotTop) / Math.max(1, plotBot - plotTop);
      return minP + ratio * (maxP - minP);
    }

    render() {
      const ctx = this.ctx;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const W = this.canvas.width / dpr;
      const H = this.canvas.height / dpr;
      if (W <= 0 || H <= 0) return;

      ctx.save();
      ctx.scale(dpr, dpr);

      // Background
      ctx.fillStyle = '#040c13';
      ctx.fillRect(0, 0, W, H);

      // Subtle radial glow
      const grad = ctx.createRadialGradient(W * 0.2, H * 0.15, 20, W * 0.2, H * 0.15, W * 0.65);
      grad.addColorStop(0, 'rgba(20, 108, 138, 0.13)');
      grad.addColorStop(1, 'rgba(4, 12, 19, 0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, W, H);

      const an = this.analysis;
      if (!an || !Array.isArray(an.bars) || an.bars.length === 0) {
        ctx.fillStyle = '#91aeb8';
        ctx.font = '600 14px "DM Sans", sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('Memuat live market candles & Bandz Po3 Profiler...', W / 2, H / 2);
        ctx.restore();
        return;
      }

      const cfg = an.cfg;
      const bars = an.bars;
      const N = bars.length;
      const digits = this.digits;
      const fmt = v => Number.isFinite(v) ? v.toFixed(digits) : '–';

      const padLeft = 10;
      const padRight = 92; // Price axis width
      const padTop = 36;
      const padBot = 26;
      const plotLeft = padLeft;
      const plotRight = W - padRight;
      const plotTop = padTop;
      const plotBot = H - padBot;
      const plotW = Math.max(100, plotRight - plotLeft);
      const plotH = Math.max(100, plotBot - plotTop);

      // Calculate HTF Lane Layout in virtual bar slots beyond (N - 1)
      const htfActive = cfg.po3ShowCandles;
      let htfReservedSlots = 0;
      const laneSlots = [];
      const laneGapEff = Math.max(2, Math.min(8, Math.round(cfg.poLaneGap * 0.55)));
      const htfCandleSlot = Math.max(2, Math.min(4, cfg.poCandleW + 1.4));
      if (htfActive) {
        let cursor = Math.max(4, Math.min(14, cfg.poRightOffset));
        for (let li = 0; li < an.poLanes.length; li++) {
          const ln = an.poLanes[li];
          if (ln.active && ln.candles.length > 0) {
            laneSlots.push({ lane: ln, startOffset: cursor, slotW: htfCandleSlot });
            cursor += ln.count * htfCandleSlot + laneGapEff;
          }
        }
        htfReservedSlots = cursor + 6;
      } else {
        htfReservedSlots = 12;
      }

      // Compute visible slot mapping: barIndex 0..(N-1) + right-side reserved slots
      const bw = this.barWidth;
      const rightAnchorBar = (N - 1) + htfReservedSlots - this.scrollOffset;
      const barToX = idx => plotRight - (rightAnchorBar - idx) * bw;
      const xToBar = x => rightAnchorBar - (plotRight - x) / bw;

      // Time-to-X helper (supports future timestamps beyond N-1 without gap distortion)
      const tfSec = (root.BandzPo3Engine && typeof root.BandzPo3Engine.tfSeconds === 'function')
        ? root.BandzPo3Engine.tfSeconds(an.chartTf)
        : NaN;
      const chartMs = Number.isFinite(tfSec) && tfSec > 0
        ? tfSec * 1000
        : ((an.bars.length >= 2) ? Math.max(60000, an.bars[N - 1].t - an.bars[N - 2].t) : 300000);
      const timeToX = tMs => {
        if (!Number.isFinite(tMs)) return NaN;
        if (tMs <= bars[0].t) {
          return barToX(0 - (bars[0].t - tMs) / chartMs);
        }
        if (tMs >= bars[N - 1].t) {
          return barToX((N - 1) + (tMs - bars[N - 1].t) / chartMs);
        }
        // Binary search in bars
        let lo = 0, hi = N - 1;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          if (bars[mid].t === tMs) return barToX(mid);
          if (bars[mid].t < tMs) lo = mid + 1;
          else hi = mid - 1;
        }
        const i0 = Math.max(0, hi);
        const i1 = Math.min(N - 1, lo);
        const spanT = bars[i1].t - bars[i0].t;
        const frac = spanT > 0 ? (tMs - bars[i0].t) / spanT : 0;
        return barToX(i0 + frac);
      };

      const visStartIdx = Math.max(0, Math.floor(xToBar(plotLeft)) - 2);
      const visEndIdx = Math.min(N - 1, Math.ceil(xToBar(plotRight)) + 2);

      // Determine Y price range across visible bars + active HTF lanes + visible orders/levels
      let minP = Infinity, maxP = -Infinity;
      for (let i = visStartIdx; i <= visEndIdx; i++) {
        if (bars[i].l < minP) minP = bars[i].l;
        if (bars[i].h > maxP) maxP = bars[i].h;
      }
      if (htfActive) {
        for (const ls of laneSlots) {
          for (const cd of ls.lane.candles) {
            if (cd.l < minP) minP = cd.l;
            if (cd.h > maxP) maxP = cd.h;
          }
        }
      }
      // Include active order levels & visible T-Spots
      if (cfg.poOrdOn && an.displayOrder && an.displayOrder.status >= 0 && an.displayOrder.status <= 2) {
        const od = an.displayOrder;
        minP = Math.min(minP, od.sl, od.entry, od.tp1, od.tp2);
        maxP = Math.max(maxP, od.sl, od.entry, od.tp1, od.tp2);
      }
      for (const mo of this.manualOrders) {
        if (!['PENDING', 'OPEN', 'RUNNER'].includes(mo.status)) continue;
        for (const lv of [mo.entry, mo.sl, mo.tp1, mo.tp2]) {
          if (Number.isFinite(lv)) {
            minP = Math.min(minP, lv);
            maxP = Math.max(maxP, lv);
          }
        }
      }
      for (const rc of an.visibleRecs) {
        if (rc.zone3) { minP = Math.min(minP, rc.zone3.bot); maxP = Math.max(maxP, rc.zone3.top); }
        if (rc.zone4) { minP = Math.min(minP, rc.zone4.bot); maxP = Math.max(maxP, rc.zone4.top); }
      }

      if (!Number.isFinite(minP) || !Number.isFinite(maxP) || maxP <= minP) {
        minP = an.lastPrice * 0.99;
        maxP = an.lastPrice * 1.01;
      }
      const rawSpan = maxP - minP;
      const midP = (maxP + minP) / 2;
      const effSpan = (rawSpan * 1.24) / (this.autoScaleY ? 1.0 : this.yZoom);
      minP = midP - effSpan / 2 + this.yShift;
      maxP = midP + effSpan / 2 + this.yShift;

      const priceToY = p => plotTop + plotH * (1 - (p - minP) / Math.max(1e-9, maxP - minP));

      this._geom = { plotLeft, plotRight, plotTop, plotBot, minP, maxP, barToX, xToBar, priceToY, timeToX, visStartIdx, visEndIdx };

      // ── Grid & Price Axis ──────────────────────────────────────────────────
      const gridLines = 7;
      ctx.font = '500 10.5px "JetBrains Mono", monospace';
      for (let g = 0; g <= gridLines; g++) {
        const y = plotTop + (plotH / gridLines) * g;
        const p = maxP - ((maxP - minP) / gridLines) * g;
        ctx.strokeStyle = 'rgba(92, 190, 214, 0.08)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(plotLeft, y);
        ctx.lineTo(plotRight, y);
        ctx.stroke();

        ctx.fillStyle = '#7ea1ae';
        ctx.textAlign = 'left';
        ctx.fillText(fmt(p), plotRight + 8, y + 3.5);
      }

      // Clip plot area for chart primitives
      ctx.save();
      ctx.beginPath();
      ctx.rect(plotLeft, plotTop, plotW, plotH);
      ctx.clip();

      // ── 1) Vertical Opens ──────────────────────────────────────────────────
      if (cfg.po3ShowVOpen && an.poOpens.length > 0) {
        ctx.save();
        ctx.strokeStyle = 'rgba(130, 150, 160, 0.24)';
        ctx.lineWidth = 1;
        ctx.font = '600 9.5px "JetBrains Mono", monospace';
        ctx.fillStyle = 'rgba(145, 174, 184, 0.78)';
        ctx.textAlign = 'center';
        for (const op of an.poOpens) {
          const x = barToX(op.bar);
          if (x < plotLeft || x > plotRight) continue;
          ctx.beginPath();
          ctx.moveTo(x, plotTop + 14);
          ctx.lineTo(x, plotBot);
          ctx.stroke();
          if (cfg.poVOpenLabel) {
            ctx.fillText(an.helpers.formatTzTime(op.time, 'HH:mm'), x, plotTop + 11);
          }
        }
        ctx.restore();
      }

      // ── 2) Key Levels & Opens + HTF Liquidity ──────────────────────────────
      const lvlEndX = Math.min(plotRight - 4, barToX((N - 1) + 2));
      const placedLblY = [];
      const decollideY = (xRef, y0) => {
        let y = y0;
        for (let k = 0; k < 6; k++) {
          if (!placedLblY.some(p => Math.abs(p.x - xRef) < 60 && Math.abs(p.y - y) < 11)) break;
          y += 11;
        }
        placedLblY.push({ x: xRef, y });
        return y;
      };
      if (cfg.po3ShowLevels && an.levels) {
        const lv = an.levels;
        const drawLevel = (tStart, price, label, color, dash = []) => {
          if (!Number.isFinite(price)) return;
          const y = priceToY(price);
          if (y < plotTop || y > plotBot) return;
          const x1 = Math.max(plotLeft, Number.isFinite(tStart) ? timeToX(tStart) : plotLeft);
          const x2 = Math.max(x1 + 20, lvlEndX);
          ctx.save();
          ctx.strokeStyle = color;
          ctx.lineWidth = 1;
          ctx.setLineDash(dash);
          ctx.beginPath();
          ctx.moveTo(x1, y);
          ctx.lineTo(x2, y);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = color;
          ctx.font = '700 9px "JetBrains Mono", monospace';
          ctx.textAlign = 'right';
          const ly = decollideY(x2, y - 3);
          ctx.fillText(label, x2 - 2, ly);
          ctx.restore();
        };

        if (cfg.poKeyPd) {
          drawLevel(lv.pdhT, lv.pdh, 'PDH', 'rgba(160, 200, 220, 0.65)');
          drawLevel(lv.pdlT, lv.pdl, 'PDL', 'rgba(160, 200, 220, 0.65)');
        }
        if (cfg.poKeyEq && Number.isFinite(lv.pdEq)) {
          drawLevel(lv.dayOpenT, lv.pdEq, 'PD-EQ', 'rgba(145, 174, 184, 0.55)', [4, 4]);
        }
        if (cfg.poKeyDay && Number.isFinite(lv.dayOpen)) {
          drawLevel(lv.dayOpenT, lv.dayOpen, `Daily Open · ${an.helpers.formatTzTime(lv.dayOpenT, 'HH:mm')}`, 'rgba(93, 183, 232, 0.72)', [2, 3]);
        }
        if (cfg.poKeyWk && Number.isFinite(lv.wkOpen) && lv.wkOpenT !== lv.dayOpenT) {
          drawLevel(lv.wkOpenT, lv.wkOpen, 'Weekly Open', 'rgba(93, 183, 232, 0.55)', [5, 4]);
        }
        for (const co of lv.customOpens) {
          drawLevel(co.time, co.price, co.label, 'rgba(145, 174, 184, 0.45)', [2, 3]);
        }
        if (cfg.poHOpen && Number.isFinite(lv.srcOpenPrice)) {
          drawLevel(lv.srcOpenTime, lv.srcOpenPrice, an.helpers.formatTzTime(lv.srcOpenTime, 'HH:mm'), 'rgba(242, 184, 75, 0.65)', [2, 3]);
        }
      }

      // HTF Liquidity (BSL / SSL)
      if (cfg.po3ShowLiq && an.poLiqs.length > 0) {
        const liqCnt = [0, 0, 0, 0, 0, 0];
        for (let qi = an.poLiqs.length - 1; qi >= 0; qi--) {
          const q = an.poLiqs[qi];
          const lq = an.poLanes[q.lane - 1];
          const slotQ = (q.lane - 1) * 2 + (q.hi ? 0 : 1);
          if (lq && lq.active && liqCnt[slotQ] < cfg.poLiqKeep) {
            liqCnt[slotQ] += 1;
            const swept = Number.isFinite(q.sweptT);
            const x1 = Math.max(plotLeft, timeToX(q.t));
            const x2 = swept ? timeToX(q.sweptT) : lvlEndX;
            const y = priceToY(q.level);
            if (x2 > x1 && y >= plotTop && y <= plotBot) {
              ctx.save();
              ctx.strokeStyle = swept ? 'rgba(130, 160, 175, 0.25)' : 'rgba(160, 195, 210, 0.58)';
              ctx.lineWidth = 1;
              ctx.beginPath();
              ctx.moveTo(x1, y);
              ctx.lineTo(x2, y);
              ctx.stroke();
              ctx.fillStyle = swept ? 'rgba(130, 160, 175, 0.42)' : 'rgba(180, 215, 230, 0.85)';
              ctx.font = '700 9px "JetBrains Mono", monospace';
              ctx.textAlign = 'right';
              const ly = decollideY(x2, y - 3);
              ctx.fillText(`${lq.tfLabel}${q.hi ? ' BSL' : ' SSL'}`, x2 - 2, ly);
              ctx.restore();
            }
          }
        }
      }

      // ── 3) Entry FVGs ──────────────────────────────────────────────────────
      if (cfg.po3ShowEFvg && an.poEFvgs.length > 0) {
        for (const f of an.poEFvgs) {
          const x1 = timeToX(f.t1);
          const x2 = Math.min(plotRight, timeToX(f.endT));
          const y1 = priceToY(f.top);
          const y2 = priceToY(f.bot);
          if (x2 > x1) {
            ctx.save();
            ctx.fillStyle = f.bull ? 'rgba(33, 150, 243, 0.16)' : 'rgba(224, 82, 82, 0.16)';
            ctx.fillRect(x1, y1, x2 - x1, Math.max(2, y2 - y1));
            ctx.fillStyle = f.bull ? 'rgba(93, 183, 232, 0.85)' : 'rgba(255, 100, 125, 0.85)';
            ctx.font = '700 9px "JetBrains Mono", monospace';
            ctx.textAlign = 'right';
            ctx.fillText(f.disp ? 'FVG' : 'T-Spot FVG', x2 - 4, (y1 + y2) / 2 + 3);
            ctx.restore();
          }
        }
      }

      // ── 4) Po3 Profile (T-Spot boxes, C1 Sweep Line, STDV, Sequence CISD) ──
      const liveEndT = (an.poSrcOk && an.poLanes[an.poSrcNo - 1] && an.poLanes[an.poSrcNo - 1].timer && Number.isFinite(an.poLanes[an.poSrcNo - 1].timer.closeT))
        ? an.poLanes[an.poSrcNo - 1].timer.closeT
        : (an.lastTime + chartMs * 16);

      if (cfg.po3ShowProfile && an.poSrcOk) {
        let stdvDone = false;
        for (const rc of an.visibleRecs) {
          const bear = rc.side === -1;
          const spotFill = cfg.poTSpotDir
            ? (bear ? 'rgba(255, 152, 0, 0.15)' : 'rgba(24, 209, 154, 0.15)')
            : 'rgba(130, 145, 150, 0.14)';
          const spotBorder = cfg.poTSpotDir
            ? (bear ? 'rgba(255, 152, 0, 0.45)' : 'rgba(24, 209, 154, 0.45)')
            : 'rgba(130, 145, 150, 0.4)';

          // C1 Sweep Line
          if (cfg.poSweepLine && Number.isFinite(rc.c1ExtBar)) {
            const x1 = barToX(rc.c1ExtBar);
            const xe = rc.maxPhase >= 3 && Number.isFinite(rc.c3StartBar) ? rc.c3StartBar : (N - 1);
            const x2 = barToX(Math.max(xe, rc.c1ExtBar + 1));
            const y = priceToY(rc.c1Level);
            ctx.save();
            ctx.strokeStyle = 'rgba(145, 174, 184, 0.65)';
            ctx.lineWidth = 1.2;
            ctx.beginPath();
            ctx.moveTo(x1, y);
            ctx.lineTo(x2, y);
            ctx.stroke();
            ctx.restore();
          }

          // C3 T-Spot Box
          const spotStale = cfg.poSpotStrict !== 'Open';
          if (cfg.po3ShowTSpot && rc.spotPass && !(spotStale && rc.spot3Dead) && rc.maxPhase >= 3 && rc.zone3) {
            const keep3 = rc.maxPhase < 4 || cfg.poLeaveC3;
            const end3 = rc.maxPhase >= 4 && Number.isFinite(rc.c4StartTime) ? rc.c4StartTime : (rc.alive || !Number.isFinite(rc.endTime) ? liveEndT : rc.endTime);
            if (keep3 && end3 > rc.c3StartTime) {
              const x1 = timeToX(rc.c3StartTime);
              const x2 = Math.min(plotRight, timeToX(end3));
              const y1 = priceToY(rc.zone3.top);
              const y2 = priceToY(rc.zone3.bot);
              ctx.save();
              ctx.fillStyle = spotFill;
              ctx.strokeStyle = spotBorder;
              ctx.lineWidth = 1;
              ctx.fillRect(x1, y1, Math.max(4, x2 - x1), Math.max(2, y2 - y1));
              ctx.strokeRect(x1, y1, Math.max(4, x2 - x1), Math.max(2, y2 - y1));
              if (cfg.poChartLabels) {
                ctx.fillStyle = bear ? '#f2b84b' : '#18d19a';
                ctx.font = '700 9.5px "JetBrains Mono", monospace';
                ctx.textAlign = 'right';
                ctx.fillText(an.helpers.poPhaseTag('C3'), x2 - 4, bear ? y1 - 4 : y2 + 11);
              }
              ctx.restore();
            }
          }

          // C4 T-Spot Box
          if (cfg.po3ShowTSpot && rc.spotPass && !(spotStale && rc.spot4Dead) && rc.maxPhase >= 4 && rc.zone4) {
            const end4 = rc.alive || !Number.isFinite(rc.endTime) ? liveEndT : rc.endTime;
            if (end4 > rc.c4StartTime) {
              const x1 = timeToX(rc.c4StartTime);
              const x2 = Math.min(plotRight, timeToX(end4));
              const y1 = priceToY(rc.zone4.top);
              const y2 = priceToY(rc.zone4.bot);
              ctx.save();
              ctx.fillStyle = spotFill;
              ctx.strokeStyle = spotBorder;
              ctx.lineWidth = 1;
              ctx.fillRect(x1, y1, Math.max(4, x2 - x1), Math.max(2, y2 - y1));
              ctx.strokeRect(x1, y1, Math.max(4, x2 - x1), Math.max(2, y2 - y1));
              if (cfg.poChartLabels) {
                ctx.fillStyle = bear ? '#f2b84b' : '#18d19a';
                ctx.font = '700 9.5px "JetBrains Mono", monospace';
                ctx.textAlign = 'right';
                ctx.fillText(an.helpers.poPhaseTag('C4'), x2 - 4, bear ? y1 - 4 : y2 + 11);
              }
              ctx.restore();
            }
          }

          // C1 / C2 chart labels
          if (cfg.poChartLabels && Number.isFinite(rc.c1ExtBar) && Number.isFinite(rc.c2ExtBar)) {
            ctx.save();
            ctx.font = '700 10px "DM Sans", sans-serif';
            ctx.textAlign = 'center';
            ctx.fillStyle = '#91aeb8';
            ctx.fillText(an.helpers.poPhaseTag('C1'), barToX(rc.c1ExtBar), priceToY(rc.c1Level) + (bear ? -7 : 13));
            ctx.fillStyle = bear ? '#ff647d' : '#27d5e0';
            const c2Tag = an.helpers.poPhaseTag(rc.twoSided ? 'xC2' : 'C2') + (rc.psp && cfg.po3ShowPsp ? ' PSP' : '');
            ctx.fillText(c2Tag, barToX(rc.c2ExtBar), priceToY(rc.c2Wick) + (bear ? -7 : 13));
            ctx.restore();
          }

          // Sequence CISD lines (Chart + 3m + 5m)
          if (cfg.po3ShowCisd && cfg.poCisdScope === 'Sequence only' && Array.isArray(rc.mcBar)) {
            for (let k = 0; k < 3; k++) {
              const mb = rc.mcBar[k];
              if (Number.isFinite(mb) && (k === 0 || cfg.po3ShowMtfCisd)) {
                const ml = rc.mcLvl[k];
                const x1 = barToX(rc.mcStart[k]);
                const x2 = barToX(mb + 3);
                const y = priceToY(ml);
                ctx.save();
                ctx.strokeStyle = bear ? (k === 0 ? '#ff647d' : 'rgba(255,100,125,0.6)') : (k === 0 ? '#27d5e0' : 'rgba(39,213,224,0.6)');
                ctx.lineWidth = k === 0 ? 2 : 1.2;
                ctx.beginPath();
                ctx.moveTo(x1, y);
                ctx.lineTo(x2, y);
                ctx.stroke();
                if (k > 0) {
                  ctx.fillStyle = bear ? '#ff647d' : '#27d5e0';
                  ctx.font = '700 9px "JetBrains Mono", monospace';
                  ctx.textAlign = 'left';
                  ctx.fillText(k === 1 ? '3m' : '5m', x2 + 3, y + 3);
                }
                ctx.restore();
              }
            }
          }

          // STDV Projection (on newest sequence with CISD)
          if (cfg.po3ShowStdv && !stdvDone && !Number.isNaN(rc.cisdBar) && rc.stdvLevels.length > 0) {
            stdvDone = true;
            const done = !rc.alive || Number.isFinite(rc.cisdBrokeT);
            const stopT = Number.isFinite(rc.cisdBrokeT) ? rc.cisdBrokeT : (!rc.alive && Number.isFinite(rc.endTime) ? rc.endTime : an.lastTime + chartMs * 3);
            const x1 = timeToX(rc.cisdTime);
            const x2 = Math.max(timeToX(stopT), x1 + bw * 2);
            const col = done ? 'rgba(145, 174, 184, 0.35)' : 'rgba(180, 210, 225, 0.65)';

            ctx.save();
            if (cfg.poStdvLeg) {
              ctx.strokeStyle = done ? 'rgba(145,174,184,0.25)' : 'rgba(145,174,184,0.5)';
              ctx.lineWidth = 1;
              ctx.setLineDash([3, 3]);
              ctx.beginPath();
              ctx.moveTo(barToX(rc.cisdStartBar), priceToY(rc.cisdLevel));
              ctx.lineTo(barToX(rc.c2ExtBar), priceToY(rc.c2Wick));
              ctx.stroke();
              ctx.setLineDash([]);
            }
            if (cfg.poStdvFill && rc.stdvLevels.length >= 2) {
              for (let si = 0; si <= rc.stdvLevels.length - 2; si += 2) {
                const ya = priceToY(rc.stdvLevels[si].price);
                const yb = priceToY(rc.stdvLevels[si + 1].price);
                ctx.fillStyle = done ? 'rgba(92, 190, 214, 0.04)' : 'rgba(92, 190, 214, 0.09)';
                ctx.fillRect(x1, Math.min(ya, yb), x2 - x1, Math.abs(yb - ya));
              }
            }
            ctx.strokeStyle = col;
            ctx.fillStyle = col;
            ctx.lineWidth = 1;
            ctx.font = '600 9px "JetBrains Mono", monospace';
            ctx.textAlign = 'left';
            for (const sl of rc.stdvLevels) {
              const y = priceToY(sl.price);
              ctx.beginPath();
              ctx.moveTo(x1, y);
              ctx.lineTo(x2, y);
              ctx.stroke();
              const txt = `${sl.d}${cfg.poStdvPrice ? `  ${fmt(sl.price)}` : ''}`;
              ctx.fillText(txt, x2 + 4, y + 3);
            }
            ctx.restore();
          }
        }
      }

      // All CISDs when scope == 'All'
      if (cfg.po3ShowCisd && cfg.poCisdScope === 'All') {
        for (const cz of an.poCisds) {
          const y = priceToY(cz.level);
          ctx.save();
          ctx.strokeStyle = cz.bull ? '#27d5e0' : '#ff647d';
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(barToX(cz.startBar), y);
          ctx.lineTo(barToX(cz.confirmBar + 3), y);
          ctx.stroke();
          ctx.restore();
        }
      }

      // ── 5) Main Chart Candlesticks & EMA(200) Trend Line ──────────────────
      if (cfg.poTrendFilter === 'EMA200' && Array.isArray(an.ema200) && an.ema200.length === N) {
        ctx.save();
        ctx.strokeStyle = 'rgba(242, 184, 75, 0.52)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        let started = false;
        for (let i = visStartIdx; i <= visEndIdx; i++) {
          const ev = an.ema200[i];
          if (!Number.isFinite(ev)) continue;
          const ex = barToX(i);
          const ey = priceToY(ev);
          if (!started) { ctx.moveTo(ex, ey); started = true; }
          else ctx.lineTo(ex, ey);
        }
        ctx.stroke();
        ctx.restore();
      }
      const cBodyW = Math.max(1.5, Math.min(18, bw * 0.68));
      for (let i = visStartIdx; i <= visEndIdx; i++) {
        const b = bars[i];
        const x = barToX(i);
        const bull = b.c >= b.o;
        const col = bull ? '#18d19a' : '#ff647d';
        const yH = priceToY(b.h);
        const yL = priceToY(b.l);
        const yO = priceToY(b.o);
        const yC = priceToY(b.c);
        const top = Math.min(yO, yC);
        const bodyH = Math.max(1.5, Math.abs(yC - yO));

        ctx.strokeStyle = col;
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(x, yH);
        ctx.lineTo(x, yL);
        ctx.stroke();

        ctx.fillStyle = col;
        ctx.fillRect(x - cBodyW / 2, top, cBodyW, bodyH);
      }

      // ── 5B) CyclePro AI v14.8 EMA overlay + fresh-entry markers ────────────
      if (this.cpOverlay && this.cpAnalysis) {
        const cp = this.cpAnalysis;
        const emaLines = [
          { arr: cp.ema21, color: 'rgba(242, 184, 75, 0.85)', width: 1.5 },
          { arr: cp.ema61, color: 'rgba(93, 183, 232, 0.85)', width: 1.5 },
          { arr: cp.ema200, color: 'rgba(180, 190, 205, 0.65)', width: 1.3 }
        ];
        for (const line of emaLines) {
          if (!Array.isArray(line.arr) || line.arr.length !== N) continue;
          ctx.save();
          ctx.strokeStyle = line.color;
          ctx.lineWidth = line.width;
          ctx.beginPath();
          let started = false;
          for (let i = visStartIdx; i <= visEndIdx; i++) {
            const ev = line.arr[i];
            if (!Number.isFinite(ev)) continue;
            const ex = barToX(i), ey = priceToY(ev);
            if (!started) { ctx.moveTo(ex, ey); started = true; }
            else ctx.lineTo(ex, ey);
          }
          ctx.stroke();
          ctx.restore();
        }
        if (Array.isArray(cp.signalMarkers)) {
          for (const mk of cp.signalMarkers) {
            if (mk.bar < visStartIdx || mk.bar > visEndIdx) continue;
            const mx = barToX(mk.bar);
            const my = priceToY(mk.price);
            const up = mk.side === 1;
            ctx.save();
            ctx.fillStyle = up ? '#18d19a' : '#ff647d';
            ctx.beginPath();
            if (up) {
              ctx.moveTo(mx, my + 16); ctx.lineTo(mx - 6, my + 26); ctx.lineTo(mx + 6, my + 26);
            } else {
              ctx.moveTo(mx, my - 16); ctx.lineTo(mx - 6, my - 26); ctx.lineTo(mx + 6, my - 26);
            }
            ctx.closePath();
            ctx.fill();
            ctx.restore();
          }
        }
      }

      // ── 6) SMT / SSMT Diagonal Chart Lines ─────────────────────────────────
      if (cfg.po3ShowSmt && cfg.poSmtChart && an.poSmtMarks.length > 0) {
        const nm = an.poSmtMarks.length;
        const rngS = Math.max(rawSpan, an.cfg.mintick * 20);
        for (let mi = 0; mi < nm; mi++) {
          const sc = an.poSmtMarks[mi];
          if (sc.refBar < sc.curBar) {
            const x1 = barToX(sc.refBar), y1 = priceToY(sc.refLevel);
            const x2 = barToX(sc.curBar), y2 = priceToY(sc.curLevel);
            const col = sc.dir === -1 ? 'rgba(255, 100, 125, 0.85)' : 'rgba(99, 154, 242, 0.9)';
            ctx.save();
            ctx.strokeStyle = col;
            ctx.lineWidth = 1.4;
            if (sc.ssmt) ctx.setLineDash([4, 3]);
            ctx.beginPath();
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
            ctx.stroke();
            ctx.setLineDash([]);
            if (cfg.poSmtDots) {
              ctx.fillStyle = 'rgba(180, 210, 225, 0.65)';
              ctx.beginPath();
              ctx.arc(x1, y1, 2.5, 0, Math.PI * 2);
              ctx.fill();
            }
            if (cfg.po3ShowSmtLbl && cfg.poSmtLabels !== 'Off') {
              let rank = 0;
              const myEnd = sc.dir === -1 ? Math.max(sc.refLevel, sc.curLevel) : Math.min(sc.refLevel, sc.curLevel);
              for (let mj = 0; mj < nm; mj++) {
                if (mj === mi) continue;
                const so = an.poSmtMarks[mj];
                if (so.refBar >= so.curBar) continue;
                const otherEnd = so.dir === -1 ? Math.max(so.refLevel, so.curLevel) : Math.min(so.refLevel, so.curLevel);
                const shares = so.dir === sc.dir && Math.abs(otherEnd - myEnd) <= rngS * 0.14;
                if (shares && (so.lane < sc.lane || (so.lane === sc.lane && mj < mi))) rank += 1;
              }
              const sl = an.poSmtLanes[sc.lane - 1];
              const tfTxt = (sc.ssmt ? 'ssmt ' : '') + (sl ? window.BandzPo3Engine.tfLogo(sl.tf) : '');
              const txt = cfg.poSmtLabels === 'HTF' || !sc.who ? tfTxt : cfg.poSmtLabels === 'Assets' ? sc.who : `${tfTxt}/${sc.who}`;
              ctx.fillStyle = col;
              ctx.font = '700 9.5px "JetBrains Mono", monospace';
              ctx.textAlign = 'center';
              const ly = (y1 + y2) / 2 + (sc.dir === -1 ? -6 - rank * 12 : 12 + rank * 12);
              ctx.fillText(txt, (x1 + x2) / 2, ly);
            }
            ctx.restore();
          }
        }
      }

      // ── 7) Signal Bar Markers (CISD / C3 / C4) ─────────────────────────────
      if (cfg.poSigMarks && an.signalMarkers.length > 0) {
        ctx.save();
        ctx.font = '800 9px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';
        for (const sm of an.signalMarkers) {
          if (sm.bar < visStartIdx || sm.bar > visEndIdx) continue;
          const b = bars[sm.bar];
          const x = barToX(sm.bar);
          const bull = sm.side === 1;
          const y = bull ? priceToY(b.l) + 13 : priceToY(b.h) - 10;
          ctx.fillStyle = bull ? '#18d19a' : '#ff647d';
          ctx.fillText(`${bull ? '▲' : '▼'} ${sm.kind}`, x, y);
        }
        ctx.restore();
      }

      // ── 8) Automated Po3 Orders Overlay ────────────────────────────────────
      if (cfg.poOrdOn && an.poTrades.length > 0) {
        const closedStatuses = new Set([3, 4, -1]);
        let shown = 0;
        for (let i = an.poTrades.length - 1; i >= 0 && shown < cfg.poOrdKeep; i--) {
          const t = an.poTrades[i];
          const isClosed = closedStatuses.has(t.status);
          const skip = t.status === -2 || (isClosed && (cfg.poOrdHideClosed || cfg.poChartLiveOnly));
          if (skip) continue;
          shown += 1;

          const x1 = timeToX(Number.isFinite(t.fillTime) ? t.fillTime : t.sigTime);
          const pendEnd = t.status === 0 && Number.isFinite(t.expT)
            ? Math.min(t.expT, an.lastTime + chartMs * Math.max(cfg.poOrdExtend, 10))
            : an.lastTime + chartMs * cfg.poOrdExtend;
          const x2 = Math.min(plotRight - 4, timeToX(isClosed ? (t.endTime + chartMs * 2) : pendEnd));

          if (x2 > x1) {
            const yE = priceToY(t.entry);
            const ySL = priceToY(t.sl);
            const yTP1 = priceToY(t.tp1);
            const yTP2 = priceToY(t.tp2);
            const alpha = isClosed ? 0.35 : 0.92;
            const risk = Math.abs(t.entry - t.sl);
            const rr1 = risk > 0 ? Math.abs(t.tp1 - t.entry) / risk : 0;
            const rr2 = risk > 0 ? Math.abs(t.tp2 - t.entry) / risk : 0;

            ctx.save();
            // SL Zone fill
            ctx.fillStyle = isClosed ? 'rgba(255,100,125,0.04)' : 'rgba(255,100,125,0.12)';
            ctx.fillRect(x1, Math.min(yE, ySL), x2 - x1, Math.abs(ySL - yE));
            // TP Zone fill
            ctx.fillStyle = isClosed ? 'rgba(24,209,154,0.04)' : 'rgba(24,209,154,0.12)';
            ctx.fillRect(x1, Math.min(yE, yTP2), x2 - x1, Math.abs(yTP2 - yE));

            // Lines
            const drawOrdLine = (y, color, lw, dash = []) => {
              ctx.strokeStyle = color;
              ctx.lineWidth = lw;
              ctx.setLineDash(dash);
              ctx.beginPath();
              ctx.moveTo(x1, y);
              ctx.lineTo(x2, y);
              ctx.stroke();
              ctx.setLineDash([]);
            };
            drawOrdLine(yE, `rgba(93, 183, 232, ${alpha})`, 1.8);
            drawOrdLine(ySL, `rgba(255, 100, 125, ${alpha})`, 1.8);
            drawOrdLine(yTP1, `rgba(24, 209, 154, ${alpha})`, 1.2, [4, 4]);
            drawOrdLine(yTP2, `rgba(24, 209, 154, ${alpha})`, 1.8);

            // Right-side tags (keep clear of HTF candle lanes on the right)
            const lanesStartEdge = (htfActive && laneSlots.length > 0)
              ? barToX((N - 1) + laneSlots[0].startOffset) - 6
              : plotRight;
            const tagRoomRight = lanesStartEdge - x2;
            const putLeft = tagRoomRight < 190;
            const tagX = putLeft ? Math.max(plotLeft + 4, Math.min(x2 - 4, lanesStartEdge - 4)) : x2 + 4;
            ctx.font = '700 9.5px "JetBrains Mono", monospace';
            ctx.textAlign = putLeft ? 'right' : 'left';
            const drawOrdLbl = (txt, y, col) => {
              const w = ctx.measureText(txt).width + 6;
              const bx = putLeft ? tagX - w + 3 : tagX - 3;
              ctx.fillStyle = 'rgba(4, 12, 19, 0.78)';
              ctx.fillRect(bx, y - 8, w, 14);
              ctx.fillStyle = col;
              ctx.fillText(txt, tagX, y + 3);
            };
            drawOrdLbl(`PO3 ENTRY ${fmt(t.entry)} [${an.helpers.poOrdStatusTxt(t)}]`, yE, `rgba(93, 183, 232, ${alpha})`);
            drawOrdLbl(`SL ${fmt(t.sl)}`, ySL, `rgba(255, 100, 125, ${alpha})`);
            drawOrdLbl(`TP1 ${fmt(t.tp1)} · ${rr1.toFixed(1)}R`, yTP1, `rgba(24, 209, 154, ${alpha})`);
            drawOrdLbl(`TP2 ${fmt(t.tp2)} · ${rr2.toFixed(1)}R`, yTP2, `rgba(24, 209, 154, ${alpha})`);
            ctx.restore();
          }
        }
      }

      // ── 9) Manual TradeDesk Active Orders Overlay ──────────────────────────
      for (const mo of this.manualOrders) {
        if (!['PENDING', 'OPEN', 'RUNNER'].includes(mo.status)) continue;
        const isBuy = mo.side === 'BUY';
        const x1 = Math.max(plotLeft, Math.min(timeToX(mo.filledAt || mo.createdAt), barToX(N - 2)));
        const x2 = Math.min(plotRight - 4, barToX((N - 1) + 2));
        const drawManLine = (px, color, label, dash = []) => {
          if (!Number.isFinite(px)) return;
          const y = priceToY(px);
          ctx.save();
          ctx.font = '800 9.5px "JetBrains Mono", monospace';
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.8;
          ctx.setLineDash(dash);
          ctx.beginPath();
          ctx.moveTo(x1, y);
          ctx.lineTo(x2, y);
          ctx.stroke();
          ctx.setLineDash([]);
          const tw = ctx.measureText(label).width + 10;
          const lx = Math.max(plotLeft + 4, Math.min(x1, x2 - tw - 4));
          ctx.fillStyle = 'rgba(4, 15, 24, 0.92)';
          ctx.fillRect(lx, y - 9, tw, 16);
          ctx.strokeStyle = color;
          ctx.lineWidth = 1;
          ctx.strokeRect(lx, y - 9, tw, 16);
          ctx.fillStyle = color;
          ctx.textAlign = 'left';
          ctx.fillText(label, lx + 5, y + 2.5);
          ctx.restore();
        };
        const pnlTxt = mo.status === 'PENDING'
          ? 'PENDING'
          : `${(mo.unrealizedPnl || 0) >= 0 ? '+' : ''}$${(mo.unrealizedPnl || 0).toFixed(2)}`;
        drawManLine(mo.entry, isBuy ? '#27d5e0' : '#f2b84b', `${mo.id} ${mo.side} ${fmt(mo.entry)} [${pnlTxt}]`);
        drawManLine(mo.sl, '#ff647d', `MANUAL SL ${fmt(mo.sl)}`, [5, 3]);
        drawManLine(mo.tp1, '#18d19a', `MANUAL TP1 ${fmt(mo.tp1)}`, [3, 3]);
        drawManLine(mo.tp2, '#18d19a', `MANUAL TP2 ${fmt(mo.tp2)}`, [6, 3]);
      }

      // ── 10) Right-Side 3 HTF Candle Lanes ──────────────────────────────────
      if (htfActive && laneSlots.length > 0) {
        const laneTopY = plotTop + 26;
        const laneBotY = plotBot - 22;
        for (let li = 0; li < laneSlots.length; li++) {
          const ls = laneSlots[li];
          const ln = ls.lane;
          const n = ln.candles.length;
          const slotPx = ls.slotW * bw;
          const bodyPx = Math.max(3, slotPx * 0.72);
          const laneStartBar = (N - 1) + ls.startOffset;

          // Divider
          if (cfg.poDivider && li > 0) {
            const dx = barToX(laneStartBar - laneGapEff * 0.5);
            ctx.save();
            ctx.strokeStyle = 'rgba(145, 174, 184, 0.28)';
            ctx.setLineDash([2, 3]);
            ctx.beginPath();
            ctx.moveTo(dx, laneTopY);
            ctx.lineTo(dx, laneBotY);
            ctx.stroke();
            ctx.restore();
          }

          let hiIdx = 0, loIdx = 0;
          for (let idx = 0; idx < n; idx++) {
            const cd = ln.candles[idx];
            if (cd.h > ln.candles[hiIdx].h) hiIdx = idx;
            if (cd.l < ln.candles[loIdx].l) loIdx = idx;

            const k = ln.count - n + idx;
            const cx = barToX(laneStartBar + k * ls.slotW + ls.slotW * 0.5);
            const cdir = cd.c > cd.o ? 1 : cd.c < cd.o ? -1 : 0;
            const yH = priceToY(cd.h), yL = priceToY(cd.l);
            const yTop = priceToY(Math.max(cd.o, cd.c));
            const yBot = priceToY(Math.min(cd.o, cd.c));
            const bh = Math.max(2, yBot - yTop);

            // Wick
            ctx.strokeStyle = 'rgba(205, 228, 238, 0.7)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(cx, yH);
            ctx.lineTo(cx, yL);
            ctx.stroke();

            // Body (PSP highlight or standard dark/light)
            let fillC = cdir === 1 ? 'rgba(238, 250, 255, 0.88)' : cdir === -1 ? 'rgba(12, 28, 40, 0.92)' : '#6b7d87';
            let edgeC = cdir === 1 ? 'rgba(24, 209, 154, 0.65)' : 'rgba(255, 100, 125, 0.55)';
            if (cd.isPsp) {
              fillC = cdir === 1 ? 'rgba(39, 213, 224, 0.45)' : 'rgba(255, 100, 125, 0.45)';
              edgeC = cdir === 1 ? '#27d5e0' : '#ff647d';
            }
            ctx.fillStyle = fillC;
            ctx.strokeStyle = edgeC;
            ctx.lineWidth = 1;
            ctx.fillRect(cx - bodyPx / 2, yTop, bodyPx, bh);
            ctx.strokeRect(cx - bodyPx / 2, yTop, bodyPx, bh);

            // Midpoint dashed
            if (cfg.poMidpoint && idx < n - 1) {
              const ym = priceToY((cd.h + cd.l) / 2);
              ctx.save();
              ctx.strokeStyle = 'rgba(145, 174, 184, 0.45)';
              ctx.setLineDash([2, 2]);
              ctx.beginPath();
              ctx.moveTo(cx - bodyPx / 2, ym);
              ctx.lineTo(cx + bodyPx / 2 + 5, ym);
              ctx.stroke();
              ctx.restore();
            }

            // Sweep lines
            if (cfg.poHtfSweep && idx >= 1) {
              const prev = ln.candles[idx - 1];
              const pmx = barToX(laneStartBar + (k - 1) * ls.slotW + ls.slotW * 0.5);
              ctx.strokeStyle = 'rgba(145, 174, 184, 0.55)';
              ctx.lineWidth = 1;
              if (cd.h > prev.h) {
                const yh = priceToY(prev.h);
                ctx.beginPath(); ctx.moveTo(pmx, yh); ctx.lineTo(cx, yh); ctx.stroke();
              }
              if (cd.l < prev.l) {
                const yl = priceToY(prev.l);
                ctx.beginPath(); ctx.moveTo(pmx, yl); ctx.lineTo(cx, yl); ctx.stroke();
              }
            }

            // HTF FVG & VI
            if (cfg.po3ShowImb && idx >= 1) {
              const p = ln.candles[idx - 1];
              const lxp = barToX(laneStartBar + (k - 1) * ls.slotW);
              const rxc = cx + bodyPx / 2;
              if (cfg.poFvgOn && idx >= 2) {
                const a = ln.candles[idx - 2];
                if (cd.l > a.h) {
                  ctx.fillStyle = 'rgba(180, 205, 215, 0.12)';
                  ctx.fillRect(lxp, priceToY(cd.l), rxc - lxp, priceToY(a.h) - priceToY(cd.l));
                } else if (cd.h < a.l) {
                  ctx.fillStyle = 'rgba(180, 205, 215, 0.12)';
                  ctx.fillRect(lxp, priceToY(a.l), rxc - lxp, priceToY(cd.h) - priceToY(a.l));
                }
              }
              if (cfg.poViOn) {
                const pTop = Math.max(p.o, p.c), pBot = Math.min(p.o, p.c);
                const cTop = Math.max(cd.o, cd.c), cBot = Math.min(cd.o, cd.c);
                if (cBot > pTop && cd.l <= p.h) {
                  ctx.fillStyle = 'rgba(39, 213, 224, 0.14)';
                  ctx.fillRect(lxp + bodyPx * 0.4, priceToY(cBot), rxc - (lxp + bodyPx * 0.4), priceToY(pTop) - priceToY(cBot));
                } else if (cTop < pBot && cd.h >= p.l) {
                  ctx.fillStyle = 'rgba(39, 213, 224, 0.14)';
                  ctx.fillRect(lxp + bodyPx * 0.4, priceToY(pBot), rxc - (lxp + bodyPx * 0.4), priceToY(cTop) - priceToY(pBot));
                }
              }
            }
          }

          // Profile lane C1-C4 labels on HTF candles
          if (ln.isSrc && cfg.po3ShowProfile && an.poDisp.side !== 0 && cfg.poLabelMode !== 'Off') {
            const abv = an.poDisp.side === -1;
            const csAll = an.poSrcNo > 0 ? an.poLanes[an.poSrcNo - 1].candles : [];
            // Match by startTime against csAll
            const findIdx = sBar => ln.candles.findIndex(c => c.startBar === sBar);
            const srcRec = an.poDispRec;
            if (srcRec) {
              const tags = [
                { sBar: srcRec.c1StartBar, tag: 'C1', accent: false },
                { sBar: srcRec.c2StartBar, tag: srcRec.twoSided ? 'xC2' : 'C2', accent: true },
                { sBar: srcRec.c3StartBar, tag: 'C3', accent: true }
              ];
              for (const tg of tags) {
                if (!Number.isFinite(tg.sBar)) continue;
                const idx = findIdx(tg.sBar);
                if (idx < 0) continue;
                const cd = ln.candles[idx];
                const k = ln.count - n + idx;
                const cx = barToX(laneStartBar + k * ls.slotW + ls.slotW * 0.5);
                ctx.fillStyle = tg.accent ? '#27d5e0' : '#91aeb8';
                ctx.font = '800 9px "JetBrains Mono", monospace';
                ctx.textAlign = 'center';
                ctx.fillText(tg.tag, cx, abv ? priceToY(cd.h) - 6 : priceToY(cd.l) + 12);
              }
            }
          }

          // Lane High / Low times
          if (cfg.poHlTimes && n > 0) {
            const chi = ln.candles[hiIdx], clo = ln.candles[loIdx];
            const xHi = barToX(laneStartBar + (ln.count - n + hiIdx) * ls.slotW + ls.slotW * 0.5);
            const xLo = barToX(laneStartBar + (ln.count - n + loIdx) * ls.slotW + ls.slotW * 0.5);
            ctx.fillStyle = 'rgba(145, 174, 184, 0.85)';
            ctx.font = '500 8.5px "JetBrains Mono", monospace';
            ctx.textAlign = 'center';
            const yHiLbl = Math.max(plotTop + 28, priceToY(chi.h) - 6);
            const yLoLbl = Math.min(plotBot - 6, priceToY(clo.l) + 14);
            ctx.fillText(an.helpers.formatTzTime(chi.startTime, 'HH:mm'), xHi, yHiLbl);
            ctx.fillText(an.helpers.formatTzTime(clo.startTime, 'HH:mm'), xLo, yLoLbl);
          }

          // HTF Lane Header / Footer Badge
          if (cfg.poBadge !== 'Off') {
            const cxm = barToX(laneStartBar + ((ln.count - 1) * ls.slotW + ls.slotW) * 0.5);
            let badge = ln.tfLabel;
            if (ln.isSrc && cfg.poPhaseTimer) {
              badge = `✦ ${ln.tfLabel} · C${an.poLivePhase}`;
            } else if (ln.isSrc) {
              badge = `✦ ${ln.tfLabel}`;
            }
            const sub = cfg.poBadge === '% left' && Number.isFinite(ln.timer.pctLeft)
              ? `(${Math.round(ln.timer.pctLeft * 100)}%)`
              : (ln.timer.remTxt ? `(${ln.timer.remTxt})` : '');
            const urgent = Number.isFinite(ln.timer.pctLeft) && ln.timer.pctLeft < 0.1;
            ctx.fillStyle = urgent ? '#ff647d' : ln.isSrc ? '#27d5e0' : '#91aeb8';
            ctx.font = '800 9.5px "JetBrains Mono", monospace';
            ctx.textAlign = 'center';
            ctx.fillText(`${badge} ${sub}`, cxm, plotTop + 13);
          }

          // HTF SMT Lines on matching HTF lane
          if (cfg.po3ShowSmt && cfg.poSmtHtf && an.poSmtMarks.length > 0) {
            for (const sm of an.poSmtMarks) {
              const sl = an.poSmtLanes[sm.lane - 1];
              if (!sl) continue;
              if (window.BandzPo3Engine.tfSeconds(ln.tf) === window.BandzPo3Engine.tfSeconds(sl.tf)) {
                const ir = ln.candles.findIndex(c => c.startBar === sm.refStart);
                const ic = ln.candles.findIndex(c => c.startBar === sm.curStart);
                if (ir >= 0 && ic >= 0) {
                  const xr = barToX(laneStartBar + (ln.count - n + ir) * ls.slotW + ls.slotW * 0.5);
                  const xc = barToX(laneStartBar + (ln.count - n + ic) * ls.slotW + ls.slotW * 0.5);
                  ctx.save();
                  ctx.strokeStyle = sm.dir === -1 ? '#ff647d' : '#5db7e8';
                  ctx.lineWidth = 2;
                  ctx.beginPath();
                  ctx.moveTo(xr, priceToY(sm.refLevel));
                  ctx.lineTo(xc, priceToY(sm.curLevel));
                  ctx.stroke();
                  ctx.restore();
                }
              }
            }
          }
        }
      }

      // ── 11) Live Price Horizontal Dashed Line ───────────────────────────────
      const livePx = (this.quote && Number.isFinite(this.quote.price)) ? this.quote.price : an.lastPrice;
      const yLive = priceToY(livePx);
      if (yLive >= plotTop && yLive <= plotBot) {
        ctx.save();
        ctx.strokeStyle = 'rgba(24, 209, 154, 0.72)';
        ctx.lineWidth = 1.1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(plotLeft, yLive);
        ctx.lineTo(plotRight, yLive);
        ctx.stroke();
        ctx.restore();
      }

      // Crosshair inside plot
      let hoverBar = null;
      if (this.hoverX !== null && this.hoverY !== null &&
        this.hoverX >= plotLeft && this.hoverX <= plotRight &&
        this.hoverY >= plotTop && this.hoverY <= plotBot) {
        ctx.save();
        ctx.strokeStyle = this.pickMode ? 'rgba(242, 184, 75, 0.75)' : 'rgba(145, 174, 184, 0.45)';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(plotLeft, this.hoverY);
        ctx.lineTo(plotRight, this.hoverY);
        ctx.moveTo(this.hoverX, plotTop);
        ctx.lineTo(this.hoverX, plotBot);
        ctx.stroke();
        ctx.restore();

        const bIdx = Math.round(xToBar(this.hoverX));
        if (bIdx >= 0 && bIdx < N) hoverBar = bars[bIdx];
      }

      ctx.restore(); // end plot clip

      // ── Right Price Axis Live Pill + Hover Price Pill ──────────────────────
      if (yLive >= plotTop - 10 && yLive <= plotBot + 10) {
        ctx.fillStyle = '#18d19a';
        ctx.fillRect(plotRight + 2, yLive - 9, padRight - 4, 18);
        ctx.fillStyle = '#031510';
        ctx.font = '800 10.5px "JetBrains Mono", monospace';
        ctx.textAlign = 'left';
        ctx.fillText(fmt(livePx), plotRight + 7, yLive + 3.5);
      }
      if (this.hoverY !== null && this.hoverY >= plotTop && this.hoverY <= plotBot) {
        const hp = this._yToPrice(this.hoverY);
        ctx.fillStyle = this.pickMode ? '#f2b84b' : '#1b3545';
        ctx.fillRect(plotRight + 2, this.hoverY - 9, padRight - 4, 18);
        ctx.fillStyle = this.pickMode ? '#051018' : '#eefaff';
        ctx.font = '700 10.5px "JetBrains Mono", monospace';
        ctx.textAlign = 'left';
        ctx.fillText(fmt(hp), plotRight + 7, this.hoverY + 3.5);
      }

      // ── Bottom Time Axis Labels ────────────────────────────────────────────
      ctx.strokeStyle = 'rgba(92, 190, 214, 0.18)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(plotLeft, plotBot);
      ctx.lineTo(plotRight, plotBot);
      ctx.moveTo(plotRight, plotTop);
      ctx.lineTo(plotRight, plotBot);
      ctx.stroke();

      const stepBars = Math.max(6, Math.round(88 / bw));
      ctx.fillStyle = '#7ea1ae';
      ctx.font = '500 10px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      for (let i = visStartIdx; i <= visEndIdx; i += stepBars) {
        const x = barToX(i);
        if (x < plotLeft + 26 || x > plotRight - 26) continue;
        const lbl = an.helpers.formatTzTime(bars[i].t, 'HH:mm');
        ctx.fillText(lbl, x, plotBot + 15);
      }

      // Hover time badge on bottom axis
      if (hoverBar && this.hoverX !== null) {
        const tLbl = an.helpers.formatTzTime(hoverBar.t, 'dd/MM HH:mm');
        ctx.fillStyle = '#143042';
        ctx.fillRect(this.hoverX - 42, plotBot + 2, 84, 18);
        ctx.fillStyle = '#eefaff';
        ctx.font = '700 10px "JetBrains Mono", monospace';
        ctx.fillText(tLbl, this.hoverX, plotBot + 14);
      }

      // ── Top-Left OHLCV Bar Info Overlay ────────────────────────────────────
      const showB = hoverBar || bars[N - 1];
      if (showB) {
        const isUp = showB.c >= showB.o;
        const ohlcTxt = `O ${fmt(showB.o)}  H ${fmt(showB.h)}  L ${fmt(showB.l)}  C ${fmt(showB.c)}  (${an.helpers.formatTzTime(showB.t, 'dd/MM HH:mm')} NY)`;
        ctx.fillStyle = isUp ? '#18d19a' : '#ff647d';
        ctx.font = '600 11px "JetBrains Mono", monospace';
        ctx.textAlign = 'left';
        ctx.fillText(ohlcTxt, plotLeft + 6, 20);
      }

      if (this.pickMode) {
        ctx.fillStyle = 'rgba(242, 184, 75, 0.95)';
        ctx.font = '800 11.5px "DM Sans", sans-serif';
        ctx.textAlign = 'right';
        ctx.fillText(`🎯 Klik pada chart untuk set ${this.pickMode.toUpperCase()}`, plotRight - 10, 20);
      }

      ctx.restore();
    }
  }

  root.BandzPo3Chart = BandzPo3Chart;
}(typeof self !== 'undefined' ? self : this));
