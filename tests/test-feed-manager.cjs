/**
 * Smoke test: Deriv WS gagal harus retry tepat 3x lalu berhenti dengan status final.
 * Run: node tests/test-feed-manager.cjs
 */
const assert = require('node:assert/strict');

const origSetTimeout = global.setTimeout;
// Percepat delay retry (30s) dan timeout koneksi (5,5s) tanpa mengubah logika modul.
global.setTimeout = (fn, ms, ...args) => origSetTimeout(fn, ms > 1000 ? 1 : ms, ...args);

class FakeWebSocket {
  constructor(url) {
    this.url = url;
    FakeWebSocket.instances.push(this);
    origSetTimeout(() => this.onerror && this.onerror({ message: 'mock fail' }), 0);
  }
  close() {}
  send() {}
}
FakeWebSocket.instances = [];
global.WebSocket = FakeWebSocket;

const { LiveFeedManager } = require('../feed-manager.js');
const statuses = [];
const feed = new LiveFeedManager({ provider: 'deriv', onStatus: s => statuses.push(s) });

feed.connectDerivStream();

origSetTimeout(() => {
  global.setTimeout = origSetTimeout;
  assert.equal(FakeWebSocket.instances.length, 3, 'harus tepat 3 percobaan koneksi');
  assert.equal(feed.derivConnected, false, 'status Deriv harus offline');
  assert.equal(feed.derivRetryTimer, null, 'tidak boleh ada retry timer tersisa');
  assert.equal(statuses.filter(s => s.silent).length, 2, 'retry ke-1 dan ke-2 tidak memunculkan toast');
  const final = statuses[statuses.length - 1];
  assert.match(final.note, /gagal 3x/);
  assert.equal(final.silent, false, 'kegagalan final harus tetap dilaporkan');
  console.log('✓ testDerivRetryAndFallbackStatus passed');
  process.exit(0);
}, 60);
