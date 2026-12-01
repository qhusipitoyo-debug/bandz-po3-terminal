/**
 * Bandz Po3 Profiler Web Trading Terminal — Main Application Controller
 */
(function () {
  'use strict';

  const Engine = window.BandzPo3Engine;
  const Stats = window.BandzPo3Stats;
  const { MARKETS, LiveFeedManager } = window.BandzFeedManager;
  const { TradeDesk } = window.BandzTradeDesk;
  const ChartClass = window.BandzPo3Chart;

  const SETTINGS_KEY = 'bandz_po3_settings_v2';
  const $ = sel => document.querySelector(sel);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const APP = {
    symbol: 'XAUUSD',
    tf: '5m',
    provider: 'auto',
    derivAppId: '1089',
    orderType: 'MARKET',
    deskTab: 'active',
    editingOrderId: null,
    soundEnabled: false,
    bootTime: Date.now(),
    seenAlertKeys: new Set(),
    lastAnalysisAt: 0,
    analysisTimer: null,
    scannerResults: {},
    deepDatasetsCache: {},
    lastAudit: null,
    settings: loadSettings(),
    analysis: null
  };

  function loadSettings() {
    const base = { ...Engine.DEFAULT_SETTINGS };
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (raw) Object.assign(base, JSON.parse(raw));
    } catch (_) {}
    return base;
  }

  function saveSettings() {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(APP.settings));
    } catch (_) {}
  }

  function marketSpec(sym = APP.symbol) {
    return MARKETS[sym] || MARKETS.BTCUSDT;
  }

  function fmtPx(sym, val) {
    if (!Number.isFinite(Number(val))) return '–';
    const sp = marketSpec(sym);
    const n = Number(val);
    return `${sp.unit || ''}${n.toLocaleString('en-US', { minimumFractionDigits: sp.digits, maximumFractionDigits: sp.digits })}`;
  }

  function showToast(title, body, tone = 'accent') {
    const box = $('#toastContainer');
    if (!box) return;
    const el = document.createElement('div');
    el.className = 'toast-msg';
    const col = tone === 'bull' ? 'var(--green)' : tone === 'bear' ? 'var(--red)' : 'var(--aqua)';
    el.style.borderColor = col;
    el.innerHTML = `<b style="color:${col}; display:block; margin-bottom:2px;">${esc(title)}</b><span>${esc(body)}</span>`;
    box.appendChild(el);
    setTimeout(() => { el.remove(); }, 5000);
  }

  function playChime(isBull) {
    if (!APP.soundEnabled) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      const ac = new Ctx();
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(isBull ? 740 : 440, ac.currentTime);
      osc.frequency.exponentialRampToValueAtTime(isBull ? 988 : 330, ac.currentTime + 0.14);
      gain.gain.setValueAtTime(0.08, ac.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + 0.25);
      osc.connect(gain);
      gain.connect(ac.destination);
      osc.start();
      osc.stop(ac.currentTime + 0.26);
    } catch (_) {}
  }

  // ── Clock ─────────────────────────────────────────────────────────────────
  function updateClock() {
    const now = new Date();
    const wita = now.toLocaleTimeString('id-ID', { timeZone: 'Asia/Makassar', hour12: false });
    const ny = now.toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour12: false });
    const el = $('#clockDisplay');
    if (el) el.textContent = `${wita} WITA · ${ny} NY`;
  }

  // ── TradeDesk & Chart Instances ───────────────────────────────────────────
  const desk = new TradeDesk({
    onUpdate: () => {
      renderWalletAndDesk();
      updateChartOnly();
    },
    onEvent: ev => {
      if (ev.t >= APP.bootTime - 3000) {
        const tone = (ev.kind === 'SL' || ev.side === -1) ? 'bear' : 'bull';
        showToast(`Order Desk · ${ev.kind}`, ev.text, tone);
        playChime(ev.side >= 0);
      }
    }
  });

  let chart = null;

  const feed = new LiveFeedManager({
    provider: APP.provider,
    derivAppId: APP.derivAppId,
    onQuote: (sym, q) => {
      updateTickerItem(sym, q);
      const sp = marketSpec(sym);
      const halfSpread = (sp.defaultSpread || 0.1) / 2;
      const bid = Number.isFinite(q.bid) ? q.bid : (q.price - halfSpread);
      const ask = Number.isFinite(q.ask) ? q.ask : (q.price + halfSpread);
      desk.onTick(sym, bid, ask, q.price, Date.now());
      if (sym === APP.symbol) {
        updateTicketLiveQuote();
        if (APP.deskTab === 'active') renderDeskTable();
        renderWalletStats();
      }
    },
    onBarUpdate: (sym, tf, bundle, newBar) => {
      if (sym === APP.symbol && tf === APP.tf) {
        scheduleAnalysis(newBar ? 0 : 420);
      }
    },
    onBundle: (sym, tf) => {
      if (sym === APP.symbol && tf === APP.tf) {
        runPo3Analysis(true);
      }
    },
    onStatus: st => renderFeedStatus(st)
  });

  // ── Ticker Bar ────────────────────────────────────────────────────────────
  function initTickerBar() {
    const bar = $('#topTickerBar');
    if (!bar) return;
    bar.innerHTML = Object.values(MARKETS).map(m => `
      <div class="ticker-item ${m.symbol === APP.symbol ? 'active' : ''}" data-sym="${esc(m.symbol)}" id="titem-${esc(m.symbol)}">
        <span class="sym">${esc(m.short)}</span>
        <span class="market-pill open">${m.assetClass === 'crypto' ? '24/7' : 'SPOT/FUT'}</span>
        <span class="price" id="tick-${esc(m.symbol)}">–</span>
        <span class="chg" id="chg-${esc(m.symbol)}">–</span>
      </div>
    `).join('');

    bar.querySelectorAll('.ticker-item').forEach(el => {
      el.addEventListener('click', () => {
        const sym = el.getAttribute('data-sym');
        if (sym) switchMarket(sym, APP.tf);
      });
    });
  }

  function updateTickerItem(sym, q) {
    const pxEl = document.getElementById(`tick-${sym}`);
    const chgEl = document.getElementById(`chg-${sym}`);
    if (pxEl && Number.isFinite(q.price)) {
      pxEl.textContent = fmtPx(sym, q.price);
      if (Number.isFinite(q.prevPrice) && q.price !== q.prevPrice) {
        pxEl.classList.remove('flash-up', 'flash-down');
        void pxEl.offsetWidth;
        pxEl.classList.add(q.price > q.prevPrice ? 'flash-up' : 'flash-down');
      }
    }
    if (chgEl && Number.isFinite(q.changePct)) {
      const sign = q.changePct >= 0 ? '+' : '';
      chgEl.textContent = `${sign}${q.changePct.toFixed(2)}%`;
      chgEl.className = `chg ${q.changePct >= 0 ? 'up' : 'down'}`;
    }
  }

  function renderFeedStatus(st) {
    const el = $('#feedStatusBadge');
    if (!el) return;
    if (st.note) {
      showToast('Live Feed Status', st.note, st.derivConnected ? 'bull' : 'accent');
    }
    if (APP.provider === 'deriv' && st.derivConnected) {
      el.innerHTML = '<span class="live-pulse-dot"></span> 🟢 DERIV WEBSOCKET v3 LIVE';
      el.style.color = 'var(--green)';
    } else if (st.binanceConnected && st.hasBackendProxy) {
      el.innerHTML = '<span class="live-pulse-dot"></span> 🟢 BINANCE VISION WS + GOLD SPOT/COMEX';
      el.style.color = 'var(--green)';
    } else if (st.binanceConnected) {
      el.innerHTML = '<span class="live-pulse-dot"></span> 🟢 BINANCE VISION WS LIVE';
      el.style.color = 'var(--green)';
    } else if (st.hasBackendProxy) {
      el.innerHTML = '<span class="live-pulse-dot"></span> 🟢 LOCALHOST FEED PROXY AKTIF';
      el.style.color = 'var(--aqua)';
    } else {
      el.innerHTML = '<span class="live-pulse-dot"></span> 🟡 MODE REST POLLING AKTIF';
      el.style.color = 'var(--amber)';
    }
  }

  // ── Market & Timeframe Switching ──────────────────────────────────────────
  async function switchMarket(symbol, tf) {
    APP.symbol = symbol;
    APP.tf = tf;
    $('#selectSymbol').value = symbol;
    document.querySelectorAll('#tfButtons .chip').forEach(c => {
      c.classList.toggle('active', c.getAttribute('data-tf') === tf);
    });
    document.querySelectorAll('.ticker-item').forEach(el => {
      el.classList.toggle('active', el.getAttribute('data-sym') === symbol);
    });
    $('#panelAssetTitle').textContent = `${marketSpec(symbol).short} · ${tf.toUpperCase()}`;

    // Reset manual ticket inputs for new market scale
    $('#inEntry').value = '';
    $('#inSl').value = '';
    $('#inTp1').value = '';
    $('#inTp2').value = '';
    $('#inQty').value = symbol === 'XAUUSD' || symbol === 'PAXGUSDT' ? '1' : symbol === 'BTCUSDT' ? '0.05' : symbol === 'ETHUSDT' ? '0.5' : '10';
    updateTicketLiveQuote();
    updateRrrPreview();

    if (chart) chart.resetView();
    await feed.switchMarket(symbol, tf);
  }

  // ── Bandz Po3 Engine Execution ────────────────────────────────────────────
  function scheduleAnalysis(delayMs = 350) {
    if (delayMs <= 0) {
      if (APP.analysisTimer) clearTimeout(APP.analysisTimer);
      APP.analysisTimer = null;
      runPo3Analysis(true);
      return;
    }
    const elapsed = Date.now() - APP.lastAnalysisAt;
    if (elapsed >= delayMs) {
      runPo3Analysis(false);
    } else if (!APP.analysisTimer) {
      APP.analysisTimer = setTimeout(() => {
        APP.analysisTimer = null;
        runPo3Analysis(false);
      }, delayMs - elapsed);
    }
  }

  function runPo3Analysis(isFreshLoad = false) {
    const key = `${APP.symbol}:${APP.tf}`;
    const bundle = feed.bundles[key];
    if (!bundle || !Array.isArray(bundle.bars) || bundle.bars.length === 0) return;

    const sp = marketSpec(APP.symbol);
    APP.lastAnalysisAt = Date.now();
    const result = Engine.analyze({
      bars: bundle.bars,
      peers: bundle.peers || [],
      assetClass: sp.assetClass,
      chartTf: APP.tf,
      settings: {
        ...APP.settings,
        mintick: sp.mintick,
        digits: sp.digits
      },
      nowMs: Date.now()
    });

    APP.analysis = result;

    // Emit live notifications only for events occurring AFTER page boot
    if (!isFreshLoad && result.alertLog.length > 0) {
      const latest = result.alertLog[result.alertLog.length - 1];
      const ak = `${APP.symbol}:${latest.t}:${latest.kind}:${latest.price}`;
      if (latest.t >= APP.bootTime - 120000 && !APP.seenAlertKeys.has(ak)) {
        APP.seenAlertKeys.add(ak);
        showToast(`Bandz Po3 · ${APP.symbol}`, latest.text, latest.side === 1 ? 'bull' : 'bear');
        playChime(latest.side === 1);
      }
    } else if (isFreshLoad) {
      // Seed seen keys so initial history load doesn't fire old alerts
      for (const a of result.alertLog) {
        APP.seenAlertKeys.add(`${APP.symbol}:${a.t}:${a.kind}:${a.price}`);
      }
    }

    renderPo3Header();
    renderSignalPanel();
    renderPeersAndChecklist();
    updateChartOnly();
    if (APP.deskTab === 'po3stats' || APP.deskTab === 'alerts') renderDeskTable();
  }

  function updateChartOnly() {
    if (!chart || !APP.analysis) return;
    const sp = marketSpec(APP.symbol);
    chart.setData({
      analysis: APP.analysis,
      manualOrders: desk.getActiveForSymbol(APP.symbol),
      quote: feed.quotes[APP.symbol],
      digits: sp.digits
    });
  }

  // ── Render Pine Header Banner & Signal Panel ──────────────────────────────
  function renderPo3Header() {
    const an = APP.analysis;
    if (!an) return;
    const h = an.header;
    $('#hdrTopRow').textContent = `${h.biasTxt}  |  ${h.chartTfStr} → ${h.srcTfStr}  |  SMT ${h.smtArrow}`;
    const phEl = $('#hdrPhase');
    phEl.textContent = `${h.phaseLabel}${h.remTxt ? `  ⏱ ${h.remTxt}` : ''}`;
    phEl.className = `po3-phase-title tone-${h.phaseTone}`;
    const trEl = $('#hdrTracker');
    trEl.textContent = h.tracker;
    trEl.className = `po3-tracker tone-${h.phaseTone}`;
    $('#hdrDesc').textContent = h.trackerDesc;
    $('#hdrSched').textContent = h.schedTxt || '–';
  }

  function renderSignalPanel() {
    const an = APP.analysis;
    if (!an) return;
    const sp = an.signalPanel;

    const actBanner = $('#sigActionBanner');
    actBanner.className = `sig-action-row ${sp.action.tone === 'bull' ? 'bull' : sp.action.tone === 'bear' ? 'bear' : sp.action.tone === 'accent' ? 'accent' : ''}`;
    $('#sigActionText').textContent = `ACTION: ${sp.action.text}`;

    const rows = [
      ['Phase', sp.phase],
      ['CISD (seq)', sp.cisd],
      ['C3 T-Spot', sp.c3Spot],
      ['C4 T-Spot', sp.c4Spot],
      ['Order (seq)', sp.order],
      ['Entry / SL', sp.entrySl],
      ['TP1 / TP2', sp.tp1Tp2],
      ['Status', sp.status],
      ['Entry expires', sp.expires],
      ['Last closed', sp.lastClosed],
      ['Stats', sp.stats]
    ];

    $('#sigPanelBody').innerHTML = rows.map(([k, v]) => `
      <tr>
        <td>${esc(k)}</td>
        <td class="tone-${esc(v.tone)}">${esc(v.text)}</td>
      </tr>
    `).join('');
  }

  function renderPeersAndChecklist() {
    const an = APP.analysis;
    if (!an) return;
    const ps = $('#peersStrip');
    if (ps) {
      ps.innerHTML = `<span style="font-size:11px; color:var(--muted); font-weight:700;">Peers SMT/PSP:</span>` +
        (an.peerStatus.length ? an.peerStatus.map(p => `
          <div class="peer-pill ${p.smtDiverged || p.pspDiverged ? 'diverged' : ''}">
            <b>${esc(p.name)}</b>
            <span class="mono" style="color:${p.available ? '#dff5fb' : 'var(--muted)'};">${p.lastPrice != null ? p.lastPrice.toLocaleString('en-US', { maximumFractionDigits: 4 }) : 'offline'}</span>
            ${p.smtDiverged ? '<span class="badge-pill accent">SMT</span>' : ''}
            ${p.pspDiverged ? '<span class="badge-pill buy">PSP</span>' : ''}
          </div>
        `).join('') : '<span style="font-size:11px; color:var(--muted);">No peers</span>');
    }

    const cs = $('#checklistStrip');
    if (cs) {
      cs.innerHTML = an.checklist.map(c => `
        <div class="peer-pill">
          <span style="color:var(--muted);">${esc(c.label)}:</span>
          <b class="tone-${esc(c.tone)}">${esc(c.value)}</b>
        </div>
      `).join('');
    }
  }

  // ── Live Countdown Tick (every 1s without heavy re-analysis) ──────────────
  function tickCountdowns() {
    updateClock();
    if (!APP.analysis) return;
    const an = APP.analysis;
    const cfg = an.cfg;
    const nowMs = Date.now();
    const chartSec = Engine.tfSeconds(APP.tf) || 300;
    const chartIsIntraday = chartSec < 86400;

    if (an.poSrcOk) {
      const srcLane = an.poLanes[an.poSrcNo - 1];
      const bk = Engine.poBucket(an.lastTime, srcLane.tf, cfg.poTz, cfg.poAnchorH);
      const [, closeT] = Engine.poHtfSpan(an.lastTime, srcLane.tf, bk, cfg.poTz, cfg.poAnchorH, chartIsIntraday);
      if (Number.isFinite(closeT)) {
        const remMs = Math.max(closeT - nowMs, 0);
        const remTxt = Engine.fmtDur(remMs);
        $('#hdrPhase').textContent = `${an.header.phaseLabel}  ⏱ ${remTxt}`;
        if (remMs === 0) {
          // Candle boundary hit: refresh bundle/analysis cleanly
          scheduleAnalysis(0);
        }
      }
    }
  }

  // ── Order Execution Ticket ────────────────────────────────────────────────
  function getCurrentBidAsk() {
    const sp = marketSpec(APP.symbol);
    const q = feed.quotes[APP.symbol];
    const mid = q && Number.isFinite(q.price) ? q.price : (APP.analysis ? APP.analysis.lastPrice : NaN);
    if (!Number.isFinite(mid)) return { bid: NaN, ask: NaN, mid: NaN };
    const half = (sp.defaultSpread || 0.1) / 2;
    const bid = q && Number.isFinite(q.bid) ? q.bid : mid - half;
    const ask = q && Number.isFinite(q.ask) ? q.ask : mid + half;
    return { bid, ask, mid };
  }

  function updateTicketLiveQuote() {
    const { bid, ask } = getCurrentBidAsk();
    const el = $('#ticketLivePrice');
    if (el) el.textContent = `Bid: ${fmtPx(APP.symbol, bid)} | Ask: ${fmtPx(APP.symbol, ask)}`;
    const sum = desk.getSummary();
    const eqEl = $('#ticketEquityBadge');
    if (eqEl) eqEl.textContent = `Equity: $${sum.equity.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  function updateRrrPreview() {
    const { mid } = getCurrentBidAsk();
    const entry = APP.orderType === 'MARKET' ? mid : parseFloat($('#inEntry').value);
    const sl = parseFloat($('#inSl').value);
    const tp1 = parseFloat($('#inTp1').value);
    const tp2 = parseFloat($('#inTp2').value);
    const qty = parseFloat($('#inQty').value) || 0;
    const target = Number.isFinite(tp2) ? tp2 : tp1;

    let riskUsd = '–', rrrStr = '–', tgtUsd = '–';
    if (Number.isFinite(entry) && Number.isFinite(sl) && Math.abs(entry - sl) > 0) {
      const rDist = Math.abs(entry - sl);
      riskUsd = `$${(rDist * qty).toFixed(2)}`;
      if (Number.isFinite(target) && Math.abs(target - entry) > 0) {
        const tDist = Math.abs(target - entry);
        rrrStr = `1 : ${(tDist / rDist).toFixed(2)}`;
        tgtUsd = `$${(tDist * qty).toFixed(2)}`;
      }
    }
    $('#rrrPreview').innerHTML = `<span>Risk: <b style="color:var(--red);">${riskUsd}</b></span><span>RRR: <b style="color:var(--aqua);">${rrrStr}</b></span><span>Target: <b style="color:var(--green);">${tgtUsd}</b></span>`;
  }

  function loadPo3IntoTicket() {
    const an = APP.analysis;
    if (!an) return;
    const sp = marketSpec(APP.symbol);
    const round = v => Number(v.toFixed(sp.digits));
    const od = an.displayOrder;

    if (od) {
      APP.orderType = od.status === 0 && an.cfg.poOrdEntryMode !== 'Market' ? 'LIMIT' : 'MARKET';
      document.querySelectorAll('#orderTypeTabs .chip').forEach(c => {
        c.classList.toggle('active', c.getAttribute('data-otype') === APP.orderType);
      });
      $('#inEntry').value = round(od.entry);
      $('#inSl').value = round(od.sl);
      $('#inTp1').value = round(od.tp1);
      $('#inTp2').value = round(od.tp2);
      updateRrrPreview();
      showToast('Ticket Diisi dari Bandz Po3', `${od.side === 1 ? 'BUY' : 'SELL'} ${od.kind} | Entry ${round(od.entry)} | SL ${round(od.sl)}`, od.side === 1 ? 'bull' : 'bear');
      return;
    }

    // Fallback: populate from live C3 / C4 T-Spot zone + C2 Wick SL if available
    const rc = an.poDispRec;
    if (rc && Number.isFinite(rc.c2Wick)) {
      const zone = rc.maxPhase >= 4 && rc.zone4 ? rc.zone4 : rc.zone3;
      const entryPx = zone ? (rc.side === 1 ? zone.top : zone.bot) : an.lastPrice;
      const slPx = rc.side === 1 ? rc.c2Wick - rc.c2Rng * 0.1 : rc.c2Wick + rc.c2Rng * 0.1;
      const risk = Math.abs(entryPx - slPx);
      const tp1Px = entryPx + rc.side * risk * 2;
      const tp2Px = entryPx + rc.side * risk * 4;
      $('#inEntry').value = round(entryPx);
      $('#inSl').value = round(slPx);
      $('#inTp1').value = round(tp1Px);
      $('#inTp2').value = round(tp2Px);
      updateRrrPreview();
      showToast('Parameter Zona Po3 Dimuat', `Estimasi Entry ${round(entryPx)} & SL C2 Wick ${round(slPx)}`, 'accent');
    } else {
      showToast('Belum Ada Setup Po3 Aktif', 'Gunakan klik chart (🎯 Pick) atau isi manual Entry/SL/TP.', 'accent');
    }
  }

  function submitManualOrder(side) {
    const { bid, ask, mid } = getCurrentBidAsk();
    const sp = marketSpec(APP.symbol);
    let entry = parseFloat($('#inEntry').value);
    if (APP.orderType === 'MARKET' || !Number.isFinite(entry)) {
      entry = side === 'BUY' ? ask : bid;
    }
    const sl = parseFloat($('#inSl').value);
    const tp1 = parseFloat($('#inTp1').value);
    const tp2 = parseFloat($('#inTp2').value);
    const qty = parseFloat($('#inQty').value);
    const autoBe = $('#inAutoBe').checked;

    const res = desk.placeOrder({
      symbol: APP.symbol,
      side,
      orderType: APP.orderType,
      qty,
      entryPrice: Number.isFinite(entry) ? Number(entry.toFixed(sp.digits)) : mid,
      sl: Number.isFinite(sl) ? Number(sl.toFixed(sp.digits)) : null,
      tp1: Number.isFinite(tp1) ? Number(tp1.toFixed(sp.digits)) : null,
      tp2: Number.isFinite(tp2) ? Number(tp2.toFixed(sp.digits)) : null,
      partialPct: 50,
      autoBe,
      currentBid: bid,
      currentAsk: ask,
      sourceTag: 'WEB_TICKET'
    });

    if (!res.ok) {
      showToast('Validasi Order Gagal', res.error, 'bear');
    }
  }

  // ── Trade Desk Portfolio & Tabs ───────────────────────────────────────────
  function renderWalletStats() {
    const s = desk.getSummary();
    const grid = $('#walletStatsGrid');
    if (!grid) return;
    const unColor = s.unrealized >= 0 ? 'var(--green)' : 'var(--red)';
    const rlColor = s.totalRealized >= 0 ? 'var(--green)' : 'var(--red)';
    grid.innerHTML = `
      <div class="w-stat"><small>Balance</small><b>$${s.balance.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</b></div>
      <div class="w-stat"><small>Equity Live</small><b style="color:var(--aqua);">$${s.equity.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</b></div>
      <div class="w-stat"><small>Unrealized PnL</small><b style="color:${unColor};">${s.unrealized >= 0 ? '+' : ''}$${s.unrealized.toFixed(2)}</b></div>
      <div class="w-stat"><small>Realized PnL · Win Rate</small><b style="color:${rlColor};">${s.totalRealized >= 0 ? '+' : ''}$${s.totalRealized.toFixed(2)} (${s.winRate}%)</b></div>
    `;
    updateTicketLiveQuote();
  }

  function renderWalletAndDesk() {
    renderWalletStats();
    renderDeskTable();
  }

  function renderDeskTable() {
    const wrap = $('#deskTabContent');
    if (!wrap) return;

    if (APP.deskTab === 'active') {
      const orders = desk.state.orders.filter(o => ['PENDING', 'OPEN', 'RUNNER'].includes(o.status));
      if (!orders.length) {
        wrap.innerHTML = '<div style="padding:18px; text-align:center; color:var(--muted); font-size:12.5px;">Belum ada posisi terbuka atau pending order. Gunakan form <b>Eksekusi Order Trading</b> di kanan (atau klik <b>⚡ Isi ke Ticket</b> dari sinyal Bandz Po3).</div>';
        return;
      }
      wrap.innerHTML = `
        <table class="data-table mono">
          <thead>
            <tr>
              <th>ID</th><th>Market</th><th>Side</th><th>Qty</th><th>Entry</th><th>SL</th><th>TP1 / TP2</th><th>Mark</th><th>PnL ($)</th><th>Status</th><th>Aksi</th>
            </tr>
          </thead>
          <tbody>
            ${orders.map(o => {
              const pnl = o.status === 'PENDING' ? 0 : (o.unrealizedPnl || 0);
              const isEdit = APP.editingOrderId === o.id;
              return `
                <tr>
                  <td>${esc(o.id)}</td>
                  <td><b>${esc(o.symbol)}</b></td>
                  <td><span class="badge-pill ${o.side === 'BUY' ? 'buy' : 'sell'}">${o.side} ${o.orderType}</span></td>
                  <td>${o.remainingQty}</td>
                  <td>${fmtPx(o.symbol, o.entry)}</td>
                  <td style="color:var(--red);">${o.sl ? fmtPx(o.symbol, o.sl) : '–'}</td>
                  <td style="color:var(--green);">${o.tp1 ? fmtPx(o.symbol, o.tp1) : '–'} / ${o.tp2 ? fmtPx(o.symbol, o.tp2) : '–'}</td>
                  <td>${fmtPx(o.symbol, o.lastMark)}</td>
                  <td style="color:${pnl >= 0 ? 'var(--green)' : 'var(--red)'}; font-weight:800;">${o.status === 'PENDING' ? '–' : `${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)}`}</td>
                  <td><span class="badge-pill accent">${esc(o.status)}</span></td>
                  <td>
                    <div style="display:flex; gap:5px; flex-wrap:wrap;">
                      ${o.status === 'PENDING'
                        ? `<button class="btn-action" data-ord-act="cancel" data-id="${esc(o.id)}">Batal</button>`
                        : `<button class="btn-action" data-ord-act="be" data-id="${esc(o.id)}">SL→BE</button>
                           <button class="btn-action" data-ord-act="half" data-id="${esc(o.id)}">50%</button>
                           <button class="btn-action" data-ord-act="close" data-id="${esc(o.id)}" style="color:var(--red); border-color:rgba(255,100,125,0.4);">Close</button>`}
                      <button class="btn-action" data-ord-act="edit" data-id="${esc(o.id)}">Edit</button>
                    </div>
                  </td>
                </tr>
                ${isEdit ? `
                  <tr>
                    <td colspan="11" style="background:rgba(4,16,26,0.85);">
                      <div style="display:flex; gap:8px; align-items:center; flex-wrap:wrap;">
                        <span>Edit ${esc(o.id)}:</span>
                        SL <input type="number" step="any" id="ed-sl-${esc(o.id)}" value="${o.sl ?? ''}" class="ctrl-input mono" style="width:110px;">
                        TP1 <input type="number" step="any" id="ed-tp1-${esc(o.id)}" value="${o.tp1 ?? ''}" class="ctrl-input mono" style="width:110px;">
                        TP2 <input type="number" step="any" id="ed-tp2-${esc(o.id)}" value="${o.tp2 ?? ''}" class="ctrl-input mono" style="width:110px;">
                        <button class="btn-action" data-ord-act="saveedit" data-id="${esc(o.id)}">💾 Simpan</button>
                      </div>
                    </td>
                  </tr>` : ''}
              `;
            }).join('')}
          </tbody>
        </table>
      `;
    } else if (APP.deskTab === 'history') {
      const closed = desk.state.orders.filter(o => o.status.startsWith('CLOSED_') || o.status === 'CANCELLED');
      if (!closed.length) {
        wrap.innerHTML = '<div style="padding:18px; text-align:center; color:var(--muted); font-size:12.5px;">Belum ada riwayat trade manual yang ditutup.</div>';
        return;
      }
      wrap.innerHTML = `
        <table class="data-table mono">
          <thead><tr><th>ID</th><th>Market</th><th>Side</th><th>Qty</th><th>Entry</th><th>Exit</th><th>Realized PnL</th><th>Status</th></tr></thead>
          <tbody>
            ${closed.slice(0, 50).map(o => `
              <tr>
                <td>${esc(o.id)}</td>
                <td><b>${esc(o.symbol)}</b></td>
                <td><span class="badge-pill ${o.side === 'BUY' ? 'buy' : 'sell'}">${o.side}</span></td>
                <td>${o.qty}</td>
                <td>${fmtPx(o.symbol, o.entry)}</td>
                <td>${o.closePrice ? fmtPx(o.symbol, o.closePrice) : '–'}</td>
                <td style="color:${o.realizedPnl >= 0 ? 'var(--green)' : 'var(--red)'}; font-weight:800;">${o.realizedPnl >= 0 ? '+' : ''}$${o.realizedPnl.toFixed(2)}</td>
                <td><span class="badge-pill wait">${esc(o.status)}</span></td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      `;
    } else if (APP.deskTab === 'po3stats') {
      const an = APP.analysis;
      if (!an) return;
      const st = an.stats;
      const trades = an.poTrades.slice().reverse().slice(0, 35);
      wrap.innerHTML = `
        <div style="display:flex; gap:12px; flex-wrap:wrap; margin-bottom:10px; font-size:12px;" class="mono">
          <span>Closed: <b>${st.closedN}</b></span>
          <span>Runners: <b style="color:var(--aqua);">${st.runN}</b></span>
          <span>TP2: <b style="color:var(--green);">${st.tp2N}</b></span>
          <span>BE (after TP1): <b style="color:var(--green);">${st.beN}</b></span>
          <span>SL: <b style="color:var(--red);">${st.slN}</b></span>
          <span>TP1 Hit Rate: <b>${st.tp1Rate}%</b></span>
          <span>Profit Factor: <b style="color:var(--aqua);">${st.profitFactor}</b></span>
          <span>Net R: <b style="color:${st.netR >= 0 ? 'var(--green)' : 'var(--red)'};">${st.netR >= 0 ? '+' : ''}${st.netR.toFixed(2)}R</b></span>
        </div>
        <table class="data-table mono">
          <thead><tr><th>Waktu Sinyal</th><th>Tipe</th><th>Side</th><th>Entry</th><th>SL</th><th>TP1</th><th>TP2</th><th>Status</th></tr></thead>
          <tbody>
            ${trades.map(t => `
              <tr>
                <td>${an.helpers.formatTzTime(t.sigTime, 'dd/MM HH:mm')}</td>
                <td><b>${esc(t.kind)}</b></td>
                <td><span class="badge-pill ${t.side === 1 ? 'buy' : 'sell'}">${t.side === 1 ? 'BUY' : 'SELL'}</span></td>
                <td>${an.helpers.fmtPrice(t.entry)}</td>
                <td style="color:var(--red);">${an.helpers.fmtPrice(t.sl)}</td>
                <td style="color:var(--green);">${an.helpers.fmtPrice(t.tp1)}</td>
                <td style="color:var(--green);">${an.helpers.fmtPrice(t.tp2)}</td>
                <td><span class="badge-pill ${t.status === 3 || t.status === 2 || t.status === 4 ? 'buy' : t.status === -1 ? 'sell' : 'wait'}">${esc(an.helpers.poOrdStatusTxt(t))}</span></td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      `;
    } else if (APP.deskTab === 'alerts') {
      const logs = APP.analysis ? APP.analysis.alertLog.slice().reverse().slice(0, 40) : [];
      if (!logs.length) {
        wrap.innerHTML = '<div style="padding:18px; text-align:center; color:var(--muted);">Belum ada event alert Po3 pada window bar ini.</div>';
        return;
      }
      wrap.innerHTML = `
        <table class="data-table mono">
          <thead><tr><th>Waktu (NY)</th><th>Jenis</th><th>Arah</th><th>Harga</th><th>Pesan Alert</th></tr></thead>
          <tbody>
            ${logs.map(a => `
              <tr>
                <td>${APP.analysis.helpers.formatTzTime(a.t, 'dd/MM HH:mm')}</td>
                <td><span class="badge-pill accent">${esc(a.kind)}</span></td>
                <td><span class="badge-pill ${a.side === 1 ? 'buy' : 'sell'}">${a.side === 1 ? 'BULL' : 'BEAR'}</span></td>
                <td>${APP.analysis.helpers.fmtPrice(a.price)}</td>
                <td>${esc(a.text)}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      `;
    }
  }

  // ── Multi-Market Po3 Scanner ──────────────────────────────────────────────
  async function scanAllMarkets() {
    const syms = Object.keys(MARKETS);
    const grid = $('#scannerGrid');
    if (grid) {
      grid.innerHTML = syms.map(sym => `
        <div class="scanner-card" id="scan-card-${sym}">
          <div style="display:flex; justify-content:space-between;">
            <b>${esc(MARKETS[sym].label)}</b>
            <span class="badge-pill wait">Scanning...</span>
          </div>
        </div>
      `).join('');
    }

    await Promise.all(syms.map(async sym => {
      try {
        const bnd = await feed.loadBundle(sym, APP.tf, true);
        if (!bnd || !bnd.bars || !bnd.bars.length) return;
        const sp = marketSpec(sym);
        const res = Engine.analyze({
          bars: bnd.bars,
          peers: bnd.peers || [],
          assetClass: sp.assetClass,
          chartTf: APP.tf,
          settings: { ...APP.settings, mintick: sp.mintick, digits: sp.digits },
          nowMs: Date.now()
        });
        APP.scannerResults[sym] = res;
        renderSingleScannerCard(sym, res);
      } catch (_) {}
    }));
  }

  function renderSingleScannerCard(sym, res) {
    const card = document.getElementById(`scan-card-${sym}`);
    if (!card) return;
    const sp = marketSpec(sym);
    const od = res.displayOrder;
    const toneCls = res.header.phaseTone === 'bull' ? 'bull' : res.header.phaseTone === 'bear' ? 'bear' : '';
    card.className = `scanner-card ${toneCls}`;
    const ordBlock = od
      ? `<div class="mono" style="font-size:11px; margin-top:8px; padding:7px 9px; border-radius:9px; background:rgba(2,9,16,0.7); border:1px solid var(--line);">
           <b style="color:${od.side === 1 ? 'var(--green)' : 'var(--red)'};">${od.side === 1 ? '▲ BUY' : '▼ SELL'} ${od.kind} [${res.helpers.poOrdStatusTxt(od)}]</b><br>
           Entry: <b>${res.helpers.fmtPrice(od.entry)}</b> · SL: <b style="color:var(--red);">${res.helpers.fmtPrice(od.sl)}</b><br>
           TP1: <b style="color:var(--green);">${res.helpers.fmtPrice(od.tp1)}</b> · TP2: <b style="color:var(--green);">${res.helpers.fmtPrice(od.tp2)}</b>
         </div>`
      : `<div style="font-size:11px; color:var(--muted); margin-top:8px;">${esc(res.signalPanel.action.text)}</div>`;

    card.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
        <b style="font:800 14px Manrope;">${esc(sp.short)}</b>
        <span class="badge-pill ${res.header.phaseTone === 'bull' ? 'buy' : res.header.phaseTone === 'bear' ? 'sell' : 'wait'}">${esc(res.header.phaseLabel)}</span>
      </div>
      <div style="display:flex; justify-content:space-between; align-items:baseline; margin-top:5px;">
        <span class="mono" style="font:800 17px var(--font-mono);">${fmtPx(sym, res.lastPrice)}</span>
        <span class="mono" style="font-size:11px; color:var(--aqua);">${esc(res.chartTfLabel)} → ${esc(res.srcTfLabel)} · SMT ${esc(res.header.smtArrow)}</span>
      </div>
      ${ordBlock}
    `;
    card.onclick = () => {
      switchMarket(sym, APP.tf);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    };
  }

  // ── Statistical Winrate & Real-Trading Readiness Audit ────────────────────
  async function fetchAuditDatasets(scope, tf) {
    const limit = tf === '1h' ? 3000 : 6000;
    const syms = scope === 'active' ? [APP.symbol] : Object.keys(MARKETS);
    const cacheKey = `${scope}:${tf}:${limit}`;
    if (APP.deepDatasetsCache[cacheKey]) return APP.deepDatasetsCache[cacheKey];

    const datasets = await Promise.all(syms.map(async sym => {
      try {
        const bnd = await feed.loadDeepBundle(sym, tf, limit);
        if (!bnd || !Array.isArray(bnd.bars) || bnd.bars.length < 30) return null;
        const sp = marketSpec(sym);
        return {
          symbol: sym,
          label: sp.short,
          assetClass: sp.assetClass,
          tf,
          mintick: sp.mintick,
          digits: sp.digits,
          bars: bnd.bars,
          peers: bnd.peers || []
        };
      } catch (_) {
        return null;
      }
    }));

    const clean = datasets.filter(Boolean);
    APP.deepDatasetsCache[cacheKey] = clean;
    return clean;
  }

  function renderEquitySvg(curve, isLen) {
    const pts = Array.isArray(curve) && curve.length >= 2 ? curve : [0, 0];
    const w = 520, h = 195, padL = 38, padR = 14, padT = 16, padB = 24;
    let minV = Math.min(0, ...pts), maxV = Math.max(0, ...pts);
    if (maxV - minV < 1) { maxV += 1; minV -= 1; }
    const px = i => padL + (i / (pts.length - 1)) * (w - padL - padR);
    const py = v => padT + (h - padT - padB) * (1 - (v - minV) / (maxV - minV));

    const y0 = py(0);
    const splitIdx = Math.min(pts.length - 1, Math.max(0, isLen));
    const xSplit = px(splitIdx);

    const pathIs = pts.slice(0, splitIdx + 1).map((v, i) => `${i === 0 ? 'M' : 'L'}${px(i).toFixed(1)},${py(v).toFixed(1)}`).join(' ');
    const pathOos = pts.slice(splitIdx).map((v, j) => `${j === 0 ? 'M' : 'L'}${px(splitIdx + j).toFixed(1)},${py(v).toFixed(1)}`).join(' ');
    const lastV = pts[pts.length - 1];
    const oosCol = lastV >= pts[splitIdx] ? '#18d19a' : '#ff647d';

    return `
      <svg viewBox="0 0 ${w} ${h}" width="100%" height="195" style="display:block;">
        <rect x="${xSplit.toFixed(1)}" y="${padT}" width="${Math.max(0, w - padR - xSplit).toFixed(1)}" height="${h - padT - padB}" fill="rgba(39,213,224,0.06)"/>
        <line x1="${padL}" y1="${y0.toFixed(1)}" x2="${w - padR}" y2="${y0.toFixed(1)}" stroke="rgba(145,174,184,0.35)" stroke-dasharray="3,3"/>
        <line x1="${xSplit.toFixed(1)}" y1="${padT}" x2="${xSplit.toFixed(1)}" y2="${h - padB}" stroke="rgba(242,184,75,0.65)" stroke-dasharray="4,3"/>
        ${pathIs ? `<path d="${pathIs}" fill="none" stroke="#5db7e8" stroke-width="2.2"/>` : ''}
        ${pathOos ? `<path d="${pathOos}" fill="none" stroke="${oosCol}" stroke-width="2.5"/>` : ''}
        <text x="${padL - 4}" y="${padT + 8}" fill="#91aeb8" font-size="9" text-anchor="end" font-family="monospace">+${maxV.toFixed(1)}R</text>
        <text x="${padL - 4}" y="${y0 + 3}" fill="#91aeb8" font-size="9" text-anchor="end" font-family="monospace">0R</text>
        <text x="${padL - 4}" y="${h - padB}" fill="#91aeb8" font-size="9" text-anchor="end" font-family="monospace">${minV.toFixed(1)}R</text>
        <text x="${(padL + xSplit) / 2}" y="${h - 6}" fill="#5db7e8" font-size="9.5" text-anchor="middle" font-weight="700" font-family="monospace">In-Sample (70%)</text>
        <text x="${(xSplit + w - padR) / 2}" y="${h - 6}" fill="${oosCol}" font-size="9.5" text-anchor="middle" font-weight="700" font-family="monospace">Out-of-Sample (30%): ${lastV >= 0 ? '+' : ''}${lastV.toFixed(2)}R</text>
      </svg>
    `;
  }

  function renderStatsAudit(audit) {
    if (!audit) return;
    APP.lastAudit = audit;
    const { full, inSample, outSample, bySymbol, readiness } = audit;

    const vBox = $('#auditVerdictBox');
    vBox.className = `audit-verdict ${readiness.status.toLowerCase()}`;
    const vBadge = $('#auditVerdictBadge');
    vBadge.textContent = `${readiness.badge} (${readiness.passedCount}/${readiness.totalGates} Gates)`;
    vBadge.className = `badge-pill ${readiness.status === 'READY' ? 'buy' : readiness.status === 'CONDITIONAL' ? 'accent' : 'sell'}`;
    $('#auditVerdictSummary').textContent = readiness.summary;
    $('#auditMetaInfo').innerHTML = `TF: <b>${esc(audit.tf.toUpperCase())}</b> · <b>${audit.totalBars.toLocaleString('en-US')}</b> Bars · <b>${esc(audit.preset || '')}</b><br>Trend: <b>${esc(audit.trendFilter || 'Off')}</b> · Entry: <b>${esc(audit.entryMode)}</b> · Fee: <b>-${audit.feeR}R</b>`;

    const kpis = [
      {
        label: 'Win Rate (95% Wilson CI)',
        val: `${full.winRate}% (±${full.ci95.margin}%)`,
        sub: `CI [${full.ci95.low}%–${full.ci95.high}%] · TP1: ${full.tp1Rate}% · TP2: ${full.tp2Rate}%`,
        col: full.ci95.low > full.breakevenWr ? 'var(--green)' : full.winRate >= full.breakevenWr ? 'var(--amber)' : 'var(--red)'
      },
      {
        label: 'Profit Factor (OOS / Full)',
        val: `${outSample.profitFactor.toFixed(2)} / ${full.profitFactor.toFixed(2)}`,
        sub: `Gross +${full.grossWinR}R / -${full.grossLossR}R (n=${full.n})`,
        col: outSample.profitFactor >= 1.25 ? 'var(--green)' : outSample.profitFactor >= 1.0 ? 'var(--amber)' : 'var(--red)'
      },
      {
        label: 'Expectancy & Net R',
        val: `${full.netR >= 0 ? '+' : ''}${full.netR}R (${full.expectancyR >= 0 ? '+' : ''}${full.expectancyR}R/tr)`,
        sub: `OOS Net: ${outSample.netR >= 0 ? '+' : ''}${outSample.netR}R · Payoff ${full.payoffRatio}:1`,
        col: outSample.netR > 0 && full.netR > 0 ? 'var(--green)' : 'var(--red)'
      },
      {
        label: 'Uji Signifikansi (Binomial)',
        val: `p = ${full.pValue.toFixed(4)}`,
        sub: `Breakeven WR: ${full.breakevenWr}% · SQN: ${full.sqn}`,
        col: full.pValue < 0.05 ? 'var(--green)' : 'var(--amber)'
      },
      {
        label: 'Max Drawdown & Streak',
        val: `-${full.maxDrawdownR}R (${full.maxLossStreak}x SL)`,
        sub: `Risk of Ruin (20% DD @ 1%): ${full.ruinPct20}%`,
        col: full.maxDrawdownR <= 8 ? 'var(--aqua)' : 'var(--red)'
      },
      {
        label: 'Walk-Forward (IS → OOS)',
        val: `${inSample.netR >= 0 ? '+' : ''}${inSample.netR}R → ${outSample.netR >= 0 ? '+' : ''}${outSample.netR}R`,
        sub: `Sampel IS n=${inSample.n} · OOS n=${outSample.n}`,
        col: inSample.netR > 0 && outSample.netR > 0 ? 'var(--green)' : 'var(--amber)'
      }
    ];

    $('#auditKpiGrid').innerHTML = kpis.map(k => `
      <div class="audit-kpi" style="border-left-color:${k.col};">
        <small>${esc(k.label)}</small>
        <b style="color:${k.col};">${esc(k.val)}</b>
        <span>${esc(k.sub)}</span>
      </div>
    `).join('');

    $('#auditGatesList').innerHTML = readiness.gates.map(g => `
      <div class="audit-gate-item ${g.passed ? 'pass' : 'fail'}">
        <div>
          <b style="color:#fff;">${g.passed ? '✓' : '✗'} ${esc(g.name)}</b>
          <div style="font-size:10.5px; color:var(--muted);">Syarat: ${esc(g.target)}</div>
        </div>
        <div class="mono" style="text-align:right; color:${g.passed ? 'var(--green)' : 'var(--red)'}; font-weight:700;">${esc(g.actual)}</div>
      </div>
    `).join('');

    $('#auditRecommendations').innerHTML = readiness.recommendations.length
      ? `<b>Rekomendasi Kalibrasi:</b><ul style="margin:4px 0 0 18px; padding:0;">${readiness.recommendations.map(r => `<li>${esc(r)}</li>`).join('')}</ul>`
      : '<span style="color:var(--green);">✓ Semua parameter lulus uji kesiapan statistik. Tetap disiplin manajemen risiko 0.5%–1% per posisi saat live trading.</span>';

    $('#auditEquityWrap').innerHTML = renderEquitySvg(full.equityCurve, inSample.n);

    $('#auditBySymbolWrap').innerHTML = `
      <table class="data-table mono">
        <thead>
          <tr><th>Instrumen</th><th>Bars</th><th>Closed (n)</th><th>TP2 / TP1+BE / SL</th><th>Win Rate (95% CI)</th><th>PF</th><th>Expectancy</th><th>Net R</th><th>Max DD</th></tr>
        </thead>
        <tbody>
          ${bySymbol.map(s => `
            <tr>
              <td><b>${esc(s.label)}</b></td>
              <td>${s.barsCount}</td>
              <td><b>n=${s.n}</b> <small style="color:var(--muted);">(${s.openRun} open)</small></td>
              <td><span style="color:var(--green);">${s.tp2Hits}</span> / <span style="color:var(--aqua);">${s.beHits}</span> / <span style="color:var(--red);">${s.slHits}</span></td>
              <td><b>${s.winRate}%</b> <small style="color:var(--muted);">[${s.ci95.low}–${s.ci95.high}%]</small></td>
              <td style="color:${s.profitFactor >= 1.25 ? 'var(--green)' : s.profitFactor >= 1 ? 'var(--amber)' : 'var(--red)'};">${s.profitFactor.toFixed(2)}</td>
              <td style="color:${s.expectancyR >= 0 ? 'var(--green)' : 'var(--red)'};">${s.expectancyR >= 0 ? '+' : ''}${s.expectancyR.toFixed(2)}R</td>
              <td style="color:${s.netR >= 0 ? 'var(--green)' : 'var(--red)'}; font-weight:800;">${s.netR >= 0 ? '+' : ''}${s.netR.toFixed(2)}R</td>
              <td style="color:var(--red);">-${s.maxDrawdownR.toFixed(2)}R</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `;
  }

  async function runStatsAudit() {
    if (!Stats) return;
    const scope = $('#auditScope') ? $('#auditScope').value : 'all';
    const tf = $('#auditTf') ? $('#auditTf').value : '15m';
    const feeR = $('#auditStressFee') && $('#auditStressFee').checked ? 0.05 : 0;

    $('#auditVerdictBadge').textContent = 'MENGHITUNG...';
    $('#auditVerdictBadge').className = 'badge-pill accent';
    $('#auditVerdictSummary').textContent = `Mengunduh hingga ${tf === '1h' ? '3.000' : '6.000'} bar historis (${tf.toUpperCase()}) dan menjalankan simulasi Bandz Po3 (${APP.settings.poTrendFilter || 'Off'} · ${APP.settings.poPreset})...`;

    const datasets = await fetchAuditDatasets(scope, tf);
    const audit = Stats.runAudit(datasets, APP.settings, { feeR });
    renderStatsAudit(audit);
  }

  async function runCalibrationComparison() {
    if (!Stats) return;
    const scope = $('#auditScope') ? $('#auditScope').value : 'all';
    const tf = $('#auditTf') ? $('#auditTf').value : '15m';
    const feeR = $('#auditStressFee') && $('#auditStressFee').checked ? 0.05 : 0;
    const wrap = $('#auditCalibCompareWrap');
    wrap.style.display = 'block';
    wrap.innerHTML = '<div style="padding:12px; color:var(--aqua);">Menguji 6 skenario kalibrasi pada data historis mendalam...</div>';

    const datasets = await fetchAuditDatasets(scope, tf);
    const rows = Stats.compareCalibrations(datasets, APP.settings, { feeR });

    wrap.innerHTML = `
      <h4 style="font:800 13.5px Manrope; color:var(--aqua); margin:0 0 8px;">🔬 Perbandingan Skenario Kalibrasi (${esc(tf.toUpperCase())} · Fee -${feeR}R)</h4>
      <table class="data-table mono">
        <thead>
          <tr><th>Skenario Kalibrasi</th><th>n</th><th>Win Rate (95% CI)</th><th>PF Full</th><th>PF OOS</th><th>Net R</th><th>OOS Net R</th><th>p-value</th><th>Status</th><th>Aksi</th></tr>
        </thead>
        <tbody>
          ${rows.map((r, idx) => `
            <tr>
              <td><b>${esc(r.name)}</b></td>
              <td>${r.n}</td>
              <td>${r.winRate}% <small style="color:var(--muted);">[${r.ciLow}–${r.ciHigh}%]</small></td>
              <td>${r.pfFull.toFixed(2)}</td>
              <td style="color:${r.pfOos >= 1.25 ? 'var(--green)' : r.pfOos >= 1 ? 'var(--amber)' : 'var(--red)'};">${r.pfOos.toFixed(2)}</td>
              <td style="color:${r.netR >= 0 ? 'var(--green)' : 'var(--red)'};">${r.netR >= 0 ? '+' : ''}${r.netR.toFixed(2)}R</td>
              <td style="color:${r.oosNetR >= 0 ? 'var(--green)' : 'var(--red)'};">${r.oosNetR >= 0 ? '+' : ''}${r.oosNetR.toFixed(2)}R</td>
              <td>${r.pValue.toFixed(3)}</td>
              <td><span class="badge-pill ${r.status === 'READY' ? 'buy' : r.status === 'CONDITIONAL' ? 'accent' : 'sell'}">${esc(r.status)}</span></td>
              <td><button class="btn-action" data-apply-calib="${idx}">Terapkan</button></td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `;

    wrap.querySelectorAll('[data-apply-calib]').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-apply-calib'));
        const picked = rows[idx];
        if (!picked) return;
        Object.assign(APP.settings, picked.patch);
        saveSettings();
        syncPineInputsFromState();
        runPo3Analysis(true);
        runStatsAudit();
        showToast('Kalibrasi Diterapkan', `${picked.name} aktif di chart & diuji ulang.`, 'bull');
      });
    });
  }

  // ── Bind All UI Controls ──────────────────────────────────────────────────
  function syncPineInputsFromState() {
    document.querySelectorAll('[data-cfg]').forEach(el => {
      const k = el.getAttribute('data-cfg');
      if (el.type === 'checkbox') el.checked = Boolean(APP.settings[k]);
      else el.value = APP.settings[k];
    });
    $('#selectStrict').value = APP.settings.poSpotStrict;
    $('#selectPreset').value = APP.settings.poPreset;
    document.querySelectorAll('#layerQuickToggles .chip').forEach(btn => {
      const l = btn.getAttribute('data-layer');
      btn.classList.toggle('active', Boolean(APP.settings[l]));
    });
  }

  function bindEvents() {
    $('#selectSymbol').addEventListener('change', e => switchMarket(e.target.value, APP.tf));

    $('#tfButtons').addEventListener('click', e => {
      const btn = e.target.closest('[data-tf]');
      if (!btn) return;
      switchMarket(APP.symbol, btn.getAttribute('data-tf'));
    });

    $('#selectFeedProvider').addEventListener('change', e => {
      APP.provider = e.target.value;
      $('#inputDerivAppId').style.display = APP.provider === 'deriv' ? 'inline-block' : 'none';
      feed.setProvider(APP.provider, $('#inputDerivAppId').value);
    });
    $('#inputDerivAppId').addEventListener('change', e => {
      APP.derivAppId = e.target.value;
      if (APP.provider === 'deriv') feed.setProvider('deriv', APP.derivAppId);
    });

    $('#selectStrict').addEventListener('change', e => {
      APP.settings.poSpotStrict = e.target.value;
      saveSettings();
      runPo3Analysis(true);
    });
    $('#selectPreset').addEventListener('change', e => {
      APP.settings.poPreset = e.target.value;
      saveSettings();
      runPo3Analysis(true);
    });

    $('#btnTogglePineDrawer').addEventListener('click', () => {
      const d = $('#pineDrawer');
      d.style.display = d.style.display === 'none' ? 'block' : 'none';
    });

    $('#btnResetPine').addEventListener('click', () => {
      APP.settings = { ...Engine.DEFAULT_SETTINGS };
      saveSettings();
      syncPineInputsFromState();
      runPo3Analysis(true);
    });

    $('#btnForceRefresh').addEventListener('click', () => {
      feed.loadBundle(APP.symbol, APP.tf, false);
    });

    document.querySelectorAll('[data-cfg]').forEach(el => {
      el.addEventListener('change', () => {
        const k = el.getAttribute('data-cfg');
        if (el.type === 'checkbox') APP.settings[k] = el.checked;
        else if (el.type === 'number') APP.settings[k] = parseFloat(el.value);
        else APP.settings[k] = el.value;
        saveSettings();
        runPo3Analysis(true);
      });
    });

    $('#layerQuickToggles').addEventListener('click', e => {
      const btn = e.target.closest('[data-layer]');
      if (!btn) return;
      const k = btn.getAttribute('data-layer');
      APP.settings[k] = !APP.settings[k];
      btn.classList.toggle('active', Boolean(APP.settings[k]));
      saveSettings();
      runPo3Analysis(true);
    });

    $('#btnZoomIn').addEventListener('click', () => chart && chart.zoomBy(1.25));
    $('#btnZoomOut').addEventListener('click', () => chart && chart.zoomBy(0.8));
    $('#btnResetChart').addEventListener('click', () => chart && chart.resetView());

    $('#btnSoundToggle').addEventListener('click', () => {
      APP.soundEnabled = !APP.soundEnabled;
      $('#btnSoundToggle').textContent = APP.soundEnabled ? '🔔 Suara: ON' : '🔕 Suara: OFF';
    });

    $('#btnLoadPo3ToTicket').addEventListener('click', loadPo3IntoTicket);
    $('#btnCopyPo3Signal').addEventListener('click', () => {
      const an = APP.analysis;
      if (!an) return;
      const od = an.displayOrder;
      const txt = od
        ? `[Bandz Po3 Signal - ${APP.symbol} ${APP.tf}]\nAction: ${an.signalPanel.action.text}\nOrder: ${od.side === 1 ? 'BUY' : 'SELL'} ${od.kind} (${an.helpers.poOrdStatusTxt(od)})\nEntry: ${an.helpers.fmtPrice(od.entry)}\nSL: ${an.helpers.fmtPrice(od.sl)}\nTP1: ${an.helpers.fmtPrice(od.tp1)}\nTP2: ${an.helpers.fmtPrice(od.tp2)}`
        : `[Bandz Po3 - ${APP.symbol} ${APP.tf}]\nPhase: ${an.header.phaseLabel}\nAction: ${an.signalPanel.action.text}`;
      const copyFallback = () => {
        const ta = document.createElement('textarea');
        ta.value = txt;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand('copy'); } catch (_) {}
        ta.remove();
        showToast('Disalin ke Clipboard', txt, 'accent');
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(txt).then(() => showToast('Disalin ke Clipboard', txt, 'accent')).catch(copyFallback);
      } else {
        copyFallback();
      }
    });

    $('#orderTypeTabs').addEventListener('click', e => {
      const btn = e.target.closest('[data-otype]');
      if (!btn) return;
      APP.orderType = btn.getAttribute('data-otype');
      document.querySelectorAll('#orderTypeTabs .chip').forEach(c => c.classList.toggle('active', c === btn));
      updateRrrPreview();
    });

    document.querySelectorAll('[data-pick]').forEach(btn => {
      btn.addEventListener('click', () => {
        const mode = btn.getAttribute('data-pick');
        document.querySelectorAll('[data-pick]').forEach(b => b.classList.remove('active'));
        if (chart.pickMode === mode) {
          chart.setPickMode(null);
        } else {
          btn.classList.add('active');
          chart.setPickMode(mode);
        }
      });
    });

    document.querySelectorAll('[data-risk]').forEach(btn => {
      btn.addEventListener('click', () => {
        const pct = parseFloat(btn.getAttribute('data-risk'));
        const { mid } = getCurrentBidAsk();
        const entry = APP.orderType === 'MARKET' ? mid : parseFloat($('#inEntry').value);
        const sl = parseFloat($('#inSl').value);
        if (!Number.isFinite(entry) || !Number.isFinite(sl) || Math.abs(entry - sl) <= 0) {
          showToast('Risk Calculator', 'Isi harga Entry dan SL terlebih dahulu untuk menghitung Qty otomatis.', 'accent');
          return;
        }
        const eq = desk.getSummary().equity;
        const riskUsd = eq * (pct / 100);
        const qty = riskUsd / Math.abs(entry - sl);
        $('#inQty').value = qty >= 1 ? qty.toFixed(2) : qty.toFixed(4);
        updateRrrPreview();
      });
    });

    ['#inQty', '#inEntry', '#inSl', '#inTp1', '#inTp2'].forEach(sel => {
      const el = $(sel);
      if (el) el.addEventListener('input', updateRrrPreview);
    });

    $('#btnExecBuy').addEventListener('click', () => submitManualOrder('BUY'));
    $('#btnExecSell').addEventListener('click', () => submitManualOrder('SELL'));

    $('#deskTabs').addEventListener('click', e => {
      const btn = e.target.closest('[data-dtab]');
      if (!btn) return;
      APP.deskTab = btn.getAttribute('data-dtab');
      document.querySelectorAll('#deskTabs .chip').forEach(c => c.classList.toggle('active', c === btn));
      renderDeskTable();
    });

    $('#deskTabContent').addEventListener('click', e => {
      const btn = e.target.closest('[data-ord-act]');
      if (!btn) return;
      const act = btn.getAttribute('data-ord-act');
      const id = btn.getAttribute('data-id');
      const ord = desk.state.orders.find(o => o.id === id);
      if (!ord) return;
      if (act === 'cancel') desk.cancelOrder(id);
      else if (act === 'be') desk.moveSlToBe(id);
      else if (act === 'half') desk.closePartial(id, 0.5);
      else if (act === 'close') {
        const q = feed.quotes[ord.symbol];
        const px = q ? q.price : ord.lastMark;
        desk.closePosition(id, px);
      } else if (act === 'edit') {
        APP.editingOrderId = APP.editingOrderId === id ? null : id;
        renderDeskTable();
      } else if (act === 'saveedit') {
        const sl = parseFloat(document.getElementById(`ed-sl-${id}`).value);
        const tp1 = parseFloat(document.getElementById(`ed-tp1-${id}`).value);
        const tp2 = parseFloat(document.getElementById(`ed-tp2-${id}`).value);
        APP.editingOrderId = null;
        desk.updateLevels(id, sl, tp1, tp2);
      }
    });

    $('#btnResetDesk').addEventListener('click', () => {
      desk.resetAccount(10000);
      showToast('Saldo Direset', 'Akun paper trading dikembalikan ke $10,000.00.', 'accent');
    });

    $('#btnScanAll').addEventListener('click', scanAllMarkets);
    if ($('#btnRunStatsAudit')) $('#btnRunStatsAudit').addEventListener('click', runStatsAudit);
    if ($('#btnCompareCalib')) $('#btnCompareCalib').addEventListener('click', runCalibrationComparison);
    if ($('#auditStressFee')) $('#auditStressFee').addEventListener('change', runStatsAudit);
    if ($('#auditTf')) $('#auditTf').addEventListener('change', runStatsAudit);
    if ($('#auditScope')) $('#auditScope').addEventListener('change', runStatsAudit);
  }

  // ── Boot ──────────────────────────────────────────────────────────────────
  window.addEventListener('DOMContentLoaded', async () => {
    initTickerBar();
    syncPineInputsFromState();
    chart = new ChartClass($('#po3ChartCanvas'), {
      onPickPrice: (mode, price) => {
        const map = { entry: '#inEntry', sl: '#inSl', tp1: '#inTp1', tp2: '#inTp2' };
        const el = $(map[mode]);
        if (el) el.value = price;
        document.querySelectorAll('[data-pick]').forEach(b => b.classList.remove('active'));
        updateRrrPreview();
      }
    });
    bindEvents();
    renderWalletAndDesk();
    updateClock();
    setInterval(tickCountdowns, 1000);

    await feed.start(APP.symbol, APP.tf);
    await scanAllMarkets();
    runStatsAudit();
  });
}());
