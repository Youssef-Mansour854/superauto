const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const mongoose = require('mongoose');

const ROOT = path.join(__dirname, '..');
const EXPECTED_MODES = {
  COUNTER_TREND: 'enforce',
  LONDON_NY_CROSSOVER: 'enforce',
  CROSSOVER_ANY_SESSION: 'enforce',
  FRIDAY: 'shadow'
};
const CURRENT_STRATEGY_VERSION = 'filters-2';
const EXIT_MODEL_VERSION = 'touch-v1';
let failures = 0;

function loadEnv() {
  const envPath = path.join(ROOT, '.env');
  if (!fs.existsSync(envPath)) return;
  const raw = fs.readFileSync(envPath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!match) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!process.env[match[1]]) process.env[match[1]] = value;
  }
}

function printCheck(label, passed, details) {
  console.log(`${passed ? 'PASS' : 'FAIL'} ${label}${details ? ` — ${details}` : ''}`);
  if (!passed) failures += 1;
}

function printWarning(label, details) {
  console.log(`WARN ${label} — ${details}`);
}

function readMode(name, fallback) {
  const value = process.env[`FILTER_${name}_MODE`];
  if (value === undefined || value.trim() === '') return fallback;
  const normalized = value.trim().toLowerCase();
  if (!['off', 'shadow', 'enforce'].includes(normalized)) {
    throw new Error(`Invalid FILTER_${name}_MODE; expected off, shadow, or enforce.`);
  }
  return normalized;
}

function buildConfig() {
  const config = {
    filterModes: {
      COUNTER_TREND: readMode('COUNTER_TREND', 'enforce'),
      LONDON_NY_CROSSOVER: readMode('LONDON_NY_CROSSOVER', 'enforce'),
      CROSSOVER_ANY_SESSION: readMode('CROSSOVER_ANY_SESSION', 'enforce'),
      FRIDAY: readMode('FRIDAY', 'shadow')
    },
    exitVariant: process.env.EXIT_VARIANT || 'CURRENT',
    exitModelVersion: EXIT_MODEL_VERSION
  };
  return {
    config,
    configHash: crypto.createHash('sha256').update(JSON.stringify(config)).digest('hex')
  };
}

function validDate(value) {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

function candleKey(record) {
  const candleTime = validDate(record.sourceCandleCloseTime);
  return record.symbol && candleTime
    ? `${record.symbol}|${candleTime.getTime()}`
    : null;
}

function isMonToThuInCairo(value) {
  const date = validDate(value);
  if (!date) return false;
  const weekday = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Africa/Cairo',
    weekday: 'short'
  }).format(date);
  return ['Mon', 'Tue', 'Wed', 'Thu'].includes(weekday);
}

function hasExpectedVersionLine(text) {
  return typeof text === 'string'
    && text.trimEnd().split(/\r?\n/).pop() === `Strategy version: ${CURRENT_STRATEGY_VERSION}`;
}

async function findAll(collection, filter, projection) {
  return collection.find(filter, projection ? { projection } : undefined).toArray();
}

async function verify() {
  loadEnv();
  if (!process.env.MONGODB_URI) {
    printCheck('database connection configured', false, 'MONGODB_URI is missing.');
    return;
  }

  const { config, configHash } = buildConfig();
  const configIsExpected = Object.entries(EXPECTED_MODES)
    .every(([name, value]) => config.filterModes[name] === value)
    && config.exitVariant === 'CURRENT';
  printCheck(
    'production filter and exit configuration',
    configIsExpected,
    `modes=${JSON.stringify(config.filterModes)}; EXIT_VARIANT=${config.exitVariant}`
  );

  try {
    await mongoose.connect(process.env.MONGODB_URI, {
      serverSelectionTimeoutMS: 15000,
      readPreference: 'secondaryPreferred'
    });
  } catch {
    printCheck('read-only database connection', false, 'Connection failed; connection details suppressed.');
    return;
  }

  try {
    const db = mongoose.connection.db;
    if (!db) {
      printCheck('database handle available', false);
      return;
    }

    const versions = await findAll(
      db.collection('strategy_versions'),
      { configHash },
      { version: 1, configHash: 1, startedAt: 1, config: 1 }
    );
    const version = versions.length === 1 ? versions[0] : null;
    const startedAt = version && validDate(version.startedAt);
    const snapshot = version && version.config;
    const snapshotIsExpected = Boolean(
      snapshot
      && snapshot.filterModes
      && Object.entries(EXPECTED_MODES).every(([name, value]) => snapshot.filterModes[name] === value)
      && snapshot.exitVariant === 'CURRENT'
      && snapshot.exitModelVersion === EXIT_MODEL_VERSION
    );
    printCheck(
      'one registered version for current config hash',
      versions.length === 1 && Boolean(startedAt) && version.version === CURRENT_STRATEGY_VERSION && snapshotIsExpected,
      `matchingRows=${versions.length}; startedAt=${startedAt ? startedAt.toISOString() : 'missing'}`
    );
    if (!version || !startedAt) return;

    const afterStart = { $gte: startedAt };
    const [trades, history, detailedLogs, blockedSignals] = await Promise.all([
      findAll(db.collection('trades'), { timestamp: afterStart }, {
        _id: 1, symbol: 1, sourceCandleCloseTime: 1, timestamp: 1,
        strategyVersion: 1, strategyConfigHash: 1, status: 1
      }),
      findAll(db.collection('trade_history'), { entryTimestamp: afterStart }, {
        tradeId: 1, symbol: 1, sourceCandleCloseTime: 1, entryTimestamp: 1,
        strategyVersion: 1, strategyConfigHash: 1, status: 1
      }),
      findAll(db.collection('detailed_trade_logs'), { entryTimestamp: afterStart }, {
        tradeId: 1, symbol: 1, sourceCandleCloseTime: 1, entryTimestamp: 1,
        strategyVersion: 1, strategyConfigHash: 1, status: 1, telegramSent: 1, telegramText: 1
      }),
      findAll(db.collection('blocked_signals'), { entryTimestamp: afterStart }, {
        tradeId: 1, symbol: 1, sourceCandleCloseTime: 1, entryTimestamp: 1,
        strategyVersion: 1, strategyConfigHash: 1, blockedBy: 1
      })
    ]);

    const newTradeDocs = [...trades, ...history, ...detailedLogs];
    const missingVersion = newTradeDocs.filter(record =>
      record.strategyVersion !== CURRENT_STRATEGY_VERSION || record.strategyConfigHash !== configHash
    );
    printCheck(
      'post-start trades carry filters-2 version and config hash',
      missingVersion.length === 0,
      `checked=${newTradeDocs.length}; missingOrMismatched=${missingVersion.length}`
    );

    const sentMessages = detailedLogs.filter(record => record.telegramSent === true);
    const missingVersionLine = sentMessages.filter(record => !hasExpectedVersionLine(record.telegramText));
    const sentTradeIds = new Set(sentMessages.map(record => record.tradeId).filter(Boolean));
    const acceptedTradesWithoutMessage = trades.filter(record =>
      record.status === 'ALERT_SENT' && !sentTradeIds.has(String(record._id))
    );
    printCheck(
      'sent entry messages end with version line',
      missingVersionLine.length === 0 && acceptedTradesWithoutMessage.length === 0,
      `sentLogs=${sentMessages.length}; malformed=${missingVersionLine.length}; acceptedWithoutSentLog=${acceptedTradesWithoutMessage.length}`
    );

    const keys = new Set();
    for (const collectionRows of [trades, history, detailedLogs]) {
      for (const record of collectionRows) {
        const key = candleKey(record);
        if (key) keys.add(key);
      }
    }
    const collisions = blockedSignals.filter(record => {
      const key = candleKey(record);
      return key && keys.has(key);
    });
    printCheck(
      'blocked signals isolated from trade collections',
      collisions.length === 0,
      `blockedChecked=${blockedSignals.length}; matchingTradeDocuments=${collisions.length}`
    );

    const acceptedWeekdaySignals = trades.filter(record =>
      record.strategyVersion === CURRENT_STRATEGY_VERSION
      && validDate(record.timestamp) >= startedAt
      && isMonToThuInCairo(record.timestamp)
    );
    const blockedWeekdaySignals = blockedSignals.filter(record =>
      record.strategyVersion === CURRENT_STRATEGY_VERSION
      && isMonToThuInCairo(record.entryTimestamp)
    );
    const signalCount = acceptedWeekdaySignals.length + blockedWeekdaySignals.length;
    const blockedRatio = signalCount ? blockedWeekdaySignals.length / signalCount : 0;
    if (signalCount === 0 || blockedRatio < 0.1 || blockedRatio > 0.6) {
      printWarning(
        'weekday Mon–Thu blocked-signal ratio',
        `blocked=${blockedWeekdaySignals.length}; accepted=${acceptedWeekdaySignals.length}; ratio=${(blockedRatio * 100).toFixed(1)}%; expected 10%–60%`
      );
    } else {
      printCheck(
        'weekday Mon–Thu blocked-signal ratio',
        true,
        `blocked=${blockedWeekdaySignals.length}; accepted=${acceptedWeekdaySignals.length}; ratio=${(blockedRatio * 100).toFixed(1)}%`
      );
    }

    const [oldTrades, oldHistory, oldLogs] = await Promise.all([
      findAll(db.collection('trades'), { timestamp: { $lt: startedAt } }, {
        strategyVersion: 1, strategyConfigHash: 1
      }),
      findAll(db.collection('trade_history'), { entryTimestamp: { $lt: startedAt } }, {
        strategyVersion: 1, strategyConfigHash: 1
      }),
      findAll(db.collection('detailed_trade_logs'), { entryTimestamp: { $lt: startedAt } }, {
        strategyVersion: 1, strategyConfigHash: 1
      })
    ]);
    const rewrittenOld = [...oldTrades, ...oldHistory, ...oldLogs].filter(record =>
      record.strategyVersion === CURRENT_STRATEGY_VERSION || record.strategyConfigHash === configHash
    );
    printCheck(
      'pre-start trades were not stamped by this deployment',
      rewrittenOld.length === 0,
      `checked=${oldTrades.length + oldHistory.length + oldLogs.length}; filters-2 stamps=${rewrittenOld.length}`
    );

    const [accountStates, closedHistory] = await Promise.all([
      findAll(db.collection('accountstates'), {}, {
        accountId: 1, totalTrades: 1, lastTradeId: 1, updatedAt: 1
      }),
      findAll(db.collection('trade_history'), { status: { $in: ['WIN', 'LOSS', 'BREAKEVEN'] } }, {
        tradeId: 1
      })
    ]);
    const closedTradeIds = new Set(closedHistory.map(record => record.tradeId).filter(Boolean));
    const blockedTradeIds = new Set(blockedSignals.map(record => record.tradeId).filter(Boolean));
    const unmatchedBalanceMarkers = accountStates.filter(state =>
      (state.lastTradeId && (!closedTradeIds.has(state.lastTradeId) || blockedTradeIds.has(state.lastTradeId)))
      || (!state.lastTradeId && Number(state.totalTrades || 0) > 0)
    );
    printCheck(
      'account-state balance markers correspond to closed trades',
      unmatchedBalanceMarkers.length === 0,
      `accountStates=${accountStates.length}; unmatchedLatestMutationMarkers=${unmatchedBalanceMarkers.length}`
    );
  } finally {
    await mongoose.disconnect();
  }
}

if (process.argv.includes('--help')) {
  console.log('Read-only deployment verification. Set MONGODB_URI and filter variables, then run: node scripts/verify_deploy.cjs');
} else if (require.main === module) {
  verify()
    .then(() => {
      process.exitCode = failures === 0 ? 0 : 1;
    })
    .catch(() => {
      console.error('FAIL deployment verification; details suppressed.');
      process.exitCode = 1;
    })
    .finally(async () => {
      if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
    });
}

module.exports = {
  buildConfig,
  candleKey,
  hasExpectedVersionLine,
  isMonToThuInCairo,
  CURRENT_STRATEGY_VERSION
};
