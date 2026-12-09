import { calculateDetailedPnL } from '../config/accountConfig';
import {
  LIVE_EXIT_POLICY,
  RAW_EXIT_POLICY,
  runExitEngine,
  type ExitEvent,
  type ExitPolicy
} from './exitEngine';

/**
 * Shadow (counterfactual) evaluation of trade management.
 *
 * For every closed trade we replay the same entry with several exit rule-sets
 * against the real candle path. This turns each trade into several learning
 * points instead of one, and lets us compare rule-sets without touching the
 * live strategy.
 *
 * Nothing in this module is used for trading decisions. It only explains what
 * would have happened. The live rules remain in app/api/scalp/route.ts.
 */

export interface ShadowBar {
  openTime: number;
  closeTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

export type ShadowExitKind =
  | 'TAKE_PROFIT'
  | 'SOFT_STOP'
  | 'HARD_STOP'
  | 'BREAKEVEN'
  | 'TIMEOUT'
  | 'STILL_OPEN';

export interface ShadowVariantSpec {
  name: string;
  policy: Partial<ExitPolicy>;
}

/** How long after the exit we keep watching for the original target. */
const DEFAULT_POST_EXIT_HORIZON_MINUTES = 180;

export const SHADOW_ENGINE_VERSION = 'shadow-shared-exit-v2';

export const SHADOW_VARIANTS: ShadowVariantSpec[] = [
  {
    name: 'CURRENT',
    policy: LIVE_EXIT_POLICY
  },
  {
    // Kept as a historical report label; it is now an alias of the live policy.
    name: 'CURRENT_CLEAN',
    policy: LIVE_EXIT_POLICY
  },
  {
    name: 'TIER3_ONLY',
    policy: {
      ...LIVE_EXIT_POLICY,
      tiers: [{ ...LIVE_EXIT_POLICY.tiers[0], minLockPoints: 2.5 }]
    }
  },
  {
    name: 'BE_ONLY',
    policy: {
      ...LIVE_EXIT_POLICY,
      tiers: []
    }
  },
  {
    name: 'LOOSE_TIER2',
    policy: {
      ...LIVE_EXIT_POLICY,
      tiers: [
        { progress: 0.75, lockFraction: 0.30, pointsTrigger: 4.5, minLockPoints: 2.5 },
        { ...LIVE_EXIT_POLICY.tiers[0], minLockPoints: 2.5 }
      ]
    }
  },
  {
    name: 'RAW_TP_SL',
    policy: RAW_EXIT_POLICY
  },
  {
    name: 'TIME_STOP_30M',
    policy: {
      ...LIVE_EXIT_POLICY,
      timeStopMinutes: 30
    }
  },
  {
    name: 'TIME_STOP_40M',
    policy: {
      ...LIVE_EXIT_POLICY,
      timeStopMinutes: 40
    }
  }
];

export interface ShadowTradeInput {
  action: 'BUY' | 'SELL';
  symbol: string;
  entryPrice: number;
  initialSl?: number;
  tpPrice: number;
  atr: number;
  lotSize: number;
  entryTimestamp: number;
  breakevenBufferPoints?: number;
  hardStopMultiplier?: number;
  postExitHorizonMinutes?: number;
}

export interface ShadowVariantResult {
  name: string;
  exitKind: ShadowExitKind;
  exitPrice?: number;
  points?: number;
  grossPnLUSD?: number;
  tradingFeeUSD?: number;
  netPnLUSD?: number;
  minutesHeld?: number;
  resolved: boolean;
  /** True when TP and SL were both touched in the same candle; stop-first was applied. */
  ambiguousSameCandle?: boolean;
  exitCandleOpenTime?: number;
  exitCandleCloseTime?: number;
  candlesEvaluated?: number;
  entryCandlePartial?: boolean;
  stopAtExit?: number;
  breakevenApplied?: boolean;
  exitEvents?: ShadowExitEvent[];
  exitCandle?: ShadowBar;
}

export interface ShadowExitEvent extends ExitEvent {
  candleOpen?: number;
  candleHigh: number;
  candleLow: number;
  candleClose: number;
}

export interface ShadowPostExit {
  tpHit: boolean;
  minutesToTp?: number;
  maxFavorablePoints: number;
  maxAdversePoints: number;
  horizonMinutes: number;
  finalized: boolean;
  checkedAt: Date;
}

export interface ShadowEvaluation {
  variants: ShadowVariantResult[];
  postExit: ShadowPostExit;
  finalized: boolean;
  evaluatedAt: Date;
  /** False when the candle window starts after the entry, so the replay is invalid. */
  dataCoversEntry: boolean;
}

function runVariant(spec: ShadowVariantSpec, input: ShadowTradeInput, bars: ShadowBar[]): ShadowVariantResult {
  const isBuy = input.action === 'BUY';
  const last = bars[bars.length - 1];
  const tpDistance = Math.abs(input.tpPrice - input.entryPrice);
  const fallbackAtr = input.atr > 0 ? input.atr : tpDistance / 2;
  const engineResult = runExitEngine({
    action: input.action,
    entryPrice: input.entryPrice,
    tpPrice: input.tpPrice,
    initialSl: input.initialSl ?? (isBuy
      ? input.entryPrice - fallbackAtr * 1.5
      : input.entryPrice + fallbackAtr * 1.5),
    atr: input.atr,
    hardStopMultiplier: input.hardStopMultiplier,
    entryTimestamp: input.entryTimestamp,
    policy: {
      ...spec.policy,
      breakevenBufferPoints: input.breakevenBufferPoints ?? LIVE_EXIT_POLICY.breakevenBufferPoints
    }
  }, bars);
  const exitPrice = engineResult.exitPrice ?? last?.close;
  const points = exitPrice === undefined
    ? 0
    : (isBuy ? exitPrice - input.entryPrice : input.entryPrice - exitPrice);
  const closedAt = engineResult.exitCandleCloseTime ?? last?.closeTime;
  const exitCandle = engineResult.exitCandleOpenTime === null
    ? undefined
    : bars.find(bar => bar.openTime === engineResult.exitCandleOpenTime
      && bar.closeTime === engineResult.exitCandleCloseTime);
  const pnl = calculateDetailedPnL(
    points,
    input.lotSize,
    input.symbol,
    engineResult.status === 'BREAKEVEN'
  );
  const exitEvents = engineResult.events.map(event => {
    const candle = bars.find(bar => bar.openTime === event.candleOpenTime
      && bar.closeTime === event.candleCloseTime);
    if (!candle) {
      throw new Error(`Missing candle for ${event.kind} at ${event.candleOpenTime}`);
    }
    return {
      ...event,
      candleOpen: candle.open,
      candleHigh: candle.high,
      candleLow: candle.low,
      candleClose: candle.close
    };
  });

  return {
    name: spec.name,
    exitKind: engineResult.exitReason ?? 'STILL_OPEN',
    exitPrice,
    points: Number(points.toFixed(4)),
    grossPnLUSD: pnl.grossPnLUSD,
    tradingFeeUSD: pnl.tradingFeeUSD,
    netPnLUSD: pnl.netPnLUSD,
    minutesHeld: closedAt === undefined
      ? 0
      : Math.max(0, Math.round((closedAt - input.entryTimestamp) / 60000)),
    resolved: engineResult.status !== null,
    ambiguousSameCandle: engineResult.ambiguousSameCandle,
    exitCandleOpenTime: engineResult.exitCandleOpenTime ?? undefined,
    exitCandleCloseTime: engineResult.exitCandleCloseTime ?? undefined,
    candlesEvaluated: engineResult.candlesEvaluated,
    entryCandlePartial: engineResult.entryCandlePartial,
    stopAtExit: engineResult.stopAtExit,
    breakevenApplied: engineResult.breakevenApplied,
    exitEvents,
    exitCandle
  };
}

function candlesFromEntry(input: ShadowTradeInput, candles: ShadowBar[]): ShadowBar[] {
  return candles
    .filter(bar => Number.isFinite(bar.openTime) && Number.isFinite(bar.closeTime))
    .filter(bar => bar.closeTime > input.entryTimestamp)
    .sort((a, b) => a.openTime - b.openTime);
}

export function evaluateShadowVariant(
  input: ShadowTradeInput,
  candles: ShadowBar[],
  variantName: string
): ShadowVariantResult {
  const spec = SHADOW_VARIANTS.find(variant => variant.name === variantName);
  if (!spec) throw new Error(`Unknown shadow variant: ${variantName}`);
  return runVariant(spec, input, candlesFromEntry(input, candles));
}

function buildPostExit(input: ShadowTradeInput, bars: ShadowBar[], closedAt: Date): ShadowPostExit {
  const isBuy = input.action === 'BUY';
  const exitTime = closedAt.getTime();
  const horizonMinutes = input.postExitHorizonMinutes ?? DEFAULT_POST_EXIT_HORIZON_MINUTES;
  const horizonMs = horizonMinutes * 60000;

  const after = bars.filter(bar => bar.openTime >= exitTime && bar.openTime <= exitTime + horizonMs);

  let tpHit = false;
  let minutesToTp: number | undefined;
  let maxFavorablePoints = 0;
  let maxAdversePoints = 0;

  for (const bar of after) {
    const favorable = isBuy ? bar.high - input.entryPrice : input.entryPrice - bar.low;
    const adverse = isBuy ? input.entryPrice - bar.low : bar.high - input.entryPrice;
    if (favorable > maxFavorablePoints) maxFavorablePoints = favorable;
    if (adverse > maxAdversePoints) maxAdversePoints = adverse;

    if (!tpHit && (isBuy ? bar.high >= input.tpPrice : bar.low <= input.tpPrice)) {
      tpHit = true;
      minutesToTp = Math.max(0, Math.round((bar.closeTime - exitTime) / 60000));
    }
  }

  const lastBar = bars[bars.length - 1];
  const dataCoversHorizon = Boolean(lastBar && lastBar.closeTime >= exitTime + horizonMs);
  const horizonExpired = Date.now() >= exitTime + Math.min(horizonMs, 6 * 3600 * 1000);

  return {
    tpHit,
    minutesToTp,
    maxFavorablePoints: Number(maxFavorablePoints.toFixed(2)),
    maxAdversePoints: Number(maxAdversePoints.toFixed(2)),
    horizonMinutes,
    finalized: dataCoversHorizon || horizonExpired,
    checkedAt: new Date()
  };
}

/**
 * Replays every shadow variant for one trade and measures what the market did
 * after the real exit. `candles` must be closed candles in any order.
 */
export function evaluateShadow(
  input: ShadowTradeInput,
  candles: ShadowBar[],
  closedAt: Date
): ShadowEvaluation {
  // The feed only returns a limited window of candles. If it starts after the
  // entry, the replay would begin mid-trade and produce a meaningless result.
  const dataCoversEntry = candles.some(bar =>
    Number.isFinite(bar.openTime)
    && Number.isFinite(bar.closeTime)
    && bar.openTime <= input.entryTimestamp
    && bar.closeTime > input.entryTimestamp
  );

  const bars = candlesFromEntry(input, candles);

  const variants = dataCoversEntry && bars.length > 0
    ? SHADOW_VARIANTS.map(spec => runVariant(spec, input, bars))
    : [];
  const postExit = buildPostExit(input, bars, closedAt);
  const finalized = dataCoversEntry
    && postExit.finalized
    && variants.length > 0
    && variants.every(variant => variant.resolved);

  return { variants, postExit, finalized, evaluatedAt: new Date(), dataCoversEntry };
}
