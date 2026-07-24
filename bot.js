'use strict';

const { Telegraf, Markup, session } = require('telegraf');
const db           = require('./database');
const logger       = require('./logger');
const scheduler    = require('./scheduler');
const dashboard    = require('./dashboard');
const admin        = require('./admin');
const referral     = require('./referral');
const { config }   = require('./config');

// ─── BUILD WELCOME TEXT ───────────────────────────────────────────────────────
function buildWelcome(user) {
  const sub  = user.subscription === 'active';
  const mkt  = user.market_type || 'N/A';
  const plan = sub ? ` (${user.plan || 'Active'})` : '';
  return (
    `👋 <b>Welcome back, ${user.first_name || user.username || 'Trader'}!</b>\n\n` +
    `🤖 <b>Institutional AI Trading Bot</b>\n\n` +
    `📊 Account: <b>${mkt.toUpperCase()}</b>  |  🔗 API: ${user.api_key ? '✅' : '❌'}\n` +
    `💎 Subscription: <b>${sub ? `Active${plan}` : 'Inactive'}</b>\n` +
    `🤖 Auto Trading: <b>${user.auto_trading ? 'ON' : 'OFF'}</b>\n\n` +
    `📡 <b>Scanner:</b> 24/7 continuous — 50 pairs × Spot + Futures\n` +
    `🧠 <b>AI Confidence Engine:</b> 0–100 pts (threshold ≥90)\n` +
    `📈 <b>Strategy:</b> SMC + EMA50/200 + ADX + MTF (15M / 1H / 4H)\n\n` +
    `Use the menu below to navigate:`
  );
}

function buildWelcomeNew(ctx) {
  return (
    `👋 <b>Welcome to the Institutional AI Trading Bot!</b>\n\n` +
    `🚀 <b>What this bot does:</b>\n` +
    `  • Scans 50+ pairs 24/7 (Spot & Futures)\n` +
    `  • AI Confidence Engine — signals only at ≥90/100\n` +
    `  • Smart Money Concepts + EMA50/200 + ADX filter\n` +
    `  • Multi-timeframe agreement (15M + 1H + 4H)\n` +
    `  • Auto-executes trades on your Binance account\n\n` +
    `💡 <b>Get started:</b>\n` +
    `1️⃣ Connect your Binance API\n` +
    `2️⃣ Choose market type (Spot / Futures)\n` +
    `3️⃣ Activate subscription\n` +
    `4️⃣ Enable Auto Trading\n\n` +
    `Press <b>Get Started</b> below:`
  );
}

// ─── MAIN KEYBOARD ────────────────────────────────────────────────────────────
function mainKeyboard(user) {
  const rows = [
    [Markup.button.callback('📊 Dashboard', 'dashboard'), Markup.button.callback('💰 Balance', 'balance')],
    [Markup.button.callback('📈 Active Trades', 'active_trades'), Markup.button.callback('📜 History', 'trade_history')],
    [Markup.button.callback('📊 Statistics', 'statistics'), Markup.button.callback('⚙️ Settings', 'user_settings')],
    [Markup.button.callback('💳 Subscription', 'subscription'), Markup.button.callback('🎁 Referral', 'referral')],
    [Markup.button.callback('ℹ️ Help', 'help')],
  ];
  if (admin.isAdmin({ from: user })) {
    rows.push([Markup.button.callback('🛡 Admin Panel', 'admin_panel')]);
  }
  return Markup.inlineKeyboard(rows);
}

// ─── BUILD BOT ────────────────────────────────────────────────────────────────
function buildBot() {
  const bot = new Telegraf(config.bot.token);
  bot.use(session());

  // ── /start ──────────────────────────────────────────────────────────────────
  bot.start(async (ctx) => {
    try {
      const from = ctx.from;
      let user   = db.users.findById(from.id);

      if (!user) {
        user = await db.users.create({
          telegram_id: from.id,
          username:    from.username || '',
          first_name:  from.first_name || '',
          last_name:   from.last_name  || '',
          join_date:   new Date().toISOString(),
        });
        logger.info(`[NEW-USER] ${from.id} @${from.username || '—'}`);

        // Referral handling
        const startParam = ctx.startPayload;
        if (startParam && startParam.startsWith('ref_')) {
          const refCode = startParam.replace('ref_', '');
          await referral.handleReferralCode(from.id, refCode);
        }

        await ctx.reply(buildWelcomeNew(ctx), {
          parse_mode: 'HTML',
          ...Markup.inlineKeyboard([[Markup.button.callback('🚀 Get Started', 'get_started')]]),
        });
      } else {
        await db.users.update(from.id, {
          username:   from.username   || user.username   || '',
          first_name: from.first_name || user.first_name || '',
          last_name:  from.last_name  || user.last_name  || '',
        });
        user = db.users.findById(from.id);
        await ctx.reply(buildWelcome(user), {
          parse_mode: 'HTML', ...mainKeyboard(from),
        });
      }
    } catch (err) {
      logger.error('[START-ERR]', { err: err.message });
      await ctx.reply('⚠️ An error occurred. Please try again.').catch(() => {});
    }
  });

  // ── /help ───────────────────────────────────────────────────────────────────
  bot.command('help', (ctx) => {
    ctx.reply(
      `ℹ️ <b>Help</b>\n\n` +
      `/start — Home menu\n` +
      `/dashboard — Trading dashboard\n` +
      `/trades — Active trades\n` +
      `/history — Trade history\n` +
      `/stats — Statistics\n` +
      `/settings — Account settings\n` +
      `/balance — Wallet balance\n` +
      `/help — This message\n\n` +
      `🤖 <b>Auto Trading:</b> Enable in Dashboard → the bot trades signals automatically.\n` +
      `📡 <b>Signals:</b> Broadcast to all premium subscribers when confidence ≥ 90/100.`,
      { parse_mode: 'HTML' }
    ).catch(() => {});
  });

  bot.command('admin', (ctx) => admin.handleAdminCommand(ctx, bot));
  bot.command('dashboard', (ctx) => {
    const user = db.users.findById(ctx.from.id);
    if (!user) return ctx.reply('Use /start first.');
    return dashboard.showDashboard(ctx, user);
  });
  bot.command('trades',  (ctx) => { ctx.callbackQuery = null; return dashboard.handleActiveTrades(ctx); });
  bot.command('history', (ctx) => { ctx.callbackQuery = null; return dashboard.handleTradeHistory(ctx); });
  bot.command('stats',   (ctx) => { ctx.callbackQuery = null; return dashboard.handleStatistics(ctx); });
  bot.command('settings',(ctx) => { ctx.callbackQuery = null; return dashboard.handleUserSettings(ctx); });
  bot.command('balance', (ctx) => { ctx.callbackQuery = null; return dashboard.handleBalance(ctx); });

  // ── CALLBACKS ────────────────────────────────────────────────────────────────
  bot.action('dashboard', (ctx) => {
    const user = db.users.findById(ctx.from.id);
    if (!user) return ctx.reply('Use /start first.');
    return dashboard.showDashboard(ctx, user, true);
  });

  bot.action('get_started', (ctx) => {
    ctx.answerCbQuery().catch(() => {});
    const user = db.users.findById(ctx.from.id);
    if (!user) return ctx.reply('Use /start first.');
    return dashboard.handleUserSettings(ctx);
  });

  bot.action('balance',       (ctx) => dashboard.handleBalance(ctx));
  bot.action('active_trades', (ctx) => dashboard.handleActiveTrades(ctx));
  bot.action('trade_history', (ctx) => dashboard.handleTradeHistory(ctx));
  bot.action('statistics',    (ctx) => dashboard.handleStatistics(ctx));
  bot.action('user_settings', (ctx) => dashboard.handleUserSettings(ctx));
  bot.action('trading_on',    (ctx) => dashboard.handleAutoTradingOn(ctx));
  bot.action('trading_off',   (ctx) => dashboard.handleAutoTradingOff(ctx));
  bot.action('referral',      (ctx) => referral.handleReferralCommand(ctx));

  // ── ADMIN CALLBACKS ───────────────────────────────────────────────────────
  bot.action('admin_panel',    (ctx) => admin.handleAdminPanel(ctx));
  bot.action('admin_stats',    (ctx) => admin.handleAdminStats(ctx));
  bot.action('admin_signals',  (ctx) => admin.handleAdminSignals(ctx));
  bot.action('admin_trades',   (ctx) => admin.handleAdminTrades(ctx));
  bot.action('admin_settings', (ctx) => admin.handleAdminSettings(ctx));
  bot.action(/^admin_users_page_(\d+)$/, (ctx) => {
    return admin.handleAdminUsers(ctx, parseInt(ctx.match[1]));
  });
  bot.action('admin_users', (ctx) => admin.handleAdminUsers(ctx, 0));

  // ── TRADE ACTIONS ─────────────────────────────────────────────────────────
  bot.action(/^close_trade_(.+)$/, (ctx) => {
    return dashboard.handleCloseTradeAction(ctx, ctx.match[1], bot);
  });

  bot.action(/^manage_trade_(.+)$/, (ctx) => {
    ctx.answerCbQuery().catch(() => {});
    return dashboard.showTradeManagement(ctx, ctx.match[1]);
  });

  bot.action(/^partial_close_(.+)_(\d+)$/, async (ctx) => {
    await ctx.answerCbQuery('Closing partial position...').catch(() => {});
    const tradeId  = ctx.match[1];
    const pct      = parseInt(ctx.match[2]);
    const user     = db.users.findById(ctx.from.id);
    const trade    = db.trades.findById(tradeId);
    if (!user || !trade || trade.status !== 'open') {
      return ctx.answerCbQuery('Trade not found.', { show_alert: true });
    }
    const { partialCloseTrade } = require('./trading');
    const result = await partialCloseTrade(user, trade, pct);
    if (result.success) {
      await ctx.reply(
        `⚡ <b>Partial Close ${pct}% — Success</b>\n\n` +
        `📌 ${trade.side} <b>${trade.symbol}</b>\n` +
        `📦 Closed Qty: <code>${result.closedQty}</code>\n` +
        `📦 Remaining: <code>${result.remainingQty}</code>\n` +
        `📤 Exit: <code>${result.closePrice?.toFixed(8) || 'N/A'}</code>\n` +
        `💰 PNL: <b>${result.profit >= 0 ? '+' : ''}${result.profit.toFixed(4)} USDT</b>`,
        { parse_mode: 'HTML' }
      ).catch(() => {});
    } else {
      await ctx.reply('❌ Partial close failed: ' + (result.error || result.reason || 'Unknown')).catch(() => {});
    }
  });

  bot.action(/^break_even_(.+)$/, async (ctx) => {
    await ctx.answerCbQuery('Moving SL to breakeven...').catch(() => {});
    const user  = db.users.findById(ctx.from.id);
    const trade = db.trades.findById(ctx.match[1]);
    if (!user || !trade) return ctx.answerCbQuery('Trade not found.', { show_alert: true });
    const { setBreakEven } = require('./trading');
    const result = await setBreakEven(user, trade);
    await ctx.reply(result.success
      ? `⚖️ <b>Break Even Set</b>\nSL moved to entry: <code>${trade.entry}</code>`
      : `❌ Failed: ${result.error || result.reason}`,
      { parse_mode: 'HTML' }
    ).catch(() => {});
  });

  bot.action(/^trailing_stop_(.+)$/, async (ctx) => {
    await ctx.answerCbQuery('Setting trailing stop...').catch(() => {});
    const user  = db.users.findById(ctx.from.id);
    const trade = db.trades.findById(ctx.match[1]);
    if (!user || !trade) return ctx.answerCbQuery('Trade not found.', { show_alert: true });
    const { setTrailingStop } = require('./trading');
    const result = await setTrailingStop(user, trade, 1.0);
    await ctx.reply(result.success
      ? `🔄 <b>Trailing Stop Set</b>\nCallback: <b>${result.callbackRate}%</b>`
      : `❌ Failed: ${result.error || result.reason}`,
      { parse_mode: 'HTML' }
    ).catch(() => {});
  });

  // ── MOVE SL / TP (via text-awaiting session) ──────────────────────────────
  bot.action(/^move_sl_(.+)$/, async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    if (!ctx.session) ctx.session = {};
    ctx.session.awaitingMoveSL = ctx.match[1];
    await ctx.reply(`🛡 Enter new Stop Loss price for <b>${ctx.match[1]}</b>:`, { parse_mode: 'HTML' }).catch(() => {});
  });

  bot.action(/^move_tp_(.+)$/, async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    if (!ctx.session) ctx.session = {};
    ctx.session.awaitingMoveTP = ctx.match[1];
    await ctx.reply(`🎯 Enter new Take Profit price for <b>${ctx.match[1]}</b>:`, { parse_mode: 'HTML' }).catch(() => {});
  });

  // ── CHANGE API ────────────────────────────────────────────────────────────
  bot.action('change_api', async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    if (!ctx.session) ctx.session = {};
    ctx.session.awaitingApiKey = true;
    await ctx.reply(
      '🔑 <b>Connect Binance API</b>\n\n' +
      'Send your <b>API Key</b>:\n\n' +
      '⚠️ Required permissions:\n' +
      '  • Read Info\n' +
      '  • Spot Trading\n' +
      '  • Futures Trading (if using futures)\n' +
      '  • ❌ Withdrawal (never enable this)\n\n' +
      '<i>Your keys are stored encrypted locally and never shared.</i>',
      { parse_mode: 'HTML' }
    ).catch(() => {});
  });

  // ── SYNC BINANCE ──────────────────────────────────────────────────────────
  bot.action('sync_binance', async (ctx) => {
    await ctx.answerCbQuery('Syncing...').catch(() => {});
    const user = db.users.findById(ctx.from.id);
    if (!user || !user.api_key) return ctx.reply('No API connected.');
    const { syncUserFromBinance } = require('./trading');
    const result = await syncUserFromBinance(user);
    await ctx.reply(
      result
        ? `✅ Sync complete\n  Positions: ${result.positions}\n  Imported: ${result.imported}`
        : '❌ Sync failed. Check your API key.',
      { parse_mode: 'HTML' }
    ).catch(() => {});
  });

  bot.action('copy_id', (ctx) => {
    ctx.answerCbQuery(`Your ID: ${ctx.from.id}`, { show_alert: true }).catch(() => {});
  });

  // ── SUBSCRIPTION ─────────────────────────────────────────────────────────
  bot.action('subscription', async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    const user = db.users.findById(ctx.from.id);
    if (!user) return ctx.reply('Use /start first.');
    const sub  = user.subscription === 'active';
    const plan = user.plan || 'N/A';
    const exp  = user.subscription_expiry
      ? `\nExpires: <b>${new Date(user.subscription_expiry).toDateString()}</b>`
      : plan === 'lifetime' ? '\n<b>Lifetime Access ♾</b>' : '';
    await ctx.reply(
      `💳 <b>Subscription</b>\n\n` +
      `Status: ${sub ? '✅ Active' : '❌ Inactive'}\n` +
      `Plan: <b>${plan}</b>${exp}\n\n` +
      (sub ? 'Your subscription is active.' : 'Contact admin to subscribe.'),
      { parse_mode: 'HTML',
        ...Markup.inlineKeyboard([[Markup.button.callback('🔙 Dashboard', 'dashboard')]]) }
    ).catch(() => {});
  });

  // ── HELP ─────────────────────────────────────────────────────────────────
  bot.action('help', (ctx) => {
    ctx.answerCbQuery().catch(() => {});
    ctx.reply(
      `ℹ️ <b>Help & Guide</b>\n\n` +
      `🔑 <b>Step 1:</b> Connect Binance API via Settings\n` +
      `📊 <b>Step 2:</b> Choose market type (Spot/Futures)\n` +
      `💎 <b>Step 3:</b> Activate subscription (contact admin)\n` +
      `🤖 <b>Step 4:</b> Enable Auto Trading in Dashboard\n\n` +
      `📡 <b>How Signals Work:</b>\n` +
      `The AI analyses 50+ pairs continuously (24/7).\n` +
      `It only sends signals when confidence ≥ 90/100.\n\n` +
      `📈 <b>AI Confidence Engine:</b>\n` +
      `• EMA 50/200 cross alignment\n` +
      `• ADX trend-strength filter (≥25 required)\n` +
      `• BOS / CHOCH / Order Blocks / FVG / Liq. Sweeps\n` +
      `• Multi-timeframe: 15M + 1H + 4H must all agree\n` +
      `• MACD, RSI, Volume Spike confirmation\n\n` +
      `For support, contact the admin.`,
      { parse_mode: 'HTML',
        ...Markup.inlineKeyboard([[Markup.button.callback('🔙 Dashboard', 'dashboard')]]) }
    ).catch(() => {});
  });

  // ── TEXT HANDLER ──────────────────────────────────────────────────────────
  bot.on('text', async (ctx) => {
    try {
      const session = ctx.session || {};
      const text    = ctx.message.text.trim();
      const user    = db.users.findById(ctx.from.id);

      // ── Awaiting API Key ─────────────────────────────────────────────────
      if (session.awaitingApiKey) {
        session.awaitingApiKey = false;
        session.awaitingApiSecret = true;
        await db.users.update(ctx.from.id, { api_key_pending: text });
        await ctx.reply('🔒 Now send your <b>API Secret</b>:', { parse_mode: 'HTML' });
        return;
      }

      if (session.awaitingApiSecret) {
        session.awaitingApiSecret = false;
        const pendingKey = user?.api_key_pending;
        if (!pendingKey) return ctx.reply('Please restart API setup via Settings.');
        await db.users.update(ctx.from.id, { api_key: pendingKey, api_secret: text, api_key_pending: null });
        await ctx.reply(
          '✅ <b>API Connected!</b>\n\nChoose market type:',
          {
            parse_mode: 'HTML',
            ...Markup.inlineKeyboard([
              [Markup.button.callback('📈 Spot',    'set_market_spot')],
              [Markup.button.callback('📊 Futures', 'set_market_futures')],
            ]),
          }
        );
        return;
      }

      // ── Move SL ──────────────────────────────────────────────────────────
      if (session.awaitingMoveSL) {
        const tradeId = session.awaitingMoveSL;
        delete session.awaitingMoveSL;
        const price = parseFloat(text);
        if (isNaN(price) || price <= 0) return ctx.reply('❌ Invalid price.');
        const trade = db.trades.findById(tradeId);
        if (!trade) return ctx.reply('Trade not found.');
        const { moveStopLoss } = require('./trading');
        const result = await moveStopLoss(user, trade, price);
        await ctx.reply(result.success
          ? `🛡 SL updated to <code>${price}</code>` : `❌ Failed: ${result.error}`,
          { parse_mode: 'HTML' }
        );
        return;
      }

      // ── Move TP ──────────────────────────────────────────────────────────
      if (session.awaitingMoveTP) {
        const tradeId = session.awaitingMoveTP;
        delete session.awaitingMoveTP;
        const price = parseFloat(text);
        if (isNaN(price) || price <= 0) return ctx.reply('❌ Invalid price.');
        const trade = db.trades.findById(tradeId);
        if (!trade) return ctx.reply('Trade not found.');
        const { moveTakeProfit } = require('./trading');
        const result = await moveTakeProfit(user, trade, price);
        await ctx.reply(result.success
          ? `🎯 TP updated to <code>${price}</code>` : `❌ Failed: ${result.error}`,
          { parse_mode: 'HTML' }
        );
        return;
      }

      // ── Admin text commands ───────────────────────────────────────────────
      if (text.startsWith('/admin')) {
        return admin.handleAdminCommand(ctx, bot);
      }

    } catch (err) {
      logger.error('[TEXT-HANDLER-ERR]', { err: err.message });
    }
  });

  // ── MARKET TYPE SELECTION ─────────────────────────────────────────────────
  bot.action('set_market_spot', async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    await db.users.update(ctx.from.id, { market_type: 'spot', testnet: false });
    const { syncUserFromBinance } = require('./trading');
    await syncUserFromBinance(db.users.findById(ctx.from.id));
    await ctx.reply('✅ Market set to <b>Spot</b>. Sync complete.', { parse_mode: 'HTML' });
  });

  bot.action('set_market_futures', async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    await ctx.reply(
      '📊 <b>Futures Mode</b>\n\nUse testnet or live?',
      {
        parse_mode: 'HTML',
        ...Markup.inlineKeyboard([
          [Markup.button.callback('🔴 Live Futures', 'set_futures_live')],
          [Markup.button.callback('🧪 Testnet',      'set_futures_testnet')],
        ]),
      }
    ).catch(() => {});
  });

  bot.action('set_futures_live', async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    await db.users.update(ctx.from.id, { market_type: 'futures', testnet: false });
    const { syncUserFromBinance } = require('./trading');
    await syncUserFromBinance(db.users.findById(ctx.from.id));
    await ctx.reply('✅ Market set to <b>Live Futures</b>. Sync complete.', { parse_mode: 'HTML' });
  });

  bot.action('set_futures_testnet', async (ctx) => {
    await ctx.answerCbQuery().catch(() => {});
    await db.users.update(ctx.from.id, { market_type: 'futures', testnet: true });
    await ctx.reply('✅ Market set to <b>Futures Testnet</b>.', { parse_mode: 'HTML' });
  });

  // ── ERROR HANDLER ─────────────────────────────────────────────────────────
  bot.catch((err, ctx) => {
    logger.error('[BOT-ERR]', { update: ctx?.updateType, err: err?.message });
  });

  return bot;
}

// ─── LAUNCH ───────────────────────────────────────────────────────────────────
async function launch() {
  logger.info('[BOT] Starting Institutional AI Trading Bot...');
  const bot = buildBot();

  await bot.launch({ dropPendingUpdates: true });
  logger.info('[BOT] Bot launched — polling active');

  scheduler.start(bot);

  // Graceful stop
  process.once('SIGINT',  () => { scheduler.stop(); bot.stop('SIGINT');  });
  process.once('SIGTERM', () => { scheduler.stop(); bot.stop('SIGTERM'); });

  return bot;
}

module.exports = { launch, buildBot };
