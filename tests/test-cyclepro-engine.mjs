/**
 * Tests for the CyclePro AI v14.8 engine port.
 * Run: node tests/test-cyclepro-engine.mjs
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
const require = createRequire(import.meta.url);
const CP = require('../cyclepro-engine.js');

const makeBars = (n, start = 100, seed = 1) => {
  const bars = [];
  let price = start;
  for (let i = 0; i < n; i++) {
    const trend = i < n * 0.45 ? 0.35 : i < n * 0.7 ? -0.25 : 0.4;
    const wave = Math.sin(i / 7 * seed) * 0.9 + Math.sin(i / 19 * seed) * 0.6;
    const o = price;
    const c = Math.max(1, o + trend + wave);
    const h = Math.max(o, c) + 0.6 + Math.abs(Math.cos(i / 5)) * 0.4;
    const l = Math.min(o, c) - 0.6 - Math.abs(Math.sin(i / 6)) * 0.4;
    bars.push({ t: 1700000000000 + i * 300000, tc: 1700000000000 + (i + 1) * 300000 - 1, o, h, l, c, v: 100 });
    price = c;
  }
  return bars;
};

function testDefaultsAndProfile() {
  const d = CP.DEFAULT_SETTINGS;
  assert.equal(d.cpEmaFastLen, 21);
  assert.equal(d.cpEmaSlowLen, 61);
  assert.equal(d.cpEmaMacroLen, 200);
  assert.equal(d.cpDssPeriod, 13);
  assert.equal(d.cpDssSmooth, 8);
  assert.equal(d.cpMinSetupScore, 60);
  assert.equal(d.cpBtExitMode, 'Auto by Market Profile');
  assert.equal(CP.detectProfile('XAUUSD', 'com'), 'GOLD');
  assert.equal(CP.detectProfile('BTCUSDT', 'crypto'), 'CRYPTO');
  assert.equal(CP.detectProfile('EURUSD', 'fx'), 'FOREX');
  assert.equal(CP.detectProfile('US30', 'index'), 'INDEX');
  console.log('✓ testDefaultsAndProfile');
}

function testIndicators() {
  const vals = Array.from({ length: 100 }, (_, i) => 100 + i * 0.5 + Math.sin(i / 5) * 3);
  const e = CP.emaSeries(vals, 21);
  assert.ok(Number.isFinite(e[20]));
  assert.ok(!Number.isFinite(e[19]));
  assert.ok(e[99] > 120);
  const a = CP.atrSeries(makeBars(100), 14);
  assert.ok(a.every(v => !Number.isFinite(v) || v >= 0));
  const d = CP.dssSeries(vals, vals, vals, 13, 8);
  assert.ok(d.every(v => !Number.isFinite(v) || (v >= 0 && v <= 100)));
  const htf = CP.htfTrend(makeBars(4000), 21, 61, 14400);
  assert.equal(htf.ready, true);
  assert.ok([-1, 0, 1].includes(htf.dir));
  console.log('✓ testIndicators');
}

function testAnalyzeAndStatsShape() {
  const bars = makeBars(1200);
  const r = CP.analyze({ bars, symbol: 'XAUUSD', assetClass: 'com', chartTf: '15m', nowMs: bars[bars.length - 1].t });
  assert.equal(r.profile, 'GOLD');
  assert.equal(r.ema21.length, bars.length);
  assert.equal(r.dss.length, bars.length);
  assert.ok(r.stats);
  for (const k of ['totalTrades', 'winTrades', 'lossTrades', 'winRate', 'profitFactor', 'expectancyR', 'netProfitR', 'maxDrawdownR', 'verdict']) {
    assert.ok(k in r.stats, `missing stats.${k}`);
  }
  assert.ok(r.verdict === undefined);
  assert.ok(r.stats.verdict.text.length > 0);
  assert.ok(r.signalPanel.action && r.signalPanel.scores);
  assert.ok(r.displayOrder && typeof r.displayOrder.valid === 'boolean');
  assert.ok(Array.isArray(r.trades));
  assert.ok(Array.isArray(r.markers));
  assert.ok(r.cycleTargets && 't1' in r.cycleTargets && 'label' in r.cycleTargets);
  assert.ok(r.equityCurve.length >= 1);
  console.log('✓ testAnalyzeAndStatsShape');
}

function testRepeatableAndNonRepainting() {
  const bars = makeBars(900, 1800, 1.4);
  const p = { bars, symbol: 'BTCUSDT', assetClass: 'crypto', chartTf: '15m', nowMs: bars[bars.length - 1].t };
  const a = CP.analyze(p);
  const b = CP.analyze(p);
  assert.deepEqual(a.stats, b.stats, 'analysis must be deterministic');
  assert.deepEqual(a.trades, b.trades);
  const shorter = CP.analyze({ ...p, bars: bars.slice(0, -1) });
  assert.deepEqual(shorter.trades, a.trades.filter(t => t.exitBar < bars.length - 1),
    'closing a trade on an earlier bar must not be repainted by a later bar');
  console.log('✓ testRepeatableAndNonRepainting');
}

function testExitModes() {
  const bars = makeBars(1000, 1.19, 0.8);
  for (const mode of CP.EXIT_MODES) {
    const r = CP.analyze({
      bars, symbol: 'BTCUSDT', assetClass: 'crypto', chartTf: '15m',
      settings: { cpBtExitMode: mode }, nowMs: bars[bars.length - 1].t
    });
    assert.ok(r.stats.effExitMode === mode || mode === 'Auto by Market Profile');
    assert.ok(Number.isFinite(r.stats.expectancyR));
    assert.ok(r.stats.totalTrades >= 0);
  }
  console.log('✓ testExitModes');
}

function testDailyCycleLongHistory() {
  const bars = makeBars(2200, 1900, 1.1).map((b, i) => ({
    ...b, t: 1700000000000 + i * 900000, tc: 1700000000000 + (i + 1) * 900000 - 1
  }));
  const r = CP.analyze({ bars, symbol: 'BTCUSDT', assetClass: 'crypto', chartTf: '15m', nowMs: bars[bars.length - 1].t });
  assert.ok(r.totals.dclAge >= 1);
  assert.ok(r.totals.wclAge >= 1);
  assert.ok(Number.isFinite(r.stats.expectancyR));
  console.log('✓ testDailyCycleLongHistory');
}

function testTooFewBars() {
  const r = CP.analyze({ bars: makeBars(10), symbol: 'XAUUSD', assetClass: 'com', chartTf: '5m' });
  assert.equal(r.stats.totalTrades, 0);
  assert.match(r.note, /Minimal 30 bar/);
  assert.equal(r.displayOrder.valid, false);
  console.log('✓ testTooFewBars');
}

testDefaultsAndProfile();
testIndicators();
testAnalyzeAndStatsShape();
testRepeatableAndNonRepainting();
testExitModes();
testDailyCycleLongHistory();
testTooFewBars();

function testUiWiring() {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../app.js', import.meta.url), 'utf8');
  const chart = readFileSync(new URL('../po3-chart.js', import.meta.url), 'utf8');
  for (const id of ['cpDrawer', 'btnToggleCpDrawer', 'cpSignalPanel', 'cpPanelBody',
    'cpQualityBadge', 'btnLoadCpToTicket', 'btnCopyCpSignal', 'cpChartPanel',
    'cpChartCanvas', 'btnCpChartReset', 'cpStatsPanel',
    'cpVerdictBadge', 'cpKpiGrid', 'cpGatesList', 'cpBySymbolWrap', 'btnRunCpAudit']) {
    assert.ok(html.includes(`id="${id}"`), `index.html missing #${id}`);
  }
  assert.ok(html.includes('src="cyclepro-engine.js"'), 'engine script not loaded');
  assert.ok(html.includes('src="cyclepro-chart.js"'), 'dedicated chart script not loaded');
  assert.ok(html.includes('data-cpcfg="cpBtExitMode"'), 'calibration inputs missing');
  assert.ok(html.includes('data-cp-layer="cpChartOverlay"'), 'chart toolbar quick-toggle missing');
  assert.ok(app.includes('window.CycleProEngine'), 'app.js missing CyclePro global');
  assert.ok(app.includes('window.CycleProChart') && app.includes('cpChart.setData'), 'app.js missing dedicated chart wiring');
  assert.ok(app.includes('runCycleProAnalysis') && app.includes('runCpAudit'), 'app.js missing CyclePro wiring');
  assert.ok(/cpChartOverlay:\s*true/.test(app), 'chart overlay must default to ON');
  assert.ok(chart.includes('cpOverlay'), 'chart overlay not wired');
  console.log('✓ testUiWiring');
}
testUiWiring();
console.log('ALL CYCLEPRO TESTS PASSED');
