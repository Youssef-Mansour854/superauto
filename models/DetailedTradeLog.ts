import mongoose, { Schema, Document, Model } from 'mongoose';

export interface IDetailedTradeLog extends Document {
  tradeId: string;
  symbol: string;
  action: 'BUY' | 'SELL';
  tradeType: 'SCALP' | 'SWING';
  status: 'ALERT_SENT' | 'OPEN' | 'WIN' | 'LOSS' | 'BREAKEVEN';

  // Timestamps
  entryTimestamp: Date;
  entryCairoTime: string;
  sourceCandleCloseTime: Date;
  sourceCandleCloseCairo: string;
  closedAt?: Date;
  closedCairoTime?: string;
  durationMinutes?: number;
  durationCandles?: number;

  // Execution Levels
  entryPrice: number;
  exitPrice?: number;
  slPrice: number;
  tpPrice: number;
  breakevenTriggerPrice: number;
  exitReason?: 'TAKE_PROFIT' | 'SOFT_STOP' | 'HARD_STOP' | 'BREAKEVEN' | 'FRIDAY_CLOSE' | 'TIMEOUT';
  /**
   * How the exit was judged.
   *   'touch' — first-touch-per-level replay (resting orders, see lib/exitEngine.ts)
   *   'close' — legacy model: target from the aggregate high/low, stop only on a
   *             5m close. Rows without this field predate the fix and must be
   *             read as legacy, never silently rewritten.
   */
  exitModel?: 'close' | 'touch';
  exitModelVersion?: string;
  strategyVersion?: string;
  strategyConfigHash?: string;
  filterFlags?: string[];
  entryFilterVersion?: string;
  /** True when the exit candle touched both the target and a stop (stop assumed first). */
  ambiguousSameCandle?: boolean;
  /** Stop level in force when the trade ended (original or raised by management). */
  stopAtExit?: number;
  exitEvents?: Array<{
    kind: string;
    candleOpenTime: number;
    candleCloseTime: number;
    candleOpen?: number;
    candleHigh: number;
    candleLow: number;
    candleClose: number;
    price: number;
    fromStop?: number;
    toStop?: number;
    activeFromCandle?: number;
  }>;
  exitCandle?: {
    openTime: number;
    closeTime: number;
    open: number;
    high: number;
    low: number;
    close: number;
  };
  candlesEvaluated?: number;
  entryCandlePartial?: boolean;

  // Position & Financials
  lotSize: number;
  accountBalanceAtEntry: number;
  riskAmountUSD: number;
  riskPercent: number;
  potentialProfitUSD: number;
  riskRewardRatio: number;
  pnlPoints?: number;
  grossPnLUSD?: number;
  tradingFeeUSD?: number;
  spreadCostUSD?: number;
  slippageCostUSD?: number;
  commissionUSD?: number;
  netPnLUSD?: number;
  balanceAfterTrade?: number;

  // Entry Technical Analysis & Candle Anatomy
  triggerReason: string;
  candleOpen?: number;
  candleHigh?: number;
  candleLow?: number;
  candleClose?: number;
  rsi: number;
  prevRsi?: number;
  ema20: number;
  ema100: number;
  ema200?: number;
  atr: number;
  sessionName?: string;
  trendAlignment: 'ALIGNED_WITH_MACRO' | 'COUNTER_TREND' | 'CHOPPY';

  // Exit Technical State & Max Drawdown/Excursion
  exitRsi?: number;
  exitEma20?: number;
  exitEma100?: number;
  exitEma200?: number;
  exitAtr?: number;
  highestHighDuringTrade?: number;
  lowestLowDuringTrade?: number;
  maxDrawdownPoints?: number;
  maxFavorablePoints?: number;
  outcomeReasonArabic?: string;
  postTradeLesson?: string;

  // Groq AI Intelligence & Reasoning
  groqScore?: number;
  groqApproved?: boolean;
  groqReason?: string;
  groqAnalysis?: string;

  // Shadow (counterfactual) evaluation: what alternative exit rules would have done
  shadowVariants?: Array<{
    name: string;
    exitKind: string;
    exitPrice?: number;
    points?: number;
    grossPnLUSD?: number;
    tradingFeeUSD?: number;
    netPnLUSD?: number;
    minutesHeld?: number;
    resolved: boolean;
    ambiguousSameCandle?: boolean;
    exitCandleOpenTime?: number;
    exitCandleCloseTime?: number;
    candlesEvaluated?: number;
    entryCandlePartial?: boolean;
    stopAtExit?: number;
    breakevenApplied?: boolean;
    exitEvents?: Array<{
      kind: string;
      candleOpenTime: number;
      candleCloseTime: number;
      candleOpen?: number;
      candleHigh: number;
      candleLow: number;
      candleClose: number;
      price: number;
      fromStop?: number;
      toStop?: number;
      activeFromCandle?: number;
    }>;
    exitCandle?: {
      openTime: number;
      closeTime: number;
      open: number;
      high: number;
      low: number;
      close: number;
    };
  }>;
  postExit?: {
    tpHit: boolean;
    minutesToTp?: number;
    maxFavorablePoints: number;
    maxAdversePoints: number;
    horizonMinutes: number;
    finalized: boolean;
    checkedAt?: Date;
  };
  shadowEvaluatedAt?: Date;
  shadowFinalized?: boolean;

  // Metadata & Communication
  feedSource: string;
  telegramSent: boolean;
  telegramText?: string;
  notes?: string;
  createdAt: Date;
}

const DetailedTradeLogSchema: Schema = new Schema<IDetailedTradeLog>({
  tradeId: { type: String, required: true, unique: true, index: true },
  symbol: { type: String, required: true, index: true },
  action: { type: String, enum: ['BUY', 'SELL'], required: true },
  tradeType: { type: String, enum: ['SCALP', 'SWING'], default: 'SCALP', required: true, index: true },
  status: { type: String, enum: ['ALERT_SENT', 'OPEN', 'WIN', 'LOSS', 'BREAKEVEN'], default: 'OPEN', required: true, index: true },

  // Timestamps
  entryTimestamp: { type: Date, default: Date.now, index: true },
  entryCairoTime: { type: String, required: true },
  sourceCandleCloseTime: { type: Date, required: true },
  sourceCandleCloseCairo: { type: String, required: true },
  closedAt: { type: Date, index: true },
  closedCairoTime: { type: String },
  durationMinutes: { type: Number },
  durationCandles: { type: Number },

  // Execution Levels
  entryPrice: { type: Number, required: true },
  exitPrice: { type: Number },
  slPrice: { type: Number, required: true },
  tpPrice: { type: Number, required: true },
  breakevenTriggerPrice: { type: Number, required: true },
  exitReason: { type: String, enum: ['TAKE_PROFIT', 'SOFT_STOP', 'HARD_STOP', 'BREAKEVEN', 'FRIDAY_CLOSE', 'TIMEOUT'] },
  exitModel: { type: String, enum: ['close', 'touch'], index: true },
  exitModelVersion: { type: String, index: true },
  strategyVersion: { type: String, index: true },
  strategyConfigHash: { type: String, index: true },
  filterFlags: [{ type: String }],
  entryFilterVersion: { type: String, index: true },
  ambiguousSameCandle: { type: Boolean },
  stopAtExit: { type: Number },
  exitEvents: [{
    _id: false,
    kind: { type: String, required: true },
    candleOpenTime: { type: Number, required: true },
    candleCloseTime: { type: Number, required: true },
    candleOpen: { type: Number },
    candleHigh: { type: Number, required: true },
    candleLow: { type: Number, required: true },
    candleClose: { type: Number, required: true },
    price: { type: Number, required: true },
    fromStop: { type: Number },
    toStop: { type: Number },
    activeFromCandle: { type: Number }
  }],
  exitCandle: {
    openTime: { type: Number },
    closeTime: { type: Number },
    open: { type: Number },
    high: { type: Number },
    low: { type: Number },
    close: { type: Number }
  },
  candlesEvaluated: { type: Number },
  entryCandlePartial: { type: Boolean },

  // Position & Financials
  lotSize: { type: Number, required: true },
  accountBalanceAtEntry: { type: Number, required: true },
  riskAmountUSD: { type: Number, required: true },
  riskPercent: { type: Number, required: true },
  potentialProfitUSD: { type: Number, required: true },
  riskRewardRatio: { type: Number, required: true },
  pnlPoints: { type: Number },
  grossPnLUSD: { type: Number },
  tradingFeeUSD: { type: Number },
  spreadCostUSD: { type: Number },
  slippageCostUSD: { type: Number },
  commissionUSD: { type: Number },
  netPnLUSD: { type: Number },
  balanceAfterTrade: { type: Number },

  // Entry Technical Analysis & Candle Anatomy
  triggerReason: { type: String, required: true },
  candleOpen: { type: Number },
  candleHigh: { type: Number },
  candleLow: { type: Number },
  candleClose: { type: Number },
  rsi: { type: Number, required: true },
  prevRsi: { type: Number },
  ema20: { type: Number, required: true },
  ema100: { type: Number, required: true },
  ema200: { type: Number },
  atr: { type: Number, required: true },
  sessionName: { type: String },
  trendAlignment: { type: String, enum: ['ALIGNED_WITH_MACRO', 'COUNTER_TREND', 'CHOPPY'], default: 'ALIGNED_WITH_MACRO' },

  // Exit Technical State & Max Drawdown/Excursion
  exitRsi: { type: Number },
  exitEma20: { type: Number },
  exitEma100: { type: Number },
  exitEma200: { type: Number },
  exitAtr: { type: Number },
  highestHighDuringTrade: { type: Number },
  lowestLowDuringTrade: { type: Number },
  maxDrawdownPoints: { type: Number },
  maxFavorablePoints: { type: Number },
  outcomeReasonArabic: { type: String },
  postTradeLesson: { type: String },

  // Groq AI Intelligence & Reasoning
  groqScore: { type: Number },
  groqApproved: { type: Boolean },
  groqReason: { type: String },
  groqAnalysis: { type: String },

  // Shadow (counterfactual) evaluation: what alternative exit rules would have done
  shadowVariants: [{
    _id: false,
    name: { type: String, required: true },
    exitKind: { type: String, required: true },
    exitPrice: { type: Number },
    points: { type: Number },
    grossPnLUSD: { type: Number },
    tradingFeeUSD: { type: Number },
    netPnLUSD: { type: Number },
    minutesHeld: { type: Number },
    resolved: { type: Boolean, required: true },
    ambiguousSameCandle: { type: Boolean },
    exitCandleOpenTime: { type: Number },
    exitCandleCloseTime: { type: Number },
    candlesEvaluated: { type: Number },
    entryCandlePartial: { type: Boolean },
    stopAtExit: { type: Number },
    breakevenApplied: { type: Boolean },
    exitEvents: [{
      _id: false,
      kind: { type: String, required: true },
      candleOpenTime: { type: Number, required: true },
      candleCloseTime: { type: Number, required: true },
      candleOpen: { type: Number },
      candleHigh: { type: Number, required: true },
      candleLow: { type: Number, required: true },
      candleClose: { type: Number, required: true },
      price: { type: Number, required: true },
      fromStop: { type: Number },
      toStop: { type: Number },
      activeFromCandle: { type: Number }
    }],
    exitCandle: {
      openTime: { type: Number },
      closeTime: { type: Number },
      open: { type: Number },
      high: { type: Number },
      low: { type: Number },
      close: { type: Number }
    }
  }],
  postExit: {
    tpHit: { type: Boolean },
    minutesToTp: { type: Number },
    maxFavorablePoints: { type: Number },
    maxAdversePoints: { type: Number },
    horizonMinutes: { type: Number },
    finalized: { type: Boolean },
    checkedAt: { type: Date }
  },
  shadowEvaluatedAt: { type: Date, index: true },
  shadowFinalized: { type: Boolean, default: false, index: true },

  // Metadata & Communication
  feedSource: { type: String, required: true },
  telegramSent: { type: Boolean, default: false },
  telegramText: { type: String },
  notes: { type: String },
  createdAt: { type: Date, default: Date.now }
}, {
  collection: 'detailed_trade_logs',
  timestamps: true
});

const DetailedTradeLog: Model<IDetailedTradeLog> =
  mongoose.models.DetailedTradeLog || mongoose.model<IDetailedTradeLog>('DetailedTradeLog', DetailedTradeLogSchema);

export default DetailedTradeLog;
