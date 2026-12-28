const DEFAULT_SEED = 20_261_116;

function Positive(name: string, fallback: number): number {
  const raw = Object.hasOwn(process.env, name) ? process.env[name] : undefined;
  if (raw === undefined) {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer, got ${raw}`);
  }
  return value;
}

export interface CaseBounds {
  numRuns: number;
  seed: number;
  endOnFailure: boolean;
}

/**
 * Shares a property's cases among `lanes` that run side by side, the first from the property's own
 * seed and each other from the next one. The first draws the most cases, so the seed a failure
 * prints repeats it there.
 */
export function Lanes(bounds: CaseBounds, lanes: number): CaseBounds[] {
  return Array.from({ length: Math.min(lanes, bounds.numRuns) }, (_, lane) => ({
    ...bounds,
    numRuns: Math.ceil((bounds.numRuns - lane) / lanes),
    seed: bounds.seed + lane,
  }));
}

/**
 * The bounds of a property: the cases drawn, `variable` or else `fallback`, from `CHAINS_SEED`, so
 * a run repeats until either changes. A property whose case takes seconds stops at the first
 * failure instead of shrinking it.
 */
export function Bounds(
  variable: string,
  fallback: number,
  shrinks = true,
): CaseBounds {
  return {
    numRuns: Positive(variable, fallback),
    seed: Positive("CHAINS_SEED", DEFAULT_SEED),
    endOnFailure: !shrinks,
  };
}
