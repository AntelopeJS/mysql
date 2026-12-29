import type { Dialect } from "../../dialect";
import { Bind, type Sql } from "../../statement";

/** What an argument adds beside its value, which keeps a batch under the 65,535 a statement takes. */
const ARGUMENT_BYTES = 8;

/** How many rows and about how many bytes one batched statement may hold. */
export interface BatchLimits {
  readonly rows: number;
  readonly bytes: number;
}

/** About how many bytes a statement's text and arguments add to a batch. */
export function BytesOf(statement: Sql, { spelling }: Dialect): number {
  const { sql: text, args } = Bind(statement, spelling);
  return args.reduce<number>(
    (bytes, arg) => bytes + ARGUMENT_BYTES + Buffer.byteLength(String(arg)),
    Buffer.byteLength(text),
  );
}

/**
 * Splits `items` in order into batches within `limits`, keeping adjacent items of the same group
 * together; an item with no group goes in a batch of its own.
 */
export function Packed<T>(
  items: readonly T[],
  limits: BatchLimits,
  cost: (item: T) => number,
  group: (item: T) => string | undefined,
): T[][] {
  const batches: T[][] = [];
  let shared: string | undefined;
  let bytes = 0;
  for (const item of items) {
    const key = group(item);
    const size = cost(item);
    const batch = batches.at(-1);
    if (
      batch &&
      key !== undefined &&
      key === shared &&
      batch.length < limits.rows &&
      bytes + size <= limits.bytes
    ) {
      batch.push(item);
      bytes += size;
    } else {
      batches.push([item]);
      bytes = size;
    }
    shared = key;
  }
  return batches;
}
