/**
 * Bandz Po3 Profiler Web Trading Terminal — Main Application Controller
 */
(function () {
  'use strict';

  const Engine = window.BandzPo3Engine;
  const CyclePro = window.CycleProEngine;
  const Stats = window.BandzPo3Stats;
  const Macro = window.BandzPo3Macro;
  const { MARKETS, LiveFeedManager } = window.BandzFeedManager;
  const { TradeDesk } = window.BandzTradeDesk;
  const ChartClass = window.BandzPo3Chart;
  const CycleProChartClass = window.CycleProChart;

  const SETTINGS_KEY = 'bandz_po3_settings_v3';
  const CP_SETTINGS_KEY = 'bandz_cyclepro_settings_v1';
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
    macroReport: null,
    macroTimer: null,
    settings: loadSettings(),
    cpSettings: CyclePro ? loadCpSettings() : {},
    cpAnalysis: null,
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

  function loadCpSettings() {
    const base = { ...(CyclePro ? CyclePro.DEFAULT_SETTINGS : {}), cpChartOverlay: true };
    try {
      const raw = localStorage.getItem(CP_SETTINGS_KEY);
      if (raw) Object.assign(base, JSON.parse(raw));
    } catch (_) {}
    return base;
  }

  function saveCpSettings() {
    try {
      localStorage.setItem(CP_SETTINGS_KEY, JSON.stringify(APP.cpSettings));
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
  let cpChart = null;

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
    if (st.note && !st.silent) {
      showToast('Live Feed Status', st.note, st.derivConnected ? 'bull' : 'accent');
    }
    if (APP.provider === 'deriv' && st.derivConnected) {
      el.innerHTML = '<span class="live-pulse-dot"></span> 🟢 DERIV WEBSOCKET v3 LIVE';
      el.style.color = 'var(--green)';
    } else if (APP.provider === 'deriv' && !st.derivConnected) {
      const err = st.derivLastError ? ` · ${String(st.derivLastError).slice(0, 48)}` : '';
      el.innerHTML = `<span class="live-pulse-dot"></span> 🟡 DERIV OFFLINE — AUTO FEED (spread estimasi)${err}`;
      el.style.color = 'var(--amber)';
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
    const tfChanged = tf && tf !== APP.tf;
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
    // Qty = satuan kontrak instrumen (XAUUSD: lot, 1 lot = 100 oz; kripto: unit koin)
    $('#inQty').value = symbol === 'XAUUSD' ? '0.1' : symbol === 'PAXGUSDT' ? '1' : symbol === 'BTCUSDT' ? '0.05' : symbol === 'ETHUSDT' ? '0.5' : '10';
    updateQtyContractHint();
    updateTicketLiveQuote();
    updateRrrPreview();

    if (chart) chart.resetView();
    if (cpChart) cpChart.resetView();
    await feed.switchMarket(symbol, tf);
    if (tfChanged) scanAllMarkets();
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
    APP.scannerResults[APP.symbol] = result;
    runCycleProAnalysis(bundle);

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
    renderCycleProPanel();
    if (window.BandzConfluence) window.BandzConfluence.render(APP, Macro);
    renderPeersAndChecklist();
    renderSingleScannerCard(APP.symbol, result);
    if (APP.macroReport) {
      renderMacroPanel();
      updateScannerMacroTags();
    }
    updateChartOnly();
    if (APP.deskTab === 'po3stats' || APP.deskTab === 'alerts') renderDeskTable();
  }

  // ── CyclePro AI v14.8 Engine Execution ────────────────────────────────────
  function runCycleProAnalysis(bundle) {
    if (!CyclePro || !bundle || !Array.isArray(bundle.bars) || bundle.bars.length === 0) return;
    const sp = marketSpec(APP.symbol);
    APP.cpAnalysis = CyclePro.analyze({
      bars: bundle.bars,
      symbol: APP.symbol,
      assetClass: sp.assetClass,
      chartTf: APP.tf,
      settings: { ...APP.cpSettings, mintick: sp.mintick, digits: sp.digits },
      nowMs: Date.now()
    });
    if (cpChart) cpChart.setData({ analysis: APP.cpAnalysis, digits: sp.digits });
  }

  function renderCycleProPanel() {
    const an = APP.cpAnalysis;
    if (!an || !$('#cpPanelBody')) return;
    const sp = an.signalPanel || {};
    const cell = v => v && v.text !== undefined ? v : { text: '–', tone: 'muted' };
    const q = an.setupQuality || {};
    const tone = q.tone || 'muted';

    $('#cpPanelProfile').textContent = an.profile || 'AUTO';
    const banner = $('#cpActionBanner');
    banner.className = `sig-action-row ${tone === 'bull' ? 'bull' : tone === 'bear' ? 'bear' : tone === 'accent' ? 'accent' : ''}`;
    $('#cpActionText').textContent = `ACTION: ${q.badge || 'NO TRADE'}`;
    const badge = $('#cpQualityBadge');
    badge.className = `badge-pill ${tone === 'bull' ? 'buy' : tone === 'bear' ? 'sell' : tone === 'accent' ? 'accent' : 'wait'}`;
    badge.textContent = `${an.profile || 'AUTO'} · ${q.score != null ? q.score : 0}/100`;

    const rows = [
      ['Engine / Market Phase', cell(sp.phase)],
      ['Status Puncak (DCH)', cell(sp.dch)],
      ['SMC Zone (OB/FVG)', cell(sp.smc)],
      ['Pattern Status', cell(sp.pattern)],
      ['DCL Age (Hari)', cell(sp.dclAge)],
      ['Est. Next DCL', cell(sp.estDcl)],
      ['WCL Age (Hari)', cell(sp.wclAge)],
      ['Est. Next WCL', cell(sp.estWcl)],
      ['DSS Bressert', cell(sp.dss)],
      ['AI Score (Buy / Sell)', cell(sp.scores)],
      ['Order Signal', cell(sp.action)],
      ['--- ORDER LEVELS ---', cell(sp.levels)],
      [an.totals && an.totals.inDchWindow ? 'Target DCH (Puncak)' : 'Target DCL (Bottom)', cell(sp.target)],
      ['Entry Order', cell(sp.entry)],
      ['Stop Loss (SL)', cell(sp.sl)],
      ['Take Profit (TP1/TP2)', cell(sp.tp)]
    ];
    $('#cpPanelBody').innerHTML = rows.map(([k, v]) => `
      <tr>
        <td>${esc(k)}</td>
        <td class="tone-${esc(v.tone)}">${esc(v.text)}</td>
      </tr>
    `).join('');
  }

  function loadCycleProIntoTicket() {
    const od = APP.cpAnalysis && APP.cpAnalysis.displayOrder;
    if (!od || !od.valid) {
      showToast('CyclePro AI', 'Belum ada order CyclePro yang valid untuk dimuat.', 'accent');
      return;
    }
    $('#inEntry').value = od.entry;
    $('#inSl').value = od.sl;
    $('#inTp1').value = od.tp1;
    $('#inTp2').value = od.tp2;
    updateRrrPreview();
    showToast('CyclePro AI', `Order ${od.side === 1 ? 'BUY' : 'SELL'} dimuat ke ticket.`, od.side === 1 ? 'bull' : 'bear');
  }

  function copyCycleProSignal() {
    const an = APP.cpAnalysis;
    if (!an) return;
    const od = an.displayOrder || {};
    const f = an.helpers && an.helpers.fmtPrice ? an.helpers.fmtPrice : v => Number.isFinite(v) ? String(v) : '–';
    const txt = od && od.valid
      ? `[CyclePro AI v14.8 - ${APP.symbol} ${APP.tf}]\nProfile: ${an.profile}\nAction: ${(an.setupQuality || {}).badge || 'NO TRADE'}\nOrder: ${od.side === 1 ? 'BUY' : 'SELL'} RR 1:${od.rr}\nEntry: ${f(od.entry)}\nSL: ${f(od.sl)}\nTP1: ${f(od.tp1)}\nTP2: ${f(od.tp2)}\nWinrate: ${(an.stats || {}).winRate}% · PF ${(an.stats || {}).profitFactor} · Exp ${(an.stats || {}).expectancyR}R`
      : `[CyclePro AI v14.8 - ${APP.symbol} ${APP.tf}]\nProfile: ${an.profile}\nAction: ${(an.setupQuality || {}).badge || 'NO TRADE'}\nBelum ada order valid.`;
    const fallback = () => {
      const ta = document.createElement('textarea');
      ta.value = txt; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      try { document.execCommand('copy'); } catch (_) {}
      ta.remove();
      showToast('Disalin ke Clipboard', txt, 'accent');
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(() => showToast('Disalin ke Clipboard', txt, 'accent')).catch(fallback);
    } else fallback();
  }

  function updateChartOnly() {
    if (!chart || !APP.analysis) return;
    const sp = marketSpec(APP.symbol);
    chart.setData({
      analysis: APP.analysis,
      manualOrders: desk.getActiveForSymbol(APP.symbol),
      quote: feed.quotes[APP.symbol],
      digits: sp.digits,
      cpAnalysis: APP.cpAnalysis,
      cpOverlay: Boolean(APP.cpSettings.cpChartOverlay)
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

    const qBadge = $('#sigQualityBadge');
    if (qBadge && an.setupQuality) {
      const q = an.setupQuality;
      qBadge.className = `badge-pill ${q.tone === 'bull' ? 'buy' : q.tone === 'bear' ? 'sell' : q.tone === 'accent' ? 'accent' : 'wait'}`;
      qBadge.textContent = `${q.badge} · ${q.score}/100`;
    }

    const rows = [
      ['Kualitas / Anti-Fake', sp.quality || { text: '–', tone: 'muted' }],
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

    // Tick every scanner card's Entry / Setup / Phase expiry countdown
    for (const [sym, res] of Object.entries(APP.scannerResults)) {
      const el = document.querySelector(`[data-exp-rem="${sym}"]`);
      if (!el || !res || !res.cardSummary) continue;
      const expT = res.cardSummary.expTime;
      if (!Number.isFinite(expT)) continue;
      const rem = Math.max(expT - nowMs, 0);
      el.textContent = rem > 0 ? `⏱ ${Engine.fmtDur(rem)}` : 'expired';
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
    const q = feed.quotes[APP.symbol];
    const est = q && q.spreadEstimated ? ' · spread estimasi' : '';
    if (el) el.textContent = `Bid: ${fmtPx(APP.symbol, bid)} | Ask: ${fmtPx(APP.symbol, ask)}${est}`;
    const sum = desk.getSummary();
    const eqEl = $('#ticketEquityBadge');
    if (eqEl) eqEl.textContent = `Equity: $${sum.equity.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  function updateQtyContractHint() {
    const el = $('#qtyContractHint');
    if (!el) return;
    const sp = marketSpec();
    const cs = Number(sp.contractSize) > 0 ? Number(sp.contractSize) : 1;
    const unit = sp.qtyUnit || 'unit';
    el.textContent = `${sp.contractLabel || `1 ${unit} = ${cs} base`} · 1.00 harga = $${cs.toLocaleString('en-US')} per ${unit}`;
  }

  function updateRrrPreview() {
    const { mid } = getCurrentBidAsk();
    const entry = APP.orderType === 'MARKET' ? mid : parseFloat($('#inEntry').value);
    const sl = parseFloat($('#inSl').value);
    const tp1 = parseFloat($('#inTp1').value);
    const tp2 = parseFloat($('#inTp2').value);
    const qty = parseFloat($('#inQty').value) || 0;
    const sp = marketSpec();
    const cs = Number(sp.contractSize) > 0 ? Number(sp.contractSize) : 1;
    const target = Number.isFinite(tp2) ? tp2 : tp1;

    let riskUsd = '–', rrrStr = '–', tgtUsd = '–';
    if (Number.isFinite(entry) && Number.isFinite(sl) && Math.abs(entry - sl) > 0) {
      const rDist = Math.abs(entry - sl);
      riskUsd = `$${(rDist * qty * cs).toFixed(2)}`;
      if (Number.isFinite(target) && Math.abs(target - entry) > 0) {
        const tDist = Math.abs(target - entry);
        rrrStr = `1 : ${(tDist / rDist).toFixed(2)}`;
        tgtUsd = `$${(tDist * qty * cs).toFixed(2)}`;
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
      const cfg = an.cfg;
      const zone = rc.maxPhase >= 4 && rc.zone4 ? rc.zone4 : rc.zone3;
      const entryPx = zone ? (rc.side === 1 ? zone.top : zone.bot) : an.lastPrice;
      // Respect the calibrated Pine inputs instead of hardcoded 10% / 2R / 4R
      const slBuf = (Number.isFinite(cfg.poOrdSlBuf) ? cfg.poOrdSlBuf : 10) / 100;
      const slPx = rc.side === 1 ? rc.c2Wick - rc.c2Rng * slBuf : rc.c2Wick + rc.c2Rng * slBuf;
      const risk = Math.abs(entryPx - slPx);
      const tp1Px = entryPx + rc.side * risk * (Number.isFinite(cfg.poOrdTp1Rr) ? cfg.poOrdTp1Rr : 1.5);
      const tp2Px = entryPx + rc.side * risk * (Number.isFinite(cfg.poOrdTp2Rr) ? cfg.poOrdTp2Rr : 3.5);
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
  function reanalyzeScannerCardsFromCache() {
    for (const sym of Object.keys(MARKETS)) {
      const bnd = feed.bundles[`${sym}:${APP.tf}`];
      if (!bnd || !bnd.bars || !bnd.bars.length) continue;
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
    }
    updateScannerMacroTags();
  }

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
    updateScannerMacroTags();
  }

  function _qualityBadgeCls(tone) {
    if (tone === 'bull') return 'buy';
    if (tone === 'bear') return 'sell';
    if (tone === 'accent') return 'accent';
    return 'wait';
  }

  function renderSingleScannerCard(sym, res) {
    const card = document.getElementById(`scan-card-${sym}`);
    if (!card || !res) return;
    const sp = marketSpec(sym);
    const od = res.displayOrder;
    const q = res.setupQuality || { badge: '⏳ WAIT', tone: 'muted', score: 0, reasons: [] };
    const cs = res.cardSummary || {};
    const sk = res.spikeStatus || {};

    const toneCls = res.header.phaseTone === 'bull' ? 'bull' : res.header.phaseTone === 'bear' ? 'bear' : '';
    const strongCls = q.tier === 'STRONG' ? 'strong-card' : '';
    card.className = `scanner-card ${toneCls} ${strongCls}`.trim();

    const ordBlock = od
      ? `<div class="sc-levels-box mono">
           <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; flex-wrap:wrap;">
             <b style="color:${od.side === 1 ? 'var(--green)' : 'var(--red)'};">${od.side === 1 ? '▲ BUY' : '▼ SELL'} ${esc(od.kind)} [${esc(res.helpers.poOrdStatusTxt(od))}]</b>
             <span style="color:var(--muted); font-size:10.5px;">R:R 1:${Number.isFinite(cs.rr1) ? cs.rr1.toFixed(1) : '–'} / 1:${Number.isFinite(cs.rr2) ? cs.rr2.toFixed(1) : '–'}</span>
           </div>
           <div class="sc-levels-grid">
             <span>Entry: <b>${esc(res.helpers.fmtPrice(od.entry))}</b></span>
             <span>SL: <b style="color:var(--red);">${esc(res.helpers.fmtPrice(od.sl))}</b></span>
             <span>TP1: <b style="color:var(--green);">${esc(res.helpers.fmtPrice(od.tp1))}</b></span>
             <span>TP2: <b style="color:var(--green);">${esc(res.helpers.fmtPrice(od.tp2))}</b></span>
           </div>
         </div>`
      : `<div class="sc-levels-box" style="color:var(--muted);">
           <div style="font-weight:700; color:#dff5fb; margin-bottom:2px;">${esc(res.signalPanel.action.text)}</div>
           <div class="mono" style="font-size:10.5px;">C3: ${esc(res.signalPanel.c3Spot.text)}</div>
         </div>`;

    const expColor = cs.isExpired || (Number.isFinite(cs.expRemMs) && cs.expRemMs < 600000) ? 'var(--amber)' : 'var(--aqua)';
    const expRow = `
      <div class="sc-expiry-row mono">
        <span style="color:var(--muted);">${esc(cs.expKind || 'EXP')}: <b style="color:#dff5fb;">${esc(cs.expClock || '–')} NY</b></span>
        <b data-exp-rem="${esc(sym)}" style="color:${expColor};">${cs.expRemTxt && cs.expRemTxt !== '–' ? `⏱ ${esc(cs.expRemTxt)}` : '–'}</b>
      </div>
    `;

    const checkPills = (q.reasons || []).slice(0, 5).map(r => `<span class="sc-check-pill">${esc(r)}</span>`).join('');
    const spikeCol = sk.blocked || sk.spikeWarning ? 'var(--red)' : 'var(--green)';
    const spikeTxt = sk.blocked
      ? `⚡ SPIKE BLOCK (${sk.recentMaxZ}x)`
      : `ATR ${Number(sk.curZ || 0).toFixed(1)}x${sk.newsWindow ? ' · NEWS!' : ''}`;

    card.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
        <b style="font:800 14.5px Manrope;">${esc(sp.short)}</b>
        <span class="badge-pill ${res.header.phaseTone === 'bull' ? 'buy' : res.header.phaseTone === 'bear' ? 'sell' : 'wait'}">${esc(res.header.phaseLabel)}</span>
      </div>
      <div style="display:flex; justify-content:space-between; align-items:baseline;">
        <span class="mono" style="font:800 17px var(--font-mono);">${fmtPx(sym, res.lastPrice)}</span>
        <span class="mono" style="font-size:11px; color:var(--aqua);">${esc(res.chartTfLabel)} → ${esc(res.srcTfLabel)} · SMT ${esc(res.header.smtArrow)}</span>
      </div>
      <div class="sc-quality-bar">
        <span class="badge-pill ${_qualityBadgeCls(q.tone)}">${esc(q.badge)} · ${q.score}/100</span>
        <span class="mono" style="font-size:10.5px; color:${spikeCol}; font-weight:700;">${esc(spikeTxt)}</span>
      </div>
      ${ordBlock}
      ${expRow}
      <div class="sc-checks">${checkPills}</div>
      <div class="sc-macro-tag mono" id="scan-macro-${esc(sym)}">Makro / DXY: memuat korelasi...</div>
    `;
    card.onclick = () => {
      switchMarket(sym, APP.tf);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    };
  }

  // ── Global Macro, DXY / Yield Correlation & Live News Sentiment ───────────
  async function refreshMacroSentiment(force = false) {
    if (!Macro) return;
    try {
      const raw = await feed.loadMacroData(force);
      APP.macroReport = Macro.evaluateMacroSentiment(raw);
      renderMacroPanel();
      if (window.BandzConfluence) window.BandzConfluence.render(APP, Macro);
      updateScannerMacroTags();
    } catch (e) {
      console.warn('[Macro] Load error:', e);
    }
  }

  function updateScannerMacroTags() {
    if (!Macro || !APP.macroReport) return;
    const rep = APP.macroReport;
    for (const sym of Object.keys(MARKETS)) {
      const el = document.getElementById(`scan-macro-${sym}`);
      if (!el) continue;
      const res = APP.scannerResults[sym];
      const poSide = res && res.cardSummary ? res.cardSummary.side : 0;
      const corrs = rep.correlations[sym] || {};
      const bias = Macro.evaluateAssetMacroBias(sym, rep.indicators, corrs, rep.regime, rep.aiCatalyst, poSide);
      const rTxt = corrs.dxy && corrs.dxy.available ? `DXY r=${corrs.dxy.corr}` : 'DXY r=n/a';
      const yTxt = corrs.us10y && corrs.us10y.available ? ` · 10Y r=${corrs.us10y.corr}` : '';
      const col = bias.tone === 'bull' ? 'var(--green)' : bias.tone === 'bear' ? 'var(--red)' : 'var(--muted)';
      el.innerHTML = `<span style="color:${col}; font-weight:700;">${esc(bias.verdict)}</span> · <span>${esc(rTxt + yTxt)}</span>`;
    }
  }

  function renderMacroPanel() {
    if (!Macro || !APP.macroReport) return;
    const rep = APP.macroReport;
    const ind = rep.indicators || {};

    const srcBadge = $('#macroSourceBadge');
    if (srcBadge) {
      srcBadge.className = `badge-pill ${rep.sourceMode === 'backend' ? 'buy' : 'accent'}`;
      srcBadge.textContent = rep.sourceMode === 'backend'
        ? 'LIVE PROXY (Yahoo DXY/10Y/VIX/NDX + Google News)'
        : 'STATIC CORS (EUR⁻¹ DXY + F&G + CoinGecko + HN AI/Fed)';
    }
    const regBadge = $('#macroRegimeBadge');
    if (regBadge) {
      regBadge.className = `badge-pill ${_qualityBadgeCls(rep.regime.tone)}`;
      regBadge.textContent = `${rep.regime.label} (${rep.regime.score >= 0 ? '+' : ''}${rep.regime.score})`;
    }

    const activeSk = APP.analysis && APP.analysis.spikeStatus ? APP.analysis.spikeStatus : null;
    const nyNowWin = Engine.isNyNewsWindow(Date.now());
    const dxyChg = ind.dxy && Number.isFinite(ind.dxy.chgPct) ? ind.dxy.chgPct : null;
    const yldBps = ind.us10y && Number.isFinite(ind.us10y.chgBps) ? ind.us10y.chgBps : null;
    const ndxChg = ind.nasdaq && Number.isFinite(ind.nasdaq.chgPct) ? ind.nasdaq.chgPct : null;
    const spxChg = ind.spx && Number.isFinite(ind.spx.chgPct) ? ind.spx.chgPct : null;

    // News Guard recommendation badge — surfaces regime.newsGuardRecommended with its triggers
    const ngBadge = $('#macroNewsGuardBadge');
    if (ngBadge) {
      let ngReasons = Array.isArray(rep.regime.newsGuardReasons)
        ? rep.regime.newsGuardReasons.slice()
        : (typeof Macro.newsGuardReasons === 'function'
          ? Macro.newsGuardReasons({
              shockCount: rep.news && rep.news.summary ? rep.news.summary.shockCount : 0,
              vix: ind.vix && Number.isFinite(ind.vix.price) ? ind.vix.price : NaN,
              dxyChg: dxyChg != null ? dxyChg : NaN
            })
          : []);
      let ngOn = Boolean(rep.regime.newsGuardRecommended) || ngReasons.length > 0;
      if (nyNowWin) {
        ngReasons = ngReasons.concat([`Jendela ${nyNowWin}`]);
        ngOn = true;
      }
      ngBadge.className = `badge-pill ${ngOn ? 'sell' : 'buy'}`;
      ngBadge.textContent = ngOn
        ? `🗞️ NEWS GUARD: AKTIFKAN (${ngReasons.join(' · ') || 'pemicu aktif'})`
        : '🛡️ NEWS GUARD: aman';
      ngBadge.title = ngOn
        ? 'Pemicu makro ekstrem terdeteksi — tunda entry, nyalakan News Guard, dan tunggu jendela 08:30 / 14:00 NY lewat serta spike ATR mereda.'
        : 'Tidak ada pemicu: shock news < 2, VIX < 25, dan |DXY| harian < 0.80%.';
    }

    const kpis = [
      {
        title: ind.dxy && ind.dxy.isProxy ? 'DXY Proxy (1/EUR)' : 'DXY Dollar Index',
        val: ind.dxy && ind.dxy.available ? `${ind.dxy.price.toFixed(2)}` : '–',
        sub: dxyChg != null ? `${dxyChg >= 0 ? '+' : ''}${dxyChg.toFixed(2)}% (${dxyChg >= 0 ? 'USD Kuat / Tekan Gold' : 'USD Lemah / Tailwind'})` : 'Offline',
        color: dxyChg != null ? (dxyChg <= 0 ? 'var(--green)' : 'var(--red)') : 'var(--muted)'
      },
      {
        title: 'US 10Y Treasury Yield',
        val: ind.us10y && ind.us10y.available ? `${ind.us10y.price.toFixed(3)}%` : 'Proxy Only',
        sub: yldBps != null ? `${yldBps >= 0 ? '+' : ''}${yldBps.toFixed(1)} bps (${ind.us10y.chgPct >= 0 ? '+' : ''}${ind.us10y.chgPct}%)` : (ind.us10y && ind.us10y.reason) || 'Butuh server.py',
        color: yldBps != null ? (yldBps <= 0 ? 'var(--green)' : 'var(--red)') : 'var(--muted)'
      },
      {
        title: 'Nasdaq & S&P 500',
        val: ind.nasdaq && ind.nasdaq.available ? `${ind.nasdaq.price.toLocaleString('en-US', { maximumFractionDigits: 1 })}` : 'Proxy Only',
        sub: ndxChg != null ? `NDX ${ndxChg >= 0 ? '+' : ''}${ndxChg.toFixed(2)}%${spxChg != null ? ` · SPX ${spxChg >= 0 ? '+' : ''}${spxChg.toFixed(2)}%` : ''}` : 'Gunakan server.py untuk ^IXIC',
        color: ndxChg != null ? (ndxChg >= 0 ? 'var(--green)' : 'var(--red)') : 'var(--muted)'
      },
      {
        title: 'VIX & Fear & Greed',
        val: ind.fng && ind.fng.available ? `F&G ${ind.fng.value} (${ind.fng.label})` : '–',
        sub: `${ind.vix && ind.vix.available ? `VIX ${ind.vix.price.toFixed(2)} (${ind.vix.chgPct >= 0 ? '+' : ''}${ind.vix.chgPct}%)` : 'VIX proxy only'} · ΔF&G ${ind.fng && ind.fng.delta >= 0 ? '+' : ''}${ind.fng ? ind.fng.delta : 0}`,
        color: ind.fng && ind.fng.value <= 25 ? 'var(--red)' : ind.fng && ind.fng.value >= 60 ? 'var(--green)' : 'var(--amber)'
      },
      {
        title: 'Kripto Micro Flows',
        val: ind.cryptoGlobal && ind.cryptoGlobal.available ? `BTC Dom ${ind.cryptoGlobal.btcDom}%` : '–',
        sub: ind.cryptoGlobal && ind.cryptoGlobal.available ? `Mcap 24h: ${ind.cryptoGlobal.totalMcapChgPct >= 0 ? '+' : ''}${ind.cryptoGlobal.totalMcapChgPct}%` : 'CoinGecko n/a',
        color: ind.cryptoGlobal && ind.cryptoGlobal.totalMcapChgPct >= 0 ? 'var(--green)' : 'var(--red)'
      },
      {
        title: `Spike & News Guard (${APP.symbol})`,
        val: activeSk ? `${activeSk.curZ}x / ${activeSk.maxZ}x ATR` : 'Siaga',
        sub: `${APP.settings.poSpikeFilter ? 'Spike Filter ON' : 'Spike OFF'} · ${nyNowWin ? nyNowWin : (APP.settings.poNewsGuard ? 'News Guard ON' : 'Diluar jendela 8:30/14:00 NY')}`,
        color: (activeSk && activeSk.blocked) || nyNowWin ? 'var(--red)' : 'var(--green)'
      }
    ];

    const grid = $('#macroCardsGrid');
    if (grid) {
      grid.innerHTML = kpis.map(k => `
        <div class="macro-kpi" style="border-left-color:${k.color};">
          <small>${esc(k.title)}</small>
          <b>${esc(k.val)}</b>
          <span style="color:${k.color};">${esc(k.sub)}</span>
        </div>
      `).join('');
    }

    const aiBox = $('#macroAiCatalystBox');
    if (aiBox && rep.aiCatalyst) {
      const ai = rep.aiCatalyst;
      const col = ai.tone === 'bull' ? 'var(--green)' : ai.tone === 'bear' ? 'var(--red)' : 'var(--aqua)';
      aiBox.style.borderLeftColor = col;
      aiBox.innerHTML = `
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:4px;">
          <b style="font:800 13px Manrope; color:${col};">🤖 AI / Anthropic IPO &amp; Tech Beta: ${esc(ai.title)}</b>
          <span class="badge-pill ${_qualityBadgeCls(ai.tone)}">${ai.decoupled ? 'DECOUPLED CLAMP' : `β Nasdaq ${ai.effectiveBeta}`}</span>
        </div>
        <div style="font-size:11.5px; color:#dff5fb; line-height:1.45;">${esc(ai.detail)}</div>
      `;
    }

    const corrWrap = $('#macroCorrWrap');
    if (corrWrap) {
      const syms = Object.keys(MARKETS);
      corrWrap.innerHTML = `
        <table class="data-table mono">
          <thead>
            <tr>
              <th>Aset</th>
              <th>Corr DXY</th>
              <th>Corr US10Y</th>
              <th>Corr / β Nasdaq</th>
              <th>Alignment vs Po3</th>
            </tr>
          </thead>
          <tbody>
            ${syms.map(sym => {
              const c = rep.correlations[sym] || {};
              const res = APP.scannerResults[sym] || (sym === APP.symbol ? APP.analysis : null);
              const poSide = res && res.cardSummary ? res.cardSummary.side : 0;
              const bias = Macro.evaluateAssetMacroBias(sym, ind, c, rep.regime, rep.aiCatalyst, poSide);
              const dR = c.dxy && c.dxy.available ? `${c.dxy.corr.toFixed(2)} (${c.dxy.strength})` : '–';
              const yR = c.us10y && c.us10y.available ? `${c.us10y.corr.toFixed(2)}` : 'n/a';
              const nR = c.nasdaq && c.nasdaq.available ? `${c.nasdaq.corr.toFixed(2)} / β=${c.nasdaq.beta.toFixed(2)}` : 'n/a';
              const isAct = sym === APP.symbol ? 'background:rgba(39,213,224,0.08);' : '';
              return `
                <tr style="${isAct}">
                  <td><b>${esc(sym)}</b></td>
                  <td style="color:${c.dxy && c.dxy.corr < -0.25 ? 'var(--green)' : c.dxy && c.dxy.corr > 0.25 ? 'var(--red)' : '#dff5fb'};">${esc(dR)}</td>
                  <td>${esc(yR)}</td>
                  <td>${esc(nR)}</td>
                  <td style="color:${bias.tone === 'bull' ? 'var(--green)' : bias.tone === 'bear' ? 'var(--red)' : 'var(--muted)'}; font-weight:700;">${esc(bias.verdict)}</td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      `;
    }

    const newsList = $('#macroNewsList');
    const newsSum = $('#macroNewsSummary');
    if (newsSum && rep.news && rep.news.summary) {
      const s = rep.news.summary;
      newsSum.textContent = `${s.total} item · Bull ${s.bullishCount} / Bear ${s.bearishCount} · Shock ${s.shockCount} · AI/IPO ${s.aiIpoCount}`;
    }
    if (newsList && rep.news) {
      const items = rep.news.items || [];
      newsList.innerHTML = items.length ? items.slice(0, 12).map(n => `
        <a class="macro-news-item" href="${esc(n.link || '#')}" target="_blank" rel="noopener noreferrer">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; flex-wrap:wrap;">
            <div style="display:flex; gap:5px; align-items:center; flex-wrap:wrap;">
              <span class="badge-pill accent">${esc(n.category)}</span>
              ${n.isShock ? '<span class="badge-pill sell">⚡ SHOCK</span>' : ''}
              ${n.sentiment === 'BULLISH' ? '<span class="badge-pill buy">BULL</span>' : n.sentiment === 'BEARISH' ? '<span class="badge-pill sell">BEAR</span>' : '<span class="badge-pill wait">NETRAL</span>'}
            </div>
            <span class="mono" style="font-size:10px; color:var(--muted);">${esc(n.source)}</span>
          </div>
          <b style="font-size:12px; line-height:1.35;">${esc(n.title)}</b>
        </a>
      `).join('') : '<div class="macro-news-item">Belum ada feed berita tersedia saat ini.</div>';
    }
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
          source: bnd.source || '',
          basisNote: bnd.basisNote || '',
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
    $('#auditMetaInfo').innerHTML = `TF: <b>${esc(audit.tf.toUpperCase())}</b> · <b>${audit.totalBars.toLocaleString('en-US')}</b> Bars · <b>${esc(audit.preset || '')}</b><br>Trend: <b>${esc(audit.trendFilter || 'Off')}</b> · Entry: <b>${esc(audit.entryMode)}</b> · Spread: <b>rata-rata -${audit.avgSpreadR}R</b> · Fee tambahan: <b>-${audit.feeR}R</b> · Uji: <b>${audit.testedCount || 1} market</b> (Bonferroni m=${readiness.mTests})`;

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
        label: readiness.mTests > 1 ? `Signifikansi (Binomial · Bonferroni m=${readiness.mTests})` : 'Uji Signifikansi (Binomial)',
        val: `p = ${full.pValue.toFixed(4)}${readiness.mTests > 1 ? ` → ${Number(readiness.pValueCorr).toFixed(4)}` : ''}`,
        sub: `α efektif ${(readiness.alpha / readiness.mTests).toFixed(4)} · Breakeven WR: ${full.breakevenWr}% · SQN: ${full.sqn}`,
        col: Number(readiness.pValueCorr) < readiness.alpha ? 'var(--green)' : 'var(--amber)'
      },
      {
        label: 'Max Drawdown & Streak',
        val: `-${full.maxDrawdownR}R (${full.maxLossStreak}x SL)`,
        sub: `Risk of Ruin (20% DD @ 1%): ${full.ruinPct20}%`,
        col: full.maxDrawdownR <= 8 ? 'var(--aqua)' : 'var(--red)'
      },
      {
        label: 'Holdout IS → OOS (Kronologis)',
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

    const caveats = [...(readiness.caveats || [])];
    (audit.basisNotes || []).forEach(n => { if (n && !caveats.includes(n)) caveats.push(`Basis feed: ${n}`); });
    if (audit.independence && !audit.independence.independent) {
      caveats.push(`Independensi trade: ${audit.independence.overlapPct}% trade beririsan, peak ${audit.independence.maxConcurrent} posisi bersamaan — Wilson CI/p-value terlalu optimis.`);
    }
    $('#auditCaveats').innerHTML = caveats.length
      ? `<b>⚠️ Batasan metode &amp; data:</b><ul style="margin:4px 0 0 18px; padding:0;">${caveats.map(c => `<li>${esc(c)}</li>`).join('')}</ul>`
      : '';

    $('#auditEquityWrap').innerHTML = renderEquitySvg(full.equityCurve, inSample.n);

    $('#auditBySymbolWrap').innerHTML = `
      <table class="data-table mono">
        <thead>
          <tr><th>Instrumen</th><th>Bars</th><th>Closed (n)</th><th>TP2 / BE / SL / Rnr@BE</th><th>Win Rate (95% CI)</th><th>PF</th><th>Expectancy</th><th>Net R</th><th>Max DD</th></tr>
        </thead>
        <tbody>
          ${bySymbol.map(s => `
            <tr>
              <td><b>${esc(s.label)}</b></td>
              <td>${s.barsCount}</td>
              <td><b>n=${s.n}</b> <small style="color:var(--muted);">(${s.openRun} open)</small></td>
              <td><span style="color:var(--green);">${s.tp2Hits}</span> / <span style="color:var(--aqua);">${s.beHits}</span> / <span style="color:var(--red);">${s.slHits}</span> / <span style="color:var(--aqua);">${s.runnerHits || 0}</span></td>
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

  // ── CyclePro AI Winrate Validator ──────────────────────────────────────────
  function cpAggregateStats(rows, minSample, reqWR) {
    const sum = k => rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);
    const totalTrades = sum('totalTrades');
    const winTrades = sum('winTrades');
    const lossTrades = sum('lossTrades');
    const beTrades = sum('beTrades');
    const grossProfitR = sum('grossProfitR');
    const grossLossR = sum('grossLossR');
    const netProfitR = sum('netProfitR');
    const maxDrawdownR = rows.reduce((a, r) => Math.max(a, Number(r.maxDrawdownR) || 0), 0);
    const maxLossStreak = rows.reduce((a, r) => Math.max(a, Number(r.maxLossStreak) || 0), 0);
    const winRate = totalTrades > 0 ? winTrades * 100 / totalTrades : 0;
    const profitFactor = grossLossR > 0 ? grossProfitR / grossLossR : (grossProfitR > 0 ? 99.9 : 0);
    const expectancyR = totalTrades > 0 ? netProfitR / totalTrades : 0;
    const pfTxt = totalTrades === 0 ? '-' : grossLossR === 0 ? (grossProfitR > 0 ? 'INF' : '0.00') : profitFactor.toFixed(2);
    const hasEnoughSample = totalTrades >= minSample;
    const passPF = grossLossR === 0 ? grossProfitR > 0 : profitFactor >= 1.30;
    const passExp = expectancyR >= 0.15;
    const passWR = winRate >= reqWR;
    const passDD = maxDrawdownR <= 12.0;
    let verdict = { text: 'SAMPEL KURANG', tone: 'muted', reason: `Baru ${totalTrades} trade (min ${minSample})` };
    if (hasEnoughSample && passPF && passExp && passWR && passDD) {
      verdict = { text: 'SIAP REAL TRADING', tone: 'bull', reason: 'Lolos PF>=1.3 | Exp>=0.15R | DD<=12R | WR>=target' };
    } else if (hasEnoughSample && (grossLossR === 0 ? grossProfitR > 0 : profitFactor >= 1.05) && expectancyR > 0 && maxDrawdownR <= 15.0) {
      const fails = [];
      if (!passPF) fails.push('PF<1.3');
      if (!passWR) fails.push(`WR<${reqWR}%`);
      if (!passExp) fails.push('Exp<0.15R');
      if (!passDD) fails.push('DD>12R');
      verdict = { text: 'PERLU OPTIMASI / DEMO', tone: 'accent', reason: fails.join(' | ') };
    } else if (hasEnoughSample) {
      verdict = { text: 'TIDAK LAYAK REAL', tone: 'bear', reason: expectancyR <= 0 ? 'Expectancy negatif/0 (Rugi)' : 'PF rendah atau DD terlalu besar' };
    }
    return {
      totalTrades, winTrades, lossTrades, beTrades, grossProfitR, grossLossR, netProfitR,
      maxDrawdownR, maxLossStreak, winRate, profitFactor, expectancyR, pfTxt,
      reqWR, hasEnoughSample, passPF, passExp, passWR, passDD, verdict
    };
  }

  function renderCpAudit(audit) {
    if (!audit) return;
    const { rows, agg, scope, tf, totalBars } = audit;
    const vBox = $('#cpVerdictBox');
    vBox.className = `audit-verdict ${agg.verdict.tone === 'bull' ? 'ready' : agg.verdict.tone === 'bear' ? 'not-ready' : ''}`;
    const vBadge = $('#cpVerdictBadge');
    vBadge.textContent = agg.verdict.text;
    vBadge.className = `badge-pill ${agg.verdict.tone === 'bull' ? 'buy' : agg.verdict.tone === 'bear' ? 'sell' : agg.verdict.tone === 'accent' ? 'accent' : 'wait'}`;
    $('#cpVerdictSummary').textContent = `${agg.verdict.reason} · ${agg.totalTrades} trade · Winrate ${agg.winRate.toFixed(1)}% · PF ${agg.pfTxt} · Expectancy ${agg.expectancyR >= 0 ? '+' : ''}${agg.expectancyR.toFixed(2)}R`;
    $('#cpAuditMetaInfo').innerHTML = `TF: <b>${esc(tf.toUpperCase())}</b> · <b>${totalBars.toLocaleString('en-US')}</b> Bars · <b>${rows.length}</b> Instrumen (${scope === 'all' ? 'semua market' : 'chart aktif'})<br>Exit: <b>${esc(rows[0] ? rows[0].effExitMode : 'Auto')}</b> · Fee: <b>-${(APP.cpSettings.cpBtCostR || 0).toFixed(2)}R</b> · Sampel min: <b>${APP.cpSettings.cpMinBtSample || 30}</b>`;

    const kpis = [
      {
        label: 'Win Rate Total', val: `${agg.winRate.toFixed(1)}%`,
        sub: `${agg.winTrades}W / ${agg.lossTrades}L / ${agg.beTrades}BE · target ${agg.reqWR}%`,
        col: agg.passWR ? 'var(--green)' : 'var(--amber)'
      },
      {
        label: 'Profit Factor', val: agg.pfTxt,
        sub: `Gross +${agg.grossProfitR.toFixed(2)}R / -${agg.grossLossR.toFixed(2)}R`,
        col: agg.passPF ? 'var(--green)' : 'var(--red)'
      },
      {
        label: 'Expectancy / Trade', val: `${agg.expectancyR >= 0 ? '+' : ''}${agg.expectancyR.toFixed(2)} R`,
        sub: `Net ${agg.netProfitR >= 0 ? '+' : ''}${agg.netProfitR.toFixed(2)}R · ${(agg.netProfitR * (APP.cpSettings.cpRiskPerTradePct || 1)).toFixed(1)}% modal`,
        col: agg.passExp ? 'var(--green)' : 'var(--red)'
      },
      {
        label: 'Max Drawdown & Streak', val: `-${agg.maxDrawdownR.toFixed(2)}R (${agg.maxLossStreak}x SL)`,
        sub: `Gate DD: <=12R · Risiko ${(APP.cpSettings.cpRiskPerTradePct || 1).toFixed(1)}%/R`,
        col: agg.passDD ? 'var(--aqua)' : 'var(--red)'
      }
    ];
    $('#cpKpiGrid').innerHTML = kpis.map(k => `
      <div class="audit-kpi" style="border-left-color:${k.col};">
        <small>${esc(k.label)}</small>
        <b style="color:${k.col};">${esc(k.val)}</b>
        <span>${esc(k.sub)}</span>
      </div>
    `).join('');

    const gates = [
      { name: 'Sampel Valid', target: `>= ${APP.cpSettings.cpMinBtSample || 30} trade`, actual: `${agg.totalTrades} trade`, passed: agg.hasEnoughSample },
      { name: 'Profit Factor', target: '>= 1.30', actual: agg.pfTxt, passed: agg.passPF },
      { name: 'Expectancy', target: '>= 0.15 R / trade', actual: `${agg.expectancyR.toFixed(2)} R`, passed: agg.passExp },
      { name: 'Win Rate', target: `>= ${agg.reqWR}%`, actual: `${agg.winRate.toFixed(1)}%`, passed: agg.passWR },
      { name: 'Max Drawdown', target: '<= 12 R', actual: `${agg.maxDrawdownR.toFixed(2)} R`, passed: agg.passDD }
    ];
    $('#cpGatesList').innerHTML = gates.map(g => `
      <div class="audit-gate-item ${g.passed ? 'pass' : 'fail'}">
        <div>
          <b style="color:#fff;">${g.passed ? '✓' : '✗'} ${esc(g.name)}</b>
          <div style="font-size:10.5px; color:var(--muted);">Syarat: ${esc(g.target)}</div>
        </div>
        <div class="mono" style="text-align:right; color:${g.passed ? 'var(--green)' : 'var(--red)'}; font-weight:700;">${esc(g.actual)}</div>
      </div>
    `).join('');

    $('#cpAuditCaveats').innerHTML = rows.length
      ? `<b>⚠️ Batasan metode:</b><ul style="margin:4px 0 0 18px; padding:0;"><li>Forming bar terakhir dibuang — hasil hanya dari candle yang sudah ditutup.</li><li>Entry dieksekusi di open bar setelah sinyal (non-repainting), bukan di close sinyal.</li><li>Trade antar aset dapat beririsan; Winrate & PF tidak memperhitungkan korelasi portofolio.</li><li>Mode exit otomatis mengikuti profil market (Crypto 1:2 / Gold-Index 1:1.5 / Forex 1:1.25).</li></ul>`
      : 'Belum ada dataset yang memenuhi minimal bar.';

    const maxLen = rows.reduce((m, r) => Math.max(m, Array.isArray(r.equityCurve) ? r.equityCurve.length : 1), 1);
    const curve = Array.from({ length: maxLen }, (_, i) => rows.reduce((s, r) => {
      const ec = Array.isArray(r.equityCurve) && r.equityCurve.length ? r.equityCurve : [0];
      return s + (Number(ec[Math.min(i, ec.length - 1)]) || 0);
    }, 0));
    $('#cpEquityWrap').innerHTML = renderEquitySvg(curve, curve.length - 1);

    $('#cpBySymbolWrap').innerHTML = rows.length ? `
      <table class="data-table mono">
        <thead><tr><th>Instrumen</th><th>Profil</th><th>Mode Exit</th><th>Trade</th><th>Win Rate</th><th>PF</th><th>Expectancy</th><th>Net R</th><th>Max DD</th><th>Verdict</th></tr></thead>
        <tbody>${rows.map(r => `
          <tr>
            <td>${esc(r.label)}</td>
            <td>${esc(r.profile)}</td>
            <td>${esc(r.effExitMode)} (1:${r.effRR})</td>
            <td>${r.totalTrades} (${r.winTrades}W/${r.lossTrades}L)</td>
            <td style="color:${r.passWR ? 'var(--green)' : 'var(--amber)'};">${r.winRate.toFixed(1)}%</td>
            <td style="color:${r.passPF ? 'var(--green)' : 'var(--red)'};">${esc(r.pfTxt)}</td>
            <td style="color:${r.expectancyR > 0 ? 'var(--green)' : 'var(--red)'};">${r.expectancyR >= 0 ? '+' : ''}${r.expectancyR.toFixed(2)}R</td>
            <td style="color:${r.netProfitR > 0 ? 'var(--green)' : 'var(--red)'};">${r.netProfitR >= 0 ? '+' : ''}${r.netProfitR.toFixed(2)}R</td>
            <td>${r.maxDrawdownR.toFixed(2)}R</td>
            <td><span class="badge-pill ${r.verdict.tone === 'bull' ? 'buy' : r.verdict.tone === 'bear' ? 'sell' : 'wait'}">${esc(r.verdict.text)}</span></td>
          </tr>
        `).join('')}</tbody>
      </table>` : '<p style="font-size:12px; color:var(--muted);">Tidak ada data untuk ditampilkan.</p>';
  }

  async function runCpAudit() {
    if (!CyclePro || !$('#cpVerdictBadge')) return;
    const scope = $('#cpAuditScope') ? $('#cpAuditScope').value : 'all';
    const tf = $('#cpAuditTf') ? $('#cpAuditTf').value : '15m';
    const badge = $('#cpVerdictBadge');
    badge.textContent = 'MENGHITUNG...';
    badge.className = 'badge-pill accent';
    $('#cpVerdictSummary').textContent = `Menjalankan simulasi CyclePro AI v14.8 pada hingga ${tf === '1h' ? '3.000' : '6.000'} bar per aset...`;

    const datasets = await fetchAuditDatasets(scope, tf);
    const rows = [];
    let totalBars = 0;
    for (const ds of datasets) {
      const bars = Array.isArray(ds.bars) ? ds.bars.slice(0, -1) : [];
      if (bars.length < 30) continue;
      totalBars += bars.length;
      const r = CyclePro.analyze({
        bars, symbol: ds.symbol, assetClass: ds.assetClass, chartTf: ds.tf,
        settings: { ...APP.cpSettings, mintick: ds.mintick, digits: ds.digits },
        nowMs: bars[bars.length - 1].t
      });
      rows.push({
        symbol: ds.symbol, label: ds.label || ds.symbol, profile: r.profile,
        equityCurve: r.equityCurve,
        ...r.stats
      });
    }
    const reqWR = rows.length ? rows[0].reqWR : 50;
    const agg = cpAggregateStats(rows, APP.cpSettings.cpMinBtSample || 30, reqWR);
    renderCpAudit({ rows, agg, scope, tf, totalBars });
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
          <tr><th>Skenario Kalibrasi</th><th>n</th><th>Win Rate (95% CI)</th><th>PF Full</th><th>PF OOS</th><th>Net R</th><th>OOS Net R</th><th>p-value (koreksi ×${rows[0] ? rows[0].mScenarios : 1})</th><th>Status</th><th>Aksi</th></tr>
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
              <td>${r.pValue.toFixed(4)} <small style="color:var(--muted);">→ ${Number(r.pValueCorr).toFixed(4)}</small></td>
              <td><span class="badge-pill ${r.status === 'READY' ? 'buy' : r.status === 'CONDITIONAL' ? 'accent' : 'sell'}">${esc(r.status)}</span></td>
              <td><button class="btn-action" data-apply-calib="${idx}">Terapkan</button></td>
            </tr>
          `).join('')}
        </tbody>
      </table>
      <p style="margin:8px 0 0; font-size:11px; color:var(--amber); line-height:1.5;">
        ⚠️ Memilih skenario terbaik dari ${rows[0] ? rows[0].mScenarios : 6} varian pada data yang sama adalah multiple testing. Kolom kedua adalah p-value yang sudah dikoreksi Bonferroni (p × ${rows[0] ? rows[0].mScenarios : 6}); hanya koreksilah yang boleh dipakai sebagai bukti signifikansi. Selain itu holdout 30% berbagi data dengan kalibrasi parameter (quasi-OOS).
      </p>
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
    document.querySelectorAll('[data-cpcfg]').forEach(el => {
      const k = el.getAttribute('data-cpcfg');
      if (el.type === 'checkbox') el.checked = Boolean(APP.cpSettings[k]);
      else el.value = APP.cpSettings[k];
    });
    $('#selectStrict').value = APP.settings.poSpotStrict;
    $('#selectPreset').value = APP.settings.poPreset;
    document.querySelectorAll('#layerQuickToggles .chip').forEach(btn => {
      const l = btn.getAttribute('data-layer');
      const cl = btn.getAttribute('data-cp-layer');
      if (l) btn.classList.toggle('active', Boolean(APP.settings[l]));
      if (cl) btn.classList.toggle('active', Boolean(APP.cpSettings[cl]));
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
      reanalyzeScannerCardsFromCache();
    });
    $('#selectPreset').addEventListener('change', e => {
      APP.settings.poPreset = e.target.value;
      saveSettings();
      runPo3Analysis(true);
      reanalyzeScannerCardsFromCache();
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

    if ($('#btnToggleCpDrawer')) $('#btnToggleCpDrawer').addEventListener('click', () => {
      const d = $('#cpDrawer');
      d.style.display = d.style.display === 'none' ? 'block' : 'none';
    });

    if ($('#btnResetCp')) $('#btnResetCp').addEventListener('click', () => {
      APP.cpSettings = { ...CyclePro.DEFAULT_SETTINGS, cpChartOverlay: true };
      saveCpSettings();
      syncPineInputsFromState();
      runPo3Analysis(true);
      runCpAudit();
    });

    document.querySelectorAll('[data-cpcfg]').forEach(el => {
      el.addEventListener('change', () => {
        const k = el.getAttribute('data-cpcfg');
        if (el.type === 'checkbox') APP.cpSettings[k] = el.checked;
        else if (el.type === 'number') APP.cpSettings[k] = parseFloat(el.value);
        else APP.cpSettings[k] = el.value;
        saveCpSettings();
        syncPineInputsFromState();
        runPo3Analysis(true);
      });
    });

    if ($('#btnLoadCpToTicket')) $('#btnLoadCpToTicket').addEventListener('click', loadCycleProIntoTicket);
    if ($('#btnCopyCpSignal')) $('#btnCopyCpSignal').addEventListener('click', copyCycleProSignal);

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
        syncPineInputsFromState();
        runPo3Analysis(true);
        reanalyzeScannerCardsFromCache();
      });
    });

    $('#layerQuickToggles').addEventListener('click', e => {
      const cpBtn = e.target.closest('[data-cp-layer]');
      if (cpBtn) {
        const ck = cpBtn.getAttribute('data-cp-layer');
        APP.cpSettings[ck] = !APP.cpSettings[ck];
        saveCpSettings();
        syncPineInputsFromState();
        runPo3Analysis(true);
        return;
      }
      const btn = e.target.closest('[data-layer]');
      if (!btn) return;
      const k = btn.getAttribute('data-layer');
      APP.settings[k] = !APP.settings[k];
      saveSettings();
      syncPineInputsFromState();
      runPo3Analysis(true);
      if (k === 'poSpikeFilter' || k === 'poNewsGuard' || k === 'poOrdOn') {
        reanalyzeScannerCardsFromCache();
      }
    });

    $('#btnZoomIn').addEventListener('click', () => chart && chart.zoomBy(1.25));
    $('#btnZoomOut').addEventListener('click', () => chart && chart.zoomBy(0.8));
    $('#btnResetChart').addEventListener('click', () => chart && chart.resetView());
    if ($('#btnCpChartReset')) $('#btnCpChartReset').addEventListener('click', () => cpChart && cpChart.resetView());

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
        // Qty dinyatakan dalam satuan kontrak: 1 lot XAU = 100 oz, jadi jarak SL 1.0
        // butuh 100 USD risiko per lot. Tanpa ini risiko XAU meleset 100x dari target %.
        const sp = marketSpec();
        const cs = Number(sp.contractSize) > 0 ? Number(sp.contractSize) : 1;
        const qty = riskUsd / (Math.abs(entry - sl) * cs);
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
    if ($('#btnRefreshMacro')) $('#btnRefreshMacro').addEventListener('click', () => refreshMacroSentiment(true));
    if ($('#btnRunStatsAudit')) $('#btnRunStatsAudit').addEventListener('click', runStatsAudit);
    if ($('#btnCompareCalib')) $('#btnCompareCalib').addEventListener('click', runCalibrationComparison);
    if ($('#auditStressFee')) $('#auditStressFee').addEventListener('change', runStatsAudit);
    if ($('#auditTf')) $('#auditTf').addEventListener('change', runStatsAudit);
    if ($('#auditScope')) $('#auditScope').addEventListener('change', runStatsAudit);
    if ($('#btnRunCpAudit')) $('#btnRunCpAudit').addEventListener('click', runCpAudit);
    if ($('#cpAuditTf')) $('#cpAuditTf').addEventListener('change', runCpAudit);
    if ($('#cpAuditScope')) $('#cpAuditScope').addEventListener('change', runCpAudit);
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
    if (CycleProChartClass && $('#cpChartCanvas')) {
      cpChart = new CycleProChartClass($('#cpChartCanvas'), { digits: marketSpec().digits });
    }
    bindEvents();
    renderWalletAndDesk();
    updateQtyContractHint();
    updateRrrPreview();
    updateClock();
    setInterval(tickCountdowns, 1000);

    await feed.start(APP.symbol, APP.tf);
    await scanAllMarkets();
    refreshMacroSentiment(false);
    if (!APP.macroTimer) {
      APP.macroTimer = setInterval(() => refreshMacroSentiment(true), 120000);
    }
    try { await runStatsAudit(); } catch (_) {}
    try { await runCpAudit(); } catch (_) {}
  });
}());
