'use strict';

/**
 * binance.js — Binance REST API client.
 * Supports Spot and Futures (live + testnet).
 */

const crypto = require('crypto');
const https  = require('https');
const logger = require('./logger');

const BASE_SPOT     = 'https://api.binance.com';
const BASE_FUTURES  = 'https://fapi.binance.com';
const BASE_TEST_SPOT    = 'https://testnet.binance.vision';
const BASE_TEST_FUTURES = 'https://testnet.binancefuture.com';

const PUBLIC_SPOT_BASE    = BASE_SPOT;
const PUBLIC_FUT_BASE     = BASE_FUTURES;

const REQUEST_TIMEOUT_MS = 12000;

// ─── LOW-LEVEL HTTP ───────────────────────────────────────────────────────────
function httpsGet(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: REQUEST_TIMEOUT_MS }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        try { resolve(JSON.parse(data)); }
        catch { resolve(data); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('Request timed out')); });
  });
}

function httpsRequest(method, baseUrl, path, params = {}, apiKey = '', apiSecret = '') {
  return new Promise((resolve, reject) => {
    const signed = apiSecret !== '';
    if (signed) {
      params.timestamp  = Date.now();
      params.recvWindow = 10000;
    }
    const qs = new URLSearchParams(
      Object.entries(params).filter(([, v]) => v !== undefined && v !== null)
    ).toString();
    const signature = signed
      ? crypto.createHmac('sha256', apiSecret).update(qs).digest('hex')
      : '';
    const fullQs = signed ? `${qs}&signature=${signature}` : qs;

    const urlPath = method === 'GET' || method === 'DELETE'
      ? `${path}${fullQs ? '?' + fullQs : ''}`
      : path;

    const url = new URL(urlPath, baseUrl);
    const options = {
      hostname: url.hostname,
      path:     url.pathname + url.search,
      method,
      headers:  {
        'Content-Type': 'application/x-www-form-urlencoded',
        ...(apiKey ? { 'X-MBX-APIKEY': apiKey } : {}),
      },
      timeout: REQUEST_TIMEOUT_MS,
    };

    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          if (parsed.code && parsed.code < 0) {
            reject(Object.assign(new Error(parsed.msg || JSON.stringify(parsed)), { binanceCode: parsed.code }));
          } else {
            resolve(parsed);
          }
        } catch { resolve(data); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(); reject(new Error('Request timed out')); });
    if (method !== 'GET' && method !== 'DELETE' && fullQs) req.write(fullQs);
    req.end();
  });
}

// ─── CLIENT FACTORY ───────────────────────────────────────────────────────────
function createClient(user) {
  if (!user?.api_key || !user?.api_secret) return null;

  const isFut   = user.market_type === 'futures';
  const testnet = user.testnet || false;
  const base    = isFut
    ? (testnet ? BASE_TEST_FUTURES : BASE_FUTURES)
    : (testnet ? BASE_TEST_SPOT    : BASE_SPOT);

  const apiKey    = user.api_key;
  const apiSecret = user.api_secret;

  const req = (method, path, params = {}, signed = false) =>
    httpsRequest(method, base, path, params, apiKey, signed ? apiSecret : '');

  return {
    req,

    // ── Market Data ──────────────────────────────────────────────────────────
    async getKlines(symbol, interval, limit = 250) {
      const b = isFut ? BASE_FUTURES : BASE_SPOT;
      const url = `${b}/${isFut ? 'fapi' : 'api'}/v1/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`;
      return httpsGet(url);
    },

    async getPrice(symbol) {
      const b = isFut ? BASE_FUTURES : BASE_SPOT;
      const url = `${b}/${isFut ? 'fapi' : 'api'}/v3/ticker/price?symbol=${symbol}`;
      return httpsGet(url);
    },

    async getExchangeInfo() {
      const b   = isFut ? BASE_FUTURES : BASE_SPOT;
      const p   = isFut ? '/fapi/v1/exchangeInfo' : '/api/v3/exchangeInfo';
      return httpsGet(`${b}${p}`);
    },

    // ── Account ──────────────────────────────────────────────────────────────
    async getBalance() {
      if (isFut) {
        const acct = await req('GET', '/fapi/v2/account', {}, true);
        const usdt = (acct.assets || []).find((a) => a.asset === 'USDT') || {};
        return {
          free:            parseFloat(usdt.availableBalance || 0),
          locked:          parseFloat(usdt.initialMargin   || 0),
          total:           parseFloat(usdt.walletBalance   || 0),
          margin_balance:  parseFloat(usdt.marginBalance   || 0),
          unrealized_pnl:  parseFloat(usdt.unrealizedProfit || 0),
          available:       parseFloat(usdt.availableBalance || 0),
        };
      } else {
        const acct  = await req('GET', '/api/v3/account', {}, true);
        const usdt  = (acct.balances || []).find((b) => b.asset === 'USDT') || {};
        const free  = parseFloat(usdt.free   || 0);
        const locked= parseFloat(usdt.locked || 0);
        return { free, locked, total: free + locked, available: free };
      }
    },

    async getOpenPositions() {
      if (!isFut) return [];
      const acct = await req('GET', '/fapi/v2/account', {}, true);
      return (acct.positions || [])
        .filter((p) => Math.abs(parseFloat(p.positionAmt)) > 0)
        .map((p) => {
          const amt   = parseFloat(p.positionAmt);
          const entry = parseFloat(p.entryPrice);
          const mark  = parseFloat(p.markPrice || p.entryPrice);
          const lev   = parseInt(p.leverage || 1);
          const pnl   = parseFloat(p.unrealizedProfit || 0);
          const pnlPct= entry > 0 ? (pnl / (Math.abs(amt) * entry / lev)) * 100 : 0;
          return {
            symbol:            p.symbol,
            side:              amt > 0 ? 'BUY' : 'SELL',
            entry,
            current_price:     mark,
            quantity:          Math.abs(amt),
            leverage:          lev,
            profit:            parseFloat(pnl.toFixed(4)),
            profit_pct:        parseFloat(pnlPct.toFixed(2)),
            liquidation_price: parseFloat(p.liquidationPrice || 0),
            margin_used:       parseFloat(p.initialMargin    || 0),
            open_time:         null,
          };
        });
    },

    async getAllOpenOrders() {
      if (isFut) return req('GET', '/fapi/v1/openOrders', {}, true).catch(() => []);
      return req('GET', '/api/v3/openOrders', {}, true).catch(() => []);
    },

    async cancelOrder(symbol, orderId) {
      if (isFut) return req('DELETE', '/fapi/v1/order', { symbol, orderId }, true);
      return req('DELETE', '/api/v3/order', { symbol, orderId }, true);
    },

    async setLeverage(symbol, leverage) {
      return req('POST', '/fapi/v1/leverage', { symbol, leverage }, true);
    },

    async setMarginType(symbol, marginType) {
      return req('POST', '/fapi/v1/marginType', { symbol, marginType }, true).catch(() => {});
    },

    // ── Order Placement ──────────────────────────────────────────────────────
    async placeMarketOrder(symbol, side, quantity, positionSide) {
      const params = { symbol, side, type: 'MARKET', quantity: String(quantity) };
      if (isFut && positionSide) params.positionSide = positionSide;
      return isFut
        ? req('POST', '/fapi/v1/order', params, true)
        : req('POST', '/api/v3/order', params, true);
    },

    async placeStopOrder(symbol, side, quantity, stopPrice, positionSide) {
      const sp = parseFloat(stopPrice).toFixed(8);
      const params = {
        symbol, side, type: isFut ? 'STOP_MARKET' : 'STOP_LOSS_LIMIT',
        quantity: String(quantity), stopPrice: sp, timeInForce: 'GTC',
        ...(isFut && !positionSide ? {} : { positionSide }),
        ...(isFut ? {} : { price: sp }),
      };
      if (!isFut) delete params.positionSide;
      return isFut
        ? req('POST', '/fapi/v1/order', params, true)
        : req('POST', '/api/v3/order', params, true);
    },

    async placeTakeProfitOrder(symbol, side, quantity, price, positionSide) {
      const px = parseFloat(price).toFixed(8);
      const params = {
        symbol, side,
        type: isFut ? 'TAKE_PROFIT_MARKET' : 'LIMIT',
        quantity: String(quantity),
        ...(isFut ? { stopPrice: px } : { price: px }),
        timeInForce: 'GTC',
        ...(isFut && positionSide ? { positionSide } : {}),
      };
      if (!isFut) delete params.positionSide;
      return isFut
        ? req('POST', '/fapi/v1/order', params, true)
        : req('POST', '/api/v3/order', params, true);
    },

    // ── PNL & Fill Helpers ────────────────────────────────────────────────────
    async getActualFillPrice(symbol, openTime, side, limit = 50) {
      try {
        const startTime = openTime ? new Date(openTime).getTime() : Date.now() - 3600000;
        const trades = isFut
          ? await req('GET', '/fapi/v1/userTrades', { symbol, startTime, limit }, true)
          : await req('GET', '/api/v3/myTrades',   { symbol, startTime, limit }, true);
        if (!trades?.length) return null;
        const relevant = trades.filter((t) => {
          if (isFut) return t.side === side;
          return t.isBuyer === (side === 'BUY');
        });
        if (!relevant.length) return null;
        const last = relevant[relevant.length - 1];
        return parseFloat(last.price || 0);
      } catch { return null; }
    },

    async getRealizedPnlRange(symbol, startTime, endTime) {
      try {
        if (!isFut) return { total: null };
        const trades = await req('GET', '/fapi/v1/userTrades', { symbol, startTime, endTime, limit: 100 }, true);
        if (!trades?.length) return { total: null };
        const total = trades.reduce((s, t) => s + parseFloat(t.realizedPnl || 0), 0);
        return { total: parseFloat(total.toFixed(4)) };
      } catch { return { total: null }; }
    },
  };
}

// ─── PUBLIC (NO KEY) CLIENTS ──────────────────────────────────────────────────
function makePublicClient(base, isFut) {
  async function getKlines(symbol, interval, limit = 250) {
    const ep = isFut ? 'fapi/v1' : 'api/v1';
    return httpsGet(`${base}/${ep}/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`);
  }

  async function getActivePairs(minVolume = 1_000_000) {
    try {
      const ep  = isFut ? '/fapi/v1/ticker/24hr' : '/api/v3/ticker/24hr';
      const url = `${base}${ep}`;
      const tickers = await httpsGet(url);
      if (!Array.isArray(tickers)) return [];
      return tickers
        .filter((t) => {
          const s  = t.symbol;
          const v  = parseFloat(t.quoteVolume || 0);
          const p  = parseFloat(t.lastPrice   || 0);
          const pc = parseFloat(t.priceChangePercent || 0);
          const isUsdtPair = s.endsWith('USDT');
          const notStable  = !['BUSD', 'USDC', 'TUSD', 'DAI', 'FDUSD', 'USDP'].some((x) => s.startsWith(x));
          const notLev     = !s.match(/\d+[LBS]USDT/);
          return isUsdtPair && notStable && notLev && v >= minVolume && p > 0 && Math.abs(pc) < 50;
        })
        .sort((a, b) => parseFloat(b.quoteVolume) - parseFloat(a.quoteVolume))
        .map((t) => ({ symbol: t.symbol, volume: parseFloat(t.quoteVolume), price: parseFloat(t.lastPrice) }));
    } catch (err) {
      logger.error('[GET-PAIRS-ERR]', { err: err.message });
      return [];
    }
  }

  return { getKlines, getActivePairs };
}

const publicSpot    = makePublicClient(PUBLIC_SPOT_BASE,  false);
const publicFutures = makePublicClient(PUBLIC_FUT_BASE,   true);

module.exports = { createClient, publicSpot, publicFutures };
