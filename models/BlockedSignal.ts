import mongoose, { Schema, Document, Model } from 'mongoose';
import type { EntryFilterName } from '../lib/entryFilters';

export interface IBlockedSignal extends Document {
  tradeId: string;
  status: 'BLOCKED';
  symbol: string;
  action: 'BUY' | 'SELL';
  tradeType: 'SCALP';
  entryPrice: number;
  slPrice: number;
  tpPrice: number;
  initialSl: number;
  suggestedLotSize: number;
  riskUSD: number;
  riskPercent: number;
  accountBalanceAtEntry: number;
  potentialProfitUSD: number;
  groqScore: number;
  groqReason: string;
  groqAnalysis: string;
  rsi: number;
  ema20: number;
  ema100: number;
  ema200?: number;
  atr: number;
  triggerReason: string;
  sessionName: string;
  trendAlignment: 'ALIGNED_WITH_MACRO' | 'COUNTER_TREND' | 'CHOPPY';
  entryTimestamp: Date;
  sourceCandleCloseTime: Date;
  feedSource: string;
  exitModel: 'touch';
  exitModelVersion: string;
  strategyVersion: string;
  strategyConfigHash: string;
  filterFlags: EntryFilterName[];
  entryFilterVersion: string;
  blockedBy: EntryFilterName[];
  shadowVariants?: Array<Record<string, unknown>>;
  shadowEngineVersion?: string;
  shadowFinalized?: boolean;
  shadowEvaluatedAt?: Date;
  createdAt: Date;
}

const BlockedSignalSchema = new Schema<IBlockedSignal>({
  tradeId: { type: String, required: true, unique: true, index: true },
  status: { type: String, enum: ['BLOCKED'], required: true, default: 'BLOCKED' },
  symbol: { type: String, required: true, index: true },
  action: { type: String, enum: ['BUY', 'SELL'], required: true },
  tradeType: { type: String, enum: ['SCALP'], required: true, default: 'SCALP' },
  entryPrice: { type: Number, required: true },
  slPrice: { type: Number, required: true },
  tpPrice: { type: Number, required: true },
  initialSl: { type: Number, required: true },
  suggestedLotSize: { type: Number, required: true },
  riskUSD: { type: Number, required: true },
  riskPercent: { type: Number, required: true },
  accountBalanceAtEntry: { type: Number, required: true },
  potentialProfitUSD: { type: Number, required: true },
  groqScore: { type: Number, required: true },
  groqReason: { type: String, required: true },
  groqAnalysis: { type: String, required: true },
  rsi: { type: Number, required: true },
  ema20: { type: Number, required: true },
  ema100: { type: Number, required: true },
  ema200: { type: Number },
  atr: { type: Number, required: true },
  triggerReason: { type: String, required: true },
  sessionName: { type: String, required: true },
  trendAlignment: { type: String, enum: ['ALIGNED_WITH_MACRO', 'COUNTER_TREND', 'CHOPPY'], required: true },
  entryTimestamp: { type: Date, required: true, index: true },
  sourceCandleCloseTime: { type: Date, required: true },
  feedSource: { type: String, required: true },
  exitModel: { type: String, enum: ['touch'], required: true },
  exitModelVersion: { type: String, required: true },
  strategyVersion: { type: String, required: true, index: true },
  strategyConfigHash: { type: String, required: true, index: true },
  filterFlags: [{ type: String, enum: ['COUNTER_TREND', 'LONDON_NY_CROSSOVER', 'CROSSOVER_ANY_SESSION', 'FRIDAY'] }],
  entryFilterVersion: { type: String, required: true, index: true },
  blockedBy: [{ type: String, enum: ['COUNTER_TREND', 'LONDON_NY_CROSSOVER', 'CROSSOVER_ANY_SESSION', 'FRIDAY'], required: true }],
  shadowVariants: [{ type: Schema.Types.Mixed }],
  shadowEngineVersion: { type: String },
  shadowFinalized: { type: Boolean, default: false },
  shadowEvaluatedAt: { type: Date },
  createdAt: { type: Date, default: Date.now }
}, { collection: 'blocked_signals', versionKey: false });

BlockedSignalSchema.index(
  { symbol: 1, sourceCandleCloseTime: 1, strategyConfigHash: 1 },
  { unique: true }
);

const BlockedSignal: Model<IBlockedSignal> = mongoose.models.BlockedSignal
  || mongoose.model<IBlockedSignal>('BlockedSignal', BlockedSignalSchema);

export default BlockedSignal;
