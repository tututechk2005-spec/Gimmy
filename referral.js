'use strict';

const { Markup } = require('telegraf');
const db   = require('./database');
const logger = require('./logger');

async function handleReferralCode(newUserId, refCode) {
  try {
    const all      = db.users.getAll();
    const referrer = all.find((u) => u.referral_code === refCode && String(u.telegram_id) !== String(newUserId));
    if (!referrer) return;
    await db.users.update(newUserId,              { referral_by: referrer.telegram_id });
    await db.users.update(referrer.telegram_id,   { referral_count: (referrer.referral_count || 0) + 1 });
    logger.info(`[REFERRAL] ${newUserId} referred by ${referrer.telegram_id}`);
  } catch (err) {
    logger.debug('[REFERRAL-ERR]', { err: err.message });
  }
}

async function handleReferralCommand(ctx) {
  await ctx.answerCbQuery().catch(() => {});
  const user = db.users.findById(ctx.from.id);
  if (!user) return ctx.reply('Use /start first.');

  const code   = user.referral_code || 'N/A';
  const botInfo = await ctx.telegram.getMe().catch(() => null);
  const botUsername = botInfo?.username || 'YourBot';
  const link   = `https://t.me/${botUsername}?start=ref_${code}`;

  const msg =
    `🎁 <b>Referral Program</b>\n\n` +
    `Your Code: <code>${code}</code>\n` +
    `Your Link:\n<code>${link}</code>\n\n` +
    `Referrals: <b>${user.referral_count || 0}</b>\n\n` +
    `Share your link — when a friend joins using it, they are linked to your account.`;

  const kb = Markup.inlineKeyboard([[Markup.button.callback('🔙 Dashboard', 'dashboard')]]);
  try { await ctx.editMessageText(msg, { parse_mode: 'HTML', ...kb }); }
  catch { await ctx.reply(msg, { parse_mode: 'HTML', ...kb }); }
}

module.exports = { handleReferralCode, handleReferralCommand };
