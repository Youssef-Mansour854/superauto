import { createHash } from 'node:crypto';
import StrategyVersion from '../models/StrategyVersion';
import type { EntryFilterModes } from './entryFilters';

export interface StrategyConfigSnapshot {
  filterModes: EntryFilterModes;
  exitVariant: string;
  exitModelVersion: string;
}

export interface StrategyVersionStamp {
  strategyVersion: string;
  strategyConfigHash: string;
}

export function createStrategyConfigSnapshot(
  filterModes: EntryFilterModes,
  exitVariant: string,
  exitModelVersion: string
): StrategyConfigSnapshot {
  return {
    filterModes: {
      COUNTER_TREND: filterModes.COUNTER_TREND,
      LONDON_NY_CROSSOVER: filterModes.LONDON_NY_CROSSOVER,
      FRIDAY: filterModes.FRIDAY
    },
    exitVariant,
    exitModelVersion
  };
}

export function hashStrategyConfig(config: StrategyConfigSnapshot): string {
  return createHash('sha256').update(JSON.stringify(config)).digest('hex');
}

function nextVersionNumber(versions: Array<{ version?: string }>): number {
  return versions.reduce((max, row) => {
    const match = row.version?.match(/^filters-(\d+)$/);
    return match ? Math.max(max, Number(match[1])) : max;
  }, 0) + 1;
}

export async function registerStrategyVersion(
  config: StrategyConfigSnapshot,
  description: string
): Promise<StrategyVersionStamp> {
  const configHash = hashStrategyConfig(config);

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const existing = await StrategyVersion.findOne({ configHash }).select('version configHash').lean();
    if (existing) return { strategyVersion: existing.version, strategyConfigHash: configHash };

    const existingVersions = await StrategyVersion.find({}).select('version').lean();
    const version = `filters-${nextVersionNumber(existingVersions)}`;
    try {
      const created = await StrategyVersion.create({
        version,
        configHash,
        startedAt: new Date(),
        config,
        description
      });
      return { strategyVersion: created.version, strategyConfigHash: configHash };
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
      const raced = await StrategyVersion.findOne({ configHash }).select('version').lean();
      if (raced) return { strategyVersion: raced.version, strategyConfigHash: configHash };
    }
  }

  throw new Error('Could not register a unique strategy version after repeated duplicate-key conflicts.');
}
