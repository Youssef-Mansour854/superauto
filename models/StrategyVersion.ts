import mongoose, { Schema, Document, Model } from 'mongoose';
import type { EntryFilterMode } from '../lib/entryFilters';

interface IStrategyVersion extends Document {
  version: string;
  configHash: string;
  startedAt: Date;
  config: {
    filterModes: {
      COUNTER_TREND: EntryFilterMode;
      LONDON_NY_CROSSOVER: EntryFilterMode;
      CROSSOVER_ANY_SESSION: EntryFilterMode;
      FRIDAY: EntryFilterMode;
    };
    exitVariant: string;
    exitModelVersion: string;
  };
  description: string;
}

const StrategyVersionSchema = new Schema<IStrategyVersion>({
  version: { type: String, required: true, unique: true, index: true },
  configHash: { type: String, required: true, unique: true, index: true },
  startedAt: { type: Date, required: true, default: Date.now },
  config: {
    filterModes: {
      COUNTER_TREND: { type: String, enum: ['off', 'shadow', 'enforce'], required: true },
      LONDON_NY_CROSSOVER: { type: String, enum: ['off', 'shadow', 'enforce'], required: true },
      CROSSOVER_ANY_SESSION: { type: String, enum: ['off', 'shadow', 'enforce'], required: true },
      FRIDAY: { type: String, enum: ['off', 'shadow', 'enforce'], required: true }
    },
    exitVariant: { type: String, required: true },
    exitModelVersion: { type: String, required: true }
  },
  description: { type: String, required: true }
}, { collection: 'strategy_versions', versionKey: false });

const StrategyVersion: Model<IStrategyVersion> = mongoose.models.StrategyVersion
  || mongoose.model<IStrategyVersion>('StrategyVersion', StrategyVersionSchema);

export default StrategyVersion;
