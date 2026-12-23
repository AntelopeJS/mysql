import type {
  ExternalFailure,
  ExternalFailureKind,
  ExternalMeasureSyntax,
  ExternalSyntax,
} from "../external";
import { int, param, sql } from "../../statement";
import { CodeOf } from "./errors";
import { EXTERNAL_CATALOG } from "./external-catalog";
import { EXTERNAL_TYPES } from "./external-types";

/** What the result codes external mode names mean, and where a message names what refused the row. */
interface Mapping {
  readonly kind: ExternalFailureKind;
  readonly column?: RegExp;
  readonly constraint?: RegExp;
}

const NAMED_COLUMN = /constraint failed: [^.]*\.([^,]*)/;
const NAMED = /constraint failed: (.*)$/s;

const MAPPINGS: ReadonlyMap<number, Mapping> = new Map([
  [1299, { kind: "missing", column: NAMED_COLUMN }],
  [1555, { kind: "duplicate", constraint: NAMED }],
  [2067, { kind: "duplicate", constraint: NAMED }],
  [787, { kind: "reference" }],
  [275, { kind: "check", constraint: NAMED }],
  [3091, { kind: "invalid", column: /column [^.]*\.(\S*)/ }],
  [8, { kind: "forbidden" }],
]);

/** SQLite says that a foreign key failed, and not on which side: a deleted row is the one others reference. */
function KindOf({ kind }: Mapping, isDelete: boolean): ExternalFailureKind {
  return kind === "reference" && isDelete ? "referenced" : kind;
}

function Failure(error: Error, isDelete: boolean): ExternalFailure | undefined {
  const code = CodeOf(error);
  const mapping = code === undefined ? undefined : MAPPINGS.get(code);
  if (!mapping) {
    return undefined;
  }
  return {
    kind: KindOf(mapping, isDelete),
    code: String(code),
    column: mapping.column?.exec(error.message)?.[1],
    constraint: mapping.constraint?.exec(error.message)?.[1],
    detail: error.message,
  };
}

/**
 * SQLite stops no statement once it runs, so a measure takes as long as it takes, and no write waits
 * for it.
 */
const MEASURES: ExternalMeasureSyntax = {
  open: () => [sql`PRAGMA query_only = ON`],
  close: sql`PRAGMA query_only = OFF`,
  restores: true,
  failure: (error) => ({
    code: String(CodeOf(error) ?? "unknown"),
    timeout: false,
  }),
  sampling: {
    kind: "rows",
    byKey: (key, every) => sql`(ajs_hash(${key}) % ${int(every)} = 0)`,
    randomly: (share) =>
      sql`(abs(random()) < ${param(share)} * 9223372036854775807.0)`,
  },
  ordered: (_column, value) => value,
  length: (text) => sql`length(${text})`,
  bytes: (value) => sql`octet_length(${value})`,
  month: (instant) => sql`strftime('%Y-%m', ${instant} / 1000.0, 'unixepoch')`,
};

/** External mode on SQLite. */
export const EXTERNAL: ExternalSyntax = {
  engine: "sqlite",
  catalog: EXTERNAL_CATALOG,
  types: EXTERNAL_TYPES,
  measures: MEASURES,
  failure: Failure,
};
