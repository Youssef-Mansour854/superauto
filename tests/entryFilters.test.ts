import assert from 'node:assert/strict';
import {
  createEntryVersionMetadata,
  evaluateEntryFilters,
  getEntryFilterModes,
  isFridayInCairo
} from '../lib/entryFilters';
import { createStrategyConfigSnapshot, hashStrategyConfig } from '../lib/strategyVersion';
import BlockedSignal from '../models/BlockedSignal';
import Trade from '../models/Trade';
import TradeHistory from '../models/TradeHistory';

const matchingFriday = {
  trendAlignment: 'COUNTER_TREND',
  triggerReason: 'CROSSOVER',
  sessionName: 'LONDON',
  entryTimestamp: new Date('2026-12-11T12:00:00Z')
};

assert.equal(isFridayInCairo(new Date('2026-03-05T23:30:00Z')), true);
assert.equal(isFridayInCairo(new Date('2026-12-11T21:30:00Z')), true);
assert.equal(isFridayInCairo(new Date('2026-12-11T22:10:00Z')), false);
const fridayOnlyModes = {
  COUNTER_TREND: 'off' as const,
  LONDON_NY_CROSSOVER: 'off' as const,
  CROSSOVER_ANY_SESSION: 'off' as const,
  FRIDAY: 'shadow' as const
};
assert.deepEqual(
  evaluateEntryFilters({ ...matchingFriday, entryTimestamp: new Date('2026-03-05T23:30:00Z') }, fridayOnlyModes).filterFlags,
  ['FRIDAY']
);
assert.deepEqual(
  evaluateEntryFilters({ ...matchingFriday, entryTimestamp: new Date('2026-12-11T21:30:00Z') }, fridayOnlyModes).filterFlags,
  ['FRIDAY']
);
assert.deepEqual(
  evaluateEntryFilters({ ...matchingFriday, entryTimestamp: new Date('2026-12-11T22:10:00Z') }, fridayOnlyModes).filterFlags,
  []
);

assert.deepEqual(getEntryFilterModes({}), {
  COUNTER_TREND: 'enforce',
  LONDON_NY_CROSSOVER: 'enforce',
  CROSSOVER_ANY_SESSION: 'enforce',
  FRIDAY: 'shadow'
});

const off = evaluateEntryFilters(matchingFriday, {
  COUNTER_TREND: 'off',
  LONDON_NY_CROSSOVER: 'off',
  CROSSOVER_ANY_SESSION: 'off',
  FRIDAY: 'off'
});
assert.deepEqual(off, { filterFlags: [], blockedBy: [], shouldBlock: false });

const shadow = evaluateEntryFilters(matchingFriday, {
  COUNTER_TREND: 'shadow',
  LONDON_NY_CROSSOVER: 'shadow',
  CROSSOVER_ANY_SESSION: 'shadow',
  FRIDAY: 'shadow'
});
assert.deepEqual(shadow.filterFlags, ['COUNTER_TREND', 'LONDON_NY_CROSSOVER', 'CROSSOVER_ANY_SESSION', 'FRIDAY']);
assert.deepEqual(shadow.blockedBy, []);
assert.equal(shadow.shouldBlock, false);

const enforced = evaluateEntryFilters(matchingFriday, {
  COUNTER_TREND: 'enforce',
  LONDON_NY_CROSSOVER: 'enforce',
  CROSSOVER_ANY_SESSION: 'enforce',
  FRIDAY: 'enforce'
});
assert.deepEqual(enforced.blockedBy, ['COUNTER_TREND', 'LONDON_NY_CROSSOVER', 'CROSSOVER_ANY_SESSION', 'FRIDAY']);
assert.equal(enforced.shouldBlock, true);

const sessionAndTriggerCases = [
  { sessionName: 'LONDON', triggerReason: 'CROSSOVER', expected: true },
  { sessionName: 'NEW_YORK', triggerReason: 'CROSSOVER', expected: true },
  { sessionName: 'LONDON_NY_OVERLAP', triggerReason: 'CROSSOVER', expected: false },
  { sessionName: 'ASIAN', triggerReason: 'CROSSOVER', expected: false },
  { sessionName: 'PACIFIC', triggerReason: 'CROSSOVER', expected: false },
  { sessionName: 'LONDON', triggerReason: 'PULLBACK', expected: false }
];
for (const testCase of sessionAndTriggerCases) {
  const result = evaluateEntryFilters({
    ...matchingFriday,
    trendAlignment: 'ALIGNED_WITH_MACRO',
    ...testCase
  }, {
    COUNTER_TREND: 'off',
    LONDON_NY_CROSSOVER: 'enforce',
    CROSSOVER_ANY_SESSION: 'off',
    FRIDAY: 'off'
  });
  assert.equal(result.shouldBlock, testCase.expected, `${testCase.sessionName}/${testCase.triggerReason}`);
}

const anySessionModes = {
  COUNTER_TREND: 'off' as const,
  LONDON_NY_CROSSOVER: 'off' as const,
  CROSSOVER_ANY_SESSION: 'enforce' as const,
  FRIDAY: 'off' as const
};
for (const sessionName of ['ASIAN', 'PACIFIC', 'LONDON_NY_OVERLAP']) {
  const result = evaluateEntryFilters({
    ...matchingFriday,
    trendAlignment: 'ALIGNED_WITH_MACRO',
    triggerReason: 'CROSSOVER',
    sessionName
  }, anySessionModes);
  assert.deepEqual(result, {
    filterFlags: ['CROSSOVER_ANY_SESSION'],
    blockedBy: ['CROSSOVER_ANY_SESSION'],
    shouldBlock: true
  });
}
for (const sessionName of ['ASIAN', 'PACIFIC', 'LONDON_NY_OVERLAP', 'LONDON', 'NEW_YORK']) {
  const result = evaluateEntryFilters({
    ...matchingFriday,
    trendAlignment: 'ALIGNED_WITH_MACRO',
    triggerReason: 'PULLBACK',
    sessionName
  }, anySessionModes);
  assert.deepEqual(result, { filterFlags: [], blockedBy: [], shouldBlock: false });
}
assert.deepEqual(
  evaluateEntryFilters({
    ...matchingFriday,
    trendAlignment: 'ALIGNED_WITH_MACRO',
    triggerReason: 'CROSSOVER',
    sessionName: 'LONDON'
  }, {
    ...anySessionModes,
    CROSSOVER_ANY_SESSION: 'shadow'
  }),
  { filterFlags: ['CROSSOVER_ANY_SESSION'], blockedBy: [], shouldBlock: false }
);
assert.deepEqual(
  evaluateEntryFilters({
    ...matchingFriday,
    trendAlignment: 'ALIGNED_WITH_MACRO',
    triggerReason: 'CROSSOVER',
    sessionName: 'LONDON'
  }, {
    ...anySessionModes,
    CROSSOVER_ANY_SESSION: 'off'
  }),
  { filterFlags: [], blockedBy: [], shouldBlock: false }
);
assert.throws(
  () => getEntryFilterModes({ FILTER_FRIDAY_MODE: 'enabled' }),
  /expected off, shadow, or enforce/
);
const metadata = createEntryVersionMetadata('filters-2', 'abc123', ['FRIDAY'], 'filters-2');
assert.deepEqual(metadata, {
  strategyVersion: 'filters-2',
  strategyConfigHash: 'abc123',
  filterFlags: ['FRIDAY'],
  entryFilterVersion: 'filters-2'
});

const config = createStrategyConfigSnapshot(getEntryFilterModes({}), 'CURRENT', 'touch-v1');
assert.equal(hashStrategyConfig(config), hashStrategyConfig({ ...config }));
assert.notEqual(
  hashStrategyConfig(config),
  hashStrategyConfig({
    ...config,
    filterModes: { ...config.filterModes, CROSSOVER_ANY_SESSION: 'off' }
  })
);
assert.notEqual(
  hashStrategyConfig(config),
  hashStrategyConfig({ ...config, exitVariant: 'TIME_STOP_30M' })
);

assert.equal(BlockedSignal.collection.name, 'blocked_signals');
assert.notEqual(BlockedSignal.collection.name, Trade.collection.name);
assert.notEqual(BlockedSignal.collection.name, TradeHistory.collection.name);
assert.equal(BlockedSignal.schema.path('balanceAfterTrade'), undefined);
assert.deepEqual(
  BlockedSignal.schema.path('blockedBy')?.options?.type?.[0]?.enum,
  ['COUNTER_TREND', 'LONDON_NY_CROSSOVER', 'CROSSOVER_ANY_SESSION', 'FRIDAY']
);

console.log('PASS: entry filter modes, Cairo Friday boundaries, entry version metadata, and blocked collection isolation.');
