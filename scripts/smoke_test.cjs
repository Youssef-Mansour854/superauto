const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const CLEAN_ENV_NAMES = [
  'FILTER_COUNTER_TREND_MODE',
  'FILTER_LONDON_NY_CROSSOVER_MODE',
  'FILTER_CROSSOVER_ANY_SESSION_MODE',
  'FILTER_FRIDAY_MODE',
  'EXIT_VARIANT',
  'GOLD_V2_PRESET_ENFORCE'
];
let failures = 0;

function check(label, assertion) {
  try {
    assertion();
    console.log(`PASS ${label}`);
    return true;
  } catch (error) {
    failures += 1;
    console.log(`FAIL ${label}: ${error.message}`);
    return false;
  }
}

function ensureShadowBuild() {
  const result = spawnSync(process.execPath, [
    path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc'),
    '-p',
    path.join(ROOT, 'tsconfig.shadow.json')
  ], {
    cwd: ROOT,
    encoding: 'utf8',
    windowsHide: true
  });

  if (result.status !== 0) {
    const output = `${result.stdout || ''}${result.stderr || ''}`.trim();
    throw new Error(output || `tsc exited with status ${result.status}`);
  }
}

function runOfflineChecks() {
  const savedEnvironment = new Map(
    CLEAN_ENV_NAMES.map(name => [name, process.env[name]])
  );
  for (const name of CLEAN_ENV_NAMES) delete process.env[name];

  try {
    ensureShadowBuild();

    const {
      evaluateEntryFilters,
      getEntryFilterModes,
      isFridayInCairo
    } = require(path.join(ROOT, '.shadow-build', 'lib', 'entryFilters.js'));
    const {
      createEntryVersionMetadata
    } = require(path.join(ROOT, '.shadow-build', 'lib', 'entryFilters.js'));
    const {
      createStrategyConfigSnapshot,
      hashStrategyConfig
    } = require(path.join(ROOT, '.shadow-build', 'lib', 'strategyVersion.js'));
    const {
      EXIT_MODEL_VERSION,
      LIVE_EXIT_POLICY
    } = require(path.join(ROOT, '.shadow-build', 'lib', 'exitEngine.js'));
    const {
      getExitVariantConfig
    } = require(path.join(ROOT, '.shadow-build', 'lib', 'exitVariantConfig.js'));

    const routePath = path.join(ROOT, 'app', 'api', 'scalp', 'route.ts');
    const routeSource = fs.readFileSync(routePath, 'utf8');
    const exitEngineSource = fs.readFileSync(path.join(ROOT, 'lib', 'exitEngine.ts'), 'utf8');
    const defaults = getEntryFilterModes();
    const snapshot = createStrategyConfigSnapshot(defaults, getExitVariantConfig(), EXIT_MODEL_VERSION);
    const baseHash = hashStrategyConfig(snapshot);

    check('default modes are COUNTER_TREND=enforce, LONDON_NY_CROSSOVER=enforce, CROSSOVER_ANY_SESSION=enforce, FRIDAY=shadow', () => {
      assert.deepEqual(defaults, {
        COUNTER_TREND: 'enforce',
        LONDON_NY_CROSSOVER: 'enforce',
        CROSSOVER_ANY_SESSION: 'enforce',
        FRIDAY: 'shadow'
      });
    });
    check('default EXIT_VARIANT is CURRENT', () => {
      assert.equal(getExitVariantConfig(), 'CURRENT');
    });
    check('GOLD_V2_PRESET_ENFORCE defaults effectively off', () => {
      assert.equal(process.env.GOLD_V2_PRESET_ENFORCE, undefined);
      assert.doesNotMatch(routeSource, /GOLD_V2_PRESET_ENFORCE|validateGoldSignalV2/);
    });
    check('exit model version is touch-v1', () => {
      assert.equal(EXIT_MODEL_VERSION, 'touch-v1');
    });
    check('strategy label filters-2 is stamped into entry metadata', () => {
      const metadata = createEntryVersionMetadata('filters-2', baseHash, []);
      assert.equal(metadata.strategyVersion, 'filters-2');
      assert.match(routeSource, /createEntryVersionMetadata\(\s*strategyVersionStamp!\.strategyVersion/);
    });
    check('config snapshot hash is deterministic for identical input', () => {
      assert.equal(hashStrategyConfig(snapshot), hashStrategyConfig({ ...snapshot }));
    });
    for (const name of ['COUNTER_TREND', 'LONDON_NY_CROSSOVER', 'CROSSOVER_ANY_SESSION', 'FRIDAY']) {
      const changed = createStrategyConfigSnapshot(
        { ...defaults, [name]: defaults[name] === 'off' ? 'enforce' : 'off' },
        snapshot.exitVariant,
        snapshot.exitModelVersion
      );
      check(`config hash changes when ${name} mode changes`, () => {
        assert.notEqual(hashStrategyConfig(changed), baseHash);
      });
    }

    const wed = new Date('2026-12-09T10:00:00Z');
    const friday = new Date('2026-12-11T21:30:00Z');
    const thursdayLateUtc = new Date('2026-12-10T23:30:00Z');
    const saturdayEarlyCairo = new Date('2026-12-11T22:10:00Z');
    const cases = [
      {
        label: 'CROSSOVER + LONDON blocks by both crossover filters',
        input: { trendAlignment: 'ALIGNED_WITH_MACRO', triggerReason: 'CROSSOVER', sessionName: 'LONDON', entryTimestamp: wed },
        shouldBlock: true,
        blockedBy: ['LONDON_NY_CROSSOVER', 'CROSSOVER_ANY_SESSION'],
        filterFlags: ['LONDON_NY_CROSSOVER', 'CROSSOVER_ANY_SESSION']
      },
      {
        label: 'CROSSOVER + NEW_YORK blocks by both crossover filters',
        input: { trendAlignment: 'ALIGNED_WITH_MACRO', triggerReason: 'CROSSOVER', sessionName: 'NEW_YORK', entryTimestamp: wed },
        shouldBlock: true,
        blockedBy: ['LONDON_NY_CROSSOVER', 'CROSSOVER_ANY_SESSION'],
        filterFlags: ['LONDON_NY_CROSSOVER', 'CROSSOVER_ANY_SESSION']
      },
      {
        label: 'CROSSOVER + LONDON_NY_OVERLAP is blocked by CROSSOVER_ANY_SESSION',
        input: { trendAlignment: 'ALIGNED_WITH_MACRO', triggerReason: 'CROSSOVER', sessionName: 'LONDON_NY_OVERLAP', entryTimestamp: wed },
        shouldBlock: true, blockedBy: ['CROSSOVER_ANY_SESSION'], filterFlags: ['CROSSOVER_ANY_SESSION']
      },
      {
        label: 'CROSSOVER + ASIAN is blocked by CROSSOVER_ANY_SESSION',
        input: { trendAlignment: 'ALIGNED_WITH_MACRO', triggerReason: 'CROSSOVER', sessionName: 'ASIAN', entryTimestamp: wed },
        shouldBlock: true, blockedBy: ['CROSSOVER_ANY_SESSION'], filterFlags: ['CROSSOVER_ANY_SESSION']
      },
      {
        label: 'CROSSOVER + PACIFIC is blocked by CROSSOVER_ANY_SESSION',
        input: { trendAlignment: 'ALIGNED_WITH_MACRO', triggerReason: 'CROSSOVER', sessionName: 'PACIFIC', entryTimestamp: wed },
        shouldBlock: true, blockedBy: ['CROSSOVER_ANY_SESSION'], filterFlags: ['CROSSOVER_ANY_SESSION']
      },
      {
        label: 'PULLBACK + LONDON is allowed',
        input: { trendAlignment: 'ALIGNED_WITH_MACRO', triggerReason: 'PULLBACK', sessionName: 'LONDON', entryTimestamp: wed },
        shouldBlock: false, blockedBy: [], filterFlags: []
      },
      ...['NEW_YORK', 'LONDON_NY_OVERLAP', 'ASIAN', 'PACIFIC'].map(sessionName => ({
        label: `PULLBACK + ${sessionName} is allowed`,
        input: { trendAlignment: 'ALIGNED_WITH_MACRO', triggerReason: 'PULLBACK', sessionName, entryTimestamp: wed },
        shouldBlock: false, blockedBy: [], filterFlags: []
      })),
      {
        label: 'aligned PULLBACK on Wednesday is allowed with no flags',
        input: { trendAlignment: 'ALIGNED_WITH_MACRO', triggerReason: 'PULLBACK', sessionName: 'PACIFIC', entryTimestamp: wed },
        shouldBlock: false, blockedBy: [], filterFlags: []
      },
      {
        label: 'COUNTER_TREND in any session blocks by COUNTER_TREND',
        input: { trendAlignment: 'COUNTER_TREND', triggerReason: 'PULLBACK', sessionName: 'ASIAN', entryTimestamp: wed },
        shouldBlock: true, blockedBy: ['COUNTER_TREND'], filterFlags: ['COUNTER_TREND']
      },
      {
        label: 'Friday aligned PULLBACK is allowed with FRIDAY shadow flag',
        input: { trendAlignment: 'ALIGNED_WITH_MACRO', triggerReason: 'PULLBACK', sessionName: 'PACIFIC', entryTimestamp: friday },
        shouldBlock: false, blockedBy: [], filterFlags: ['FRIDAY']
      },
      {
        label: 'Friday COUNTER_TREND blocks by COUNTER_TREND and flags FRIDAY',
        input: { trendAlignment: 'COUNTER_TREND', triggerReason: 'PULLBACK', sessionName: 'PACIFIC', entryTimestamp: friday },
        shouldBlock: true, blockedBy: ['COUNTER_TREND'], filterFlags: ['COUNTER_TREND', 'FRIDAY']
      },
      {
        label: 'Thursday 23:30 UTC is Friday in Cairo and flagged',
        input: { trendAlignment: 'ALIGNED_WITH_MACRO', triggerReason: 'PULLBACK', sessionName: 'PACIFIC', entryTimestamp: thursdayLateUtc },
        shouldBlock: false, blockedBy: [], filterFlags: ['FRIDAY']
      },
      {
        label: 'Saturday 00:10 Cairo is not Friday-flagged',
        input: { trendAlignment: 'ALIGNED_WITH_MACRO', triggerReason: 'PULLBACK', sessionName: 'PACIFIC', entryTimestamp: saturdayEarlyCairo },
        shouldBlock: false, blockedBy: [], filterFlags: []
      }
    ];

    for (const testCase of cases) {
      check(testCase.label, () => {
        const actual = evaluateEntryFilters(testCase.input, defaults);
        assert.equal(actual.shouldBlock, testCase.shouldBlock);
        assert.deepEqual(actual.blockedBy, testCase.blockedBy);
        assert.deepEqual(actual.filterFlags, testCase.filterFlags);
      });
    }

    check('Cairo Friday edge timestamps are classified correctly', () => {
      assert.equal(isFridayInCairo(thursdayLateUtc), true);
      assert.equal(isFridayInCairo(friday), true);
      assert.equal(isFridayInCairo(saturdayEarlyCairo), false);
    });

    const allOff = {
      COUNTER_TREND: 'off',
      LONDON_NY_CROSSOVER: 'off',
      CROSSOVER_ANY_SESSION: 'off',
      FRIDAY: 'off'
    };
    check('all four modes off allows every matrix input with no flags', () => {
      for (const testCase of cases) {
        const decision = evaluateEntryFilters(testCase.input, allOff);
        assert.equal(decision.shouldBlock, false, testCase.label);
        assert.deepEqual(decision.blockedBy, [], testCase.label);
        assert.deepEqual(decision.filterFlags, [], testCase.label);
      }
    });

    check('Telegram message builder appends filters-2 as its final line', () => {
      const assignment = routeSource.match(/const telegramMsg =\s*([\s\S]*?);\s*if \(Date\.now\(\)/);
      assert.ok(assignment, 'inline production Telegram message expression was not found');
      const bindings = {
        actionHeader: 'BUY',
        symbol: 'XAU/USD',
        currentClose: 100,
        formatPrice: value => Number(value).toFixed(2),
        sl: 90,
        tp: 110,
        beTargetPrice: 100,
        target80Price: 106,
        posSize: { lotSize: 0.01, actualRiskUSD: 1, hasRiskWarning: false },
        halfProfitUSD: 10,
        profit80USD: 13,
        potentialProfitUSD: 20,
        entryTypeArabic: 'offline fixture',
        groqValidation: { score: 9, reason: 'offline fixture' },
        formatCairoTime: () => 'offline time',
        sourceCandleCloseTime: new Date('2026-12-09T10:00:00Z'),
        sourceSignalExpiresAt: new Date('2026-12-09T10:05:00Z'),
        fetchRes: { feedSource: 'offline fixture' },
        signalDetails: { atr: 2, rsi: 50, ema20: 100, ema100: 99 },
        macroInfo: '',
        riskWarnText: '',
        entryMetadata: { strategyVersion: 'filters-2' }
      };
      const expression = new Function(
        ...Object.keys(bindings),
        `"use strict"; return (${assignment[1]});`
      );
      const message = expression(...Object.values(bindings));
      assert.equal(message.trim().split(/\r?\n/).pop(), 'Strategy version: filters-2');
    });

    check('blocked branch contains no Telegram, accounting, or TradeHistory operations', () => {
      const start = routeSource.indexOf('if (filterDecision.shouldBlock)');
      const end = routeSource.indexOf('const beTargetPrice', start);
      assert.notEqual(start, -1);
      assert.ok(end > start);
      const branch = routeSource.slice(start, end);
      for (const forbidden of [
        'sendTelegramNotification(',
        'applyTradeResultToAccount(',
        'getLiveAccountState(',
        'TradeHistory.create('
      ]) {
        assert.equal(branch.includes(forbidden), false, forbidden);
      }
    });

    check('EXIT_VARIANT is not used by the live exit call', () => {
      const start = routeSource.indexOf('const exitState = runExitEngine(');
      const end = routeSource.indexOf('const exitCandle', start);
      assert.notEqual(start, -1);
      assert.ok(end > start);
      assert.equal(routeSource.slice(start, end).includes('EXIT_VARIANT'), false);
      assert.match(routeSource, /import \{[^}]*runExitEngine[^}]*\} from '@\/lib\/exitEngine'/);
    });

    check('live exit is runExitEngine with omitted policy fields inherited from CURRENT', () => {
      const start = routeSource.indexOf('const exitState = runExitEngine(');
      const end = routeSource.indexOf('const exitCandle', start);
      const liveCall = routeSource.slice(start, end);
      assert.ok(liveCall.includes('runExitEngine('));
      assert.match(liveCall, /breakevenBufferPoints:\s*isGold\s*\?\s*0\.5\s*:\s*0\.0/);
      assert.match(exitEngineSource, /function resolvePolicy\(override\?: Partial<ExitPolicy>\)/);
      assert.match(exitEngineSource, /tiers:\s*override\.tiers \?\? LIVE_EXIT_POLICY\.tiers/);
      assert.match(exitEngineSource, /timeStopMinutes:\s*override\.timeStopMinutes \?\? LIVE_EXIT_POLICY\.timeStopMinutes/);
      assert.equal(LIVE_EXIT_POLICY.breakevenBufferPoints, 0.5);
      assert.equal(LIVE_EXIT_POLICY.timeStopMinutes, 120);
    });

    console.log('Offline smoke checks completed.');
  } catch (error) {
    failures += 1;
    console.log(`FAIL offline smoke test setup: ${error.message}`);
  } finally {
    for (const [name, value] of savedEnvironment) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

function safeDate(value) {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

function hoursSince(date, now) {
  return Math.max(0, (now.getTime() - date.getTime()) / 3600000);
}

function isWeekdayCairo(date) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Africa/Cairo',
    weekday: 'short'
  }).format(date);
  return ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].includes(parts);
}

function latestDate(rows, fields) {
  const values = rows.flatMap(row =>
    fields.map(field => safeDate(row[field])).filter(Boolean)
  );
  if (values.length === 0) return null;
  return new Date(Math.max(...values.map(date => date.getTime())));
}

function printFreshness(label, date, now) {
  if (!date) {
    console.log(`INFO freshness ${label}: no timestamp found`);
    return null;
  }
  const ageHours = hoursSince(date, now);
  console.log(`INFO freshness ${label}: ${date.toISOString()} (${ageHours.toFixed(2)} hours ago)`);
  return date;
}

function mongoCheck(label, assertion) {
  try {
    assertion();
    console.log(`PASS ${label}`);
    return true;
  } catch (error) {
    failures += 1;
    console.log(`FAIL ${label}: ${error.message}`);
    return false;
  }
}

async function findRows(collection, filter, projection) {
  return collection.find(filter, { projection }).toArray();
}

async function runProductionChecks() {
  if (!process.env.MONGODB_URI) {
    failures += 1;
    console.error('FAIL --prod requires MONGODB_URI in the current shell environment.');
    return;
  }

  const mongoose = require('mongoose');
  const {
    buildConfig,
    candleKey,
    hasExpectedVersionLine,
    isMonToThuInCairo,
    CURRENT_STRATEGY_VERSION
  } = require('./verify_deploy.cjs');
  const expectedModes = {
    COUNTER_TREND: 'enforce',
    LONDON_NY_CROSSOVER: 'enforce',
    CROSSOVER_ANY_SESSION: 'enforce',
    FRIDAY: 'shadow'
  };
  const configResult = buildConfig();
  const { config, configHash } = configResult;
  const configMatchesExpected = Object.entries(expectedModes)
    .every(([name, value]) => config.filterModes[name] === value)
    && config.exitVariant === 'CURRENT'
    && config.exitModelVersion === 'touch-v1';

  let connected = false;
  try {
    await mongoose.connect(process.env.MONGODB_URI, {
      serverSelectionTimeoutMS: 15000,
      readPreference: 'secondaryPreferred'
    });
    connected = true;
    const db = mongoose.connection.db;
    assert.ok(db, 'Mongo database handle unavailable');

    mongoCheck('production config matches filters-2 defaults', () => {
      assert.equal(configMatchesExpected, true);
    });

    const versions = await findRows(
      db.collection('strategy_versions'),
      { configHash },
      { version: 1, configHash: 1, startedAt: 1, config: 1 }
    );
    const version = versions.length === 1 ? versions[0] : null;
    const startedAt = version && safeDate(version.startedAt);
    const snapshot = version && version.config;
    const versionConfigMatches = Boolean(
      snapshot
      && snapshot.filterModes
      && Object.entries(expectedModes).every(([name, value]) => snapshot.filterModes[name] === value)
      && snapshot.exitVariant === 'CURRENT'
      && snapshot.exitModelVersion === 'touch-v1'
    );
    mongoCheck('exactly one strategy_versions row exists for current config hash', () => {
      assert.equal(versions.length, 1);
      assert.equal(Boolean(startedAt), true);
      assert.equal(version.version, CURRENT_STRATEGY_VERSION);
      assert.equal(versionConfigMatches, true);
    });
    console.log(`INFO strategy version: startedAt=${startedAt ? startedAt.toISOString() : 'missing'}; filterModes=${JSON.stringify(config.filterModes)}`);
    if (!version || !startedAt) return;

    const afterStart = { $gte: startedAt };
    const beforeStart = { $lt: startedAt };
    const [
      tradesAfter,
      tradesBefore,
      allTrades,
      historyAfter,
      detailedAfter,
      blockedAfter,
      heartbeatRows,
      accountStates,
      closedHistory
    ] = await Promise.all([
      findRows(db.collection('trades'), { timestamp: afterStart }, {
        _id: 1, symbol: 1, sourceCandleCloseTime: 1, timestamp: 1,
        strategyVersion: 1, strategyConfigHash: 1, status: 1
      }),
      findRows(db.collection('trades'), { timestamp: beforeStart }, {
        _id: 1, strategyVersion: 1
      }),
      findRows(db.collection('trades'), {}, {
        _id: 1, symbol: 1, sourceCandleCloseTime: 1, timestamp: 1
      }),
      findRows(db.collection('trade_history'), { entryTimestamp: afterStart }, {
        tradeId: 1, symbol: 1, sourceCandleCloseTime: 1, entryTimestamp: 1,
        strategyVersion: 1, strategyConfigHash: 1
      }),
      findRows(db.collection('detailed_trade_logs'), { entryTimestamp: afterStart }, {
        tradeId: 1, symbol: 1, sourceCandleCloseTime: 1, entryTimestamp: 1,
        strategyVersion: 1, strategyConfigHash: 1, status: 1, telegramSent: 1, telegramText: 1
      }),
      findRows(db.collection('blocked_signals'), { entryTimestamp: afterStart }, {
        tradeId: 1, symbol: 1, sourceCandleCloseTime: 1, entryTimestamp: 1,
        strategyVersion: 1, strategyConfigHash: 1, blockedBy: 1
      }),
      findRows(db.collection('system_heartbeat'), { _id: 'scalp_cron' }, {
        _id: 1, lastRunAt: 1, lastCandleAt: 1, candleProgressAt: 1, updatedAt: 1, timestamp: 1
      }),
      findRows(db.collection('accountstates'), {}, {
        accountId: 1, totalTrades: 1, lastTradeId: 1, updatedAt: 1
      }),
      findRows(db.collection('trade_history'), {
        status: { $in: ['WIN', 'LOSS', 'BREAKEVEN'] }
      }, { tradeId: 1 })
    ]);

    const stampedTrades = tradesAfter.filter(row => row.strategyVersion === CURRENT_STRATEGY_VERSION);
    console.log(`INFO trades after startedAt: ${tradesAfter.length}; stamped ${CURRENT_STRATEGY_VERSION}: ${stampedTrades.length}`);
    mongoCheck('all post-start Trade rows are stamped filters-2 with current hash', () => {
      assert.equal(stampedTrades.length, tradesAfter.length);
      assert.ok(tradesAfter.every(row => row.strategyConfigHash === configHash));
    });

    const tradeLikeRows = [...tradesAfter, ...historyAfter, ...detailedAfter];
    mongoCheck('post-start trade history and detailed logs carry filters-2', () => {
      assert.ok(tradeLikeRows.every(row =>
        row.strategyVersion === CURRENT_STRATEGY_VERSION && row.strategyConfigHash === configHash
      ));
    });

    const missingBlockedBy = blockedAfter.filter(row =>
      !Array.isArray(row.blockedBy) || row.blockedBy.length === 0
    );
    console.log(`INFO BlockedSignals after startedAt: ${blockedAfter.length}`);
    mongoCheck('every post-start BlockedSignal has blockedBy', () => {
      assert.equal(missingBlockedBy.length, 0);
    });

    const allTradeKeys = new Set(allTrades.map(candleKey).filter(Boolean));
    const blockedCollisions = blockedAfter.filter(row => {
      const key = candleKey(row);
      return key && allTradeKeys.has(key);
    });
    mongoCheck('post-start BlockedSignals do not match a Trade symbol+candle', () => {
      assert.equal(blockedCollisions.length, 0);
    });

    const sentMessages = detailedAfter.filter(row => row.telegramSent === true);
    const malformedMessages = sentMessages.filter(row => !hasExpectedVersionLine(row.telegramText));
    const sentTradeIds = new Set(sentMessages.map(row => row.tradeId).filter(Boolean));
    const acceptedWithoutMessage = tradesAfter.filter(row =>
      row.status === 'ALERT_SENT' && !sentTradeIds.has(String(row._id))
    );
    mongoCheck('sent entry logs carry the final filters-2 version line', () => {
      assert.equal(malformedMessages.length, 0);
      assert.equal(acceptedWithoutMessage.length, 0);
    });

    const oldStamped = tradesBefore.filter(row => row.strategyVersion !== undefined);
    console.log(`INFO pre-start Trade rows: ${tradesBefore.length}; missing strategyVersion: ${tradesBefore.length - oldStamped.length}`);
    mongoCheck('pre-start Trade rows retain missing strategyVersion', () => {
      assert.equal(oldStamped.length, 0);
    });

    const weekdayTrades = tradesAfter.filter(row =>
      isMonToThuInCairo(row.timestamp)
    );
    const weekdayBlocked = blockedAfter.filter(row =>
      isMonToThuInCairo(row.entryTimestamp)
    );
    const totalWeekdaySignals = weekdayTrades.length + weekdayBlocked.length;
    if (totalWeekdaySignals < 10) {
      console.log(`INFO Mon-Thu blocked ratio: not enough data (n=${totalWeekdaySignals})`);
    } else {
      const ratio = weekdayBlocked.length / totalWeekdaySignals;
      console.log(`INFO Mon-Thu blocked ratio: ${(ratio * 100).toFixed(1)}% (${weekdayBlocked.length}/${totalWeekdaySignals})`);
    }

    const latestTradeRows = await db.collection('trades')
      .find({}, { projection: { timestamp: 1 } })
      .sort({ timestamp: -1 })
      .limit(1)
      .toArray();
    const latestBlockedRows = await db.collection('blocked_signals')
      .find({}, { projection: { entryTimestamp: 1 } })
      .sort({ entryTimestamp: -1 })
      .limit(1)
      .toArray();
    const now = new Date();
    const freshness = [
      printFreshness('Trade', latestDate(latestTradeRows, ['timestamp']), now),
      printFreshness('BlockedSignal', latestDate(latestBlockedRows, ['entryTimestamp']), now),
      printFreshness('system_heartbeat/scalp_cron', latestDate(heartbeatRows, [
        'lastRunAt', 'lastCandleAt', 'candleProgressAt', 'updatedAt', 'timestamp'
      ]), now)
    ].filter(Boolean);
    const freshest = freshness.length
      ? new Date(Math.max(...freshness.map(date => date.getTime())))
      : null;
    if (isWeekdayCairo(now) && (!freshest || hoursSince(freshest, now) > 6)) {
      console.log('WARN weekday Cairo market window but no Trade, BlockedSignal, or scalp heartbeat update within 6 hours.');
    }

    const closedIds = new Set(closedHistory.map(row => row.tradeId).filter(Boolean));
    const blockedIds = new Set(blockedAfter.map(row => row.tradeId).filter(Boolean));
    const unmatchedAccountMarkers = accountStates.filter(row =>
      (row.lastTradeId && (!closedIds.has(row.lastTradeId) || blockedIds.has(row.lastTradeId)))
      || (!row.lastTradeId && Number(row.totalTrades || 0) > 0)
    );
    mongoCheck('account-state latest mutation markers match closed trades, not blocked signals', () => {
      assert.equal(unmatchedAccountMarkers.length, 0);
    });
  } catch {
    failures += 1;
    console.error(`FAIL production smoke check; database details suppressed.`);
  } finally {
    if (connected) await mongoose.disconnect();
  }
}

async function main() {
  const prodMode = process.argv.includes('--prod');
  const unknownArgs = process.argv.slice(2).filter(arg => arg !== '--prod');
  if (unknownArgs.length) {
    failures += 1;
    console.error('FAIL unsupported argument.');
    process.exitCode = 1;
    return;
  }
  if (prodMode && !process.env.MONGODB_URI) {
    failures += 1;
    console.error('FAIL --prod requires MONGODB_URI in the current shell environment.');
    process.exitCode = 1;
    return;
  }

  runOfflineChecks();
  if (prodMode) await runProductionChecks();
  process.exitCode = failures === 0 ? 0 : 1;
}

if (require.main === module) {
  main().catch(() => {
    console.error('FAIL smoke test setup; details suppressed.');
    process.exitCode = 1;
  });
}
