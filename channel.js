'use strict';

/**
 * channel.js — Telegram channel signal broadcaster.
 * Posts signals to a dedicated channel and edits them when trades close.
 */

const db     = require('./database');
const logger = require('./logger');

let _bot = null;

function setBot(bot) { _bot = bot; }

function channelId() {
  const { config } = require('./config');
  return config.bot.channelId || null;
}

function row(label, ok) { return `${ok ? '✅' : '❌'} ${label}`; }

function buildChannelSignalText(signal, profitPct = null, status = 'ACTIVE') {
  const isBuy  = signal.signal === 'BUY';
  const e      = isBuy ? '🟢' : '🔴';
  const grade  = signal.grade === 'PREMIUM' ? '🚀 PREMIUM' : '💎 STRONG';
  const c      = signal.confirmations || {};
  const statusMap = { ACTIVE: '🟢 ACTIVE', WIN: '✅ WIN', LOSS: '❌ LOSS', BREAKEVEN: '⚖️ BREAKEVEN' };
  const profitLine = profitPct !== null
    ? (profitPct >= 0 ? `\n💰 Profit: <b>+${profitPct.toFixed(2)}%</b>` : `\n🔻 Loss: <b>${profitPct.toFixed(2)}%</b>`)
    : '';
  const regimeLine = signal.regime
    ? `\n📈 Regime: <b>${signal.regime.replace('_', ' ')}</b>  ADX: <b>${(signal.adx || 0).toFixed(1)}</b>`
    : '';

  return (
    `${e} <b>${grade} ${signal.signal} SIGNAL</b>\n\n` +
    `📊 <b>${signal.symbol}</b>  |  Confidence: <b>${signal.score}/100</b>${regimeLine}\n\n` +
    `📍 Entry: <code>${signal.entry}</code>\n` +
    `🛡 SL: <code>${signal.sl}</code>\n` +
    `🎯 TP: <code>${signal.tp || '—'}</code>\n` +
    `⚖️ RR: <b>1:${signal.rr}</b>\n\n` +
    `✨ <b>Confirmations:</b>\n` +
    `${row('4H Trend',       c.trend_4h)}\n` +
    `${row('1H Trend',       c.trend_1h)}\n` +
    `${row('15M Trend',      c.trend_15m)}\n` +
    `${row('EMA 50/200',     c.ema_cross)}\n` +
    `${row('ADX Trending',   c.adx)}\n` +
    `${row('BOS',            c.bos)}\n` +
    `${row('CHOCH',          c.choch)}\n` +
    `${row('Order Block',    c.order_block)}\n` +
    `${row('FVG',            c.fvg)}\n` +
    `${row('Liq. Sweep',     c.liq_sweep)}\n` +
    `${row('MACD',           c.macd)}\n` +
    `${row('RSI',            c.rsi)}\n` +
    `${row('Volume Spike',   c.volume_spike)}\n\n` +
    `📈 Status: ${statusMap[status] || statusMap.ACTIVE}` + profitLine
  );
}

async function postSignalToChannel(signal) {
  const cid = channelId();
  if (!_bot || !cid) return;
  try {
    const text = buildChannelSignalText(signal);
    const msg  = await _bot.telegram.sendMessage(cid, text, { parse_mode: 'HTML' });
    if (msg) {
      await db.signals.update(signal.signal_id, { channel_msg_id: msg.message_id });
    }
    logger.info(`[CHANNEL-POST] ${signal.symbol} ${signal.signal} score:${signal.score}`);
  } catch (err) {
    logger.warn('[CHANNEL-POST-FAIL]', { err: err.message });
  }
}

async function closeChannelSignal(signal, result) {
  const cid = channelId();
  if (!_bot || !cid) return;
  const fresh = db.signals.findById(signal.signal_id);
  if (!fresh?.channel_msg_id) return;
  try {
    const label  = result.result_label || (result.profit > 0 ? 'WIN' : result.profit === 0 ? 'BREAKEVEN' : 'LOSS');
    const pnlPct = result.profitPct || 0;
    const text   = buildChannelSignalText(fresh, pnlPct, label);
    await _bot.telegram.editMessageText(cid, fresh.channel_msg_id, null, text, { parse_mode: 'HTML' });
    await db.signals.update(signal.signal_id, { status: 'closed', close_result: label, closed_at: new Date().toISOString() });
  } catch (err) {
    if (!err.message?.includes('not modified')) {
      logger.debug('[CHANNEL-CLOSE-FAIL]', { err: err.message });
    }
  }
}

async function updateChannelSignalPnl(signal, pnlPct) {
  const cid = channelId();
  if (!_bot || !cid) return;
  const fresh = db.signals.findById(signal.signal_id);
  if (!fresh?.channel_msg_id) return;
  try {
    const text = buildChannelSignalText(fresh, pnlPct, 'ACTIVE');
    await _bot.telegram.editMessageText(cid, fresh.channel_msg_id, null, text, { parse_mode: 'HTML' });
  } catch (err) {
    if (!err.message?.includes('not modified')) {
      logger.debug('[CHANNEL-PNL-UPDATE-FAIL]', { err: err.message });
    }
  }
}

module.exports = { setBot, postSignalToChannel, closeChannelSignal, updateChannelSignalPnl };
