const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');

const ROOT = path.join(__dirname, '..');
const CURRENT_STRATEGY_VERSION = 'filters-2';

function resolveVersionLabel(record) {
  const exitModel = record.exitModel === 'touch' ? 'touch' : 'close';
  if (!record.strategyVersion || record.strategyVersion === 'baseline' || record.strategyVersion === 'baseline-sep9') {
    return `baseline-${exitModel}`;
  }
  return record.strategyVersion;
}

function normalizedNet(record) {
  const lotSize = Number(record.lotSize || record.suggestedLotSize || 0.01);
  const net = Number(record.netPnLUSD);
  if (!Number.isFinite(net) || !Number.isFinite(lotSize) || lotSize <= 0) return null;
  return net / (lotSize / 0.01);
}

function normalizedFee(record) {
  const lotSize = Number(record.lotSize || record.suggestedLotSize || 0.01);
  const fee = Number(record.tradingFeeUSD || 0);
  if (!Number.isFinite(fee) || !Number.isFinite(lotSize) || lotSize <= 0) return 0;
  return fee / (lotSize / 0.01);
}

function actualSample(record) {
  const net = normalizedNet(record);
  if (net === null) return null;
  const entryAt = new Date(record.entryTimestamp || record.closedAt).getTime();
  const exitAt = new Date(record.closedAt).getTime();
  return {
    net,
    gross: Number(record.grossPnLUSD) / (Number(record.lotSize || record.suggestedLotSize || 0.01) / 0.01)
      || net + normalizedFee(record),
    fee: normalizedFee(record),
    won: record.status === 'WIN',
    takeProfit: record.exitReason === 'TAKE_PROFIT',
    date: record.closedAt || record.entryTimestamp,
    entryAt,
    exitAt
  };
}

function blockedSample(record) {
  const current = (record.shadowVariants || []).find(variant =>
    variant.name === 'CURRENT' && variant.resolved && Number.isFinite(Number(variant.netPnLUSD)));
  if (!current) return null;
  const net = Number(current.netPnLUSD) / (Number(record.suggestedLotSize || 0.01) / 0.01);
  if (!Number.isFinite(net)) return null;
  const entryAt = new Date(record.entryTimestamp).getTime();
  const exitAt = Number(current.exitCandleCloseTime)
    || (Number.isFinite(Number(current.minutesHeld))
      ? entryAt + Number(current.minutesHeld) * 60000
      : NaN);
  return {
    net,
    gross: Number(current.grossPnLUSD) / (Number(record.suggestedLotSize || 0.01) / 0.01)
      || net + (Number(current.tradingFeeUSD || 0) / (Number(record.suggestedLotSize || 0.01) / 0.01)),
    fee: Number(current.tradingFeeUSD || 0) / (Number(record.suggestedLotSize || 0.01) / 0.01),
    won: net > 0,
    takeProfit: current.exitKind === 'TAKE_PROFIT',
    date: current.exitCandleCloseTime || record.entryTimestamp,
    entryAt,
    exitAt,
    blockedRecord: record
  };
}

function replayOnePositionAtATime(signals) {
  const ordered = [];
  let unreplayable = 0;
  for (const signal of signals) {
    if (!Number.isFinite(signal.entryAt)
      || !Number.isFinite(signal.exitAt)
      || signal.exitAt < signal.entryAt) {
      unreplayable += 1;
      continue;
    }
    ordered.push(signal);
  }
  ordered.sort((a, b) => a.entryAt - b.entryAt);

  const included = [];
  const overlapRemoved = [];
  let slotAvailableAt = -Infinity;
  for (const signal of ordered) {
    if (signal.entryAt < slotAvailableAt) {
      overlapRemoved.push(signal);
      continue;
    }
    included.push(signal);
    slotAvailableAt = signal.exitAt;
  }

  return { included, overlapRemoved, unreplayable };
}

function isoWeek(dateValue) {
  const date = new Date(dateValue);
  if (!Number.isFinite(date.getTime())) return 'unknown';
  const utc = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const weekday = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - weekday);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const week = Math.ceil((((utc - yearStart) / 86400000) + 1) / 7);
  return `${utc.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

function summarize(rows) {
  const values = rows.map(row => row && typeof row.net === 'number' ? row : null).filter(Boolean);
  const n = values.length;
  if (n === 0) {
    return {
      trades: 0, net: 0, mean: 0, standardError: 0, winRate: 0,
      tpRate: 0, profitFactor: 0, fees: 0, tradesPerDay: 0, weeks: {}
    };
  }

  const nets = values.map(row => row.net);
  const net = nets.reduce((sum, value) => sum + value, 0);
  const mean = net / n;
  const sampleVariance = n > 1
    ? nets.reduce((sum, value) => sum + ((value - mean) ** 2), 0) / (n - 1)
    : 0;
  const dates = values
    .map(row => new Date(row.date))
    .filter(date => Number.isFinite(date.getTime()));
  const firstDay = dates.length
    ? Math.min(...dates.map(date => Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())))
    : 0;
  const lastDay = dates.length
    ? Math.max(...dates.map(date => Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())))
    : 0;
  const calendarDays = dates.length ? Math.floor((lastDay - firstDay) / 86400000) + 1 : 0;
  const wins = values.filter(row => row.won);
  const takeProfits = values.filter(row => row.takeProfit);
  const grossValues = values.map(row => Number.isFinite(row.gross) ? row.gross : row.net);
  const positive = grossValues.filter(value => value > 0).reduce((sum, value) => sum + value, 0);
  const negative = Math.abs(grossValues.filter(value => value < 0).reduce((sum, value) => sum + value, 0));
  const weeks = {};

  for (const row of values) {
    const key = isoWeek(row.date);
    weeks[key] = (weeks[key] || 0) + row.net;
  }

  return {
    trades: n,
    net,
    mean,
    standardError: Math.sqrt(sampleVariance) / Math.sqrt(n),
    winRate: wins.length / n,
    tpRate: takeProfits.length / n,
    profitFactor: negative === 0 ? (positive > 0 ? Infinity : 0) : positive / negative,
    fees: values.reduce((sum, row) => sum + row.fee, 0),
    tradesPerDay: calendarDays ? n / calendarDays : 0,
    weeks
  };
}

function money(value) {
  if (value === Infinity) return '∞';
  return `${value < 0 ? '-' : ''}$${Math.abs(value).toFixed(2)}`;
}

function percent(value) {
  return `${(value * 100).toFixed(1)}%`;
}

function formatSummary(label, summary) {
  const sampleFlag = summary.trades < 30 ? ' **LOW SAMPLE (n < 30)**' : '';
  return `| ${label} | ${summary.trades}${sampleFlag} | ${money(summary.net)} | ${money(summary.mean)} ± ${money(summary.standardError)} | ${percent(summary.winRate)} | ${percent(summary.tpRate)} | ${summary.profitFactor === Infinity ? '∞' : summary.profitFactor.toFixed(2)} | ${money(summary.fees)} | ${summary.tradesPerDay.toFixed(2)} |`;
}

function tableHeader() {
  return [
    '| Cohort | Trades | Net / 0.01 lot | Mean ± SE / 0.01 lot | Win rate | TP rate | Profit factor | Fees / 0.01 lot | Trades/day |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|'
  ].join('\n');
}

function renderReport(trades, blockedSignals) {
  const touchTrades = trades.filter(row => row.exitModel === 'touch'
    && ['WIN', 'LOSS', 'BREAKEVEN'].includes(row.status));
  const byVersion = new Map();
  for (const trade of touchTrades) {
    const label = resolveVersionLabel(trade);
    if (!byVersion.has(label)) byVersion.set(label, []);
    const row = actualSample(trade);
    if (row) byVersion.get(label).push(row);
  }

  const baseline = summarize(byVersion.get('baseline-touch') || []);
  const filters1Trades = touchTrades.filter(row => row.strategyVersion === 'filters-1');
  const filters2Trades = touchTrades.filter(row => row.strategyVersion === CURRENT_STRATEGY_VERSION);
  const filters1 = summarize(filters1Trades.map(actualSample).filter(Boolean));
  const filters2 = summarize(filters2Trades.map(actualSample).filter(Boolean));
  const resolvedBlocked = blockedSignals
    .filter(row => row.exitModel === 'touch' && row.strategyVersion === CURRENT_STRATEGY_VERSION)
    .map(row => ({ record: row, sample: blockedSample(row) }));
  const filtersDates = filters2Trades
    .map(row => new Date(row.entryTimestamp || row.closedAt))
    .filter(date => Number.isFinite(date.getTime()));
  const periodStart = filtersDates.length ? Math.min(...filtersDates.map(date => date.getTime())) : -Infinity;
  const periodEnd = filtersDates.length ? Math.max(...filtersDates.map(date => date.getTime())) : Infinity;
  const samePeriodBlocked = resolvedBlocked
    .filter(item => new Date(item.record.entryTimestamp).getTime() >= periodStart
      && new Date(item.record.entryTimestamp).getTime() <= periodEnd);
  const baselineReplay = replayOnePositionAtATime([
    ...filters2Trades.map(actualSample).filter(Boolean).map(sample => ({ ...sample, kind: 'kept' })),
    ...samePeriodBlocked
      .map(item => item.sample)
      .filter(Boolean)
      .map(sample => ({ ...sample, kind: 'blocked' }))
  ]);
  const counterfactualBaseline = summarize(baselineReplay.included);
  const pendingBlocked = samePeriodBlocked.filter(item => !item.sample).length;

  const lines = [
    '# Strategy Version Comparison (touch exit model)',
    '',
    'All PnL and fees are normalized per 0.01 lot. Profit factor uses gross PnL; net, mean, and standard error use net PnL. This report reads only closed `exitModel=touch` trades; blocked signals are included only after their shared-engine `CURRENT` simulation resolves. The legacy fallback recognizes `baseline-close`, but close-model rows are excluded from this touch-only report.',
    '',
    '## Per-version touch cohorts',
    '',
    tableHeader(),
    ...[...byVersion.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([label, rows]) => formatSummary(label, summarize(rows))),
    '',
    '## Section A — baseline-touch vs filters-1 vs filters-2',
    '',
    tableHeader(),
    formatSummary('baseline-touch', baseline),
    formatSummary('filters-1', filters1),
    formatSummary('filters-2', filters2),
    '',
    '## Section B — approximate same-period baseline reconstruction vs actual filters-2',
    '',
    'Approximate baseline reconstruction merges filters-2 kept trades and resolved blocked-signal `CURRENT` outcomes chronologically. Each included signal occupies one position until its actual or simulated exit; later entries during that holding window are excluded. Hypothetical cooldown and daily-loss-limit effects are not modeled.',
    '',
    tableHeader(),
    formatSummary('kept + blocked baseline', counterfactualBaseline),
    formatSummary('actual filters-2 kept', filters2),
    `\nSignals removed by the one-position overlap rule: ${baselineReplay.overlapRemoved.length} (${baselineReplay.overlapRemoved.filter(signal => signal.kind === 'blocked').length} blocked, ${baselineReplay.overlapRemoved.filter(signal => signal.kind === 'kept').length} kept); un-replayable due to missing/invalid entry or exit times: ${baselineReplay.unreplayable}.`,
    `Resolved blocked simulations in period: ${samePeriodBlocked.filter(item => item.sample).length}; pending/unresolved: ${pendingBlocked}.`,
    '',
    '## Section C — per-filter outcomes',
    '',
    'Enforced cohorts use `blockedBy`; shadow-mode cohorts show real touch trades carrying that filter flag (these trades were not blocked). A signal matching multiple enforced filters is counted in each matching filter cohort. Section C includes filters-2 signals only.',
    '',
    tableHeader()
  ];

  for (const filter of ['COUNTER_TREND', 'LONDON_NY_CROSSOVER', 'CROSSOVER_ANY_SESSION', 'FRIDAY']) {
    const filterBlockedItems = samePeriodBlocked
      .filter(item => item.record.blockedBy?.includes(filter));
    const blockedRows = filterBlockedItems
      .filter(item => item.sample)
      .map(item => item.sample);
    const shadowKeptRows = filters2Trades
      .filter(row => row.filterFlags?.includes(filter))
      .map(actualSample)
      .filter(Boolean);
    lines.push(formatSummary(`${filter} blocked`, summarize(blockedRows)));
    lines.push(formatSummary(`${filter} shadow-kept`, summarize(shadowKeptRows)));
    lines.push(`Pending/unresolved ${filter} blocked simulations: ${filterBlockedItems.filter(item => !item.sample).length}.`);
  }

  lines.push('', '## Weekly breakdown');
  for (const [label, rows] of [...byVersion.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const summary = summarize(rows);
    lines.push('', `### ${label}`);
    lines.push('| ISO week | Net / 0.01 lot |');
    lines.push('|---|---:|');
    for (const [week, net] of Object.entries(summary.weeks).sort(([a], [b]) => a.localeCompare(b))) {
      lines.push(`| ${week} | ${money(net)} |`);
    }
    if (Object.keys(summary.weeks).length === 0) lines.push('| — | $0.00 |');
  }

  return `${lines.join('\n')}\n`;
}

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

async function main() {
  loadEnv();
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is required to run compare-versions.');
  await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 15000 });
  try {
    const db = mongoose.connection.db;
    if (!db) throw new Error('MongoDB connection did not expose a database handle.');
    const [trades, blockedSignals] = await Promise.all([
      db.collection('detailed_trade_logs')
        .find({ exitModel: 'touch', status: { $in: ['WIN', 'LOSS', 'BREAKEVEN'] } })
        .sort({ entryTimestamp: 1 })
        .toArray(),
      db.collection('blocked_signals')
        .find({ exitModel: 'touch' })
        .sort({ entryTimestamp: 1 })
        .toArray()
    ]);
    const report = renderReport(trades, blockedSignals);
    const outputArg = process.argv.find(arg => arg.startsWith('--output='));
    if (outputArg) {
      const outputPath = path.resolve(ROOT, outputArg.slice('--output='.length));
      fs.writeFileSync(outputPath, report, 'utf8');
      console.log(`Wrote ${outputPath}`);
    } else {
      process.stdout.write(report);
    }
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error(`compare-versions failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = {
  CURRENT_STRATEGY_VERSION,
  actualSample,
  blockedSample,
  normalizedNet,
  replayOnePositionAtATime,
  renderReport,
  resolveVersionLabel,
  summarize
};
