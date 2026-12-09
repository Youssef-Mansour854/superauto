import mongoose, { Schema, Document, Model } from 'mongoose';

export interface ITrade extends Document {
  symbol: string;
  action: 'BUY' | 'SELL';
  entryPrice: number;
  exitPrice?: number;
  sl: number;
  tp: number;
  /** Original 1.5×ATR stop at entry. `sl` is mutated by breakeven/profit locks. */
  initialSl?: number;
  exitModel?: 'close' | 'touch';
  exitModelVersion?: string;
  strategyVersion?: string;
  strategyConfigHash?: string;
  filterFlags?: string[];
  entryFilterVersion?: string;
  rsi?: number;
  ema20?: number;
  ema100?: number;
  ema200?: number;
  atr?: number;
  sma50?: number;
  macd?: number;
  tradeType: 'SCALP' | 'SWING';
  suggestedLotSize?: number;
  triggerReason?: string;
  groqScore?: number;
  groqReason?: string;
  riskUSD?: number;
  potentialProfitUSD?: number;
  pnlPoints?: number;
  pnlUSD?: number;
  grossPnLUSD?: number;
  tradingFeeUSD?: number;
  netPnLUSD?: number;
  balanceAfterTrade?: number;
  newsHeadlines?: string[];
  groqAnalysis?: string;
  status: 'ALERT_SENT' | 'WIN' | 'LOSS' | 'ARCHIVED';
  breakevenApplied?: boolean;
  feedSource?: string;
  sourceCandleCloseTime?: Date;
  closedAt?: Date;
  timestamp: Date;
}

const TradeSchema: Schema = new Schema<ITrade>({
  symbol: { type: String, required: true, index: true },
  action: { type: String, enum: ['BUY', 'SELL'], required: true },
  entryPrice: { type: Number, required: true },
  exitPrice: { type: Number },
  sl: { type: Number, required: true },
  tp: { type: Number, required: true },
  initialSl: { type: Number },
  exitModel: { type: String, enum: ['close', 'touch'], index: true },
  exitModelVersion: { type: String, index: true },
  strategyVersion: { type: String, index: true },
  strategyConfigHash: { type: String, index: true },
  filterFlags: [{ type: String }],
  entryFilterVersion: { type: String, index: true },
  rsi: { type: Number },
  ema20: { type: Number },
  ema100: { type: Number },
  ema200: { type: Number },
  atr: { type: Number },
  sma50: { type: Number },
  macd: { type: Number },
  tradeType: { type: String, enum: ['SCALP', 'SWING'], default: 'SCALP', required: true, index: true },
  suggestedLotSize: { type: Number },
  triggerReason: { type: String },
  groqScore: { type: Number },
  groqReason: { type: String },
  riskUSD: { type: Number },
  potentialProfitUSD: { type: Number },
  pnlPoints: { type: Number },
  pnlUSD: { type: Number },
  grossPnLUSD: { type: Number },
  tradingFeeUSD: { type: Number },
  netPnLUSD: { type: Number },
  balanceAfterTrade: { type: Number },
  newsHeadlines: [{ type: String }],
  groqAnalysis: { type: String },
  status: { type: String, enum: ['ALERT_SENT', 'WIN', 'LOSS', 'ARCHIVED'], default: 'ALERT_SENT', index: true },
  breakevenApplied: { type: Boolean, default: false },
  feedSource: { type: String },
  sourceCandleCloseTime: { type: Date },
  closedAt: { type: Date },
  timestamp: { type: Date, default: Date.now }
});

TradeSchema.index(
  { symbol: 1, sourceCandleCloseTime: 1 },
  { unique: true, partialFilterExpression: { sourceCandleCloseTime: { $type: 'date' } } }
);

const Trade: Model<ITrade> = mongoose.models.Trade || mongoose.model<ITrade>('Trade', TradeSchema);

export default Trade;
