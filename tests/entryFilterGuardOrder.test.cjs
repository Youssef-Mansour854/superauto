const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const routePath = path.join(__dirname, '..', 'app', 'api', 'scalp', 'route.ts');
const source = fs.readFileSync(routePath, 'utf8');
const assetLoopAt = source.indexOf('const assetPromises = activeWatchlist.map');
const filterEvaluationAt = source.indexOf('const filterDecision = evaluateEntryFilters(');
const filterDecisionAt = source.indexOf('if (filterDecision.shouldBlock)');
const tradePersistenceAt = source.indexOf('persistedTrade = new Trade');

assert.notEqual(filterDecisionAt, -1, 'filter persistence branch must exist');
assert.notEqual(filterEvaluationAt, -1, 'shared filter evaluator must run');
assert.notEqual(tradePersistenceAt, -1, 'accepted trade persistence branch must exist');
assert.notEqual(assetLoopAt, -1, 'asset entry loop must exist');

const guardMarkers = [
  'if (entryRiskBlockReason) {',
  'if (!isSessionAllowed(symbol)) {',
  'const activeTrade = await Trade.findOne({',
  'if (!isFreshClosedCandleData(candles)) {',
  'if (initialSignalAgeMs > MAX_ENTRY_SIGNAL_AGE_MS) {',
  'const priorSignalForBar = await Trade.findOne({',
  'if (!signalType) {',
  'const sessMsg = `[${symbol}] Outside allowed trading session. Skipping.`;',
  'if (posSize.exceedsMaxRiskCap) {',
  'if (isXauSymbol && currentAtr < minSignalAtr) {',
  'if (spreadPoints > 0 && slDistancePoints < minSlToSpreadMultiple * spreadPoints) {',
  'if (!isSessionAllowed(symbol) || Date.now() - latestClosedCandle.closeTime > MAX_ENTRY_SIGNAL_AGE_MS) {'
];

const guardIndices = guardMarkers.map(marker => source.indexOf(marker, assetLoopAt));
for (let guardNumber = 0; guardNumber < guardMarkers.length; guardNumber += 1) {
  const marker = guardMarkers[guardNumber];
  const index = guardIndices[guardNumber];
  assert.notEqual(index, -1, `expected deployed-baseline guard: ${marker}`);
  assert.ok(index < filterEvaluationAt, `shared filter evaluation must follow ${marker}`);
  const nextGuardAt = guardIndices[guardNumber + 1] === undefined
    ? filterEvaluationAt
    : guardIndices[guardNumber + 1];
  assert.ok(
    source.slice(index, nextGuardAt).includes('return {'),
    `a rejected signal must return before later guards and before blocked-signal persistence: ${marker}`
  );
}

assert.ok(filterEvaluationAt < filterDecisionAt, 'filter evaluation must precede its blocked branch');
assert.ok(filterDecisionAt < tradePersistenceAt, 'filter branch must precede normal trade persistence');
assert.match(source, /entryFilterModes = getEntryFilterModes\(\)/);
assert.match(source, /evaluateEntryFilters\(\{[\s\S]*?\}, entryFilterModes!\)/);
assert.match(source, /createEntryVersionMetadata\(\s*strategyVersionStamp!\.strategyVersion,\s*strategyVersionStamp!\.strategyConfigHash/);
assert.match(source, /BlockedSignal\.findOneAndUpdate\(\s*\{\s*symbol,\s*sourceCandleCloseTime,\s*strategyConfigHash: entryMetadata\.strategyConfigHash/);
assert.match(source, /if \(filterDecision\.shouldBlock\)[\s\S]*?BlockedSignal\.findOneAndUpdate/);
assert.match(source, /persistedTrade = new Trade\(\{[\s\S]*?\.\.\.entryMetadata/);
assert.match(source, /DetailedTradeLog\.create\(\{[\s\S]*?\.\.\.entryMetadata/);
assert.match(source, /Strategy version: \$\{entryMetadata\.strategyVersion\}/);

const blockedBranch = source.slice(filterDecisionAt, tradePersistenceAt);
for (const forbidden of [
  'TradeHistory.create',
  'applyTradeResultToAccount',
  'sendTelegramNotification',
  'priorSignalForBar',
  'cooldown',
  'dailyLoss'
]) {
  assert.ok(!blockedBranch.includes(forbidden), `blocked branch must not mutate ${forbidden}`);
}

const riskCircuitBreaker = source.indexOf('entryRiskBlockReason = await getRiskCircuitBreakerReason()');
assert.ok(riskCircuitBreaker < filterDecisionAt, 'daily-loss/cooldown gate must precede filter persistence');
const riskCheck = source.slice(source.indexOf('async function getRiskCircuitBreakerReason'), riskCircuitBreaker);
assert.match(riskCheck, /dailyLossCapUnits/);
assert.match(riskCheck, /coolingDown/);
assert.match(source, /BlockedSignal\.find\(\{[\s\S]*?shadowFinalized: \{ \$ne: true \}[\s\S]*?\}\)/);
assert.match(source, /evaluateShadow\(input, candles, new Date\(candles\[candles\.length - 1\]\.closeTime\)\)/);

console.log('PASS: deployed-baseline guards precede blocked-signal persistence; blocked rows remain outside trade accounting and dedupe.');
