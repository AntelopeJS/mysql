import { setTimeout as delay } from "node:timers/promises";

import { Logger } from "../../logger";
import { GetDialect, PoolGeneration, type Row } from "../../connection";
import { TableLabel } from "../../dialect/names";
import type { MigrationMode } from "../../config";
import type { Sql } from "../../statement";
import type { Dialect, ObservedTable, RowKey } from "../../dialect";
import { Observe, ObserveAll } from "./observe";
import { ClaimedTwice, type TablePlan } from "./plan";
import { RegistryStatements, SchemaKey } from "./registry";
import { NextTableStep, type TableStep } from "./convergence";
import { ApplyTriggerSwap } from "./change-log";
import {
  type ConvergenceSession,
  Describe,
  FailureOf,
  LOCK_ATTEMPTS,
  RetryDelayMs,
  ThenEnd,
  WithTablesLock,
} from "./locks";

/** Rows a backfill statement covers: short enough that no row lock is held long. */
const BACKFILL_CHUNK_ROWS = 1000;

/** What converging one table did, and what it chose to leave in place. */
export interface TableConvergence {
  readonly steps: number;
  readonly warnings: readonly string[];
}

type BackfillStep = Extract<TableStep, { kind: "backfill" }>;

/** How a step ended: applied, found already done, or blocked by a lock it may get later. */
type Outcome = "applied" | "done" | "lockTimeout";

/** A table's plan and what the catalog held of it when the phase began. */
export interface PlannedAndFound {
  readonly plan: TablePlan;
  readonly observed: ObservedTable | undefined;
}

const warned = new Set<string>();

function StepError(plan: TablePlan, step: TableStep, cause: unknown): Error {
  return new Error(
    `Converging table '${TableLabel(plan)}' of '${plan.schemaId}.${plan.tableId}' failed at ${step.kind} '${step.target}': ${Describe(cause)}`,
    { cause },
  );
}

function RowKeyOf(row: Row): RowKey {
  return { instance: String(row.get("instance")), id: String(row.get("id")) };
}

/**
 * Moves a declared field out of `_extra` into its column, one key range at a time. The ranges only
 * spare later chunks a rescan: each chunk matches only rows still holding a value the column can
 * take, so a backfill stopped anywhere is finished by running it again from the start.
 *
 * No document changes, so a watched table's triggers log none of the moves. The session is marked
 * for the backfill alone, however it ends: a session left marked would leave every later update it
 * ran unlogged, in convergence and once back in the pool.
 */
async function Backfill(
  session: ConvergenceSession,
  plan: TablePlan,
  step: BackfillStep,
): Promise<void> {
  await session.apply(step.moves.begin);
  await ThenEnd(
    () => BackfillChunks(session, plan, step),
    () => session.apply(step.moves.end),
  );
}

async function BackfillChunks(
  session: ConvergenceSession,
  plan: TablePlan,
  { moves, column, moved }: BackfillStep,
): Promise<void> {
  let after: RowKey | undefined;
  for (;;) {
    const [bound] = await session.read(
      moves.bound(plan, after, BACKFILL_CHUNK_ROWS),
    );
    const through = bound ? RowKeyOf(bound) : undefined;
    await session.write(moves.chunk(plan, column, moved, after, through));
    if (!through) {
      return;
    }
    after = through;
  }
}

async function Run(
  session: ConvergenceSession,
  plan: TablePlan,
  step: TableStep,
): Promise<void> {
  switch (step.kind) {
    case "backfill":
      await Backfill(session, plan, step);
      for (const statement of step.settle) {
        await session.apply(statement);
      }
      return;
    case "swapTriggers":
      await ApplyTriggerSwap(session, step.swap);
      return;
    case "leaveColumn": {
      const [found] = await session.read(step.hidesValue);
      const moved = Number(found?.get("hidden")) === 1 ? "held" : "all";
      for (const statement of step.marks[moved]) {
        await session.apply(statement);
      }
      return;
    }
    default:
      for (const statement of step.statements) {
        await session.apply(statement);
      }
  }
}

async function Attempt(
  session: ConvergenceSession,
  plan: TablePlan,
  step: TableStep,
): Promise<Outcome> {
  try {
    await Run(session, plan, step);
    return "applied";
  } catch (err) {
    if (GetDialect().ddl.transactional) {
      throw StepError(plan, step, err);
    }
    const failure = FailureOf(err);
    if (failure === "lockTimeout") {
      return "lockTimeout";
    }
    if (failure === "present" || failure === "absent") {
      return "done";
    }
    throw StepError(plan, step, err);
  }
}

/**
 * Brings one table in line with its plan, one step at a time, reading the catalog again before
 * each: whatever a crash or another process left, the next step is planned from what is there. A
 * step that timed out on a lock is tried again after a pause, up to {@link LOCK_ATTEMPTS} times; a
 * step whose object already exists, or is already gone, counts as done. Inside one transaction no
 * statement can follow a failed one, so there every failure ends the transaction.
 */
export async function ConvergeTable(
  session: ConvergenceSession,
  { plan, observed: found }: PlannedAndFound,
  mode: MigrationMode,
): Promise<TableConvergence> {
  let steps = 0;
  let attempts = 0;
  let previous: string | undefined;
  for (let observed = found; ; observed = await Observe(session, plan)) {
    const { step, warnings } = NextTableStep(
      GetDialect(),
      mode,
      plan,
      observed,
    );
    if (!step) {
      return { steps, warnings };
    }
    const key = `${step.kind} '${step.target}'`;
    if (key === previous) {
      throw StepError(plan, step, "the catalog did not change after it ran");
    }
    const outcome = await Attempt(session, plan, step);
    if (outcome === "lockTimeout") {
      attempts += 1;
      if (attempts >= LOCK_ATTEMPTS) {
        throw StepError(plan, step, "a lock it needs stayed held");
      }
      await delay(RetryDelayMs(attempts));
      continue;
    }
    steps += outcome === "applied" ? 1 : 0;
    attempts = 0;
    previous = key;
  }
}

/**
 * Runs the module's registry statements, each idempotent, so one another session's convergence or
 * sequencer deadlocked or held past the lock wait runs again after a pause, up to
 * {@link LOCK_ATTEMPTS} times, as a convergence step does.
 */
export async function ApplyRegistry(
  dialect: Dialect,
  session: ConvergenceSession,
  statements: readonly Sql[],
): Promise<void> {
  for (const statement of statements) {
    for (let attempt = 1; ; attempt += 1) {
      try {
        await session.apply(statement);
        break;
      } catch (err) {
        const retried =
          err instanceof Error &&
          dialect.ddl.failure(err) === "lockTimeout" &&
          attempt < LOCK_ATTEMPTS;
        if (!retried) {
          throw err;
        }
        await delay(RetryDelayMs(attempt));
      }
    }
  }
}

/** The bootstrap of the registry on one pool, which every later registration on that pool shares. */
interface Bootstrap {
  readonly generation: number | undefined;
  readonly done: Promise<void>;
}

let bootstrap: Bootstrap | undefined;

/**
 * Creates the registry once per pool, in a transaction of its own, on an engine whose DDL is
 * transactional: one process at a time, since two that replace a function at once fail. A bootstrap
 * that failed is forgotten, so the next registration tries again.
 */
function EnsureRegistry(dialect: Dialect): Promise<void> {
  const generation = PoolGeneration();
  if (bootstrap && bootstrap.generation === generation) {
    return bootstrap.done;
  }
  const { namespace, table } = dialect.names.instances;
  const done = WithTablesLock(namespace ?? table, async (session) => {
    for (const statement of RegistryStatements(dialect)) {
      await session.apply(statement);
    }
  });
  const started: Bootstrap = { generation, done };
  bootstrap = started;
  done.catch(() => {
    if (bootstrap === started) {
      bootstrap = undefined;
    }
  });
  return done;
}

/**
 * Refuses a table two of whose columns the database would take for one, those it still holds of
 * fields no longer declared included. The statement that adds the second one names no other.
 */
async function AssertNamedApart(
  session: ConvergenceSession,
  { plan, observed }: PlannedAndFound,
): Promise<void> {
  const { alike, fold } = GetDialect().names;
  if (!alike) {
    return;
  }
  const declared = plan.columns.map(({ name }) => name);
  const known = new Set(declared.map(fold));
  const held = (observed?.columns ?? []).map(({ name }) => name);
  const undeclared = held.filter((name) => !known.has(fold(name)));
  const [pair] = await session.read(alike([...undeclared, ...declared]));
  if (pair) {
    const [first, second] = [pair.get("first"), pair.get("second")].map(String);
    throw ClaimedTwice(second, `column '${first}'`, `column '${second}'`);
  }
}

/** The tables the phase alters rather than creates, as their plans and the catalog say before it starts. */
function Altered(
  dialect: Dialect,
  mode: MigrationMode,
  tables: readonly PlannedAndFound[],
): TablePlan[] {
  return tables.flatMap(({ plan, observed }) =>
    observed && NextTableStep(dialect, mode, plan, observed).step ? [plan] : [],
  );
}

function WarnOnce(warnings: readonly string[]): void {
  for (const warning of warnings) {
    if (!warned.has(warning)) {
      warned.add(warning);
      Logger.Warn(warning);
    }
  }
}

/**
 * Brings a registered schema's tables and columns in line with their plans, backfills included;
 * the readiness gate opens when this resolves. The module's registry objects are created first.
 * Processes take turns per schema through its tables lock.
 *
 * Definitions of one schema may follow each other faster than they converge. `isCurrent` is asked
 * once the lock is held, and a definition replaced by then changes nothing: under `destructive` it
 * would drop the columns its replacement still declares.
 */
export async function ConvergeTables(
  schemaId: string,
  plans: readonly TablePlan[],
  mode: MigrationMode,
  isCurrent: () => boolean,
): Promise<void> {
  const dialect = GetDialect();
  const { transactional, createNamespace } = dialect.ddl;
  const schemaKey = SchemaKey(schemaId);
  if (transactional) {
    await EnsureRegistry(dialect);
  }
  const report = await WithTablesLock(schemaKey, async (session, claim) => {
    let steps = 0;
    const warnings: string[] = [];
    if (!isCurrent()) {
      return { steps, warnings };
    }
    if (!transactional) {
      await ApplyRegistry(dialect, session, RegistryStatements(dialect));
    }
    const observed = await ObserveAll(session, plans);
    const tables = plans.map((plan, index): PlannedAndFound => ({
      plan,
      observed: observed[index],
    }));
    const altered = Altered(dialect, mode, tables);
    await claim(altered);
    if (createNamespace) {
      await session.apply(createNamespace(schemaKey));
    }
    for (const found of tables) {
      const isAltered = altered.includes(found.plan);
      if (isAltered || !found.observed) {
        await AssertNamedApart(session, found);
      }
      const isStale = transactional && isAltered;
      const current = isStale
        ? { ...found, observed: await Observe(session, found.plan) }
        : found;
      const table = await ConvergeTable(session, current, mode);
      steps += table.steps;
      warnings.push(...table.warnings);
    }
    return { steps, warnings };
  });
  WarnOnce(report.warnings);
  if (report.steps > 0) {
    Logger.Info(
      `converged the tables of schema '${schemaId}' in ${report.steps} steps`,
    );
  }
}
