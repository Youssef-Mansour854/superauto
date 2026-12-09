// Usage: npm run shadow:historical-replay -- [--offline] [--out-dir=reports/path]
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const {
  evaluateShadowVariant,
  SHADOW_ENGINE_VERSION,
  SHADOW_VARIANTS
} = require('../.shadow-build/lib/shadowSimulation.js');
const { EXIT_MODEL_VERSION } = require('../.shadow-build/lib/exitEngine.js');

const ROOT = path.join(__dirname, '..');
const FIVE_MINUTES = 5 * 60 * 1000;
const CURRENT_PARITY_TOLERANCE_USD = 0.005;
const STATUS_CLOSED = ['WIN', 'LOSS', 'BREAKEVEN'];
const MISMATCH_CAUSES = [
  'candle-window',
  'hard-stop-precedence',
  'lock-threshold',
  'breakeven-buffer',
  'same-candle-ambiguity',
  'data-gap',
  'other'
];
const DEFAULT_REPLAY_HORIZON_MINUTES = 120;
const LOCAL_CANDLE_DIRECTORY = path.join(ROOT, 'data');

function loadEnv() {
  const file = path.join(ROOT, '.env');
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!match || process.env[match[1]]) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"'))
      || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    process.env[match[1]] = value;
  }
}

function argument(name, fallback) {
  const prefix = `--${name}=`;
  const value = process.argv.find(item => item.startsWith(prefix));
  return value ? value.slice(prefix.length) : fallback;
}

function parseTime(value) {
  if (value instanceof Date) return value.getTime();
  if (value === null || value === undefined || value === '') return null;
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : null;
}

function normalizeSymbol(value) {
  const symbol = String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (symbol.includes('XAU') || symbol.includes('GOLD')) return 'XAU/USD';
  if (symbol === 'EURUSD') return 'EUR/USD';
  if (symbol.length === 6) return `${symbol.slice(0, 3)}/${symbol.slice(3)}`;
  return String(value || '').toUpperCase();
}

function apiSymbol(value) {
  const normalized = normalizeSymbol(value);
  if (normalized === 'XAU/USD' || normalized === 'EUR/USD') return normalized;
  return normalized;
}

function candleFromRow(row) {
  const rawTime = row.datetime || row.dateTime || row.time;
  let openTime;
  if (typeof rawTime === 'number' || /^\d{10,13}$/.test(String(rawTime))) {
    const numeric = Number(rawTime);
    openTime = numeric < 1e12 ? numeric * 1000 : numeric;
  } else {
    const dateTime = String(rawTime || '').trim();
    openTime = Date.parse(/[zZ]|[+-]\d\d:\d\d$/.test(dateTime)
      ? dateTime
      : `${dateTime.replace(' ', 'T')}Z`);
  }
  const values = {
    open: numeric(row.open),
    high: numeric(row.high),
    low: numeric(row.low),
    close: numeric(row.close)
  };
  if (!Number.isFinite(openTime) || Object.values(values).some(value => value === null)) return null;
  return {
    openTime,
    closeTime: openTime + FIVE_MINUTES,
    ...values
  };
}

function candleKey(symbol, openTime) {
  return `${normalizeSymbol(symbol)}|${openTime}`;
}

function addCandle(candles, symbol, candle) {
  candles.set(candleKey(symbol, candle.openTime), candle);
}

function loadLocalCandles() {
  const candles = new Map();
  const files = fs.existsSync(LOCAL_CANDLE_DIRECTORY)
    ? fs.readdirSync(LOCAL_CANDLE_DIRECTORY)
      .filter(name => /^xau_usd_5m.*\.json$/i.test(name))
      .sort()
      .map(name => path.join(LOCAL_CANDLE_DIRECTORY, name))
    : [];
  for (const fullPath of files) {
    const file = path.relative(ROOT, fullPath);
    const rows = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
    if (!Array.isArray(rows)) throw new Error(`${file} must contain a candle array`);
    for (const row of rows) {
      const candle = candleFromRow(row);
      if (candle) addCandle(candles, 'XAU/USD', candle);
    }
  }
  return candles;
}

function getCandle(candles, symbol, openTime) {
  return candles.get(candleKey(symbol, openTime));
}

function candleOpensBetween(entryTime, endTime) {
  const first = Math.floor(entryTime / FIVE_MINUTES) * FIVE_MINUTES;
  const last = Math.floor(Math.max(entryTime, endTime - 1) / FIVE_MINUTES) * FIVE_MINUTES;
  const opens = [];
  for (let open = first; open <= last; open += FIVE_MINUTES) opens.push(open);
  return opens;
}

function expectedMissingOpens(trade, candles, endTime) {
  return candleOpensBetween(trade.entryTime, endTime)
    .filter(openTime => !getCandle(candles, trade.symbol, openTime));
}

function utcDateTime(timestamp) {
  return new Date(timestamp).toISOString().replace('T', ' ').slice(0, 19);
}

function fetchGroups(missingByTrade) {
  const groups = new Map();
  for (const { trade, opens } of missingByTrade) {
    for (const openTime of opens) {
      const date = new Date(openTime).toISOString().slice(0, 10);
      const key = `${apiSymbol(trade.symbol)}|${date}`;
      const group = groups.get(key) || {
        symbol: apiSymbol(trade.symbol),
        opens: []
      };
      group.opens.push(openTime);
      groups.set(key, group);
    }
  }
  return [...groups.values()];
}

async function fetchMissingCandles(candles, missingByTrade, enabled) {
  const groups = fetchGroups(missingByTrade);
  const errors = [];
  if (groups.length === 0 || !enabled) return { errors, requests: 0 };
  const apiKey = (process.env.TWELVEDATA_API_KEY || '').split(',').map(key => key.trim()).find(Boolean);
  if (!apiKey) {
    return {
      errors: groups.map(group => ({
        symbol: group.symbol,
        start: utcDateTime(Math.min(...group.opens)),
        end: utcDateTime(Math.max(...group.opens) + FIVE_MINUTES - 1),
        error: 'TWELVEDATA_API_KEY is not configured'
      })),
      requests: 0
    };
  }

  let requests = 0;
  for (const group of groups) {
    const start = Math.min(...group.opens);
    const end = Math.max(...group.opens) + FIVE_MINUTES - 1;
    const url = new URL('https://api.twelvedata.com/time_series');
    url.searchParams.set('symbol', group.symbol);
    url.searchParams.set('interval', '5min');
    url.searchParams.set('start_date', utcDateTime(start));
    url.searchParams.set('end_date', utcDateTime(end));
    url.searchParams.set('timezone', 'UTC');
    url.searchParams.set('apikey', apiKey);

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(url, { signal: controller.signal });
      requests++;
      if (!response.ok) {
        errors.push({ symbol: group.symbol, start: utcDateTime(start), end: utcDateTime(end), error: `HTTP ${response.status}` });
        continue;
      }
      const body = await response.json();
      if (!Array.isArray(body.values)) {
        errors.push({ symbol: group.symbol, start: utcDateTime(start), end: utcDateTime(end), error: 'Twelve Data returned no candle values' });
        continue;
      }
      for (const row of body.values) {
        const candle = candleFromRow(row);
        if (candle) addCandle(candles, group.symbol, candle);
      }
    } catch (error) {
      errors.push({
        symbol: group.symbol,
        start: utcDateTime(start),
        end: utcDateTime(end),
        error: error && error.name === 'AbortError' ? 'request timed out' : 'request failed'
      });
    } finally {
      clearTimeout(timeout);
    }
  }
  return { errors, requests };
}

function barsForWindow(candles, trade, endTime) {
  return candleOpensBetween(trade.entryTime, endTime)
    .map(openTime => getCandle(candles, trade.symbol, openTime))
    .filter(Boolean)
    .filter(candle => candle.closeTime > trade.entryTime && candle.closeTime <= endTime)
    .sort((a, b) => a.openTime - b.openTime);
}

function replayInput(trade) {
  const atr = Number(trade.atr);
  const initialSl = Number.isFinite(Number(trade.initialSl))
    ? Number(trade.initialSl)
    : trade.action === 'BUY'
      ? trade.entryPrice - atr * 1.5
      : trade.entryPrice + atr * 1.5;
  return {
    action: trade.action,
    symbol: trade.symbol,
    entryPrice: trade.entryPrice,
    initialSl,
    tpPrice: trade.tpPrice,
    atr,
    lotSize: trade.lotSize,
    entryTimestamp: trade.entryTime,
    breakevenBufferPoints: /XAU|GOLD/i.test(trade.symbol) ? 0.5 : 0,
    hardStopMultiplier: /QQQ|IXIC/i.test(trade.symbol) ? 2.5 : 3
  };
}

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function numeric(value) {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return finite(parsed) ? parsed : null;
}

function liveCandleComparison(trade, candles) {
  const stored = trade.liveExitCandle;
  const openTime = stored && numeric(stored.openTime);
  if (!stored || openTime === null) return { available: false, matches: null };
  const source = getCandle(candles, trade.symbol, openTime);
  if (!source) return { available: true, matches: false, source: null };
  const fields = ['open', 'high', 'low', 'close'];
  const matches = fields.every(field => numeric(stored[field]) !== null
    && Math.abs(numeric(stored[field]) - source[field]) <= 0.000001);
  return { available: true, matches, source };
}

function managementEvents(events, kind) {
  return (Array.isArray(events) ? events : [])
    .filter(event => event.kind === kind)
    .map(event => ({
      candleOpenTime: numeric(event.candleOpenTime),
      price: numeric(event.toStop) ?? numeric(event.price)
    }));
}

function eventsDiffer(left, right, comparePrice) {
  if (left.length !== right.length) return true;
  return left.some((event, index) =>
    event.candleOpenTime !== right[index].candleOpenTime
    || (comparePrice && event.price !== right[index].price));
}

function classifyMismatchCause(trade, current, coverage, candleComparison) {
  if (!coverage.complete) return 'data-gap';
  if (candleComparison.available && !candleComparison.matches) return 'data-gap';
  if (!current) return 'other';
  if (typeof trade.liveAmbiguousSameCandle === 'boolean'
    && trade.liveAmbiguousSameCandle !== Boolean(current.ambiguousSameCandle)) {
    return 'same-candle-ambiguity';
  }
  if (!current.resolved) return 'other';
  if (trade.exitReason && current.exitKind !== trade.exitReason
    && (trade.exitReason === 'HARD_STOP' || current.exitKind === 'HARD_STOP')) {
    return 'hard-stop-precedence';
  }

  const liveEvents = Array.isArray(trade.liveExitEvents) ? trade.liveExitEvents : [];
  const liveLocks = managementEvents(liveEvents, 'PROFIT_LOCK');
  const replayLocks = managementEvents(current.exitEvents, 'PROFIT_LOCK');
  if (eventsDiffer(liveLocks, replayLocks, true)) return 'lock-threshold';

  const liveBreakeven = managementEvents(liveEvents, 'BREAKEVEN_SET');
  const replayBreakeven = managementEvents(current.exitEvents, 'BREAKEVEN_SET');
  if (liveBreakeven.length === replayBreakeven.length
    && liveBreakeven.length > 0
    && liveBreakeven.every((event, index) =>
      event.candleOpenTime === replayBreakeven[index].candleOpenTime)
    && liveBreakeven.some((event, index) => event.price !== replayBreakeven[index].price)) {
    return 'breakeven-buffer';
  }

  if (typeof trade.liveEntryCandlePartial === 'boolean'
    && trade.liveEntryCandlePartial !== Boolean(current.entryCandlePartial)) {
    return 'candle-window';
  }
  if (trade.closedAt !== current.exitCandleCloseTime) return 'candle-window';
  if (finite(trade.exitPrice) && finite(current.exitPrice)
    && Math.abs(trade.exitPrice - current.exitPrice) > 0.005) return 'other';
  return 'other';
}

function safeFileName(value) {
  return String(value).replace(/[^A-Za-z0-9._-]/g, '_');
}

function writeJson(file, value) {
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function loadLinkedTrades(db, records) {
  const ids = records
    .map(record => record.tradeId)
    .filter(value => mongoose.Types.ObjectId.isValid(value))
    .map(value => new mongoose.Types.ObjectId(value));
  if (ids.length === 0) return Promise.resolve(new Map());
  return db.collection('trades')
    .find({ _id: { $in: ids } }, {
      projection: { initialSl: 1, atr: 1, action: 1, timestamp: 1 }
    })
    .toArray()
    .then(rows => new Map(rows.map(row => [String(row._id), row])));
}

function makeTrade(record, linkedTrade) {
  const entryTime = parseTime(record.entryTimestamp);
  const closedAt = parseTime(record.closedAt);
  const action = record.action;
  const entryPrice = numeric(record.entryPrice);
  const tpPrice = numeric(record.tpPrice);
  const atr = numeric(record.atr);
  const lotSize = numeric(record.lotSize);
  const linkedInitialSl = linkedTrade ? numeric(linkedTrade.initialSl) : null;
  const recordInitialSl = numeric(record.initialSl);
  const initialSl = linkedInitialSl !== null
    ? linkedInitialSl
    : recordInitialSl !== null
      ? recordInitialSl
      : null;
  const trade = {
    tradeId: String(record.tradeId || record._id),
    symbol: normalizeSymbol(record.symbol),
    action,
    entryTime,
    closedAt,
    entryPrice,
    tpPrice,
    atr,
    lotSize,
    initialSl,
    initialSlSource: linkedInitialSl !== null
      ? 'trades.initialSl'
      : recordInitialSl !== null
        ? 'detailed_trade_logs.initialSl'
        : 'derived-from-entry-atr',
    liveNetPnLUSD: numeric(record.netPnLUSD),
    exitPrice: numeric(record.exitPrice),
    exitReason: record.exitReason || null,
    exitModelVersion: record.exitModelVersion || 'unversioned',
    entryFilterVersion: record.entryFilterVersion || 'unversioned',
    entryFilterMode: record.entryFilterMode || null,
    status: record.status,
    liveExitCandle: record.exitCandle || null,
    liveExitEvents: Array.isArray(record.exitEvents) ? record.exitEvents : [],
    liveAmbiguousSameCandle: record.ambiguousSameCandle,
    liveEntryCandlePartial: record.entryCandlePartial,
    liveStopAtExit: numeric(record.stopAtExit)
  };
  if (trade.initialSl === null && atr !== null && entryPrice !== null) {
    trade.initialSl = action === 'BUY'
      ? entryPrice - atr * 1.5
      : entryPrice + atr * 1.5;
  }
  trade.eligible = STATUS_CLOSED.includes(record.status)
    && finite(entryTime)
    && finite(closedAt)
    && closedAt > entryTime
    && finite(trade.liveNetPnLUSD)
    && entryPrice !== null
    && entryPrice > 0
    && tpPrice !== null
    && tpPrice > 0
    && atr !== null
    && atr > 0
    && lotSize !== null
    && lotSize > 0
    && Boolean(record.symbol)
    && (action === 'BUY' || action === 'SELL');
  return trade;
}

function printGate(gate) {
  console.log(`CURRENT parity: ${gate.matches}/${gate.comparableTrades} (${(gate.parity * 100).toFixed(2)}%)`);
  console.log(`Coverage complete: ${gate.coverageComplete} | target: >=95.00%`);
  if (gate.mismatches.length === 0) {
    console.log('CURRENT mismatches: none');
    return;
  }
  console.log('CURRENT mismatches:');
  for (const mismatch of gate.mismatches) {
    console.log(`  ${mismatch.tradeId}: ${mismatch.mismatchCause}; live=${mismatch.liveNetPnLUSD}, replay=${mismatch.replayCurrentNetPnLUSD}, liveExit=${mismatch.liveExitKind || '-'}@${mismatch.liveClosedAt || '-'}, replayExit=${mismatch.replayExitKind || '-'}@${mismatch.replayClosedAt || '-'}`);
  }
}

function halfMetrics(trades, variantName) {
  const coveredTrades = trades.filter(trade => trade.variantWindowComplete === true);
  const observed = coveredTrades
    .map(trade => {
      const variant = trade.variants && trade.variants[variantName];
      if (!variant || !finite(variant.netPnLUSD) || !finite(trade.lotSize) || trade.lotSize <= 0) return null;
      return {
        netPnLUSD: variant.netPnLUSD,
        normalizedPer001: variant.netPnLUSD * (0.01 / trade.lotSize),
        resolved: variant.resolved
      };
    })
    .filter(Boolean);
  const realized = observed.filter(result => result.resolved);
  return {
    trades: observed.length,
    coverageExcluded: trades.length - coveredTrades.length,
    unresolved: observed.length - realized.length,
    totalNetPnLUSD: Number(observed.reduce((sum, result) => sum + result.netPnLUSD, 0).toFixed(2)),
    meanNetPnLPerTradePer001: observed.length
      ? Number((observed.reduce((sum, result) => sum + result.normalizedPer001, 0) / observed.length).toFixed(4))
      : null,
    resolvedTotalNetPnLUSD: Number(realized.reduce((sum, result) => sum + result.netPnLUSD, 0).toFixed(2)),
    resolvedMeanNetPnLPerTradePer001: realized.length
      ? Number((realized.reduce((sum, result) => sum + result.normalizedPer001, 0) / realized.length).toFixed(4))
      : null
  };
}

async function main() {
  loadEnv();
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is required; no database changes are made.');

  const runId = new Date().toISOString().replace(/[:.]/g, '-');
  const outputDir = path.resolve(ROOT, argument('out-dir', path.join('reports', 'shadow-historical-replay', runId)));
  fs.mkdirSync(outputDir, { recursive: true });

  await mongoose.connect(process.env.MONGODB_URI, {
    serverSelectionTimeoutMS: 15000,
    readPreference: 'secondaryPreferred'
  });

  let trades;
  try {
    const db = mongoose.connection.db;
    const records = await db.collection('detailed_trade_logs')
      .find({ exitModel: 'touch' })
      .project({
        tradeId: 1,
        symbol: 1,
        action: 1,
        status: 1,
        entryTimestamp: 1,
        closedAt: 1,
        entryPrice: 1,
        exitPrice: 1,
        slPrice: 1,
        tpPrice: 1,
        entryFilterVersion: 1,
        entryFilterMode: 1,
        atr: 1,
        lotSize: 1,
        netPnLUSD: 1,
        exitReason: 1,
        exitModelVersion: 1,
        exitCandle: 1,
        exitEvents: 1,
        ambiguousSameCandle: 1,
        entryCandlePartial: 1,
        stopAtExit: 1,
        initialSl: 1
      })
      .sort({ closedAt: 1, entryTimestamp: 1 })
      .toArray();
    const linkedTrades = await loadLinkedTrades(db, records);
    trades = records.map(record => makeTrade(
      record,
      linkedTrades.get(String(record.tradeId || record._id))
    ));
  } finally {
    await mongoose.disconnect();
  }

  const candles = loadLocalCandles();
  const fetchEnabled = !process.argv.includes('--offline');
  const liveWindows = trades
    .filter(trade => trade.eligible)
    .map(trade => ({
      trade,
      opens: expectedMissingOpens(trade, candles, trade.closedAt)
    }))
    .filter(item => item.opens.length > 0);
  const initialFetch = await fetchMissingCandles(candles, liveWindows, fetchEnabled);
  const comparable = [];
  const mismatches = [];
  let coverageComplete = true;

  for (const trade of trades) {
    if (!trade.eligible) {
      const row = {
        tradeId: trade.tradeId,
        exitModel: 'touch',
        exitModelVersion: trade.exitModelVersion,
        entryFilterVersion: trade.entryFilterVersion,
        entryFilterMode: trade.entryFilterMode,
        shadowEngineVersion: SHADOW_ENGINE_VERSION,
        status: trade.status,
        gateEligible: false,
        mismatchCause: 'other',
        explanation: 'TRADE_NOT_SETTLED_OR_REQUIRED_FIELDS_MISSING',
        variants: null
      };
      writeJson(path.join(outputDir, `${safeFileName(trade.tradeId)}.json`), row);
      continue;
    }

    const missing = expectedMissingOpens(trade, candles, trade.closedAt);
    const coverage = {
      complete: missing.length === 0,
      requiredBars: candleOpensBetween(trade.entryTime, trade.closedAt).length,
      missingBarCount: missing.length,
      missingOpens: missing
    };
    coverageComplete = coverageComplete && coverage.complete;
    const bars = barsForWindow(candles, trade, trade.closedAt);
    const candleComparison = liveCandleComparison(trade, candles);
    const current = coverage.complete
      ? evaluateShadowVariant(replayInput(trade), bars, 'CURRENT')
      : null;
    const matches = Boolean(current
      && current.resolved
      && finite(current.netPnLUSD)
      && Math.abs(current.netPnLUSD - trade.liveNetPnLUSD) <= CURRENT_PARITY_TOLERANCE_USD);
    const mismatchCause = matches
      ? null
      : classifyMismatchCause(trade, current, coverage, candleComparison);
    if (mismatchCause !== null && !MISMATCH_CAUSES.includes(mismatchCause)) {
      throw new Error(`Unsupported mismatchCause classification: ${mismatchCause}`);
    }
    const row = {
      tradeId: trade.tradeId,
      exitModel: 'touch',
      exitModelVersion: trade.exitModelVersion,
      entryFilterVersion: trade.entryFilterVersion,
      entryFilterMode: trade.entryFilterMode,
      shadowEngineVersion: SHADOW_ENGINE_VERSION,
      mismatchCause,
      live: {
        status: trade.status,
        netPnLUSD: trade.liveNetPnLUSD,
        exitKind: trade.exitReason,
        exitPrice: trade.exitPrice,
        closedAt: new Date(trade.closedAt).toISOString(),
        exitCandle: trade.liveExitCandle,
        ambiguousSameCandle: trade.liveAmbiguousSameCandle,
        entryCandlePartial: trade.liveEntryCandlePartial,
        stopAtExit: trade.liveStopAtExit,
        exitEvents: trade.liveExitEvents
      },
      replayCurrent: current ? {
        netPnLUSD: current.netPnLUSD,
        exitKind: current.exitKind,
        exitPrice: current.exitPrice,
        exitCandleOpenTime: current.exitCandleOpenTime,
        exitCandleCloseTime: current.exitCandleCloseTime,
        ambiguousSameCandle: current.ambiguousSameCandle,
        stopAtExit: current.stopAtExit,
        breakevenApplied: current.breakevenApplied,
        exitEvents: current.exitEvents
      } : null,
      currentParity: {
        matches,
        toleranceUSD: CURRENT_PARITY_TOLERANCE_USD,
        mismatchCause,
        candleComparison
      },
      dataCoverage: coverage,
      variants: null
    };
    writeJson(path.join(outputDir, `${safeFileName(trade.tradeId)}.json`), row);
    comparable.push({ trade, current, row, matches });
    if (!matches) {
      mismatches.push({
        tradeId: trade.tradeId,
        mismatchCause,
        liveNetPnLUSD: trade.liveNetPnLUSD,
        replayCurrentNetPnLUSD: current ? current.netPnLUSD : null,
        liveExitKind: trade.exitReason,
        replayExitKind: current ? current.exitKind : null,
        liveClosedAt: new Date(trade.closedAt).toISOString(),
        replayClosedAt: current && current.exitCandleCloseTime
          ? new Date(current.exitCandleCloseTime).toISOString()
          : null
      });
    }
  }

  const matches = comparable.filter(item => item.matches).length;
  const parity = comparable.length ? matches / comparable.length : 0;
  const gate = {
    generatedAt: new Date().toISOString(),
    exitModel: 'touch',
    exitModelVersion: EXIT_MODEL_VERSION,
    shadowEngineVersion: SHADOW_ENGINE_VERSION,
    toleranceUSD: CURRENT_PARITY_TOLERANCE_USD,
    threshold: 0.95,
    mismatchCauseCategories: MISMATCH_CAUSES,
    tradesRead: trades.length,
    entryFilterVersions: trades.reduce((counts, trade) => {
      const key = `${trade.entryFilterVersion}/${trade.entryFilterMode || 'unknown-mode'}`;
      counts[key] = (counts[key] || 0) + 1;
      return counts;
    }, {}),
    comparableTrades: comparable.length,
    matches,
    mismatches: mismatches.length,
    parity,
    coverageComplete,
    passed: comparable.length > 0 && coverageComplete && parity >= 0.95,
    fetchRequests: initialFetch.requests,
    fetchErrors: initialFetch.errors,
    mismatchesByTrade: mismatches
  };
  writeJson(path.join(outputDir, 'parity-gate.json'), gate);
  printGate(gate);
  console.log(`Read-only replay files: ${outputDir}`);

  if (!gate.passed) {
    console.log('PARITY GATE FAILED; variant evaluation and comparison were not run.');
    process.exitCode = 2;
    return;
  }

  const variantWindows = trades
    .filter(trade => trade.eligible)
    .map(trade => {
      const endTime = Math.max(trade.closedAt, trade.entryTime + DEFAULT_REPLAY_HORIZON_MINUTES * 60000);
      return { trade, endTime, opens: expectedMissingOpens(trade, candles, endTime) };
    })
    .filter(item => item.opens.length > 0);
  const variantFetch = await fetchMissingCandles(candles, variantWindows, fetchEnabled);

  for (const item of comparable) {
    const trade = item.trade;
    const endTime = Math.max(trade.closedAt, trade.entryTime + DEFAULT_REPLAY_HORIZON_MINUTES * 60000);
    const missing = expectedMissingOpens(trade, candles, endTime);
    const variantBars = barsForWindow(candles, trade, endTime);
    const variants = {};
    for (const spec of SHADOW_VARIANTS) {
      const result = evaluateShadowVariant(replayInput(trade), variantBars, spec.name);
      variants[spec.name] = {
        netPnLUSD: result.netPnLUSD,
        exitKind: result.exitKind,
        exitPrice: result.exitPrice,
        resolved: result.resolved,
        ambiguousSameCandle: result.ambiguousSameCandle,
        exitCandleOpenTime: result.exitCandleOpenTime,
        exitCandleCloseTime: result.exitCandleCloseTime
      };
    }
    item.row.dataCoverage.variantWindow = {
      complete: missing.length === 0,
      missingBarCount: missing.length,
      missingOpens: missing
    };
    item.trade.variantWindowComplete = missing.length === 0;
    item.row.variants = variants;
    writeJson(path.join(outputDir, `${safeFileName(trade.tradeId)}.json`), item.row);
  }

  const chronological = comparable
    .map(item => ({
      ...item.trade,
      variants: item.row.variants,
      variantWindowComplete: item.trade.variantWindowComplete
    }))
    .sort((a, b) => a.closedAt - b.closedAt);
  const midpoint = Math.floor(chronological.length / 2);
  const summary = {
    generatedAt: new Date().toISOString(),
    exitModel: 'touch',
    exitModelVersion: EXIT_MODEL_VERSION,
    shadowEngineVersion: SHADOW_ENGINE_VERSION,
    parityGatePassed: true,
    variantFetchRequests: variantFetch.requests,
    variantFetchErrors: variantFetch.errors,
    normalization: 'net PnL scaled by 0.01 / lotSize',
    variants: Object.fromEntries(SHADOW_VARIANTS.map(spec => [
      spec.name,
      {
        all: halfMetrics(chronological, spec.name),
        firstHalf: halfMetrics(chronological.slice(0, midpoint), spec.name),
        secondHalf: halfMetrics(chronological.slice(midpoint), spec.name)
      }
    ]))
  };
  writeJson(path.join(outputDir, 'variant-summary.json'), summary);

  console.log('Variant totals (CURRENT parity gate passed):');
  for (const spec of SHADOW_VARIANTS) {
    const result = summary.variants[spec.name].all;
    console.log(`  ${spec.name}: total=$${result.totalNetPnLUSD.toFixed(2)}, mean/0.01lot=$${result.meanNetPnLPerTradePer001 ?? 'n/a'}, resolved=${result.trades - result.unresolved}/${result.trades}`);
    console.log(`    first half: ${JSON.stringify(summary.variants[spec.name].firstHalf)}`);
    console.log(`    second half: ${JSON.stringify(summary.variants[spec.name].secondHalf)}`);
  }
  console.log(`Variant summary: ${path.join(outputDir, 'variant-summary.json')}`);
}

main().catch(error => {
  console.error(`Historical replay failed: ${error.message}`);
  process.exitCode = 1;
});
