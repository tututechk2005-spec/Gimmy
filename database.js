'use strict';

/**
 * database.js — In-memory + JSON-file persistence layer.
 *
 * Schema note: the `recovery_mode` field is kept in the user record for
 * backward-compatibility with existing data. No code in the upgraded bot
 * ever sets it to `true`.
 */

const fs   = require('fs');
const path = require('path');
const { v4: uuid } = require('uuid');
const logger = require('./logger');

const DATA_DIR  = process.env.DATA_DIR  || path.join(__dirname, 'data');
const USERS_FILE    = path.join(DATA_DIR, 'users.json');
const TRADES_FILE   = path.join(DATA_DIR, 'trades.json');
const SIGNALS_FILE  = path.join(DATA_DIR, 'signals.json');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');

const SIGNAL_COOLDOWN_MS    = parseInt(process.env.SIGNAL_COOLDOWN_MS)    || 4 * 60 * 60 * 1000; // 4h
const SIGNAL_PRICE_BAND_PCT = parseFloat(process.env.SIGNAL_PRICE_BAND_PCT) || 0.5; // 0.5%

// ─── ENSURE DATA DIR ──────────────────────────────────────────────────────────
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

// ─── HELPERS ─────────────────────────────────────────────────────────────────
function readJson(file, fallback = []) {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(file, data) {
  try {
    fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
  } catch (err) {
    logger.error('[DB-WRITE-ERR]', { file, err: err.message });
  }
}

// ─── IN-MEMORY STORES ─────────────────────────────────────────────────────────
let _users    = readJson(USERS_FILE,    []);
let _trades   = readJson(TRADES_FILE,   []);
let _signals  = readJson(SIGNALS_FILE,  []);
let _settings = readJson(SETTINGS_FILE, {});

// ─── PERSIST DEBOUNCE ─────────────────────────────────────────────────────────
const _dirty  = { users: false, trades: false, signals: false, settings: false };
let   _flushTimer = null;

function markDirty(store) {
  _dirty[store] = true;
  if (!_flushTimer) {
    _flushTimer = setTimeout(() => {
      _flushTimer = null;
      if (_dirty.users)    { writeJson(USERS_FILE,    _users);    _dirty.users    = false; }
      if (_dirty.trades)   { writeJson(TRADES_FILE,   _trades);   _dirty.trades   = false; }
      if (_dirty.signals)  { writeJson(SIGNALS_FILE,  _signals);  _dirty.signals  = false; }
      if (_dirty.settings) { writeJson(SETTINGS_FILE, _settings); _dirty.settings = false; }
    }, 1500);
  }
}

// ─── DATE HELPERS ─────────────────────────────────────────────────────────────
function startOf(unit) {
  const d = new Date();
  if (unit === 'day')   return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())).toISOString();
  if (unit === 'week') {
    const day = d.getUTCDay(); // 0=Sun
    return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day)).toISOString();
  }
  if (unit === 'month') return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString();
  return null;
}

function periodStats(trades, since) {
  const relevant = trades.filter((t) => t.status === 'closed' && t.close_time && t.close_time >= since);
  const wins      = relevant.filter((t) => t.result === 'WIN');
  const losses    = relevant.filter((t) => t.result === 'LOSS');
  const breakeven = relevant.filter((t) => t.result === 'BREAKEVEN');
  const pnl       = relevant.reduce((s, t) => s + (t.profit || 0), 0);
  return { total: relevant.length, wins: wins.length, losses: losses.length, breakeven: breakeven.length, pnl: parseFloat(pnl.toFixed(4)) };
}

// ─── USERS ────────────────────────────────────────────────────────────────────
const users = {
  getAll()       { return [..._users]; },
  findById(id)   { return _users.find((u) => String(u.telegram_id) === String(id)) || null; },
  count()        { return _users.length; },
  countPremium() { return _users.filter((u) => u.subscription === 'active').length; },

  async create(data) {
    const user = {
      telegram_id:          String(data.telegram_id),
      username:             data.username   || '',
      first_name:           data.first_name || '',
      last_name:            data.last_name  || '',
      join_date:            data.join_date  || new Date().toISOString(),
      subscription:         'inactive',
      plan:                 null,
      subscription_expiry:  null,
      api_key:              null,
      api_secret:           null,
      api_key_pending:      null,
      market_type:          null,
      testnet:              false,
      auto_trading:         false,
      trading_paused:       false,
      banned:               false,
      banned_reason:        null,
      balance:              0,
      available_balance:    0,
      margin_balance:       0,
      unrealized_pnl:       0,
      today_pnl:            0,
      weekly_pnl:           0,
      total_trades:         0,
      spot_trades:          0,
      futures_trades:       0,
      active_trades:        0,
      wins:                 0,
      losses:               0,
      breakeven:            0,
      win_rate:             0,
      consecutive_wins:     0,
      consecutive_losses:   0,
      total_profit:         0,
      total_loss:           0,
      net_pnl:              0,
      avg_win:              0,
      avg_loss:             0,
      daily_wins:           0,
      daily_losses:         0,
      daily_reset_date:     null,
      referral_code:        uuid().slice(0, 8).toUpperCase(),
      referral_by:          null,
      referral_count:       0,
      last_binance_sync:    null,
      // Kept for backward-compatibility — never set to true by this bot
      recovery_mode:        false,
    };
    _users.push(user);
    markDirty('users');
    return user;
  },

  async update(id, patch) {
    const idx = _users.findIndex((u) => String(u.telegram_id) === String(id));
    if (idx === -1) return null;
    _users[idx] = { ..._users[idx], ...patch };
    markDirty('users');
    return _users[idx];
  },

  async resetDailyIfNeeded(id) {
    const user  = this.findById(id);
    if (!user) return;
    const today = new Date().toISOString().split('T')[0];
    if (user.daily_reset_date !== today) {
      await this.update(id, {
        daily_wins:     0,
        daily_losses:   0,
        trading_paused: false,
        daily_reset_date: today,
        today_pnl:      0,
      });
    }
  },
};

// ─── TRADES ───────────────────────────────────────────────────────────────────
const trades = {
  getAll()           { return [..._trades]; },
  findById(id)       { return _trades.find((t) => t.trade_id === id) || null; },
  forUser(uid)       { return _trades.filter((t) => String(t.user_id) === String(uid)); },
  openForUser(uid)   { return _trades.filter((t) => String(t.user_id) === String(uid) && t.status === 'open'); },
  countOpen()        { return _trades.filter((t) => t.status === 'open').length; },
  countBreakeven(uid){ return _trades.filter((t) => String(t.user_id) === String(uid) && t.result === 'BREAKEVEN').length; },

  findOpenBySymbolSide(uid, symbol, side) {
    return _trades.find(
      (t) => String(t.user_id) === String(uid) && t.symbol === symbol && t.side === side && t.status === 'open'
    ) || null;
  },

  todayStats()  { return periodStats(_trades, startOf('day')); },
  weekStats()   { return periodStats(_trades, startOf('week')); },
  monthStats()  { return periodStats(_trades, startOf('month')); },

  async create(data) {
    const trade = {
      trade_id:          uuid(),
      user_id:           String(data.user_id),
      market_type:       data.market_type || 'spot',
      symbol:            data.symbol,
      side:              data.side,
      entry:             data.entry,
      sl:                data.sl         || null,
      tp:                data.tp         || null,
      quantity:          data.quantity,
      leverage:          data.leverage   || 1,
      margin_used:       data.margin_used|| 0,
      risk_pct:          data.risk_pct   || 1,
      score:             data.score      || 0,
      signal_id:         data.signal_id  || '',
      order_id:          data.order_id   || '',
      sl_order_id:       data.sl_order_id|| '',
      tp_order_id:       data.tp_order_id|| '',
      status:            'open',
      result:            null,
      profit:            0,
      profit_pct:        0,
      current_price:     data.entry,
      liquidation_price: data.liquidation_price || null,
      trailing_stop:     null,
      open_time:         data.open_time  || new Date().toISOString(),
      close_time:        null,
      close_price:       null,
      close_reason:      null,
      imported:          data.imported   || false,
      notified:          false,
      user_message_ids:  {},
    };
    _trades.push(trade);
    markDirty('trades');
    return trade;
  },

  async update(id, patch) {
    const idx = _trades.findIndex((t) => t.trade_id === id);
    if (idx === -1) return null;
    _trades[idx] = { ..._trades[idx], ...patch };
    markDirty('trades');
    return _trades[idx];
  },

  async upsertImported(data) {
    const existing = _trades.find(
      (t) => String(t.user_id) === String(data.user_id) &&
             t.symbol === data.symbol &&
             t.side   === data.side   &&
             t.status === 'open'
    );
    if (existing) {
      await this.update(existing.trade_id, {
        current_price:     data.current_price,
        profit:            data.profit,
        profit_pct:        data.profit_pct,
        liquidation_price: data.liquidation_price,
        margin_used:       data.margin_used,
        leverage:          data.leverage,
      });
      return { created: false, trade: existing };
    }
    const trade = await this.create({ ...data, status: 'open' });
    return { created: true, trade };
  },
};

// ─── SIGNALS ──────────────────────────────────────────────────────────────────
const signals = {
  getAll()      { return [..._signals]; },
  findById(id)  { return _signals.find((s) => s.signal_id === id) || null; },
  todayCount()  { return _signals.filter((s) => s.created_at >= startOf('day')).length; },

  findActiveDuplicate(symbol, signalType, marketType, price) {
    const now    = Date.now();
    const band   = price * (SIGNAL_PRICE_BAND_PCT / 100);
    const recent = _signals.filter(
      (s) =>
        s.symbol      === symbol      &&
        s.signal      === signalType  &&
        s.market_type === marketType  &&
        s.status      !== 'cancelled'
    );

    for (const sig of recent) {
      const age = now - new Date(sig.created_at).getTime();
      if (age < SIGNAL_COOLDOWN_MS) {
        return { duplicate: true, reason: `COOLDOWN_${Math.round(age / 60000)}min` };
      }
      if (Math.abs(sig.entry - price) < band) {
        return { duplicate: true, reason: 'PRICE_TOO_CLOSE' };
      }
    }
    return { duplicate: false };
  },

  async create(data) {
    const signal = {
      signal_id:      uuid(),
      symbol:         data.symbol,
      signal:         data.signal,
      direction:      data.direction,
      market_type:    data.market_type || 'spot',
      entry:          data.entry,
      sl:             data.sl,
      tp:             data.tp,
      rr:             data.rr,
      score:          data.score,
      grade:          data.grade,
      regime:         data.regime    || null,
      adx:            data.adx       || null,
      atr:            data.atr       || null,
      rsi_value:      data.rsi_value || null,
      confirmations:  data.confirmations || {},
      status:         'active',
      channel_msg_id: null,
      created_at:     new Date().toISOString(),
      closed_at:      null,
      close_result:   null,
    };
    _signals.push(signal);
    markDirty('signals');
    return signal;
  },

  async update(id, patch) {
    const idx = _signals.findIndex((s) => s.signal_id === id);
    if (idx === -1) return null;
    _signals[idx] = { ..._signals[idx], ...patch };
    markDirty('signals');
    return _signals[idx];
  },
};

// ─── SETTINGS ─────────────────────────────────────────────────────────────────
const settings = {
  get()    { return { ..._settings }; },
  async update(patch) {
    _settings = { ..._settings, ...patch };
    markDirty('settings');
    return _settings;
  },
};

// ─── MAINTENANCE ──────────────────────────────────────────────────────────────
async function cleanOrphansAndDuplicates() {
  let removed = 0;

  // Remove duplicate open trades (same user/symbol/side)
  const seen = new Set();
  const cleaned = [];
  for (const t of _trades) {
    if (t.status !== 'open') { cleaned.push(t); continue; }
    const key = `${t.user_id}:${t.symbol}:${t.side}`;
    if (seen.has(key)) {
      removed++;
      logger.info(`[DB-CLEAN] Duplicate removed: ${key}`);
    } else {
      seen.add(key);
      cleaned.push(t);
    }
  }
  _trades = cleaned;

  // Remove stale open trades older than 7 days (likely orphaned)
  const cutoff = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
  _trades = _trades.map((t) => {
    if (t.status === 'open' && t.open_time && t.open_time < cutoff && !t.imported) {
      removed++;
      return { ...t, status: 'closed', close_reason: 'ORPHAN_CLEANUP', close_time: new Date().toISOString() };
    }
    return t;
  });

  if (removed) markDirty('trades');
  logger.info(`[DB-CLEAN] Cleaned ${removed} record(s)`);
  return removed;
}

module.exports = { users, trades, signals, settings, cleanOrphansAndDuplicates };
