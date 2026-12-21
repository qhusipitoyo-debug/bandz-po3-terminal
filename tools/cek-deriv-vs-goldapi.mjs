// Cek selisih harga & spread XAUUSD: Deriv (frxXAUUSD) vs gold-api.com
// Jalankan: node cek-deriv-vs-goldapi.mjs
// Node 18+/22+/24+ (WebSocket bawaan, tanpa npm install).
// Retry 3x dengan jeda 30 detik. Jika gagal, cf-ray dicatat dari HTTP probe.

const APP_ID = '1089';
const SYMBOL = 'frxXAUUSD';
const WS_URL = `wss://ws.derivws.com/websockets/v3?app_id=${APP_ID}`;
const HTTP_URL = `https://ws.derivws.com/websockets/v3?app_id=${APP_ID}`;
const RETRY_MAX = 3;
const RETRY_DELAY_MS = 30000;
const CONNECT_TIMEOUT_MS = 15000;

const delay = ms => new Promise(r => setTimeout(r, ms));

async function probeHttp() {
  try {
    const r = await fetch(HTTP_URL, { cache: 'no-store' });
    const ray = r.headers.get('cf-ray') || '';
    const body = (await r.text()).trim().replace(/\s+/g, ' ').slice(0, 160);
    return { status: r.status, ray, body };
  } catch (e) {
    return { status: null, ray: '', body: e.message };
  }
}

async function tryDeriv(attempt) {
  console.log(`\n--- Percobaan ${attempt}/${RETRY_MAX} ---`);
  const p = await probeHttp();
  if (p.status !== null) {
    console.log(`HTTP probe: ${p.status}${p.ray ? ` | cf-ray: ${p.ray}` : ''}${p.body ? ` | ${p.body}` : ''}`);
  } else {
    console.log(`HTTP probe gagal: ${p.body}`);
  }
  console.log(`Menghubungkan ${WS_URL} ...`);

  return new Promise(resolve => {
    const ws = new WebSocket(WS_URL);
    let done = false;
    let timer;

    const finish = ok => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { ws.close(); } catch {}
      resolve(ok);
    };

    timer = setTimeout(() => {
      console.log(`WS timeout setelah ${CONNECT_TIMEOUT_MS / 1000} detik.`);
      finish(false);
    }, CONNECT_TIMEOUT_MS);

    ws.onopen = () => {
      console.log('Deriv WS: TERHUBUNG');
      ws.send(JSON.stringify({ ticks: SYMBOL }));
    };

    ws.onmessage = ev => {
      let m;
      try { m = JSON.parse(ev.data); } catch { return; }
      if (m.error) {
        console.log('Deriv error:', m.error.message || JSON.stringify(m.error));
        finish(false);
        return;
      }
      if (m.msg_type === 'tick') {
        const t = m.tick;
        const bid = Number(t.bid), ask = Number(t.ask), quote = Number(t.quote);
        const spread = ask - bid;
        console.log('');
        console.log(`Deriv ${t.symbol}      : bid $${bid.toFixed(2)} / ask $${ask.toFixed(2)} / quote $${quote.toFixed(2)}`);
        console.log(`Deriv spread          : $${spread.toFixed(2)} (${(spread / spot * 100).toFixed(4)}% of spot)`);
        console.log(`Selisih mid Deriv vs spot gold-api: ${(quote - spot >= 0 ? '+' : '')}${(quote - spot).toFixed(2)} (${((quote / spot - 1) * 100).toFixed(4)}%)`);
        console.log(`Selisih ask Deriv vs ask hard-coded Bandz: ${(ask - (spot + 0.18) >= 0 ? '+' : '')}${(ask - (spot + 0.18)).toFixed(2)}`);
        finish(true);
      }
    };

    ws.onerror = () => {
      console.log('Deriv WS ERROR — endpoint menolak upgrade WebSocket (kemungkinan Cloudflare 1016/530, geo-block, atau firewall).');
      finish(false);
    };

    ws.onclose = () => finish(false);
  });
}

const gold = await fetch('https://api.gold-api.com/price/XAU', { cache: 'no-store' })
  .then(r => r.json())
  .catch(e => { throw new Error('gold-api gagal: ' + e.message); });

const spot = Number(gold.price);
console.log(`gold-api XAU spot : $${spot.toFixed(2)}  (${gold.updatedAt})`);
console.log(`Bandz bid/ask simulasi: $${(spot - 0.18).toFixed(2)} / $${(spot + 0.18).toFixed(2)}  (spread $${(0.36).toFixed(2)}, hard-coded ±0.18 di feed-manager.js)`);

let ok = false;
for (let a = 1; a <= RETRY_MAX; a++) {
  ok = await tryDeriv(a);
  if (ok) break;
  if (a < RETRY_MAX) {
    console.log(`Retry ${a + 1}/${RETRY_MAX} dalam ${RETRY_DELAY_MS / 1000} detik...`);
    await delay(RETRY_DELAY_MS);
  }
}

if (!ok) {
  console.log('\nKESIMPULAN: Deriv tidak bisa diukur setelah 3 percobaan. Yang tampil di terminal tetap bid/ask simulasi gold-api, bukan spread broker/Deriv.');
}
