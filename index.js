'use strict';

const logger = require('./logger');

process.on('uncaughtException',  (err) => logger.error('[UNCAUGHT]',  { err: err.message, stack: err.stack }));
process.on('unhandledRejection', (err) => logger.error('[UNHANDLED]', { err: err?.message || String(err) }));

async function main() {
  logger.info('[BOOT] Institutional AI Trading Bot — starting up');
  logger.info(`[BOOT] Node ${process.version} | PID ${process.pid} | ${new Date().toISOString()}`);

  const { launch } = require('./bot');
  await launch();
}

main().catch((err) => {
  logger.error('[FATAL] Could not start bot', { err: err.message });
  process.exit(1);
});
