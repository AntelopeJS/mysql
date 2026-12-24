import type {
  ExternalFailure,
  ExternalFailureKind,
  ExternalMeasureSyntax,
  ExternalSyntax,
} from "../external";
import { int, sql } from "../../statement";
import {
  DUPLICATE_IN_CONSTRAINT,
  DUPLICATE_IN_INDEX,
  IsStopped,
  LOCK_TIMEOUT,
  Quoted,
  ServerNumberOf,
} from "./errors";
import { EXTERNAL_CATALOG } from "./external-catalog";
import { EXTERNAL_TYPES } from "./external-types";

const LOCK_TIMEOUT_MS = 1000;
const SAMPLE_SEED = 42;

const CONFLICT = 547;

/** What the errors external mode names mean; which side of a conflict failed is in its words. */
const FAILURES: ReadonlyMap<number, ExternalFailureKind> = new Map([
  [515, "missing"],
  [DUPLICATE_IN_INDEX, "duplicate"],
  [DUPLICATE_IN_CONSTRAINT, "duplicate"],
  [CONFLICT, "check"],
  [229, "forbidden"],
  [230, "forbidden"],
  [220, "invalid"],
  [241, "invalid"],
  [242, "invalid"],
  [245, "invalid"],
  [2628, "invalid"],
  [8114, "invalid"],
  [8115, "invalid"],
  [8152, "invalid"],
]);

/** How the server says in a conflict that the row it refuses is the one others reference, or one that references none. */
const CONFLICTS: readonly (readonly [string, ExternalFailureKind])[] = [
  ["REFERENCE constraint", "referenced"],
  ["FOREIGN KEY constraint", "reference"],
];

const CONSTRAINT = /constraint "([^"]*)"/;

function KindOf(
  number: number,
  message: string,
): ExternalFailureKind | undefined {
  const named =
    number === CONFLICT &&
    CONFLICTS.find(([words]) => message.includes(words))?.[1];
  return named || FAILURES.get(number);
}

/** Whose name an error quotes first, the column of a missing or a cut value being quoted after its table in one of them. */
function Failure(error: Error): ExternalFailure | undefined {
  const number = ServerNumberOf(error);
  const kind = number === undefined ? undefined : KindOf(number, error.message);
  if (number === undefined || !kind) {
    return undefined;
  }
  const names = Quoted(error);
  const isDuplicate = kind === "duplicate";
  return {
    kind,
    code: String(number),
    column:
      kind === "missing" ? names[0] : number === 2628 ? names[1] : undefined,
    constraint: isDuplicate
      ? names[number === DUPLICATE_IN_CONSTRAINT ? 0 : 1]
      : CONSTRAINT.exec(error.message)?.[1],
    detail: error.message,
  };
}

const PERMILLE_OF_PERCENT = 1000;

/**
 * SQL Server has no transaction that only reads, so the one the measures run in is rolled back. The
 * client counts the time each may take.
 */
const MEASURES: ExternalMeasureSyntax = {
  open: () => [
    sql`SET LOCK_TIMEOUT ${int(LOCK_TIMEOUT_MS)}`,
    sql`BEGIN TRANSACTION`,
  ],
  close: sql`IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION; SET LOCK_TIMEOUT -1`,
  restores: true,
  failure: (error) => {
    const number = ServerNumberOf(error);
    return {
      code: String(number ?? ("code" in error ? error.code : "unknown")),
      timeout: IsStopped(error) || number === LOCK_TIMEOUT,
    };
  },
  sampling: {
    kind: "blocks",
    clause: (percent) =>
      sql`TABLESAMPLE SYSTEM (${int(Math.max(1, Math.round(percent * PERMILLE_OF_PERCENT)))} / ${int(PERMILLE_OF_PERCENT)}.0 PERCENT) REPEATABLE (${int(SAMPLE_SEED)})`,
  },
  ordered: (_column, value) => value,
  length: (text) => sql`(DATALENGTH(CAST(${text} AS nvarchar(max))) / 2e0)`,
  bytes: (value) => sql`DATALENGTH(${value})`,
  month: (instant) => sql`CONVERT(nvarchar(7), ${instant}, 126)`,
};

/** External mode on SQL Server. */
export const EXTERNAL: ExternalSyntax = {
  engine: "sqlserver",
  catalog: EXTERNAL_CATALOG,
  types: EXTERNAL_TYPES,
  measures: MEASURES,
  failure: Failure,
};
