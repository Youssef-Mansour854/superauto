import mongoose, { Schema, Document, Model } from 'mongoose';

export interface ITradeHistory extends Document {
  tradeId?: string;
  strategyVersion?: string;
  strategyConfigHash?: string;
  filterFlags?: string[];
  entryFilterVersion?: string;
  symbol: string;
  action: 'BUY' | 'SELL';
  tradeType: 'SCALP' | 'SWING';
  entryPrice: number;
  exitPrice: number;
  exitModel?: 'close' | 'touch';
  exitModelVersion?: string;
  sl: number;
  tp: number;
  status: 'WIN' | 'LOSS' | 'BREAKEVEN';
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
  rsi?: number;
  ema20?: number;
  ema100?: number;
  ema200?: number;
  atr?: number;
  sma50?: number;
  macd?: number;
  exitRsi?: number;
  exitEma20?: number;
  exitEma100?: number;
  exitEma200?: number;
  exitAtr?: number;
  newsHeadlines?: string[];
  groqAnalysis?: string;
  feedSource?: string;
  sourceCandleCloseTime?: Date;
  entryTimestamp?: Date;
  closedAt: Date;
}

const TradeHistorySchema: Schema = new Schema<ITradeHistory>({
  tradeId: { type: String, index: true },
  strategyVersion: { type: String, index: true },
  strategyConfigHash: { type: String, index: true },
  filterFlags: [{ type: String }],
  entryFilterVersion: { type: String, index: true },
  symbol: { type: String, required: true, index: true },
  action: { type: String, enum: ['BUY', 'SELL'], required: true },
  tradeType: { type: String, enum: ['SCALP', 'SWING'], required: true, index: true },
  entryPrice: { type: Number, required: true },
  exitPrice: { type: Number, required: true },
  exitModel: { type: String, enum: ['close', 'touch'], index: true },
  exitModelVersion: { type: String, index: true },
  sl: { type: Number, required: true },
  tp: { type: Number, required: true },
  status: { type: String, enum: ['WIN', 'LOSS', 'BREAKEVEN'], required: true, index: true },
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
  rsi: { type: Number },
  ema20: { type: Number },
  ema100: { type: Number },
  ema200: { type: Number },
  atr: { type: Number },
  sma50: { type: Number },
  macd: { type: Number },
  exitRsi: { type: Number },
  exitEma20: { type: Number },
  exitEma100: { type: Number },
  exitEma200: { type: Number },
  exitAtr: { type: Number },
  newsHeadlines: [{ type: String }],
  groqAnalysis: { type: String },
  feedSource: { type: String },
  sourceCandleCloseTime: { type: Date },
  entryTimestamp: { type: Date },
  closedAt: { type: Date, default: Date.now }
}, { collection: 'trade_history' });

const TradeHistory: Model<ITradeHistory> = mongoose.models.TradeHistory || mongoose.model<ITradeHistory>('TradeHistory', TradeHistorySchema);

export default TradeHistory;
