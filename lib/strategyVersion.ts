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

export interface StrategyVersionCreateInput {
  version: string;
  configHash: string;
  startedAt: Date;
  config: StrategyConfigSnapshot;
  description: string;
}

export interface StrategyVersionRegistry {
  findByConfigHash(configHash: string): Promise<{ version: string } | null>;
  listVersions(): Promise<Array<{ version?: string }>>;
  create(input: StrategyVersionCreateInput): Promise<{ version: string }>;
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
      CROSSOVER_ANY_SESSION: filterModes.CROSSOVER_ANY_SESSION,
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

const mongooseStrategyVersionRegistry: StrategyVersionRegistry = {
  async findByConfigHash(configHash) {
    const existing = await StrategyVersion.findOne({ configHash }).select('version').lean();
    return existing ? { version: existing.version } : null;
  },
  async listVersions() {
    return StrategyVersion.find({}).select('version').lean();
  },
  async create(input) {
    const created = await StrategyVersion.create(input);
    return { version: created.version };
  }
};

export async function registerStrategyVersion(
  config: StrategyConfigSnapshot,
  description: string,
  registry: StrategyVersionRegistry = mongooseStrategyVersionRegistry
): Promise<StrategyVersionStamp> {
  const configHash = hashStrategyConfig(config);

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const existing = await registry.findByConfigHash(configHash);
    if (existing) return { strategyVersion: existing.version, strategyConfigHash: configHash };

    const existingVersions = await registry.listVersions();
    const version = `filters-${nextVersionNumber(existingVersions)}`;
    try {
      const created = await registry.create({
        version,
        configHash,
        startedAt: new Date(),
        config,
        description
      });
      return { strategyVersion: created.version, strategyConfigHash: configHash };
    } catch (error) {
      if ((error as { code?: number }).code !== 11000) throw error;
      const raced = await registry.findByConfigHash(configHash);
      if (raced) return { strategyVersion: raced.version, strategyConfigHash: configHash };
    }
  }

  throw new Error('Could not register a unique strategy version after repeated duplicate-key conflicts.');
}
