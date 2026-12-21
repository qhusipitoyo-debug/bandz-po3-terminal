# Bandz Po3 Profiler Terminal — Interactive Web Trading (Emas & Kripto)

Web trading terminal interaktif hasil port penuh dari indikator TradingView **`Bandz_Po3_Profiler_Calibrated.pine` (v6.0)** dengan UI dark glassmorphism bergaya **MacroIntel Terminal** (`https://qhusipitoyo-debug.github.io/macro-signal-terminal/`).

## ✨ Fitur Utama

1. **Port Penuh `Bandz_Po3_Profiler_Calibrated.pine` (v6.0)**
   - **HTF Candle Cutter (NY-Anchored 18:00)**: 3 lane HTF paralel (`30m`, `90m`, `6H` / `4H / 1H` / `7H / 1H`) lengkap dengan FVG, VI, Midpoint, Sweep lines, PSP highlight, High/Low time stamps, dan **live countdown timer**.
   - **Po3 Sequence Profiler (`C1 ACC` → `C2 MANIP` → `C3 DIST` → `C4 CONT`)**: Deteksi `xC2`, filter phantom-C2, C1 sweep depth check, C2 reclaim check, dan T-Spot zones (`Close → range %` & `C2 open → wick %`).
   - **Calibrated Strictness & Anti-Fake Gate**: Pilihan filter `Calibrated`, `Open`, `Easy`, `Medium`, `Hard`, `Max` + `Signal bar close with sequence` + `Rejection wick %`.
   - **Institutional Readiness Calibration (v6.1)**: Filter alignment tren **`EMA(200)`** (toggleable ke `Vanilla Pine v6.0`), `Ladder 4H / 1H`, `Midpoint` T-Spot entry, `SL ATR Floor 0.50`, dan target `TP1 1.5R / TP2 3.5R` yang tervalidasi Walk-Forward OOS.
   - **Uji Statistik Winrate & Kelayakan Real Trading**: Panel kuantitatif walk-forward (70% IS / 30% OOS) pada hingga 6.000 bar/aset dengan 95% Wilson CI, Exact Binomial p-value, Profit Factor, Drawdown/Streak, dan 6 Gate Checklist.
   - **CISD + 3m/5m MTF Aggregation + STDV Projection (`-2, -2.5, -4, -4.5`)**.
   - **SMT & SSMT Multi-Asset Divergence**: Otomatis menarik data aset korelasi real-time (`BTC ↔ ETH/SOL/XRP`, `XAU/USD ↔ SI1!/XAUEUR/XAUGBP`) untuk memvalidasi SMT, SSMT kuartal 90m/6H, dan PSP.
   - **Entry FVGs, Key Opens & HTF Liquidity**: PDH, PDL, PD-EQ, Daily/Weekly Open, NY Auto Opens, Vertical Opens, dan HTF `BSL / SSL`.

2. **Live Market Feeds (Emas & Kripto)**
   - **Kripto & Gold Token 24/7**: Real-time WebSocket & REST dari **Binance Vision** (`BTCUSDT`, `ETHUSDT`, `SOLUSDT`, `XRPUSDT`, `PAXGUSDT`).
   - **Emas Spot & COMEX (`XAU/USD`)**: Live proxy via `server.py` menggabungkan **Gold-API Spot** + **Yahoo Finance COMEX (`GC=F`, `SI=F`, `EURUSD=X`, `GBPUSD=X`)**.
   - **Deriv WebSocket v3**: Opsi live feed `wss://ws.derivws.com/websockets/v3` (`frxXAUUSD`, `cryBTCUSD`, `cryETHUSD`) dengan retry 3× (jeda 30 detik) dan fallback otomatis ke Auto Feed bila koneksi diblokir ISP/firewall (Cloudflare 1016/530). Bid/ask fallback XAUUSD diberi label **spread estimasi** (`spot ±0.18`), bukan spread broker/Deriv.

3. **CyclePro AI v14.8 — Multi-Market Auto-Optimized + Winrate Validator** (engine `cyclepro-engine.js`)
   - Port penuh dari Pine `CyclePro AI v14.8`: EMA 21/61/200, ATR adaptif, DMI/ADX, **DSS Bressert**, filter tren **HTF 4H/1D**, zona **SMC (Order Block & FVG)**, deteksi pola (H&S, triangle, flag, wedge, engulf, double top/bottom), **liquidity sweep**, dan cycle tracker **DCL / DCH / WCL** dengan estimasi tanggal.
   - **AI Buy/Sell Score** + filter kualitas per profil market (Gold / Index / Crypto / Forex, auto-detect dari simbol), anti-chasing, ADX + EMA separation + volatility gate.
   - **Order Engine non-repainting**: sinyal bar N dieksekusi di open bar N+1 (gap-shock guard, cooldown, EMA flip exit), SL adaptif per profil & timeframe, mode exit RR / partial-TP1-BE / TP1 1:1.
   - **Winrate Validator**: statistik PF / Expectancy / Winrate / Max Drawdown / Loss Streak + verdict `SIAP REAL TRADING` / `PERLU OPTIMASI / DEMO` / `TIDAK LAYAK REAL` / `SAMPEL KURANG`, baik untuk chart aktif maupun audit 6 market sekaligus.
   - Panel sinyal terpisah, drawer kalibrasi **🧩 CyclePro Input** (`data-cpcfg`, tersimpan di localStorage), tombol **Isi ke Ticket**, salin sinyal, dan overlay EMA 21/61/200 + marker entry pada chart utama.
   - **Chart CyclePro tersendiri** (`cyclepro-chart.js`): candle + EMA 21/61/200, marker pola / liquidity sweep / DCL-WCL, zona target ESTIMASI DCH/DCL, level order aktif (Entry/SL/TP1/TP2), crosshair OHLC, zoom (scroll), pan (drag), dan auto-fit (double-click / tombol).

4. **Live Grafik Interaktif & Trade Execution Desk (Buy/Sell + TP/SL)**
   - Grafik HTML5 Canvas HiDPI interaktif (Pan, Wheel-Zoom, Crosshair OHLCV, Pick-Price-on-Chart).
   - **Order Entry Ticket**: Eksekusi **Market / Limit / Stop** `BUY / LONG` dan `SELL / SHORT` lengkap dengan **SL**, **TP1 (partial close 50% + Auto Breakeven)**, **TP2**, Kalkulator Risk % posisi otomatis, tombol **1-Klik `Isi ke Ticket` dari sinyal Bandz Po3**, dan manajemen posisi live (PnL real-time, `SL → BE`, `Close 50%`, `Edit SL/TP`, `Close`).

## 🚀 Menjalankan di Localhost

```bash
cd /home/canary1/.gemini/antigravity/scratch/bandz-po3-terminal
python3 server.py --port 8080
```
Buka browser ke: **http://localhost:8080**

## 🧪 Menjalankan Automated Tests

```bash
node tests/test-po3-engine.mjs
node tests/test-cyclepro-engine.mjs
node tests/test-feed-manager.cjs   # retry Deriv 3x + status fallback
```

## 🔍 Diagnostik Deriv vs Gold-API

```bash
node tools/cek-deriv-vs-goldapi.mjs
```

Skrip ini membandingkan spot `gold-api.com` dengan bid/ask `frxXAUUSD` Deriv, melakukan 3× retry (jeda 30 detik), dan mencatat `cf-ray` Cloudflare bila endpoint menolak koneksi (mis. `1016 Origin DNS error` / HTTP `530`).
