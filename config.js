'use strict';

require('dotenv').config();

// ─── BOT CONFIGURATION ────────────────────────────────────────────────────────
const config = {
  bot: {
    token:       process.env.BOT_TOKEN       || '',
    adminChatId: process.env.ADMIN_CHAT_ID   || '',
    channelId:   process.env.CHANNEL_ID      || '',
  },
};

// ─── TRADING CONSTANTS ────────────────────────────────────────────────────────

// AI Confidence Engine thresholds (0–100)
const CONFIDENCE_MIN    = 90;   // Minimum confidence to signal
const CONFIDENCE_STRONG = 95;   // Threshold for premium risk

// Signal grade score aliases (same values — named for clarity in log messages)
const SCORE_MIN_TRADE   = CONFIDENCE_MIN;
const SCORE_PREMIUM     = CONFIDENCE_STRONG;
const SCORE_STRONG      = 90;
const SCORE_LOW_CONF    = 85;

// ADX filter thresholds
const ADX_MIN_TREND  = 25;  // ADX ≥ 25 → strong trend (full weight in confidence)
const ADX_MIN_TRADE  = 20;  // ADX < 20 → reject signal

// Risk per trade (% of free balance)
const RISK_LOW_CONF  = 1.0;   // 90–94 confidence
const RISK_STRONG    = 1.5;   // 90–94 confidence (same tier, alias)
const RISK_PREMIUM   = 2.0;   // ≥ 95 confidence

// ATR multipliers
const SL_ATR_MULT = 1.5;
const TP_ATR_MULT = 3.0;

// Minimum reward-to-risk
const MIN_RR = 1.5;

// Trade management
const MAX_ACTIVE_TRADES = 5;

// Daily protection
const DAILY_WIN_TARGET  = 5;   // Pause after 5 wins/day
const DAILY_MAX_LOSSES  = 3;   // Pause after 3 losses/day (no recovery mode)

// Scanner
const SCAN_INTERVAL      = 300;    // seconds between market scans (default 5 min)
const MIN_SPOT_VOLUME    = 1_000_000;   // USDT 24h volume
const MIN_FUTURES_VOLUME = 5_000_000;   // USDT 24h volume

// Monitor
const MONITOR_INTERVAL_MS = 25_000;  // ms between trade monitor cycles

// Signal deduplication
const SIGNAL_COOLDOWN_MS    = 4 * 60 * 60 * 1000;  // 4 hours per pair
const SIGNAL_PRICE_BAND_PCT = 0.5;                  // % price band for duplicate detection

module.exports = {
  config,
  // Confidence / scoring
  CONFIDENCE_MIN,
  CONFIDENCE_STRONG,
  SCORE_MIN_TRADE,
  SCORE_PREMIUM,
  SCORE_STRONG,
  SCORE_LOW_CONF,
  // ADX
  ADX_MIN_TREND,
  ADX_MIN_TRADE,
  // Risk
  RISK_LOW_CONF,
  RISK_STRONG,
  RISK_PREMIUM,
  // ATR / RR
  SL_ATR_MULT,
  TP_ATR_MULT,
  MIN_RR,
  // Limits
  MAX_ACTIVE_TRADES,
  DAILY_WIN_TARGET,
  DAILY_MAX_LOSSES,
  // Scanner
  SCAN_INTERVAL,
  MIN_SPOT_VOLUME,
  MIN_FUTURES_VOLUME,
  MONITOR_INTERVAL_MS,
  // Dedup
  SIGNAL_COOLDOWN_MS,
  SIGNAL_PRICE_BAND_PCT,
};
