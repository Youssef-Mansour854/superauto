import assert from 'node:assert/strict';
import { calculateDetailedPnL } from '../config/accountConfig';
import { LIVE_EXIT_POLICY, runExitEngine, type ExitCandle, type ExitEvent } from '../lib/exitEngine';
import { getExitVariantConfig } from '../lib/exitVariantConfig';
import {
  evaluateShadow,
  evaluateShadowVariant,
  SHADOW_VARIANTS,
  type ShadowBar,
  type ShadowExitEvent,
  type ShadowTradeInput
} from '../lib/shadowSimulation';

const FIVE_MINUTES = 5 * 60 * 1000;
const T0 = Date.parse('2026-11-30T12:00:00Z');

function bar(index: number, open: number, high: number, low: number, close: number): ShadowBar {
  const openTime = T0 + index * FIVE_MINUTES;
  return { openTime, closeTime: openTime + FIVE_MINUTES, open, high, low, close };
}

function engineEvent(event: ShadowExitEvent): ExitEvent {
  const {
    candleOpen: _open,
    candleHigh: _high,
    candleLow: _low,
    candleClose: _close,
    ...result
  } = event;
  return result;
}

function assertCurrentMatchesLive(input: ShadowTradeInput, candles: ShadowBar[]) {
  const liveCandles: ExitCandle[] = candles;
  const live = runExitEngine({
    action: input.action,
    entryPrice: input.entryPrice,
    tpPrice: input.tpPrice,
    initialSl: input.initialSl!,
    atr: input.atr,
    hardStopMultiplier: input.hardStopMultiplier,
    entryTimestamp: input.entryTimestamp,
    policy: {
      ...LIVE_EXIT_POLICY,
      breakevenBufferPoints: input.breakevenBufferPoints!
    }
  }, liveCandles);
  const shadow = evaluateShadow(input, candles, new Date(T0 + 60 * FIVE_MINUTES));
  const current = shadow.variants.find(variant => variant.name === 'CURRENT');

  assert.equal(shadow.dataCoversEntry, true);
  assert.ok(current, 'CURRENT variant should be evaluated');
  assert.equal(current.exitKind, live.exitReason ?? 'STILL_OPEN');
  assert.equal(current.exitPrice, live.exitPrice ?? candles[candles.length - 1].close);
  assert.equal(current.ambiguousSameCandle, live.ambiguousSameCandle);
  assert.equal(current.candlesEvaluated, live.candlesEvaluated);
  assert.equal(current.entryCandlePartial, live.entryCandlePartial);
  assert.equal(current.stopAtExit, live.stopAtExit);
  assert.equal(current.breakevenApplied, live.breakevenApplied);
  assert.deepEqual(current.exitEvents?.map(engineEvent), live.events);
  assert.ok(current.exitEvents?.every(event => Number.isFinite(event.candleHigh) && Number.isFinite(event.candleLow)));

  const points = live.exitPrice === null
    ? (input.action === 'BUY'
      ? candles[candles.length - 1].close - input.entryPrice
      : input.entryPrice - candles[candles.length - 1].close)
    : (input.action === 'BUY'
      ? live.exitPrice - input.entryPrice
      : input.entryPrice - live.exitPrice);
  assert.equal(
    current.netPnLUSD,
    calculateDetailedPnL(points, input.lotSize, input.symbol, live.status === 'BREAKEVEN').netPnLUSD
  );
  if (live.exitCandleOpenTime !== null) {
    assert.equal(current.exitCandleOpenTime, live.exitCandleOpenTime);
    assert.equal(current.exitCandleCloseTime, live.exitCandleCloseTime);
    assert.deepEqual(current.exitCandle, candles.find(c => c.openTime === live.exitCandleOpenTime));
  }
  return { live, current };
}

const base: ShadowTradeInput = {
  action: 'BUY',
  symbol: 'XAU/USD',
  entryPrice: 100,
  initialSl: 97,
  tpPrice: 110,
  atr: 2,
  lotSize: 0.01,
  entryTimestamp: T0,
  breakevenBufferPoints: 0.5
};

assert.equal(getExitVariantConfig(undefined), 'CURRENT');
assert.equal(getExitVariantConfig('TIME_STOP_30M'), 'TIME_STOP_30M');
assert.throws(() => getExitVariantConfig('UNKNOWN'), /Unsupported EXIT_VARIANT/);

{
  const scenarios: Array<{ input: ShadowTradeInput; candles: ShadowBar[] }> = [
    { input: base, candles: [bar(0, 100, 111, 93, 100)] },
    {
      input: base,
      candles: [
        bar(0, 100, 108, 99, 106),
        bar(1, 107, 109, 106, 107)
      ]
    },
    {
      input: { ...base, initialSl: 90 },
      candles: [bar(0, 100, 102, 93, 96)]
    }
  ];

  for (const spec of SHADOW_VARIANTS) {
    for (const scenario of scenarios) {
      const { input, candles } = scenario;
      const expected = runExitEngine({
        action: input.action,
        entryPrice: input.entryPrice,
        tpPrice: input.tpPrice,
        initialSl: input.initialSl!,
        atr: input.atr,
        hardStopMultiplier: input.hardStopMultiplier,
        entryTimestamp: input.entryTimestamp,
        policy: {
          ...spec.policy,
          breakevenBufferPoints: input.breakevenBufferPoints!
        }
      }, candles);
      const actual = evaluateShadowVariant(input, candles, spec.name);

      assert.equal(actual.exitKind, expected.exitReason ?? 'STILL_OPEN');
      assert.equal(actual.exitPrice, expected.exitPrice ?? candles[candles.length - 1].close);
      assert.equal(actual.ambiguousSameCandle, expected.ambiguousSameCandle);
      assert.equal(actual.stopAtExit, expected.stopAtExit);
      assert.equal(actual.breakevenApplied, expected.breakevenApplied);
      assert.deepEqual(actual.exitEvents?.map(engineEvent), expected.events);
    }
  }
}

{
  const candles = Array.from({ length: 9 }, (_, index) => {
    if (index === 6 || index === 8) return bar(index, 100.7, 100.8, 100.25, 100.6);
    return bar(index, 100, 101, 99.8, 100.2);
  });
  const timeStop30 = evaluateShadowVariant(base, candles, 'TIME_STOP_30M');
  const timeStop40 = evaluateShadowVariant(base, candles, 'TIME_STOP_40M');

  assert.equal(timeStop30.exitKind, 'BREAKEVEN');
  assert.equal(timeStop30.exitCandleOpenTime, T0 + 6 * FIVE_MINUTES);
  assert.equal(timeStop40.exitKind, 'BREAKEVEN');
  assert.equal(timeStop40.exitCandleOpenTime, T0 + 8 * FIVE_MINUTES);

  for (const result of [timeStop30, timeStop40]) {
    const beEvent = result.exitEvents?.find(event => event.kind === 'BREAKEVEN_SET');
    const stopFill = result.exitEvents?.find(event => event.kind === 'STOP_FILL');
    assert.ok(beEvent);
    assert.ok(stopFill);
    assert.equal(beEvent.activeFromCandle, beEvent.candleCloseTime);
    assert.ok(stopFill.candleOpenTime >= beEvent.activeFromCandle!);
    assert.ok(stopFill.candleOpenTime > beEvent.candleOpenTime);
  }
}

{
  const entryTime = T0 + 60_000;
  const candle = { ...bar(0, 100, 103, 96.5, 98) };
  const result = assertCurrentMatchesLive({ ...base, entryTimestamp: entryTime }, [candle]);
  assert.equal(result.live.exitReason, 'SOFT_STOP');
  assert.equal(result.current.exitCandleOpenTime, T0);
}

{
  const result = assertCurrentMatchesLive(base, [
    bar(0, 100, 108, 99, 106),
    bar(1, 107, 109, 106, 107)
  ]);
  assert.equal(result.live.exitReason, 'BREAKEVEN');
  assert.equal(result.live.exitCandleOpenTime, T0 + FIVE_MINUTES);
  assert.deepEqual((result.current.exitEvents ?? []).map(event => event.kind), [
    'BREAKEVEN_SET',
    'PROFIT_LOCK',
    'STOP_FILL'
  ]);
}

{
  const result = assertCurrentMatchesLive(base, [bar(0, 100, 111, 93, 100)]);
  assert.equal(result.live.exitReason, 'SOFT_STOP');
  assert.equal(result.live.ambiguousSameCandle, true);
  assert.equal(result.current.exitPrice, 97);
}

{
  const result = assertCurrentMatchesLive({
    ...base,
    symbol: 'QQQ',
    tpPrice: 105,
    breakevenBufferPoints: 0
  }, [
    bar(0, 100, 102.6, 99.5, 102),
    bar(1, 102, 103, 100.25, 101)
  ]);
  assert.equal(result.live.status, null);
  assert.equal(result.live.stopAtExit, 100);
  assert.equal(result.current.resolved, false);
}

console.log('PASS: CURRENT matches live exits; 30/40-minute shadow stops use shared causal evaluation.');
