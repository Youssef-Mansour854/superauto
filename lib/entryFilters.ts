export const ENTRY_FILTER_NAMES = [
  'COUNTER_TREND',
  'LONDON_NY_CROSSOVER',
  'CROSSOVER_ANY_SESSION',
  'FRIDAY'
] as const;

export type EntryFilterName = typeof ENTRY_FILTER_NAMES[number];
export type EntryFilterMode = 'off' | 'shadow' | 'enforce';

export interface EntryFilterModes {
  COUNTER_TREND: EntryFilterMode;
  LONDON_NY_CROSSOVER: EntryFilterMode;
  CROSSOVER_ANY_SESSION: EntryFilterMode;
  FRIDAY: EntryFilterMode;
}

export interface EntryFilterEnvironment {
  FILTER_COUNTER_TREND_MODE?: string;
  FILTER_LONDON_NY_CROSSOVER_MODE?: string;
  FILTER_CROSSOVER_ANY_SESSION_MODE?: string;
  FILTER_FRIDAY_MODE?: string;
}

export interface EntryFilterInput {
  trendAlignment: string;
  triggerReason: string;
  sessionName: string;
  entryTimestamp: Date | number;
}

export interface EntryFilterDecision {
  filterFlags: EntryFilterName[];
  blockedBy: EntryFilterName[];
  shouldBlock: boolean;
}

export interface EntryVersionMetadata {
  strategyVersion: string;
  strategyConfigHash: string;
  filterFlags: EntryFilterName[];
  entryFilterVersion?: string;
}

const DEFAULT_MODES: EntryFilterModes = {
  COUNTER_TREND: 'enforce',
  LONDON_NY_CROSSOVER: 'enforce',
  CROSSOVER_ANY_SESSION: 'enforce',
  FRIDAY: 'shadow'
};

function readMode(value: string | undefined, fallback: EntryFilterMode, name: EntryFilterName): EntryFilterMode {
  if (value === undefined || value.trim() === '') return fallback;
  const mode = value.trim().toLowerCase();
  if (mode === 'off' || mode === 'shadow' || mode === 'enforce') return mode;
  throw new Error(`Invalid FILTER_${name}_MODE=${value}; expected off, shadow, or enforce.`);
}

export function getEntryFilterModes(env?: EntryFilterEnvironment): EntryFilterModes {
  const source = env || {
    FILTER_COUNTER_TREND_MODE: process.env.FILTER_COUNTER_TREND_MODE,
    FILTER_LONDON_NY_CROSSOVER_MODE: process.env.FILTER_LONDON_NY_CROSSOVER_MODE,
    FILTER_CROSSOVER_ANY_SESSION_MODE: process.env.FILTER_CROSSOVER_ANY_SESSION_MODE,
    FILTER_FRIDAY_MODE: process.env.FILTER_FRIDAY_MODE
  };
  return {
    COUNTER_TREND: readMode(source.FILTER_COUNTER_TREND_MODE, DEFAULT_MODES.COUNTER_TREND, 'COUNTER_TREND'),
    LONDON_NY_CROSSOVER: readMode(source.FILTER_LONDON_NY_CROSSOVER_MODE, DEFAULT_MODES.LONDON_NY_CROSSOVER, 'LONDON_NY_CROSSOVER'),
    CROSSOVER_ANY_SESSION: readMode(source.FILTER_CROSSOVER_ANY_SESSION_MODE, DEFAULT_MODES.CROSSOVER_ANY_SESSION, 'CROSSOVER_ANY_SESSION'),
    FRIDAY: readMode(source.FILTER_FRIDAY_MODE, DEFAULT_MODES.FRIDAY, 'FRIDAY')
  };
}

export function isFridayInCairo(timestamp: Date | number): boolean {
  const date = timestamp instanceof Date ? timestamp : new Date(timestamp);
  if (!Number.isFinite(date.getTime())) throw new RangeError('Entry timestamp must be a valid date.');
  const weekday = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Africa/Cairo',
    weekday: 'long'
  }).format(date);
  return weekday === 'Friday';
}

export function evaluateEntryFilters(
  input: EntryFilterInput,
  modes: EntryFilterModes
): EntryFilterDecision {
  const matches: Record<EntryFilterName, boolean> = {
    COUNTER_TREND: input.trendAlignment === 'COUNTER_TREND',
    LONDON_NY_CROSSOVER: input.triggerReason === 'CROSSOVER'
      && (input.sessionName === 'LONDON' || input.sessionName === 'NEW_YORK'),
    CROSSOVER_ANY_SESSION: input.triggerReason === 'CROSSOVER',
    FRIDAY: isFridayInCairo(input.entryTimestamp)
  };
  const filterFlags: EntryFilterName[] = [];
  const blockedBy: EntryFilterName[] = [];

  for (const name of ENTRY_FILTER_NAMES) {
    if (!matches[name] || modes[name] === 'off') continue;
    filterFlags.push(name);
    if (modes[name] === 'enforce') blockedBy.push(name);
  }

  return { filterFlags, blockedBy, shouldBlock: blockedBy.length > 0 };
}

export function createEntryVersionMetadata(
  strategyVersion: string,
  strategyConfigHash: string,
  filterFlags: EntryFilterName[],
  entryFilterVersion?: string
): EntryVersionMetadata {
  return {
    strategyVersion,
    strategyConfigHash,
    filterFlags: [...filterFlags],
    ...(entryFilterVersion ? { entryFilterVersion } : {})
  };
}

export function normalizeFilterFlags(flags: EntryFilterName[]): EntryFilterName[] {
  return [...new Set(flags)];
}
