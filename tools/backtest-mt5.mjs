// Backtest engine Po3 pada CSV ekspor MT5 (Ctrl+U > Bars > Export Bars).
// node tools/backtest-mt5.mjs file.csv --symbol XAUUSD --tf 15m --utc-offset ny7 --spread 0.30
// --utc-offset: angka jam server terhadap UTC, atau ny7 (server = New York + 7 jam, ikut DST AS)
import fs from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const E = require('../po3-engine.js'), S = require('../po3-stats.js');

const [file, ...rest] = process.argv.slice(2);
const arg = (k, d) => { const i = rest.indexOf('--' + k); return i < 0 ? d : rest[i + 1]; };
const symbol = arg('symbol', 'XAUUSD'), tf = arg('tf', '15m'), off = arg('utc-offset'), spread = Number(arg('spread'));
const tfMs = { '1m': 6e4, '3m': 18e4, '5m': 3e5, '15m': 9e5, '30m': 18e5, '1h': 36e5 }[tf];
if (!file || !tfMs || off === undefined || !(spread >= 0)) {
  console.error('Wajib: file.csv --tf 1m|3m|5m|15m|30m|1h --utc-offset <jam|ny7> --spread <satuan harga>');
  process.exit(1);
}
const nyFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'shortOffset' });
const toUtc = s => {
  if (off !== 'ny7') return s - Number(off) * 36e5;
  const ny = s - 7 * 36e5;
  return ny + (nyFmt.format(ny + 5 * 36e5).includes('GMT-4') ? 4 : 5) * 36e5;
};
const bars = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/).slice(1).map(line => {
  const a = line.split('\t');
  const t = toUtc(Date.parse(`${a[0].replaceAll('.', '-')}T${a[1]}Z`));
  return { t, tc: t + tfMs - 1, o: +a[2], h: +a[3], l: +a[4], c: +a[5], v: +a[6] };
});
if (!bars.length || bars.some(b => !Number.isFinite(b.t + b.o + b.h + b.l + b.c))) {
  console.error('Format tidak dikenali: pakai file asli Export Bars MT5 (dipisah tab).');
  process.exit(1);
}
const digits = symbol.includes('JPY') ? 3 : /^(XAU|BTC|ETH)/.test(symbol) ? 2 : 5;
const assetClass = symbol.startsWith('XAU') ? 'com' : /^(BTC|ETH)/.test(symbol) ? 'crypto' : 'fx';
const trades = [], CHUNK = 5000, WARM = 1500;
// Dipotong per blok karena engine hanya menyimpan 300 trade terakhir
for (let start = WARM; start < bars.length; start += CHUNK) {
  const seg = bars.slice(start - WARM, start + CHUNK);
  const res = E.analyze({ bars: seg, peers: [], assetClass, chartTf: tf,
    settings: { mintick: 10 ** -digits, digits }, lastBarConfirmed: true, nowMs: seg.at(-1).t });
  const end = bars[start + CHUNK]?.t ?? Infinity;
  for (const t of res.poTrades) {
    if (t.sigTime < bars[start].t || t.sigTime >= end || ![-1, 2, 3, 4].includes(t.status)) continue;
    const r = spread / Math.abs(t.entry - t.sl);
    trades.push({ ...t, costR: r * (t.status === -1 ? 1.5 : 1) });
  }
}
const show = (name, list) => {
  const m = S.computeTradeMetrics(list);
  console.log(`${name.padEnd(14)} n=${m.n} WR=${m.winRate}% PF=${m.profitFactor} E=${m.expectancyR}R net=${m.netR}R DD=${m.maxDrawdownR}R`);
};
console.log(`${symbol} ${tf}: ${bars.length} bar`);
show('Semua', trades);
const cut = Math.floor(trades.length * 0.7);
show('70% awal', trades.slice(0, cut));
show('30% akhir', trades.slice(cut));
for (const y of [...new Set(trades.map(t => new Date(t.sigTime).getUTCFullYear()))])
  show(String(y), trades.filter(t => new Date(t.sigTime).getUTCFullYear() === y));
