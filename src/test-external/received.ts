import type { ResultValue } from "@antelopejs/interface-database-catalog/testing";
import {
  IsBoolean,
  IsDocument,
  IsNumber,
  IsString,
} from "../implementations/database/guards";
import {
  type SQLInputValue,
  type SQLOutputValue,
  StatementSync,
} from "node:sqlite";
import { Client, type QueryResult, type QueryResultRow } from "pg";
import { Connection, PoolConnection } from "mysql2/promise";
import { Connection as SqlServerClient, type Request } from "tedious";
import { PerFamily } from "../test/native-sql";

/** Whether a parsed JSON value is one `ResultValue` spells, every nested element checked. */
function IsResultValue(value: unknown): value is ResultValue {
  if (
    value === null ||
    IsString(value) ||
    IsNumber(value) ||
    IsBoolean(value)
  ) {
    return true;
  }
  if (Array.isArray(value)) {
    return value.every(IsResultValue);
  }
  return IsDocument(value) && Object.values(value).every(IsResultValue);
}

function ParseResult(json: string): ResultValue {
  const parsed: unknown = JSON.parse(json);
  if (!IsResultValue(parsed)) {
    throw new TypeError("A result set holds a value JSON cannot spell");
  }
  return parsed;
}

/** Is told each result set a tapped connection receives, as JSON; the function a tap answers takes it off. */
type Told = (json: string) => void;

/** What a caller of `pg` that waits on no promise is called back with. */
type Answered = (
  failure: Error | null,
  result?: QueryResult<QueryResultRow>,
) => void;

type PostgresQuery = (
  this: Client,
  text: string,
  values: unknown[],
) => Promise<QueryResult<QueryResultRow>>;

/**
 * Taps `mysql2`: each statement of a pooled connection goes through the `execute` or `query` its
 * promise `PoolConnection` inherits from its `Connection`, which a method of its own shadows for
 * the while.
 */
function TapMysql(told: Told): () => void {
  const tapped = PoolConnection.prototype;
  Object.defineProperty(tapped, "execute", {
    configurable: true,
    async value(this: Connection, ...args: Parameters<Connection["execute"]>) {
      const answer = await Connection.prototype.execute.call(this, ...args);
      told(JSON.stringify(answer[0]));
      return answer;
    },
  });
  Object.defineProperty(tapped, "query", {
    configurable: true,
    async value(this: Connection, ...args: Parameters<Connection["query"]>) {
      const answer = await Connection.prototype.query.call(this, ...args);
      told(JSON.stringify(answer[0]));
      return answer;
    },
  });
  return () => {
    Reflect.deleteProperty(tapped, "execute");
    Reflect.deleteProperty(tapped, "query");
  };
}

function IsQuery(value: unknown): value is PostgresQuery {
  return typeof value === "function";
}

/** Taps `pg`, whose pooled clients all answer through the one `query` of their prototype, by promise or by callback. */
function TapPostgres(told: Told): () => void {
  const tapped = Client.prototype;
  const original = Object.getOwnPropertyDescriptor(tapped, "query");
  const run: unknown = original?.value;
  if (!original || !IsQuery(run)) {
    throw new Error("pg's Client has no query of its own");
  }
  Object.defineProperty(tapped, "query", {
    configurable: true,
    value(
      this: Client,
      text: string,
      values: unknown[] = [],
      answered?: Answered,
    ) {
      const answer = run.call(this, text, values).then((result) => {
        told(JSON.stringify(result.rows ?? []));
        return result;
      });
      return answered
        ? answer.then((result) => answered(null, result), answered)
        : answer;
    },
  });
  return () => {
    Object.defineProperty(tapped, "query", original);
  };
}

/** The `all` of a statement of `node:sqlite`, called on the statement. */
type SqliteQuery = (
  this: StatementSync,
  ...values: SQLInputValue[]
) => Record<string, SQLOutputValue>[];

function IsSqliteQuery(value: unknown): value is SqliteQuery {
  return typeof value === "function";
}

/** Taps `node:sqlite`, whose statements all answer through the one `all` of their prototype. */
function TapSqlite(told: Told): () => void {
  const tapped = StatementSync.prototype;
  const original = Object.getOwnPropertyDescriptor(tapped, "all");
  const run: unknown = original?.value;
  if (!original || !IsSqliteQuery(run)) {
    throw new Error("node:sqlite's statement has no all of its own");
  }
  Object.defineProperty(tapped, "all", {
    ...original,
    value(this: StatementSync, ...values: SQLInputValue[]) {
      const rows = run.call(this, ...values);
      told(JSON.stringify(rows));
      return rows;
    },
  });
  return () => {
    Object.defineProperty(tapped, "all", original);
  };
}

/** A column of a row as a request of `tedious` tells it. */
interface ToldColumn {
  readonly metadata: { readonly colName: string };
  readonly value: unknown;
}

/** The `execSql` of a connection of `tedious`, called on the connection. */
type SqlServerQuery = (this: SqlServerClient, request: Request) => void;

function IsSqlServerQuery(value: unknown): value is SqlServerQuery {
  return typeof value === "function";
}

/** Taps `tedious`, whose connections all run a statement with arguments through the one `execSql` of their prototype. */
function TapSqlServer(told: Told): () => void {
  const tapped = SqlServerClient.prototype;
  const original = Object.getOwnPropertyDescriptor(tapped, "execSql");
  const run: unknown = original?.value;
  if (!original || !IsSqlServerQuery(run)) {
    throw new Error("tedious' connection has no execSql of its own");
  }
  Object.defineProperty(tapped, "execSql", {
    ...original,
    value(this: SqlServerClient, request: Request) {
      const rows: string[] = [];
      request.on("row", (columns: ToldColumn[]) => {
        const cells = columns.map(({ metadata, value }) => [
          metadata.colName,
          value,
        ]);
        rows.push(JSON.stringify(Object.fromEntries(cells)));
      });
      request.on("requestCompleted", () => told(`[${rows.join(",")}]`));
      run.call(this, request);
    },
  });
  return () => {
    Object.defineProperty(tapped, "execSql", original);
  };
}

/** Every result set the module's pooled connections receive while `work` runs, as JSON. */
export async function Received<T>(
  work: () => Promise<T>,
): Promise<{ answer: T; results: string; sets: ResultValue[] }> {
  const results: string[] = [];
  const tap = PerFamily({
    mysql: TapMysql,
    postgres: TapPostgres,
    sqlite: TapSqlite,
    sqlserver: TapSqlServer,
  });
  const untap = tap((json) => {
    results.push(json);
  });
  try {
    return {
      answer: await work(),
      results: results.join("\n"),
      sets: results.map(ParseResult),
    };
  } finally {
    untap();
  }
}
