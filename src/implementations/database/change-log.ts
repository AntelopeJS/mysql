import { createHash } from "node:crypto";

import { Bind, type Spelling, type Sql } from "../../statement";
import type {
  CapturedColumn,
  ChangeOperation,
  Dialect,
  ObservedTable,
} from "../../dialect";
import type { ColumnTriggers } from "../../dialect/capture";
import { TableLabel } from "../../dialect/names";
import { GetDialect, RegisterBeforeDisconnect } from "../../connection";
import { Observe } from "./observe";
import type { TablePlan } from "./plan";
import { SchemaKey } from "./registry";
import { type ConvergenceSession, ThenEnd, WithTablesLock } from "./locks";

/** Every trigger this module makes for capture starts with it, and no other trigger may. */
const TRIGGER_PREFIX = "ajs_chg_";

const SIGNATURE_CHARS = 16;

const OPERATION_SUFFIXES: Record<ChangeOperation, string> = {
  added: "_i",
  modified: "_u",
  removed: "_d",
};

const SUFFIXES = Object.values(OPERATION_SUFFIXES);

/** One trigger a table's plan wants: its name, which carries its signature, and its statement. */
interface Trigger {
  readonly name: string;
  readonly create: Sql;
}

/**
 * A change to one table's triggers. The new triggers are created before the old ones are dropped,
 * all while `lock` holds the table, so no write runs between them and a crash part way leaves a
 * trigger twice rather than none. `refusal` words a statement the server refused for want of a
 * privilege or a setting.
 */
export interface TriggerSwap {
  readonly lock: Sql;
  readonly statements: readonly Sql[];
  readonly unlock: Sql;
  readonly refusal: (error: Error) => string | undefined;
}

/**
 * Who asks for a swap. Convergence keeps a watched table's triggers in step with its columns, and
 * leaves an unwatched table alone. A feed installs them on a table that lacks a trigger for some
 * operation, and otherwise accepts what is there, which the convergence every registration runs
 * first keeps in step.
 */
type SwapIntent = "converge" | "install";

/**
 * The columns an image holds: every column the table stores, as the catalog has them, but those in
 * `dropping`, which the triggers stop reading before they go. A generated column is derived from
 * the others, so it is left out. Taken from the catalog rather than from a declaration, they are the
 * same for every process: one that declares an older version of the schema plans the triggers a
 * newer one did, and never swaps them for ones that skip a column the newer one's feed reads. None on
 * an engine whose triggers log the whole row, whatever its columns.
 */
export function CapturedColumns(
  dialect: Dialect,
  observed: ObservedTable,
  dropping: ReadonlySet<string>,
): CapturedColumn[] {
  const { triggers } = dialect.capture;
  if (triggers.kind !== "perColumn") {
    return [];
  }
  return observed.columns.flatMap((column) => {
    const type = triggers.loggedType(column.type);
    const isStored = !column.generated && !dropping.has(column.name);
    return type && isStored ? [{ name: column.name, type }] : [];
  });
}

/**
 * The triggers that log a table's writes. Each name carries a digest of the three bodies, which name
 * the table and every column they read, so a body that changes for any reason is a trigger of
 * another name and the swap that replaces it is planned from names alone.
 */
function DesiredTriggers(
  triggers: ColumnTriggers,
  spelling: Spelling,
  table: string,
  captured: readonly CapturedColumn[],
): Trigger[] {
  const bodies = triggers.bodies(table, captured);
  const digest = createHash("sha256")
    .update(
      JSON.stringify(bodies.map((trigger) => Bind(trigger.body, spelling))),
    )
    .digest("hex")
    .slice(0, SIGNATURE_CHARS);
  return bodies.map((trigger) => {
    const name = `${TRIGGER_PREFIX}${digest}${OPERATION_SUFFIXES[trigger.operation]}`;
    return { name, create: triggers.create(name, table, trigger) };
  });
}

function IsCaptureTrigger(name: string): boolean {
  return name.startsWith(TRIGGER_PREFIX);
}

/** Whether every operation has one of the module's triggers, whatever plan made it. */
function CoversEveryOperation(ours: readonly string[]): boolean {
  return SUFFIXES.every((suffix) => ours.some((name) => name.endsWith(suffix)));
}

/**
 * Pure. The swap that leaves exactly the triggers that log `captured` on `table`, which has the
 * triggers `observed`, or none when there is nothing to do for `intent`, as there never is where the
 * triggers log the whole row.
 */
export function PlanTriggerSwap(
  dialect: Dialect,
  table: string,
  captured: readonly CapturedColumn[],
  observed: readonly string[],
  intent: SwapIntent,
): TriggerSwap | undefined {
  const {
    spelling,
    capture: { triggers },
  } = dialect;
  if (triggers.kind !== "perColumn") {
    return undefined;
  }
  const ours = observed.filter(IsCaptureTrigger);
  const isNeeded =
    intent === "converge" ? ours.length > 0 : !CoversEveryOperation(ours);
  if (!isNeeded) {
    return undefined;
  }
  const desired = DesiredTriggers(triggers, spelling, table, captured);
  const wanted = new Set(desired.map((trigger) => trigger.name));
  const present = new Set(ours);
  const create = desired.filter((trigger) => !present.has(trigger.name));
  const drop = ours.filter((name) => !wanted.has(name));
  if (create.length === 0 && drop.length === 0) {
    return undefined;
  }
  return {
    lock: triggers.lock(table),
    statements: [
      ...create.map((trigger) => trigger.create),
      ...drop.map((name) => triggers.drop(name)),
    ],
    unlock: triggers.unlock,
    refusal: (error) => triggers.refusal(error),
  };
}

/** Words a refusal the server gave for want of a privilege or a setting, keeping the server's error as its cause. */
function Explained(swap: TriggerSwap, error: Error): Error {
  const reason = swap.refusal(error);
  return reason === undefined ? error : new Error(reason, { cause: error });
}

/**
 * Runs a swap on `session`, giving the table back however the swap ends. A statement the server
 * refuses for want of a privilege or a setting fails with what the caller can do about it.
 */
export async function ApplyTriggerSwap(
  session: ConvergenceSession,
  swap: TriggerSwap,
): Promise<void> {
  await session.apply(swap.lock);
  await ThenEnd(
    async () => {
      for (const statement of swap.statements) {
        try {
          await session.apply(statement);
        } catch (error) {
          throw error instanceof Error ? Explained(swap, error) : error;
        }
      }
    },
    () => session.apply(swap.unlock),
  );
}

const installs = new Map<string, Promise<void>>();

async function Install(plan: TablePlan): Promise<void> {
  const dialect = GetDialect();
  const { triggers } = dialect.capture;
  await WithTablesLock(SchemaKey(plan.schemaId), async (session, claim) => {
    const observed = await Observe(session, plan);
    if (!observed) {
      throw new Error(
        `Table '${TableLabel(plan)}' of '${plan.schemaId}.${plan.tableId}' does not exist, so its changes cannot be captured`,
      );
    }
    if (triggers.kind === "wholeRow") {
      await claim([plan]);
      for (const statement of triggers.install(plan)) {
        await session.apply(statement);
      }
      return;
    }
    const captured = CapturedColumns(dialect, observed, new Set());
    const swap = PlanTriggerSwap(
      dialect,
      plan.table,
      captured,
      observed.triggers,
      "install",
    );
    if (swap) {
      await claim([plan]);
      await ApplyTriggerSwap(session, swap);
    }
  });
}

/**
 * Installs a table's triggers once per process, the first time a feed opens on it; from then on the
 * table is watched, and every convergence keeps its triggers in step with its columns.
 *
 * One install is shared by every feed that asks at once. A failed one is forgotten, so the next
 * feed tries again: remembered, it would leave the table's writes unlogged with nothing failing.
 * It runs under the schema's tables lock, so it never interleaves with a convergence of the table.
 */
export function EnsureTriggers(plan: TablePlan): Promise<void> {
  const key = TableLabel(plan);
  const known = installs.get(key);
  if (known) {
    return known;
  }
  const install = Install(plan);
  installs.set(key, install);
  install.catch(() => {
    if (installs.get(key) === install) {
      installs.delete(key);
    }
  });
  return install;
}

RegisterBeforeDisconnect(() => {
  installs.clear();
});
