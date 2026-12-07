#!/usr/bin/env python3
"""
Bandz Po3 Profiler Web Trading Terminal — Localhost Server & Live Market Feed Proxy
Serves the static web trading app and proxies live Gold (Spot + COMEX/Yahoo) and
Crypto (Binance Vision) OHLCV candles & quotes with zero external Python dependencies.
"""

import argparse
from concurrent.futures import ThreadPoolExecutor
import http.server
import json
import os
import socketserver
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET

DEFAULT_PORT = 8080
DIRECTORY = os.path.dirname(os.path.abspath(__file__))

BINANCE_VISION_REST = "https://data-api.binance.vision/api/v3"
GOLD_API_BASE = "https://api.gold-api.com/price"
YAHOO_CHART_BASE = "https://query1.finance.yahoo.com/v8/finance/chart"
ALT_FNG_URL = "https://api.alternative.me/fng/?limit=2"
COINGECKO_GLOBAL_URL = "https://api.coingecko.com/api/v3/global"
GOOGLE_NEWS_RSS_MACRO_URL = (
    "https://news.google.com/rss/search?q="
    "(gold+OR+XAU+OR+bitcoin+OR+DXY+OR+Fed+OR+%22Treasury+yield%22+OR+CPI+OR+FOMC)"
    "&hl=en-US&gl=US&ceid=US:en"
)
GOOGLE_NEWS_RSS_AI_URL = (
    "https://news.google.com/rss/search?q="
    "(%22Anthropic%22+IPO+OR+Nasdaq+AI+OR+OpenAI)"
    "&hl=en-US&gl=US&ceid=US:en"
)

# Simple in-memory TTL cache to prevent upstream rate limits when multiple panels poll
_CACHE = {}
_CACHE_LOCK = threading.Lock()
_QUOTES_LOCK = threading.Lock()
_CACHE_TTL_CANDLES = 8.0
_CACHE_TTL_QUOTES = 1.5
_CACHE_TTL_MACRO = 90.0

ASSET_PEERS = {
    "XAUUSD": ["SI=F", "EURUSD=X", "GBPUSD=X"],
    "PAXGUSDT": ["BTCUSDT", "ETHUSDT", "SOLUSDT"],
    "BTCUSDT": ["ETHUSDT", "SOLUSDT", "XRPUSDT"],
    "ETHUSDT": ["BTCUSDT", "SOLUSDT", "XRPUSDT"],
    "SOLUSDT": ["BTCUSDT", "ETHUSDT", "XRPUSDT"],
    "XRPUSDT": ["BTCUSDT", "ETHUSDT", "SOLUSDT"],
}


def _http_get_json(url: str, timeout: float = 6.0):
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36",
            "Accept": "application/json",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _interval_ms(interval: str) -> int:
    mapping = {
        "1m": 60_000,
        "3m": 180_000,
        "5m": 300_000,
        "15m": 900_000,
        "30m": 1_800_000,
        "1h": 3_600_000,
        "60": 3_600_000,
        "4h": 14_400_000,
        "1d": 86_400_000,
    }
    return mapping.get(interval, 300_000)


def fetch_binance_klines(symbol: str, interval: str = "5m", limit: int = 720):
    iv = "1h" if interval == "60" else interval
    lim = max(50, min(int(limit), 6000))
    ttl = 60.0 if lim > 1000 else _CACHE_TTL_CANDLES
    cache_key = f"bn:{symbol}:{iv}:{lim}"
    now = time.time()
    cached = _CACHE.get(cache_key)
    if cached and (now - cached[0]) < ttl:
        return cached[1]

    bars = []
    remaining = lim
    end_time = None
    while remaining > 0:
        batch = min(remaining, 1000)
        url = f"{BINANCE_VISION_REST}/klines?symbol={urllib.parse.quote(symbol)}&interval={urllib.parse.quote(iv)}&limit={batch}"
        if end_time is not None:
            url += f"&endTime={int(end_time)}"
        raw = _http_get_json(url, timeout=6.0)
        if not raw:
            break
        chunk = [{
            "t": int(row[0]),
            "tc": int(row[6]),
            "o": float(row[1]),
            "h": float(row[2]),
            "l": float(row[3]),
            "c": float(row[4]),
            "v": float(row[5]),
        } for row in raw]
        bars = chunk + bars
        if len(raw) < batch:
            break
        end_time = chunk[0]["t"] - 1
        remaining -= len(chunk)

    bars = bars[-lim:]
    _CACHE[cache_key] = (now, bars)
    return bars


def _aggregate_3m_bars(bars_1m):
    if not bars_1m:
        return []
    out = []
    bucket_ms = 180_000
    cur_bucket = None
    cur = None
    for b in bars_1m:
        bk = (b["t"] // bucket_ms) * bucket_ms
        if cur_bucket != bk:
            if cur is not None:
                out.append(cur)
            cur_bucket = bk
            cur = {
                "t": bk,
                "tc": bk + bucket_ms - 1,
                "o": b["o"],
                "h": b["h"],
                "l": b["l"],
                "c": b["c"],
                "v": b.get("v", 0.0),
            }
        else:
            cur["h"] = max(cur["h"], b["h"])
            cur["l"] = min(cur["l"], b["l"])
            cur["c"] = b["c"]
            cur["v"] += b.get("v", 0.0)
    if cur is not None:
        out.append(cur)
    return out


def fetch_yahoo_klines(yahoo_sym: str, interval: str = "5m", limit: int = 720):
    need_3m = interval == "3m"
    y_iv = "1m" if need_3m else ("1h" if interval == "60" else interval)
    rng_map = {
        "1m": "2d",
        "5m": "5d",
        "15m": "1mo",
        "30m": "1mo",
        "1h": "1mo",
        "1d": "2y",
    }
    lim = max(50, min(int(limit), 6000))
    if lim > 1000:
        rng_map["1m"] = "7d"
        rng_map["5m"] = "60d"
        rng_map["15m"] = "60d"
        rng_map["30m"] = "60d"
        rng_map["1h"] = "1y"
    rng = rng_map.get(y_iv, "1mo")
    ttl = 60.0 if lim > 1000 else _CACHE_TTL_CANDLES
    cache_key = f"yh:{yahoo_sym}:{interval}:{lim}"
    now = time.time()
    cached = _CACHE.get(cache_key)
    if cached and (now - cached[0]) < ttl:
        return cached[1]

    url = (
        f"{YAHOO_CHART_BASE}/{urllib.parse.quote(yahoo_sym)}"
        f"?interval={urllib.parse.quote(y_iv)}&range={urllib.parse.quote(rng)}"
    )
    data = _http_get_json(url, timeout=7.0)
    result = (data.get("chart") or {}).get("result") or []
    if not result:
        return []
    r0 = result[0]
    timestamps = r0.get("timestamp") or []
    quote = ((r0.get("indicators") or {}).get("quote") or [{}])[0]
    opens = quote.get("open") or []
    highs = quote.get("high") or []
    lows = quote.get("low") or []
    closes = quote.get("close") or []
    vols = quote.get("volume") or []

    iv_ms = _interval_ms(y_iv)
    raw_bars = []
    for i, ts_sec in enumerate(timestamps):
        if ts_sec is None:
            continue
        o = opens[i] if i < len(opens) else None
        h = highs[i] if i < len(highs) else None
        l = lows[i] if i < len(lows) else None
        c = closes[i] if i < len(closes) else None
        v = vols[i] if i < len(vols) else 0
        if None in (o, h, l, c) or min(o, h, l, c) <= 0:
            continue
        t_ms = int(ts_sec) * 1000
        # Snap timestamp cleanly to grid so chart & peer candles align
        t_ms = (t_ms // iv_ms) * iv_ms
        raw_bars.append({
            "t": t_ms,
            "tc": t_ms + iv_ms - 1,
            "o": round(float(o), 6),
            "h": round(float(h), 6),
            "l": round(float(l), 6),
            "c": round(float(c), 6),
            "v": float(v or 0.0),
        })

    if need_3m:
        raw_bars = _aggregate_3m_bars(raw_bars)

    # Deduplicate by open timestamp keeping latest
    dedup = {}
    for b in raw_bars:
        dedup[b["t"]] = b
    bars = [dedup[k] for k in sorted(dedup.keys())][-lim:]
    _CACHE[cache_key] = (now, bars)
    return bars


def fetch_gold_spot_quote():
    out = {}
    for sym in ("XAU", "XAG"):
        try:
            d = _http_get_json(f"{GOLD_API_BASE}/{sym}", timeout=4.0)
            if "price" in d:
                out[sym] = {
                    "price": float(d["price"]),
                    "updatedAt": d.get("updatedAt"),
                }
        except Exception:
            pass
    return out


def fetch_live_quotes():
    now = time.time()
    cached = _CACHE.get("quotes")
    if cached and (now - cached[0]) < _CACHE_TTL_QUOTES:
        return cached[1]

    with _QUOTES_LOCK:
        cached = _CACHE.get("quotes")
        if cached and (time.time() - cached[0]) < _CACHE_TTL_QUOTES:
            return cached[1]

        quotes = dict(cached[1]) if cached else {}

        def load_binance():
            try:
                syms = json.dumps(["BTCUSDT", "ETHUSDT", "SOLUSDT", "XRPUSDT", "PAXGUSDT"], separators=(",", ":"))
                url = f"{BINANCE_VISION_REST}/ticker/24hr?symbols={urllib.parse.quote(syms)}"
                rows = _http_get_json(url, timeout=3.5)
                for item in rows:
                    s = item["symbol"]
                    quotes[s] = {
                        "price": float(item["lastPrice"]),
                        "bid": float(item.get("bidPrice") or item["lastPrice"]),
                        "ask": float(item.get("askPrice") or item["lastPrice"]),
                        "changePct": float(item.get("priceChangePercent") or 0.0),
                        "high24h": float(item.get("highPrice") or 0.0),
                        "low24h": float(item.get("lowPrice") or 0.0),
                        "source": "Binance Vision",
                    }
            except Exception:
                pass

        def load_gold():
            spot = fetch_gold_spot_quote()
            if "XAU" in spot:
                prev_chg = quotes.get("XAUUSD", {}).get("changePct")
                quotes["XAUUSD"] = {
                    "price": round(spot["XAU"]["price"], 2),
                    "bid": round(spot["XAU"]["price"] - 0.18, 2),
                    "ask": round(spot["XAU"]["price"] + 0.18, 2),
                    "changePct": prev_chg,
                    "source": "Gold-API Spot + COMEX GC=F",
                    "updatedAt": spot["XAU"].get("updatedAt"),
                }
            if "XAG" in spot:
                quotes["XAGUSD"] = {
                    "price": round(spot["XAG"]["price"], 3),
                    "source": "Gold-API Spot",
                }
            # Refresh Yahoo 24h change every ~30s instead of every 1.5s poll
            meta_cache = _CACHE.get("gc_meta")
            if not meta_cache or (time.time() - meta_cache[0]) > 30.0:
                try:
                    yh = _http_get_json(f"{YAHOO_CHART_BASE}/GC=F?interval=1d&range=5d", timeout=3.5)
                    res = yh["chart"]["result"][0]
                    meta = res["meta"]
                    _CACHE["gc_meta"] = (time.time(), meta)
                    meta_cache = _CACHE["gc_meta"]
                except Exception:
                    pass
            if meta_cache:
                meta = meta_cache[1]
                prev = meta.get("chartPreviousClose") or meta.get("previousClose")
                px = quotes.get("XAUUSD", {}).get("price") or meta.get("regularMarketPrice")
                if px and prev and prev > 0:
                    quotes.setdefault("XAUUSD", {"price": round(float(px), 2), "source": "Yahoo COMEX GC=F"})
                    quotes["XAUUSD"]["changePct"] = round(((float(px) - float(prev)) / float(prev)) * 100.0, 2)
                    quotes["XAUUSD"]["futuresPrice"] = round(float(meta.get("regularMarketPrice") or px), 2)

        with ThreadPoolExecutor(max_workers=2) as ex:
            ex.submit(load_binance)
            ex.submit(load_gold)

        _CACHE["quotes"] = (time.time(), quotes)
        return quotes


def build_synthetic_cross(xau_bars, fx_bars):
    """Build XAUEUR or XAUGBP aligned to xau_bars timestamps: XAU / FX."""
    if not xau_bars or not fx_bars:
        return []
    fx_map = {b["t"]: b for b in fx_bars}
    # Forward-fill latest known FX bar for seamless alignment
    last_fx = fx_bars[0]
    out = []
    for g in xau_bars:
        fx = fx_map.get(g["t"], last_fx)
        last_fx = fx
        if not fx or fx["c"] <= 0:
            continue
        mid_fx = (fx["o"] + fx["c"]) / 2.0
        o = g["o"] / fx["o"]
        c = g["c"] / fx["c"]
        h = max(o, c, g["h"] / mid_fx)
        l = min(o, c, g["l"] / mid_fx)
        out.append({
            "t": g["t"],
            "tc": g["tc"],
            "o": round(o, 4),
            "h": round(h, 4),
            "l": round(l, 4),
            "c": round(c, 4),
            "v": g.get("v", 0.0),
        })
    return out


def fetch_po3_bundle(symbol: str, interval: str = "5m", limit: int = 720):
    sym = symbol.upper()
    lim = max(100, min(int(limit), 6000))
    ttl = 60.0 if lim > 1000 else _CACHE_TTL_CANDLES
    bkey = f"bundle:{sym}:{interval}:{lim}"
    now = time.time()
    cached = _CACHE.get(bkey)
    if cached and (now - cached[0]) < ttl:
        return cached[1]

    if sym == "XAUUSD":
        def safe_res(fut, default=None):
            try:
                return fut.result()
            except Exception:
                return default if default is not None else []

        with ThreadPoolExecutor(max_workers=6) as ex:
            f_gc = ex.submit(fetch_yahoo_klines, "GC=F", interval, lim)
            f_si = ex.submit(fetch_yahoo_klines, "SI=F", interval, lim)
            f_eu = ex.submit(fetch_yahoo_klines, "EURUSD=X", interval, lim)
            f_gb = ex.submit(fetch_yahoo_klines, "GBPUSD=X", interval, lim)
            f_paxg = ex.submit(fetch_binance_klines, "PAXGUSDT", interval, min(lim, 60))
            f_sp = ex.submit(fetch_gold_spot_quote)
            gc_bars = safe_res(f_gc, [])
            si_bars = safe_res(f_si, [])
            eu_bars = safe_res(f_eu, [])
            gb_bars = safe_res(f_gb, [])
            paxg_tail = safe_res(f_paxg, [])
            spot = safe_res(f_sp, {})

        source_name = "Gold-API Spot + Yahoo COMEX (GC=F)"
        iv_ms = _interval_ms(interval)
        now_ms = int(time.time() * 1000)
        now_bucket = (now_ms // iv_ms) * iv_ms

        if not gc_bars:
            # Fallback to Binance Vision PAXGUSDT scaled to Gold-API Spot if Yahoo is temporarily rate-limited
            gc_bars = fetch_binance_klines("PAXGUSDT", interval, lim)
            source_name = "Gold-API Spot + Binance PAXG Fallback"

        # Strip degenerate unformed final Yahoo quote tick (flat O=H=L=C with 0 volume) when delayed > 1 bar
        if len(gc_bars) > 10 and gc_bars[-1]["t"] < now_bucket:
            lb = gc_bars[-1]
            if lb.get("v", 0) == 0 and lb["o"] == lb["h"] == lb["l"] == lb["c"]:
                gc_bars = gc_bars[:-1]

        basis = 0.0
        if "XAU" in spot and gc_bars:
            spot_px = spot["XAU"]["price"]
            last_gc_t = gc_bars[-1]["t"]
            # Prefer matching timestamp against PAXG so COMEX-to-Spot basis is time-aligned
            paxg_map = {b["t"]: b for b in paxg_tail}
            if paxg_tail and paxg_tail[-1]["c"] > 0 and last_gc_t in paxg_map:
                spot_per_paxg = spot_px / paxg_tail[-1]["c"]
                est_spot_at_gc = paxg_map[last_gc_t]["c"] * spot_per_paxg
                basis = round(est_spot_at_gc - gc_bars[-1]["c"], 2)
            else:
                basis = round(spot_px - gc_bars[-1]["c"], 2)

            if abs(basis) < gc_bars[-1]["c"] * 0.05:
                for b in gc_bars:
                    b["o"] = round(b["o"] + basis, 2)
                    b["h"] = round(b["h"] + basis, 2)
                    b["l"] = round(b["l"] + basis, 2)
                    b["c"] = round(b["c"] + basis, 2)

                # Seamlessly bridge up to 6 delayed trailing bars using scaled PAXG OHLC + live Spot close
                gap_bars = (now_bucket - gc_bars[-1]["t"]) // iv_ms
                if 1 <= gap_bars <= 6 and paxg_tail and paxg_tail[-1]["c"] > 0:
                    scale = spot_px / paxg_tail[-1]["c"]
                    if 0.95 < scale < 1.05:
                        tail_add = [b for b in paxg_tail if gc_bars[-1]["t"] < b["t"] <= now_bucket]
                        for tb in tail_add:
                            gc_bars.append({
                                "t": tb["t"],
                                "tc": tb["tc"],
                                "o": round(tb["o"] * scale, 2),
                                "h": round(tb["h"] * scale, 2),
                                "l": round(tb["l"] * scale, 2),
                                "c": round(tb["c"] * scale, 2),
                                "v": tb.get("v", 0.0),
                            })
                        gc_bars = gc_bars[-lim:]

                # Only stamp live spot price onto the active forming candle
                if gc_bars[-1]["t"] == now_bucket:
                    gc_bars[-1]["c"] = round(spot_px, 2)
                    gc_bars[-1]["h"] = max(gc_bars[-1]["h"], gc_bars[-1]["c"])
                    gc_bars[-1]["l"] = min(gc_bars[-1]["l"], gc_bars[-1]["c"])

        xaueur_bars = build_synthetic_cross(gc_bars, eu_bars)
        xaugbp_bars = build_synthetic_cross(gc_bars, gb_bars)
        res = {
            "symbol": "XAUUSD",
            "interval": interval,
            "source": source_name,
            "basisOffset": basis,
            "basisNote": (
                "XAUUSD = harga spot XAU (Gold-API) yang disesuaikan ke bar COMEX GC=F "
                "(basis spot↔futures sudah dikurangi, lihat basisOffset). Tetap berbeda "
                "dari quote broker MT5 Anda (spread, komisi, dan jam feed broker)."
            ),
            "bars": gc_bars,
            "peers": [
                {"name": "SI1!", "logo": "si", "invert": False, "bars": si_bars},
                {"name": "XAUEUR", "logo": "xaueur", "invert": False, "bars": xaueur_bars},
                {"name": "XAUGBP", "logo": "xaugbp", "invert": False, "bars": xaugbp_bars},
            ],
        }
        _CACHE[bkey] = (time.time(), res)
        return res

    # Crypto (Binance Vision) + PAXGUSDT
    peer_syms = ASSET_PEERS.get(sym, ["BTCUSDT", "ETHUSDT", "SOLUSDT"])
    if sym == "PAXGUSDT":
        # PAXGUSDT can compare with BTCUSDT / ETHUSDT / SOLUSDT (or SI=F when needed)
        peer_syms = ["BTCUSDT", "ETHUSDT", "SOLUSDT"]

    with ThreadPoolExecutor(max_workers=4) as ex:
        f_main = ex.submit(fetch_binance_klines, sym, interval, lim)
        f_peers = [(ps, ex.submit(fetch_binance_klines, ps, interval, lim)) for ps in peer_syms]
        main_bars = f_main.result()
        peers = []
        for ps, fut in f_peers:
            try:
                p_bars = fut.result()
            except Exception:
                p_bars = []
            short = ps.replace("USDT", "")
            peers.append({
                "name": ps,
                "logo": short.lower(),
                "invert": False,
                "bars": p_bars,
            })

    res = {
        "symbol": sym,
        "interval": interval,
        "source": "Binance Vision Spot",
        "basisOffset": 0.0,
        "bars": main_bars,
        "peers": peers,
    }
    _CACHE[bkey] = (time.time(), res)
    return res


def _fetch_yahoo_factor_series(yahoo_sym: str, label: str, is_yield: bool = False):
    """Fetches Yahoo daily summary (prev close + spot) and 1h history for rolling macro correlation."""
    try:
        # 1d chart gives exact daily previousClose; 1h chart gives intraday history bars
        url_d = f"{YAHOO_CHART_BASE}/{urllib.parse.quote(yahoo_sym)}?interval=1d&range=5d"
        d_json = _http_get_json(url_d, timeout=6.0)
        d_res = ((d_json.get("chart") or {}).get("result") or [{}])[0]
        d_meta = d_res.get("meta") or {}
        d_closes = [c for c in (((d_res.get("indicators") or {}).get("quote") or [{}])[0].get("close") or []) if c is not None]
        price = d_meta.get("regularMarketPrice") or (d_closes[-1] if d_closes else None)
        prev = d_closes[-2] if len(d_closes) >= 2 else (d_meta.get("chartPreviousClose") or price)

        bars_1h = []
        try:
            bars_1h = [{"t": b["t"], "c": b["c"]} for b in fetch_yahoo_klines(yahoo_sym, "1h", 120)]
        except Exception:
            bars_1h = []

        if price is None or prev is None or prev <= 0:
            return {"symbol": yahoo_sym, "label": label, "available": False, "history": bars_1h}

        chg_pct = ((float(price) - float(prev)) / float(prev)) * 100.0
        out = {
            "symbol": yahoo_sym,
            "label": label,
            "available": True,
            "price": round(float(price), 3),
            "prevClose": round(float(prev), 3),
            "chgPct": round(chg_pct, 3),
            "history": bars_1h,
        }
        if is_yield:
            out["chgBps"] = round((float(price) - float(prev)) * 100.0, 2)
        return out
    except Exception:
        return {"symbol": yahoo_sym, "label": label, "available": False, "history": []}


def _parse_google_rss(url: str, limit: int = 8):
    req = urllib.request.Request(
        url,
        headers={"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36"},
    )
    with urllib.request.urlopen(req, timeout=7.0) as resp:
        xml_bytes = resp.read()
    root = ET.fromstring(xml_bytes)
    items = []
    for item in root.findall("./channel/item")[:limit]:
        title = (item.findtext("title") or "").strip()
        link = (item.findtext("link") or "").strip()
        pub_date = (item.findtext("pubDate") or "").strip()
        source_el = item.find("source")
        source = (source_el.text or "").strip() if source_el is not None and source_el.text else "Google News"
        if title:
            items.append({
                "title": title,
                "link": link,
                "pubDate": pub_date,
                "source": source,
            })
    return items


def _fetch_google_news_rss(limit: int = 12):
    with ThreadPoolExecutor(max_workers=2) as pool:
        f_macro = pool.submit(_parse_google_rss, GOOGLE_NEWS_RSS_MACRO_URL, 8)
        f_ai = pool.submit(_parse_google_rss, GOOGLE_NEWS_RSS_AI_URL, 6)
        macro_items = f_macro.result()
        ai_items = f_ai.result()

    # Interleave macro/gold/BTC/Fed with AI/Anthropic headlines and deduplicate by title
    seen = set()
    merged = []
    max_len = max(len(macro_items), len(ai_items))
    for i in range(max_len):
        for bucket in (macro_items, ai_items):
            if i < len(bucket):
                it = bucket[i]
                key = it["title"].lower()
                if key not in seen:
                    seen.add(key)
                    merged.append(it)
                    if len(merged) >= limit:
                        return merged
    return merged[:limit]


def fetch_macro_snapshot():
    now = time.time()
    cached = _CACHE.get("macro:snap")
    if cached and (now - cached[0]) < _CACHE_TTL_MACRO:
        return cached[1]

    def _safe_fng():
        try:
            data = _http_get_json(ALT_FNG_URL, timeout=5.0)
            rows = data.get("data") or []
            cur = rows[0] if len(rows) > 0 else {}
            prv = rows[1] if len(rows) > 1 else {}
            val = int(cur.get("value")) if cur.get("value") is not None else None
            pval = int(prv.get("value")) if prv.get("value") is not None else val
            return {
                "available": val is not None,
                "value": val,
                "label": cur.get("value_classification") or "n/a",
                "prevValue": pval,
                "delta": (val - pval) if (val is not None and pval is not None) else 0,
            }
        except Exception:
            return {"available": False, "value": None, "label": "n/a", "prevValue": None, "delta": 0}

    def _safe_coingecko_global():
        try:
            d = _http_get_json(COINGECKO_GLOBAL_URL, timeout=5.0).get("data") or {}
            btc_dom = ((d.get("market_cap_percentage") or {}).get("btc"))
            chg = d.get("market_cap_change_percentage_24h_usd")
            return {
                "available": chg is not None,
                "totalMcapChgPct": round(float(chg), 2) if chg is not None else None,
                "btcDom": round(float(btc_dom), 2) if btc_dom is not None else None,
            }
        except Exception:
            return {"available": False, "totalMcapChgPct": None, "btcDom": None}

    def _safe_news():
        try:
            return _fetch_google_news_rss(14)
        except Exception:
            return []

    with ThreadPoolExecutor(max_workers=8) as pool:
        f_dxy = pool.submit(_fetch_yahoo_factor_series, "DX-Y.NYB", "DXY Index", False)
        f_10y = pool.submit(_fetch_yahoo_factor_series, "^TNX", "US 10Y Yield", True)
        f_vix = pool.submit(_fetch_yahoo_factor_series, "^VIX", "VIX Volatility", False)
        f_ndx = pool.submit(_fetch_yahoo_factor_series, "^IXIC", "Nasdaq Composite", False)
        f_spx = pool.submit(_fetch_yahoo_factor_series, "^GSPC", "S&P 500", False)
        f_fng = pool.submit(_safe_fng)
        f_cg = pool.submit(_safe_coingecko_global)
        f_news = pool.submit(_safe_news)

        res = {
            "sourceMode": "backend",
            "updatedAt": int(now * 1000),
            "indicators": {
                "dxy": f_dxy.result(),
                "us10y": f_10y.result(),
                "vix": f_vix.result(),
                "nasdaq": f_ndx.result(),
                "spx": f_spx.result(),
                "fng": f_fng.result(),
                "cryptoGlobal": f_cg.result(),
            },
            "news": f_news.result(),
        }

    _CACHE["macro:snap"] = (now, res)
    return res


class BandzTerminalHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=DIRECTORY, **kwargs)

    def _send_json(self, payload, status=200):
        try:
            body = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        qs = urllib.parse.parse_qs(parsed.query)

        if parsed.path == "/api/health":
            self._send_json({"ok": True, "ts": int(time.time() * 1000), "service": "Bandz Po3 Terminal"})
            return

        if parsed.path == "/api/quotes":
            try:
                self._send_json({"ok": True, "ts": int(time.time() * 1000), "quotes": fetch_live_quotes()})
            except (BrokenPipeError, ConnectionResetError):
                pass
            except Exception as exc:
                self._send_json({"ok": False, "error": str(exc)}, status=500)
            return

        if parsed.path == "/api/macro":
            try:
                self._send_json({"ok": True, **fetch_macro_snapshot()})
            except (BrokenPipeError, ConnectionResetError):
                pass
            except Exception as exc:
                self._send_json({"ok": False, "error": str(exc)}, status=500)
            return

        if parsed.path == "/api/bundle":
            symbol = (qs.get("symbol") or ["BTCUSDT"])[0]
            interval = (qs.get("interval") or ["5m"])[0]
            limit = int((qs.get("limit") or ["720"])[0])
            try:
                bundle = fetch_po3_bundle(symbol, interval, limit)
                self._send_json({"ok": True, **bundle})
            except (BrokenPipeError, ConnectionResetError):
                pass
            except Exception as exc:
                self._send_json({"ok": False, "error": str(exc)}, status=500)
            return

        if parsed.path == "/api/candles":
            symbol = (qs.get("symbol") or ["BTCUSDT"])[0].upper()
            interval = (qs.get("interval") or ["5m"])[0]
            limit = int((qs.get("limit") or ["720"])[0])
            try:
                if symbol == "XAUUSD":
                    bars = fetch_po3_bundle("XAUUSD", interval, limit)["bars"]
                else:
                    bars = fetch_binance_klines(symbol, interval, limit)
                self._send_json({"ok": True, "symbol": symbol, "interval": interval, "bars": bars})
            except (BrokenPipeError, ConnectionResetError):
                pass
            except Exception as exc:
                self._send_json({"ok": False, "error": str(exc)}, status=500)
            return

        try:
            super().do_GET()
        except (BrokenPipeError, ConnectionResetError):
            pass

    def log_message(self, format, *args):
        # Keep console clean; only log errors or non-200
        if len(args) >= 2 and str(args[1]).startswith(("4", "5")):
            super().log_message(format, *args)


class ReusableThreadingTCPServer(socketserver.ThreadingMixIn, socketserver.TCPServer):
    allow_reuse_address = True
    daemon_threads = True

    def handle_error(self, request, client_address):
        import sys
        _, exc, _ = sys.exc_info()
        if isinstance(exc, (BrokenPipeError, ConnectionResetError)):
            return
        super().handle_error(request, client_address)


def main():
    parser = argparse.ArgumentParser(description="Bandz Po3 Profiler Web Trading Terminal")
    parser.add_argument("--port", type=int, default=int(os.environ.get("PORT", DEFAULT_PORT)))
    args = parser.parse_args()

    os.chdir(DIRECTORY)
    with ReusableThreadingTCPServer(("", args.port), BandzTerminalHandler) as httpd:
        print("=" * 64)
        print(f"⚡ Bandz Po3 Profiler Web Trading Terminal: http://localhost:{args.port}")
        print(f"   Markets : Emas (XAU/USD, PAXG/USDT) & Kripto (BTC, ETH, SOL, XRP)")
        print(f"   Feeds   : Binance Vision REST+WS, Gold-API Spot + COMEX, Deriv WS")
        print(f"   Dir     : {DIRECTORY}")
        print("=" * 64)
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\nShutting down Bandz Po3 Terminal server...")
            httpd.server_close()


if __name__ == "__main__":
    main()
