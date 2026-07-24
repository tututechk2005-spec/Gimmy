'use strict';

const { Markup } = require('telegraf');
const db         = require('./database');
const logger     = require('./logger');

// ─── ACCESS GUARD ─────────────────────────────────────────────────────────────
function isAdmin(ctx) {
  const { config } = require('./config');
  return String(ctx.from.id) === String(config.bot.adminChatId);
}

function adminGuard(ctx) {
  if (!isAdmin(ctx)) {
    ctx.reply('⛔ Unauthorised.').catch(() => {});
    return false;
  }
  return true;
}

// ─── ADMIN PANEL ─────────────────────────────────────────────────────────────
async function handleAdminPanel(ctx) {
  if (!adminGuard(ctx)) return;
  await ctx.answerCbQuery().catch(() => {});

  const users   = db.users.getAll();
  const premium = users.filter((u) => u.subscription === 'active');
  const active  = users.filter((u) => u.auto_trading);
  const trades  = db.trades.getAll();
  const open    = trades.filter((t) => t.status === 'open');
  const closed  = trades.filter((t) => t.status === 'closed');
  const wins    = closed.filter((t) => t.result === 'WIN');
  const signals = db.signals.getAll();

  const msg =
    `🛡 <b>Admin Panel</b>\n\n` +
    `👥 <b>Users</b>\n` +
    `  Total: <b>${users.length}</b>  |  Premium: <b>${premium.length}</b>\n` +
    `  Auto Trading: <b>${active.length}</b>\n\n` +
    `📈 <b>Trades</b>\n` +
    `  Open: <b>${open.length}</b>  |  Closed: <b>${closed.length}</b>\n` +
    `  Wins: <b>${wins.length}</b>  |  Losses: <b>${closed.length - wins.length}</b>\n` +
    `  Overall WR: <b>${closed.length > 0 ? ((wins.length / closed.length) * 100).toFixed(1) : 0}%</b>\n\n` +
    `📡 <b>Signals Today</b>: ${db.signals.todayCount()}\n` +
    `📡 <b>Signals Total</b>: ${signals.length}`;

  const kb = Markup.inlineKeyboard([
    [Markup.button.callback('👥 Users',        'admin_users'),   Markup.button.callback('📊 Statistics', 'admin_stats')],
    [Markup.button.callback('📡 Signals',      'admin_signals'), Markup.button.callback('📈 Trades',     'admin_trades')],
    [Markup.button.callback('⚙️ Bot Settings', 'admin_settings')],
    [Markup.button.callback('📢 Broadcast',    'admin_broadcast')],
    [Markup.button.callback('🔙 Dashboard',    'dashboard')],
  ]);

  try { await ctx.editMessageText(msg, { parse_mode: 'HTML', ...kb }); }
  catch { await ctx.reply(msg, { parse_mode: 'HTML', ...kb }); }
}

// ─── ADMIN STATS ──────────────────────────────────────────────────────────────
async function handleAdminStats(ctx) {
  if (!adminGuard(ctx)) return;
  await ctx.answerCbQuery().catch(() => {});

  const today = db.trades.todayStats();
  const week  = db.trades.weekStats();
  const month = db.trades.monthStats();
  const users = db.users.getAll();
  const premium = users.filter((u) => u.subscription === 'active');
  const banned  = users.filter((u) => u.banned);
  const withApi = users.filter((u) => u.api_key);
  const autoOn  = users.filter((u) => u.auto_trading);

  const msg =
    `📊 <b>Admin Statistics</b>\n\n` +
    `👥 <b>Users</b>\n` +
    `  Total: ${users.length}  |  Premium: ${premium.length}\n` +
    `  With API: ${withApi.length}  |  Auto Trading: ${autoOn.length}\n` +
    `  Banned: ${banned.length}\n\n` +
    `📅 <b>Today</b>  Trades: ${today.total}  ✅${today.wins} ❌${today.losses} ⚖️${today.breakeven}\n` +
    `  PNL: <b>${today.pnl >= 0 ? '+' : ''}${today.pnl.toFixed(4)} USDT</b>\n\n` +
    `📆 <b>Week</b>  Trades: ${week.total}  ✅${week.wins} ❌${week.losses} ⚖️${week.breakeven}\n` +
    `  PNL: <b>${week.pnl >= 0 ? '+' : ''}${week.pnl.toFixed(4)} USDT</b>\n\n` +
    `🗓 <b>Month</b>  Trades: ${month.total}  ✅${month.wins} ❌${month.losses} ⚖️${month.breakeven}\n` +
    `  PNL: <b>${month.pnl >= 0 ? '+' : ''}${month.pnl.toFixed(4)} USDT</b>`;

  const kb = Markup.inlineKeyboard([
    [Markup.button.callback('🔄 Refresh', 'admin_stats')],
    [Markup.button.callback('🔙 Admin Panel', 'admin_panel')],
  ]);
  try { await ctx.editMessageText(msg, { parse_mode: 'HTML', ...kb }); }
  catch { await ctx.reply(msg, { parse_mode: 'HTML', ...kb }); }
}

// ─── ADMIN USER LIST ──────────────────────────────────────────────────────────
async function handleAdminUsers(ctx, page = 0) {
  if (!adminGuard(ctx)) return;
  await ctx.answerCbQuery().catch(() => {});

  const PAGE_SIZE = 8;
  const users     = db.users.getAll().sort((a, b) => new Date(b.join_date) - new Date(a.join_date));
  const total     = users.length;
  const pageUsers = users.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);

  let msg = `👥 <b>Users (${total})</b>  |  Page ${page + 1}\n\n`;

  for (const u of pageUsers) {
    const sub  = u.subscription === 'active' ? '✅' : '❌';
    const bot  = u.auto_trading ? '🤖' : '  ';
    const ban  = u.banned ? ' 🚫' : '';
    const name = (u.first_name || u.username || String(u.telegram_id)).slice(0, 18);
    const api  = u.api_key ? '🔑' : '  ';
    const mkt  = u.market_type ? u.market_type[0].toUpperCase() : '?';
    msg +=
      `${sub}${bot}${api} <b>${name}</b>${ban} [${mkt}]\n` +
      `  ID: <code>${u.telegram_id}</code>  WR: ${u.win_rate || 0}%  Trades: ${u.total_trades || 0}\n` +
      `  Net: ${(u.net_pnl || 0) >= 0 ? '+' : ''}${(u.net_pnl || 0).toFixed(2)} USDT\n\n`;
  }

  const navButtons = [];
  if (page > 0)                              navButtons.push(Markup.button.callback('◀ Prev', `admin_users_page_${page - 1}`));
  if ((page + 1) * PAGE_SIZE < total)        navButtons.push(Markup.button.callback('Next ▶', `admin_users_page_${page + 1}`));

  const kb = Markup.inlineKeyboard([
    ...(navButtons.length ? [navButtons] : []),
    [Markup.button.callback('🔙 Admin Panel', 'admin_panel')],
  ]);
  try { await ctx.editMessageText(msg, { parse_mode: 'HTML', ...kb }); }
  catch { await ctx.reply(msg, { parse_mode: 'HTML', ...kb }); }
}

// ─── ADMIN SIGNALS ────────────────────────────────────────────────────────────
async function handleAdminSignals(ctx) {
  if (!adminGuard(ctx)) return;
  await ctx.answerCbQuery().catch(() => {});

  const signals = db.signals.getAll()
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
    .slice(0, 10);

  if (!signals.length) {
    return ctx.reply('No signals yet.', { ...Markup.inlineKeyboard([[Markup.button.callback('🔙 Admin Panel', 'admin_panel')]]) });
  }

  let msg = `📡 <b>Recent Signals (${signals.length})</b>\n\n`;
  for (const s of signals) {
    const e   = s.signal === 'BUY' ? '🟢' : '🔴';
    const ts  = s.created_at ? new Date(s.created_at).toLocaleString() : 'N/A';
    const mkt = (s.market_type || 'spot')[0].toUpperCase();
    msg +=
      `${e} ${s.signal} <b>${s.symbol}</b> [${mkt}] Conf: <b>${s.score}/100</b>\n` +
      `  Entry: <code>${s.entry}</code>  RR: <b>1:${s.rr}</b>\n` +
      `  Regime: ${s.regime || 'N/A'}  ADX: ${(s.adx || 0).toFixed(1)}\n` +
      `  ${ts}\n\n`;
  }

  const kb = Markup.inlineKeyboard([
    [Markup.button.callback('🔄 Refresh', 'admin_signals')],
    [Markup.button.callback('🔙 Admin Panel', 'admin_panel')],
  ]);
  try { await ctx.editMessageText(msg, { parse_mode: 'HTML', ...kb }); }
  catch { await ctx.reply(msg, { parse_mode: 'HTML', ...kb }); }
}

// ─── ADMIN TRADES ─────────────────────────────────────────────────────────────
async function handleAdminTrades(ctx) {
  if (!adminGuard(ctx)) return;
  await ctx.answerCbQuery().catch(() => {});

  const open   = db.trades.getAll().filter((t) => t.status === 'open');
  let msg = `📈 <b>Open Trades (${open.length})</b>\n\n`;
  if (!open.length) msg += 'No open trades.\n';
  for (const t of open.slice(0, 10)) {
    const pnl   = (t.profit || 0).toFixed(4);
    const pnlPct= (t.profit_pct || 0).toFixed(2);
    const uid   = String(t.user_id).slice(0, 8);
    const e     = t.side === 'BUY' ? '🟢' : '🔴';
    msg +=
      `${e} <b>${t.side} ${t.symbol}</b> [${(t.market_type || 'S')[0].toUpperCase()}]\n` +
      `  User: <code>${uid}</code>  Entry: <code>${t.entry}</code>\n` +
      `  PNL: ${parseFloat(pnl) >= 0 ? '+' : ''}${pnl} USDT (${parseFloat(pnlPct) >= 0 ? '+' : ''}${pnlPct}%)\n\n`;
  }

  const kb = Markup.inlineKeyboard([
    [Markup.button.callback('🔄 Refresh', 'admin_trades')],
    [Markup.button.callback('🔙 Admin Panel', 'admin_panel')],
  ]);
  try { await ctx.editMessageText(msg, { parse_mode: 'HTML', ...kb }); }
  catch { await ctx.reply(msg, { parse_mode: 'HTML', ...kb }); }
}

// ─── BOT SETTINGS ─────────────────────────────────────────────────────────────
async function handleAdminSettings(ctx) {
  if (!adminGuard(ctx)) return;
  await ctx.answerCbQuery().catch(() => {});

  const settings = db.settings.get();
  const msg =
    `⚙️ <b>Bot Settings</b>\n\n` +
    `🔍 Scan Interval: <b>${settings.scan_interval || 300}s</b>\n` +
    `📦 Max Trades: <b>${settings.max_trades || 5}</b>\n` +
    `💡 Min Confidence: <b>${settings.min_confidence || 90}%</b>\n` +
    `🌊 Spot Volume Filter: <b>${settings.spot_volume || '1M'}</b>\n` +
    `📊 Futures Volume Filter: <b>${settings.futures_volume || '5M'}</b>`;

  const kb = Markup.inlineKeyboard([
    [Markup.button.callback('⏱ Scan Interval', 'admin_set_interval')],
    [Markup.button.callback('🔙 Admin Panel', 'admin_panel')],
  ]);
  try { await ctx.editMessageText(msg, { parse_mode: 'HTML', ...kb }); }
  catch { await ctx.reply(msg, { parse_mode: 'HTML', ...kb }); }
}

// ─── GRANT / REVOKE SUBSCRIPTION ─────────────────────────────────────────────
async function grantSubscription(ctx, targetId, plan = 'monthly', days = 30) {
  if (!adminGuard(ctx)) return;
  const target = db.users.findById(targetId);
  if (!target) return ctx.reply(`❌ User ${targetId} not found.`);

  const expiry = plan === 'lifetime' ? null : new Date(Date.now() + days * 86400000).toISOString();
  await db.users.update(targetId, {
    subscription: 'active', plan, subscription_expiry: expiry,
  });
  logger.info(`[ADMIN] Grant ${plan} to ${targetId} by admin:${ctx.from.id}`);
  await ctx.reply(`✅ <b>${plan}</b> granted to <code>${targetId}</code> (${plan === 'lifetime' ? 'Lifetime' : `${days} days`})`, { parse_mode: 'HTML' });
  try {
    await ctx.telegram.sendMessage(targetId, `🎉 <b>Subscription Activated</b>\n\nPlan: <b>${plan}</b>${expiry ? `\nExpires: ${new Date(expiry).toDateString()}` : '\nLifetime Access'}`, { parse_mode: 'HTML' });
  } catch {}
}

async function revokeSubscription(ctx, targetId) {
  if (!adminGuard(ctx)) return;
  const target = db.users.findById(targetId);
  if (!target) return ctx.reply(`❌ User ${targetId} not found.`);
  await db.users.update(targetId, { subscription: 'inactive', plan: null, auto_trading: false });
  logger.info(`[ADMIN] Revoke subscription from ${targetId} by admin:${ctx.from.id}`);
  await ctx.reply(`✅ Subscription revoked from <code>${targetId}</code>`, { parse_mode: 'HTML' });
  try {
    await ctx.telegram.sendMessage(targetId, '⚠️ <b>Subscription Revoked</b>\n\nContact admin for renewal.', { parse_mode: 'HTML' });
  } catch {}
}

async function banUser(ctx, targetId, reason = 'Admin decision') {
  if (!adminGuard(ctx)) return;
  await db.users.update(targetId, { banned: true, banned_reason: reason, auto_trading: false });
  logger.info(`[ADMIN] Ban ${targetId} reason:${reason} by admin:${ctx.from.id}`);
  await ctx.reply(`🚫 User <code>${targetId}</code> banned.\nReason: ${reason}`, { parse_mode: 'HTML' });
}

async function unbanUser(ctx, targetId) {
  if (!adminGuard(ctx)) return;
  await db.users.update(targetId, { banned: false, banned_reason: null });
  logger.info(`[ADMIN] Unban ${targetId} by admin:${ctx.from.id}`);
  await ctx.reply(`✅ User <code>${targetId}</code> unbanned.`, { parse_mode: 'HTML' });
}

// ─── BROADCAST ────────────────────────────────────────────────────────────────
async function broadcastMessage(ctx, text, bot) {
  if (!adminGuard(ctx)) return;
  const users = db.users.getAll().filter((u) => !u.banned);
  let sent = 0, failed = 0;
  for (const u of users) {
    try {
      await bot.telegram.sendMessage(u.telegram_id, text, { parse_mode: 'HTML' });
      sent++;
    } catch { failed++; }
  }
  await ctx.reply(`📢 Broadcast sent: ✅${sent} ❌${failed}`);
  logger.info(`[ADMIN-BROADCAST] sent:${sent} failed:${failed}`);
}

// ─── COMMAND ROUTING ──────────────────────────────────────────────────────────
async function handleAdminCommand(ctx, bot) {
  if (!adminGuard(ctx)) return;
  const parts = (ctx.message?.text || '').split(' ').filter(Boolean);
  const cmd   = parts[1];

  switch (cmd) {
    case 'grant': {
      const [, , uid, plan, days] = parts;
      if (!uid) return ctx.reply('Usage: /admin grant <uid> [plan] [days]');
      return grantSubscription(ctx, uid, plan || 'monthly', parseInt(days) || 30);
    }
    case 'revoke': {
      const [, , uid] = parts;
      if (!uid) return ctx.reply('Usage: /admin revoke <uid>');
      return revokeSubscription(ctx, uid);
    }
    case 'ban': {
      const [, , uid, ...reasonParts] = parts;
      if (!uid) return ctx.reply('Usage: /admin ban <uid> [reason]');
      return banUser(ctx, uid, reasonParts.join(' ') || 'Admin decision');
    }
    case 'unban': {
      const [, , uid] = parts;
      if (!uid) return ctx.reply('Usage: /admin unban <uid>');
      return unbanUser(ctx, uid);
    }
    case 'broadcast': {
      const [, , ...textParts] = parts;
      if (!textParts.length) return ctx.reply('Usage: /admin broadcast <message>');
      return broadcastMessage(ctx, textParts.join(' '), bot);
    }
    case 'stats':
      return handleAdminStats(ctx);
    case 'users':
      return handleAdminUsers(ctx, 0);
    default:
      return ctx.reply(
        `🛡 <b>Admin Commands</b>\n\n` +
        `/admin stats — Statistics\n` +
        `/admin users — User list\n` +
        `/admin grant &lt;uid&gt; [plan] [days]\n` +
        `/admin revoke &lt;uid&gt;\n` +
        `/admin ban &lt;uid&gt; [reason]\n` +
        `/admin unban &lt;uid&gt;\n` +
        `/admin broadcast &lt;message&gt;`,
        { parse_mode: 'HTML' }
      );
  }
}

module.exports = {
  handleAdminPanel,
  handleAdminStats,
  handleAdminUsers,
  handleAdminSignals,
  handleAdminTrades,
  handleAdminSettings,
  handleAdminCommand,
  grantSubscription,
  revokeSubscription,
  banUser,
  unbanUser,
  broadcastMessage,
  isAdmin,
};
