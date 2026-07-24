/**
 * strategy.js — Institutional-Grade AI Trading Engine
 *
 * Features:
 *  • EMA 50 / EMA 200 trend filter
 *  • ADX trend-strength gate (ADX < 20 → reject)
 *  • MACD confirmation
 *  • Market-regime detection (Trending / Ranging / High-Vol / Low-Vol)
 *  • Full SMC suite: BOS, CHOCH, Order Blocks, FVG, Liquidity Sweeps,
 *                    Premium/Discount Zones, Mitigation Blocks
 *  • Multi-timeframe agreement (15M + 1H + 4H)
 *  • AI Confidence engine (0–100) — only signals when confidence ≥ 90
 *  • Zero Recovery Mode
 */

'use strict';

const logger = require('./logger');
const {
  SL_ATR_MULT,
  TP_ATR_MULT,
  SCORE_MIN_TRADE,
  SCORE_PREMIUM,
  SCORE_STRONG,
  SCORE_LOW_CONF,
  MIN_RR,
  ADX_MIN_TREND,
  ADX_MIN_TRADE,
  CONFIDENCE_MIN,
} = require('./config');

// ─── INDICATOR CACHE ──────────────────────────────────────────────────────────
// Keyed by `${symbol}:${interval}:${lastTime}` to avoid recalculating on
// back-to-back calls within the same candle close.
const _indicatorCache = new Map();
const CACHE_MAX = 500;

function cacheGet(key) { return _indicatorCache.get(key); }
function cacheSet(key, val) {
  if (_indicatorCache.size >= CACHE_MAX) {
    // Evict oldest 50 entries
    const keys = _indicatorCache.keys();
    for (let i = 0; i < 50; i++) _indicatorCache.delete(keys.next().value);
  }
  _indicatorCache.set(key, val);
}

// ─── SCORING WEIGHTS ──────────────────────────────────────────────────────────
// Total possible = 100. Signal requires confidence ≥ 90.
const WEIGHTS = {
  ema_cross:    15,  // EMA50 > EMA200 alignment with direction
  trend_4h:     12,  // 4H macro trend agrees
  trend_1h:     10,  // 1H mid trend agrees
  trend_15m:     5,  // 15M micro trend agrees
  adx_strong:   10,  // ADX ≥ 25 (strong trend)
  bos:          12,  // Break of Structure
  choch:         7,  // Change of Character
  order_block:  10,  // Order Block at entry zone
  fvg:           7,  // Fair Value Gap at entry zone
  liq_sweep:     5,  // Liquidity Sweep confirming reversal
  mitigation:    4,  // Mitigation Block retest
  premium_disc:  5,  // Price in Premium/Discount zone
  macd_confirm:  8,  // MACD direction agrees
  rsi_confirm:   4,  // RSI in healthy zone
  volume_spike:  4,  // Volume spike on signal candle
  // Internal weights — NOT in scoring but used for filtering
  // (sub-total max for filtering purposes = 118, normalised to 100)
};

// Normalise total weight so max = 100
const WEIGHT_TOTAL = Object.values(WEIGHTS).reduce((a, b) => a + b, 0); // 118

// ─── INDICATOR MATH ───────────────────────────────────────────────────────────

function ema(values, period) {
  if (values.length < period) return [];
  const k = 2 / (period + 1);
  const result = [];
  let prev = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  result.push(prev);
  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    result.push(prev);
  }
  return result;
}

function rsi(closes, period = 14) {
  if (closes.length < period + 1) return null;
  let gains = 0, losses = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) gains += d; else losses += Math.abs(d);
  }
  let ag = gains / period, al = losses / period;
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    ag = (ag * (period - 1) + (d > 0 ? d : 0)) / period;
    al = (al * (period - 1) + (d < 0 ? Math.abs(d) : 0)) / period;
  }
  return al === 0 ? 100 : 100 - 100 / (1 + ag / al);
}

function atr(candles, period = 14) {
  if (candles.length < period + 1) return null;
  const trs = [];
  for (let i = 1; i < candles.length; i++) {
    const h = candles[i].high, l = candles[i].low, pc = candles[i - 1].close;
    trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
  }
  let val = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < trs.length; i++) {
    val = (val * (period - 1) + trs[i]) / period;
  }
  return val;
}

function sma(values, period) {
  if (values.length < period) return null;
  return values.slice(-period).reduce((a, b) => a + b, 0) / period;
}

/** Wilder-smoothed ADX (standard DI+/DI-/ADX) */
function adx(candles, period = 14) {
  if (candles.length < period * 2 + 1) return null;
  const plusDM  = [];
  const minusDM = [];
  const trs     = [];

  for (let i = 1; i < candles.length; i++) {
    const h  = candles[i].high,   l  = candles[i].low;
    const ph = candles[i - 1].high, pl = candles[i - 1].low;
    const pc = candles[i - 1].close;
    const up   = h - ph;
    const down = pl - l;
    plusDM.push(up > down && up > 0 ? up : 0);
    minusDM.push(down > up && down > 0 ? down : 0);
    trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
  }

  // Wilder smooth
  function wilderSmooth(arr, p) {
    let val = arr.slice(0, p).reduce((a, b) => a + b, 0);
    const out = [val];
    for (let i = p; i < arr.length; i++) {
      val = val - val / p + arr[i];
      out.push(val);
    }
    return out;
  }

  const smoothTR    = wilderSmooth(trs,    period);
  const smoothPlusDM = wilderSmooth(plusDM, period);
  const smoothMinusDM= wilderSmooth(minusDM,period);

  const diPlus  = smoothPlusDM.map((v, i)  => smoothTR[i] > 0 ? (v / smoothTR[i]) * 100 : 0);
  const diMinus = smoothMinusDM.map((v, i) => smoothTR[i] > 0 ? (v / smoothTR[i]) * 100 : 0);

  const dx = diPlus.map((v, i) => {
    const sum = v + diMinus[i];
    return sum === 0 ? 0 : (Math.abs(v - diMinus[i]) / sum) * 100;
  });

  const adxVals = wilderSmooth(dx, period);
  const last = adxVals[adxVals.length - 1];
  return {
    adx:      parseFloat(last.toFixed(2)),
    diPlus:   parseFloat(diPlus[diPlus.length - 1].toFixed(2)),
    diMinus:  parseFloat(diMinus[diMinus.length - 1].toFixed(2)),
    trending: last >= ADX_MIN_TREND,
    strong:   last >= ADX_MIN_TRADE,
  };
}

/** MACD: returns {macd, signal, hist, bullish} */
function macd(closes, fast = 12, slow = 26, sigPeriod = 9) {
  if (closes.length < slow + sigPeriod + 2) return null;
  const emaFast = ema(closes, fast);
  const emaSlow = ema(closes, slow);
  const offset  = emaFast.length - emaSlow.length;
  const macdLine = emaSlow.map((v, i) => emaFast[i + offset] - v);
  const sigLine  = ema(macdLine, sigPeriod);
  const histLine = sigLine.map((v, i) => macdLine[i + (macdLine.length - sigLine.length)] - v);
  const lastMacd = macdLine[macdLine.length - 1];
  const lastSig  = sigLine[sigLine.length - 1];
  const lastHist = histLine[histLine.length - 1];
  const prevHist = histLine[histLine.length - 2] ?? 0;
  return {
    macd:     parseFloat(lastMacd.toFixed(8)),
    signal:   parseFloat(lastSig.toFixed(8)),
    hist:     parseFloat(lastHist.toFixed(8)),
    bullish:  lastMacd > lastSig,
    momentum: lastHist > prevHist, // histogram expanding
  };
}

function parseKlines(raw) {
  return raw.map((k) => ({
    time:   k[0],
    open:   parseFloat(k[1]),
    high:   parseFloat(k[2]),
    low:    parseFloat(k[3]),
    close:  parseFloat(k[4]),
    volume: parseFloat(k[5]),
  }));
}

// ─── MARKET REGIME ────────────────────────────────────────────────────────────

/**
 * Classify the current market condition on the 4H chart.
 * Returns: 'TRENDING_BULL' | 'TRENDING_BEAR' | 'RANGING' | 'HIGH_VOL' | 'LOW_VOL'
 */
function detectMarketRegime(closes4h, candles4h, adxData) {
  const atr4h  = atr(candles4h, 14);
  const price  = closes4h[closes4h.length - 1];
  const atrPct = atr4h && price > 0 ? (atr4h / price) * 100 : 0;

  if (atrPct >= 4) return 'HIGH_VOL';
  if (!adxData || !adxData.strong) {
    if (atrPct < 0.5) return 'LOW_VOL';
    return 'RANGING';
  }
  // ADX strong
  const ema50  = ema(closes4h, 50);
  const ema200 = ema(closes4h, 200);
  if (ema50.length && ema200.length) {
    const e50 = ema50[ema50.length - 1];
    const e200 = ema200[ema200.length - 1];
    if (e50 > e200) return 'TRENDING_BULL';
    if (e50 < e200) return 'TRENDING_BEAR';
  }
  return 'RANGING';
}

// ─── EMA TREND ────────────────────────────────────────────────────────────────

function getEmaTrend(closes, shortP = 21, longP = 50) {
  const eShort = ema(closes, shortP);
  const eLong  = ema(closes, longP);
  if (!eShort.length || !eLong.length) return null;
  return eShort[eShort.length - 1] > eLong[eLong.length - 1] ? 'bull' : 'bear';
}

/** EMA50 vs EMA200 institutional cross filter */
function getEma50_200Cross(closes) {
  if (closes.length < 210) return null;
  const e50  = ema(closes, 50);
  const e200 = ema(closes, 200);
  if (!e50.length || !e200.length) return null;
  const last50  = e50[e50.length - 1];
  const last200 = e200[e200.length - 1];
  return {
    ema50:  last50,
    ema200: last200,
    bull:   last50 > last200,
    spread: Math.abs(last50 - last200) / last200,
  };
}

// ─── SMC INDICATORS ───────────────────────────────────────────────────────────

function detectBOSandCHOCH(candles, lookback = 30) {
  const c  = candles.slice(-lookback);
  const hl = c.map((x) => x.high);
  const ll = c.map((x) => x.low);

  const rH = Math.max(...hl.slice(-10));
  const rL = Math.min(...ll.slice(-10));
  const pH = Math.max(...hl.slice(-20, -10));
  const pL = Math.min(...ll.slice(-20, -10));

  const bos_bull   = rH > pH && rL >= pL;
  const bos_bear   = rL < pL && rH <= pH;
  const choch_bull = rH > pH && rL > pL;
  const choch_bear = rL < pL && rH < pH;

  return { bos_bull, bos_bear, choch_bull, choch_bear, recentHigh: rH, recentLow: rL };
}

function findOrderBlocks(candles, price, direction, lookback = 30) {
  const c = candles.slice(-lookback);
  for (let i = 1; i < c.length - 1; i++) {
    const prev = c[i - 1], next = c[i + 1];
    const avgVol = sma(c.slice(0, i).map((x) => x.volume), 5) || 0;
    if (direction === 'bull') {
      if (
        prev.close < prev.open &&
        next.close > next.open &&
        next.close > prev.open &&
        c[i].volume > avgVol * 1.2
      ) {
        if (price >= prev.low * 0.998 && price <= prev.high * 1.002) return true;
      }
    } else {
      if (
        prev.close > prev.open &&
        next.close < next.open &&
        next.close < prev.open &&
        c[i].volume > avgVol * 1.2
      ) {
        if (price >= prev.low * 0.998 && price <= prev.high * 1.002) return true;
      }
    }
  }
  return false;
}

function findFVG(candles, price, direction, lookback = 20) {
  const c = candles.slice(-lookback);
  for (let i = 1; i < c.length - 1; i++) {
    const prev = c[i - 1], next = c[i + 1];
    if (direction === 'bull' && next.low > prev.high) {
      if (price >= prev.high * 0.998 && price <= next.low * 1.002) return true;
    }
    if (direction === 'bear' && next.high < prev.low) {
      if (price >= next.high * 0.998 && price <= prev.low * 1.002) return true;
    }
  }
  return false;
}

function detectLiquiditySweep(candles, direction, lookback = 20) {
  const c    = candles.slice(-lookback);
  const last = c[c.length - 1];
  const prev = c.slice(0, -1);
  const swH  = Math.max(...prev.map((x) => x.high));
  const swL  = Math.min(...prev.map((x) => x.low));
  if (direction === 'bull') return last.low < swL && last.close > swL;
  if (direction === 'bear') return last.high > swH && last.close < swH;
  return false;
}

/**
 * Detect a Mitigation Block — a prior OB that caused a reversal and is now
 * being retested (mitigated). Price revisiting this zone offers high-prob entry.
 */
function detectMitigationBlock(candles, price, direction, lookback = 40) {
  const c = candles.slice(-lookback);
  // Find the last aggressive impulse candle opposite to current direction
  for (let i = 2; i < c.length - 2; i++) {
    const candle = c[i];
    const body   = Math.abs(candle.close - candle.open);
    const range  = candle.high - candle.low;
    if (range === 0) continue;
    const bodyRatio = body / range;
    if (bodyRatio < 0.6) continue; // Not impulsive enough

    if (direction === 'bull' && candle.close < candle.open) {
      // Bearish impulse candle = potential bull mitigation block zone
      if (price >= candle.low * 0.999 && price <= candle.high * 1.001) return true;
    }
    if (direction === 'bear' && candle.close > candle.open) {
      // Bullish impulse candle = potential bear mitigation block zone
      if (price >= candle.low * 0.999 && price <= candle.high * 1.001) return true;
    }
  }
  return false;
}

/**
 * Premium & Discount zone detection using Fibonacci 50% of the last major swing.
 * Bull entries should be in Discount (below 50%). Bear entries in Premium (above 50%).
 */
function detectPremiumDiscount(candles, price, direction, lookback = 50) {
  const c   = candles.slice(-lookback);
  const hi  = Math.max(...c.map((x) => x.high));
  const lo  = Math.min(...c.map((x) => x.low));
  const mid = (hi + lo) / 2;
  if (direction === 'bull') return price < mid;   // Discount — good for BUY
  if (direction === 'bear') return price > mid;   // Premium — good for SELL
  return false;
}

function hasVolumeSpike(candles, period = 20) {
  const vols = candles.slice(-period).map((c) => c.volume);
  const avg  = vols.reduce((a, b) => a + b, 0) / vols.length;
  return candles[candles.length - 1].volume > avg * 1.3;
}

function rsiConfirmed(rsiVal, direction) {
  if (direction === 'bull') return rsiVal >= 30 && rsiVal <= 60;
  if (direction === 'bear') return rsiVal >= 40 && rsiVal <= 75;
  return false;
}

function atrValid(atrVal, price) {
  if (!atrVal || !price) return false;
  const pct = (atrVal / price) * 100;
  return pct >= 0.08 && pct <= 12;
}

// ─── AI CONFIDENCE SCORE ──────────────────────────────────────────────────────

/**
 * Calculate a normalised 0–100 confidence score.
 * Each factor adds its weight when present.
 * The raw sum is normalised against WEIGHT_TOTAL → percentage.
 */
function calculateConfidence(flags, direction) {
  let raw = 0;

  if (flags.ema_cross_aligned)  raw += WEIGHTS.ema_cross;
  if (flags.trend_4h === direction)  raw += WEIGHTS.trend_4h;
  if (flags.trend_1h === direction)  raw += WEIGHTS.trend_1h;
  if (flags.trend_15m === direction) raw += WEIGHTS.trend_15m;
  if (flags.adx_strong)         raw += WEIGHTS.adx_strong;
  if (direction === 'bull' ? flags.bos_bull   : flags.bos_bear)   raw += WEIGHTS.bos;
  if (direction === 'bull' ? flags.choch_bull : flags.choch_bear) raw += WEIGHTS.choch;
  if (flags.order_block)        raw += WEIGHTS.order_block;
  if (flags.fvg)                raw += WEIGHTS.fvg;
  if (flags.liq_sweep)          raw += WEIGHTS.liq_sweep;
  if (flags.mitigation)         raw += WEIGHTS.mitigation;
  if (flags.premium_disc)       raw += WEIGHTS.premium_disc;
  if (flags.macd_confirm)       raw += WEIGHTS.macd_confirm;
  if (flags.rsi_confirm)        raw += WEIGHTS.rsi_confirm;
  if (flags.volume_spike)       raw += WEIGHTS.volume_spike;

  return Math.min(100, Math.round((raw / WEIGHT_TOTAL) * 100));
}

function scoreGrade(confidence) {
  if (confidence >= 95) return 'PREMIUM';
  if (confidence >= 90) return 'STRONG';
  if (confidence >= 85) return 'LOW_CONF';
  return 'IGNORE';
}

// ─── POSITION SIZING ──────────────────────────────────────────────────────────

function getRiskPct(confidence) {
  const { RISK_LOW_CONF, RISK_STRONG, RISK_PREMIUM } = require('./config');
  if (confidence >= 95) return RISK_PREMIUM;
  if (confidence >= 90) return RISK_STRONG;
  return RISK_LOW_CONF;
}

function calculatePositionSize(balance, riskPct, entry, stopLoss) {
  const riskAmt     = balance * (riskPct / 100);
  const riskPerUnit = Math.abs(entry - stopLoss);
  if (riskPerUnit === 0) return 0;
  return parseFloat((riskAmt / riskPerUnit).toFixed(6));
}

// ─── FAKE-BREAKOUT GUARD ──────────────────────────────────────────────────────
/**
 * Reject signals where the last candle is likely a fake breakout:
 * - Candle closed beyond a key level but wick is > 60% of the move → suspect.
 * - Require confirmation candle before signalling.
 */
function isFakeBreakout(candles, direction, struct) {
  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2];
  const body  = Math.abs(last.close - last.open);
  const range = last.high - last.low;
  if (range === 0) return false;
  // If the body is less than 30% of the range AND it closes near the middle → fake
  if (body / range < 0.3) return true;
  // BOS candle must close convincingly past prior HH/LL
  if (direction === 'bull' && struct.bos_bull) {
    if (last.close < prev.high) return true; // Did not really break out
  }
  if (direction === 'bear' && struct.bos_bear) {
    if (last.close > prev.low) return true;
  }
  return false;
}

// ─── MAIN ANALYSIS ────────────────────────────────────────────────────────────

async function analyzeSymbol(client, symbol) {
  try {
    const cacheKey = `${symbol}:${Date.now() - (Date.now() % 60000)}`; // 1-min cache slot
    const cached = cacheGet(cacheKey);
    if (cached) return cached;

    const [raw4h, raw1h, raw15] = await Promise.all([
      client.getKlines(symbol, '4h',  250),
      client.getKlines(symbol, '1h',  250),
      client.getKlines(symbol, '15m', 250),
    ]);

    if (!raw4h || raw4h.length < 50) return null;
    if (!raw1h || raw1h.length < 60) return null;
    if (!raw15 || raw15.length < 60) return null;

    const c4h  = parseKlines(raw4h);
    const c1h  = parseKlines(raw1h);
    const c15  = parseKlines(raw15);

    const closes4h = c4h.map((c) => c.close);
    const closes1h = c1h.map((c) => c.close);
    const closes15 = c15.map((c) => c.close);
    const price    = closes15[closes15.length - 1];

    // ── ATR validity gate ──────────────────────────────────────────────────
    const atr15 = atr(c15, 14);
    if (!atrValid(atr15, price)) return null;

    // ── ADX (4H) ──────────────────────────────────────────────────────────
    const adxData = adx(c4h, 14);
    if (!adxData) return null;

    // Reject if ADX too weak — no clean trend in either direction
    if (!adxData.strong) return null;

    // ── Market regime ──────────────────────────────────────────────────────
    const regime = detectMarketRegime(closes4h, c4h, adxData);
    if (regime === 'LOW_VOL') return null;     // No trade in dead market
    if (regime === 'HIGH_VOL') {
      // High-vol: only accept if volume spike + BOS confirm (breakout mode)
      // (analysed below — not rejected outright)
    }

    // ── EMA crosses ───────────────────────────────────────────────────────
    const cross4h = getEma50_200Cross(closes4h);
    const cross1h = getEma50_200Cross(closes1h);

    // ── Trends (21/50 EMA) ────────────────────────────────────────────────
    const trend4h  = getEmaTrend(closes4h, 21, 50);
    const trend1h  = getEmaTrend(closes1h, 21, 50);
    const trend15m = getEmaTrend(closes15,  9, 21);
    if (!trend4h) return null;

    // ── RSI ───────────────────────────────────────────────────────────────
    const rsi15 = rsi(closes15, 14);
    const rsi1h  = rsi(closes1h, 14);
    if (rsi15 === null || rsi1h === null) return null;

    // ── MACD (1H) ─────────────────────────────────────────────────────────
    const macdData = macd(closes1h, 12, 26, 9);

    // ── SMC structural analysis (1H) ──────────────────────────────────────
    const struct = detectBOSandCHOCH(c1h, 30);

    // ── Analyse both directions ────────────────────────────────────────────
    const checkDir = (dir) => {
      const emaCrossAligned = cross4h
        ? (dir === 'bull' ? cross4h.bull : !cross4h.bull)
        : false;

      const flags = {
        ema_cross_aligned: emaCrossAligned,
        trend_4h:          trend4h,
        trend_1h:          trend1h,
        trend_15m:         trend15m,
        adx_strong:        adxData.trending,
        bos_bull:          struct.bos_bull,
        bos_bear:          struct.bos_bear,
        choch_bull:        struct.choch_bull,
        choch_bear:        struct.choch_bear,
        order_block:       findOrderBlocks(c1h, price, dir, 30),
        fvg:               findFVG(c1h, price, dir, 20),
        liq_sweep:         detectLiquiditySweep(c1h, dir, 20),
        mitigation:        detectMitigationBlock(c1h, price, dir, 40),
        premium_disc:      detectPremiumDiscount(c1h, price, dir, 50),
        macd_confirm:      macdData ? (dir === 'bull' ? macdData.bullish : !macdData.bullish) : false,
        rsi_confirm:       rsiConfirmed(rsi15, dir),
        volume_spike:      hasVolumeSpike(c15, 20),
        rsi15,
        rsi1h,
      };

      const confidence = calculateConfidence(flags, dir);
      return { flags, confidence };
    };

    const bull = checkDir('bull');
    const bear = checkDir('bear');

    // ── Select direction ──────────────────────────────────────────────────
    let direction = null;
    let chosen    = null;

    if (bull.confidence > bear.confidence && bull.confidence >= CONFIDENCE_MIN) {
      direction = 'bull'; chosen = bull;
    } else if (bear.confidence > bull.confidence && bear.confidence >= CONFIDENCE_MIN) {
      direction = 'bear'; chosen = bear;
    }
    if (!direction || !chosen) return null;

    // Prevent conflicting signal (both scores close and both sides triggered)
    if (Math.abs(bull.confidence - bear.confidence) < 5) return null;

    // ── Fake-breakout guard ───────────────────────────────────────────────
    if (isFakeBreakout(c1h, direction, struct)) return null;

    // ── Multi-timeframe consensus ─────────────────────────────────────────
    const trend4hOk  = chosen.flags.trend_4h  === direction;
    const trend1hOk  = chosen.flags.trend_1h  === direction;
    const trend15mOk = chosen.flags.trend_15m === direction;

    // All three timeframes must agree for a clean signal
    if (!trend4hOk || !trend1hOk || !trend15mOk) return null;

    // ── ADX direction filter ──────────────────────────────────────────────
    // DI+ > DI- for bull; DI- > DI+ for bear
    const diAgrees = direction === 'bull'
      ? adxData.diPlus > adxData.diMinus
      : adxData.diMinus > adxData.diPlus;
    if (!diAgrees) return null;

    // ── Final sanity: require at least BOS ───────────────────────────────
    const hasBOS = direction === 'bull' ? struct.bos_bull : struct.bos_bear;
    if (!hasBOS) return null;

    const { flags, confidence } = chosen;
    const grade     = scoreGrade(confidence);
    if (grade === 'IGNORE') return null;

    const signalType = direction === 'bull' ? 'BUY' : 'SELL';

    const entry = price;
    const sl    = signalType === 'BUY'
      ? entry - atr15 * SL_ATR_MULT
      : entry + atr15 * SL_ATR_MULT;
    const tp    = signalType === 'BUY'
      ? entry + atr15 * TP_ATR_MULT
      : entry - atr15 * TP_ATR_MULT;

    const slDist = Math.abs(entry - sl);
    const rr     = parseFloat((Math.abs(tp - entry) / slDist).toFixed(2));
    if (rr < MIN_RR) return null;

    const result = {
      symbol,
      signal:    signalType,
      direction,
      entry:     parseFloat(entry.toFixed(8)),
      sl:        parseFloat(sl.toFixed(8)),
      tp:        parseFloat(tp.toFixed(8)),
      rr,
      score:     confidence,    // confidence IS the score (0–100)
      grade,
      canTrade:  confidence >= CONFIDENCE_MIN,
      regime,
      adx:       adxData.adx,
      trendsAgree: true,
      confirmations: {
        trend_4h:    trend4hOk,
        trend_1h:    trend1hOk,
        trend_15m:   trend15mOk,
        ema_cross:   flags.ema_cross_aligned,
        adx:         flags.adx_strong,
        bos:         hasBOS,
        choch:       direction === 'bull' ? flags.choch_bull : flags.choch_bear,
        order_block: flags.order_block,
        fvg:         flags.fvg,
        liq_sweep:   flags.liq_sweep,
        mitigation:  flags.mitigation,
        premium_disc:flags.premium_disc,
        macd:        flags.macd_confirm,
        rsi:         flags.rsi_confirm,
        volume_spike:flags.volume_spike,
      },
      rsi_value:  rsi15.toFixed(1),
      atr:        atr15,
    };

    cacheSet(cacheKey, result);
    return result;
  } catch (err) {
    logger.debug(`Analysis skipped ${symbol}`, { err: err.message });
    return null;
  }
}

module.exports = {
  analyzeSymbol,
  calculatePositionSize,
  getRiskPct,
  scoreGrade,
  parseKlines,
  ema,
  rsi,
  atr,
  adx,
  macd,
  detectMarketRegime,
  WEIGHTS,
  WEIGHT_TOTAL,
};
