const assert = require('node:assert/strict');
const {
  actualSample,
  normalizedNet,
  replayOnePositionAtATime,
  renderReport,
  resolveVersionLabel,
  summarize
} = require('../scripts/compare_versions.cjs');

assert.equal(resolveVersionLabel({}), 'baseline-close');
assert.equal(resolveVersionLabel({ exitModel: 'touch' }), 'baseline-touch');
assert.equal(resolveVersionLabel({ exitModel: 'touch', strategyVersion: 'baseline' }), 'baseline-touch');
assert.equal(resolveVersionLabel({ exitModel: 'touch', strategyVersion: 'baseline-sep9' }), 'baseline-touch');
assert.equal(resolveVersionLabel({ exitModel: 'touch', strategyVersion: 'filters-1' }), 'filters-1');
assert.equal(resolveVersionLabel({ exitModel: 'touch', strategyVersion: 'filters-2' }), 'filters-2');

assert.equal(normalizedNet({ netPnLUSD: 20, lotSize: 0.02 }), 10);
assert.equal(actualSample({
  netPnLUSD: 12,
  grossPnLUSD: 15,
  lotSize: 0.03,
  tradingFeeUSD: 3,
  status: 'WIN',
  exitReason: 'TAKE_PROFIT'
}).net, 4);

const stats = summarize([
  { net: 10, fee: 1, won: true, takeProfit: true, date: '2026-12-01T00:00:00Z' },
  { net: -4, gross: -4, fee: 1, won: false, takeProfit: false, date: '2026-12-02T00:00:00Z' }
]);
assert.equal(stats.trades, 2);
assert.equal(stats.net, 6);
assert.equal(stats.winRate, 0.5);
assert.equal(stats.tpRate, 0.5);
assert.equal(stats.profitFactor, 2.5);

const overlappingReplay = replayOnePositionAtATime([
  { id: 'blocked-first', kind: 'blocked', entryAt: 0, exitAt: 30, net: 5 },
  { id: 'blocked-overlapping', kind: 'blocked', entryAt: 10, exitAt: 40, net: 7 },
  { id: 'kept-inside-blocked-window', kind: 'kept', entryAt: 20, exitAt: 25, net: 3 },
  { id: 'kept-after-blocked-exit', kind: 'kept', entryAt: 31, exitAt: 35, net: 2 }
]);
assert.deepEqual(overlappingReplay.included.map(row => row.id), [
  'blocked-first',
  'kept-after-blocked-exit'
]);
assert.deepEqual(overlappingReplay.overlapRemoved.map(row => row.id), [
  'blocked-overlapping',
  'kept-inside-blocked-window'
]);
assert.equal(overlappingReplay.unreplayable, 0);

const markdown = renderReport([
  {
    exitModel: 'touch',
    strategyVersion: 'filters-1',
    status: 'WIN',
    exitReason: 'TAKE_PROFIT',
    netPnLUSD: 10,
    tradingFeeUSD: 1,
    lotSize: 0.01,
    entryTimestamp: new Date('2026-12-01T00:00:00Z'),
    closedAt: new Date('2026-12-01T00:05:00Z'),
    filterFlags: ['FRIDAY']
  },
  {
    exitModel: 'touch',
    strategyVersion: 'filters-2',
    status: 'WIN',
    exitReason: 'TAKE_PROFIT',
    netPnLUSD: 6,
    tradingFeeUSD: 1,
    lotSize: 0.01,
    entryTimestamp: new Date('2026-12-02T00:00:00Z'),
    closedAt: new Date('2026-12-02T00:05:00Z'),
    filterFlags: ['CROSSOVER_ANY_SESSION']
  },
  {
    exitModel: 'touch',
    status: 'LOSS',
    exitReason: 'SOFT_STOP',
    netPnLUSD: -5,
    tradingFeeUSD: 1,
    lotSize: 0.01,
    entryTimestamp: new Date('2026-12-01T00:00:00Z'),
    closedAt: new Date('2026-12-01T00:05:00Z')
  }
], []);
assert.match(markdown, /baseline-touch/);
assert.match(markdown, /filters-1/);
assert.match(markdown, /filters-2/);
assert.match(markdown, /Section A — baseline-touch vs filters-1 vs filters-2/);
assert.match(markdown, /Section B — approximate same-period baseline reconstruction vs actual filters-2/);
assert.match(markdown, /CROSSOVER_ANY_SESSION blocked/);
assert.match(markdown, /\| filters-1 \| 1 \*\*LOW SAMPLE/);
assert.match(markdown, /\| filters-2 \| 1 \*\*LOW SAMPLE/);
assert.match(markdown, /Section C — per-filter outcomes/);
assert.match(markdown, /FRIDAY shadow-kept/);
assert.match(markdown, /Section B — approximate/);
assert.match(markdown, /cooldown and daily-loss-limit effects are not modeled/);

console.log('PASS: compare-versions legacy fallback, normalization, summary metrics, and Markdown sections.');
