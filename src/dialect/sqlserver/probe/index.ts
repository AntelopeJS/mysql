import type {
  Probe,
  ProbeAnswer,
  ProbeRefusal,
} from "@antelopejs/interface-database-catalog";

import {
  AnyRead,
  AnyWrite,
  ReadRelationAccess,
} from "../../../implementations/database/relation-access";
import type { Session } from "../../../session";
import { Bind, type Sql, sql } from "../../../statement";
import { sqlserver } from "..";
import { Aborted, MessageOf } from "../../probe";
import {
  type ConnectFailure,
  ConnectFailureOf,
  DeepestFailure,
  DescribeConnectFailure,
  HasFailedToConnect,
} from "../connect-failure";
import { Client } from "../driver/client";
import { Run } from "../driver/requests";
import { ServerNumberOf } from "../errors";
import { ConfigurationOf } from "../options";
import { SPELLING } from "../spelling";

/** The account, and whether it may make a table in some schema of the database. */
const ACCOUNT = sql`SELECT USER_NAME() AS role, CASE WHEN HAS_PERMS_BY_NAME(NULL, NULL, 'CREATE TABLE') = 1 AND EXISTS (SELECT 1 FROM sys.schemas AS s WHERE HAS_PERMS_BY_NAME(QUOTENAME(s.name), 'SCHEMA', 'ALTER') = 1) THEN 1 ELSE 0 END AS creates`;

const REFUSALS: Partial<Record<ConnectFailure, ProbeRefusal>> = {
  credentials: "credentials",
  database: "database",
  certificate: "other",
};

/** A failed sign-in: what the server, its certificate or the URL itself refused, or no answer. */
function Refusal(error: Error, url: string): ProbeAnswer {
  if (!HasFailedToConnect(error)) {
    return { outcome: "refused", refusal: "other", message: MessageOf(error) };
  }
  const failure = ConnectFailureOf(error);
  const refusal = failure && REFUSALS[failure];
  return refusal
    ? {
        outcome: "refused",
        refusal,
        message: DescribeConnectFailure(error, url),
      }
    : { outcome: "unreachable", message: MessageOf(DeepestFailure(error)) };
}

/** The signed-in connection as the catalog reads relations on. */
function CatalogOn(client: Client, timeoutMs: number): Session {
  return {
    dialect: sqlserver,
    read: async (statement: Sql) => {
      const answer = await Run(client.native, Bind(statement, SPELLING), {
        timeoutMs,
      });
      return answer.rows;
    },
    /** The catalog itself tells everything an account may do. */
    prepares: () => Promise.resolve(false),
  };
}

/** Reads the account and the relations it sees; a server error past the sign-in is `cannot-list`. */
async function Inspect(
  client: Client,
  timeoutMs: number,
): Promise<ProbeAnswer> {
  const session = CatalogOn(client, timeoutMs);
  const started = performance.now();
  let latencyMs = 0;
  let user: string | undefined;
  try {
    const [account] = await session.read(ACCOUNT);
    latencyMs = Math.ceil(performance.now() - started);
    user = String(account.get("role"));
    const rows = await ReadRelationAccess(session, undefined);
    return {
      outcome: "signed-in",
      latencyMs,
      user,
      canRead: await AnyRead(session, rows),
      canWrite:
        Number(account.get("creates")) === 1 || (await AnyWrite(session, rows)),
    };
  } catch (error) {
    if (!(error instanceof Error)) {
      throw error;
    }
    if (ServerNumberOf(error) === undefined) {
      return { outcome: "unreachable", message: MessageOf(error) };
    }
    return {
      outcome: "signed-in",
      latencyMs: latencyMs || Math.ceil(performance.now() - started),
      user,
      canRead: false,
      canWrite: false,
      unreadable: "cannot-list",
    };
  }
}

/**
 * Signs in to SQL Server and answers what the account may do over the relations the catalog lists,
 * and whether it may create a table, which counts as write access. The connection is closed once it
 * answers, or as soon as `signal` aborts, which it then says whatever the server had answered.
 */
export const probe: Probe = async ({ url, timeoutMs, signal }) => {
  let client: Client | undefined;
  try {
    signal.throwIfAborted();
    client = await Client.Open(
      ConfigurationOf(url, { connectTimeout: timeoutMs }),
      { signal },
    );
    const answer = await Inspect(client, timeoutMs);
    return signal.aborted ? Aborted() : answer;
  } catch (error) {
    if (signal.aborted) {
      return Aborted();
    }
    if (!(error instanceof Error)) {
      throw error;
    }
    return Refusal(error, url);
  } finally {
    client?.close();
  }
};
