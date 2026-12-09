export const EXIT_VARIANTS = [
  'CURRENT',
  'CURRENT_CLEAN',
  'TIER3_ONLY',
  'BE_ONLY',
  'LOOSE_TIER2',
  'RAW_TP_SL',
  'TIME_STOP_30M',
  'TIME_STOP_40M'
] as const;

export type ExitVariant = typeof EXIT_VARIANTS[number];

export function getExitVariantConfig(value: string | undefined): ExitVariant {
  const requested = (value || 'CURRENT').trim().toUpperCase();
  if ((EXIT_VARIANTS as readonly string[]).includes(requested)) {
    return requested as ExitVariant;
  }
  throw new Error(`Unsupported EXIT_VARIANT=${requested}; expected one of ${EXIT_VARIANTS.join(', ')}`);
}

/**
 * Configuration placeholder only. Live route continues to execute CURRENT
 * until an explicit, separately reviewed activation is implemented.
 */
export const EXIT_VARIANT = getExitVariantConfig(process.env.EXIT_VARIANT);
