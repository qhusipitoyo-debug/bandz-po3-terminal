/* Rangkuman gabungan Po3 + CyclePro + Makro. Hanya membaca, tidak mengubah sinyal/order. */
(function (root) {
  'use strict';
  const arah = s => s === 1 ? 'BUY' : s === -1 ? 'SELL' : 'NETRAL';
  const toMs = v => { const n = Number(v); return Number.isFinite(n) ? (n < 1e12 ? n * 1000 : n) : Date.parse(v); };

  function summarize({ symbol, po3, cp, bias, rep, now = Date.now() }) {
    const ind = (rep && rep.indicators) || {};
    const gold = symbol === 'XAUUSD' || symbol === 'PAXGUSDT';
    const last = ind.dxy && ind.dxy.history && ind.dxy.history.length ? toMs(ind.dxy.history[ind.dxy.history.length - 1].t) : NaN;
    const fresh = !!rep && now - toMs(rep.updatedAt) < 30 * 60000 && !(now - last > 2 * 3600000);
    const need = gold ? ['dxy', 'us10y', 'vix'] : ['dxy', 'nasdaq'];
    const has = k => ind[k] && ind[k].available !== false &&
      Number.isFinite(k === 'vix' ? ind[k].price : k === 'us10y' ? ind[k].chgBps : ind[k].chgPct);
    const missing = need.filter(k => !has(k));
    const macro = fresh && bias ? bias.biasDir : 0;
    const side = po3 || cp;

    let verdict, tone = 'muted';
    const ev = ((rep && rep.calendar) || []).find(e => Math.abs(toMs(e.date) - now) <= 30 * 60000);
    if (ev) { verdict = `TUNGGU: rilis ${ev.title}`; tone = 'accent'; }
    else if (rep && rep.regime && rep.regime.newsGuardRecommended) { verdict = 'TUNGGU: risiko berita tinggi'; tone = 'accent'; }
    else if (!side) verdict = 'TUNGGU: belum ada sinyal teknikal';
    else if (po3 && cp && po3 !== cp) { verdict = 'TUNGGU: Po3 dan CyclePro berlawanan'; tone = 'accent'; }
    else if (macro === -side) { verdict = `${arah(side)} MELAWAN MAKRO`; tone = 'accent'; }
    else {
      const kuat = po3 && cp && macro === side && !missing.length;
      verdict = `${arah(side)} ${kuat ? 'SEMUA SEARAH' : 'SEARAH SEBAGIAN'}`;
      tone = side === 1 ? 'bull' : 'bear';
    }

    const news = rep && rep.news && rep.news.summary ? rep.news.summary.score : null;
    const fng = ind.fng && ind.fng.available ? ind.fng.value : null;
    const lines = [
      `Teknikal: Po3 ${arah(po3)} · CyclePro ${arah(cp)}`,
      `Makro: ${!rep ? 'belum dimuat' : !fresh ? 'data kedaluwarsa (diabaikan)' : arah(macro)}` +
        (bias && fresh && bias.drivers.length ? ` (${bias.drivers.join(', ')})` : ''),
      missing.length ? `Data tidak tersedia: ${missing.join(', ').toUpperCase()}` : 'Data makro utama lengkap',
      `Konteks: skor berita ${news ?? 'n/a'}` + (gold ? '' : ` · Fear&Greed ${fng ?? 'n/a'} · IPO/AI ${(rep && rep.aiCatalyst && rep.aiCatalyst.regime) || 'n/a'}`)
    ];
    if (!rep || !Array.isArray(rep.calendar)) lines.push('Kalender ekonomi tidak tersedia');
    if (ind.dxy && ind.dxy.isProxy) lines.push('Catatan: DXY hanya proxy dari EUR/USD');
    return { verdict, tone, lines };
  }

  function render(APP, Macro) {
    const anchor = root.document.getElementById('sigActionBanner');
    if (!anchor) return;
    let box = root.document.getElementById('confluenceBox');
    if (!box) {
      box = root.document.createElement('div');
      box.id = 'confluenceBox';
      box.style.cssText = 'border:1px solid currentColor;border-radius:8px;padding:8px 10px;margin-bottom:8px;font-size:12px;line-height:1.5;white-space:pre-line';
      anchor.before(box);
    }
    const rep = APP.macroReport, sym = APP.symbol;
    const po3 = (APP.analysis && APP.analysis.cardSummary && APP.analysis.cardSummary.side) || 0;
    const cp = (APP.cpAnalysis && APP.cpAnalysis.displayOrder && APP.cpAnalysis.displayOrder.side) || 0;
    const bias = rep && Macro ? Macro.evaluateAssetMacroBias(sym, rep.indicators, rep.correlations[sym] || {}, rep.regime, rep.aiCatalyst, 0) : null;
    const r = summarize({ symbol: sym, po3, cp, bias, rep });
    box.textContent = [`RANGKUMAN: ${r.verdict}`, ...r.lines, 'Belum di-backtest. Bukan saran finansial.'].join('\n');
    box.dataset.tone = r.tone;
  }

  const api = { summarize, render };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.BandzConfluence = api;
}(typeof self !== 'undefined' ? self : this));
