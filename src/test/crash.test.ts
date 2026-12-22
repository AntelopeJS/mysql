import { expect } from "chai";
import type { TableDefinition } from "@antelopejs/interface-database/schema";

import type { MigrationMode } from "../config";
import { type Sql, ident, sql } from "../statement";
import {
  AcquireConnection,
  GetDialect,
  GetSchemaPrefix,
  type HeldConnection,
} from "../connection";
import { ParseTable } from "../implementations/database/fields";
import {
  BuildTablePlan,
  type TablePlan,
} from "../implementations/database/plan";
import type { ConvergenceSession } from "../implementations/database/locks";
import { ConvergeTable } from "../implementations/database/migrate-tables";
import { ConvergeIndexes } from "../implementations/database/migrate-indexes";
import { RegistryStatements } from "../implementations/database/registry";
import {
  ApplyTriggerSwap,
  CapturedColumns,
  PlanTriggerSwap,
} from "../implementations/database/change-log";
import { Observe } from "../implementations/database/observe";
import { Numbers, Snapshot } from "./tables";

/** What a session that dies mid-convergence throws in place of its next statement. */
class Crash extends Error {}

interface CrashCase {
  readonly name: string;
  readonly start?: TableDefinition;
  readonly seed?: (table: Sql) => Sql;
  readonly target: TableDefinition;
  readonly mode: MigrationMode;
  /** Whether a feed watched the starting table, so it carries capture triggers. */
  readonly watched?: boolean;
}

interface Budgeted {
  readonly session: ConvergenceSession;
  spent(): number;
}

const NEVER = new AbortController().signal;
const SAFE: MigrationMode = "safe";
const DESTRUCTIVE: MigrationMode = "destructive";

const NUMBERS = Numbers(4);

const ITEMS: TableDefinition = {
  fields: { sku: "string", price: "number", title: "object" },
  indexes: {
    sku: { unique: true, crossInstance: true },
    price: {},
    titleFr: { fields: ["title.fr"] },
  },
};

/**
 * 2500 rows over two instances, so a backfill takes three chunks and crosses an instance. Field `b`
 * sits in `_extra` as a string on most rows, as a number on some, which a string column cannot
 * take, and as JSON null on others, which stays in `_extra` as an explicit null.
 */
function SeedExtra(table: Sql): Sql {
  return sql`INSERT INTO ${table} (_id, _instance, a, _extra) SELECT LPAD(n, 5, '0'), IF(n < 1200, '', 'tenant'), CONCAT('a', n), CASE n % 10 WHEN 0 THEN JSON_OBJECT('b', n) WHEN 1 THEN JSON_OBJECT('b', ${GetDialect().sql.json.null}) ELSE JSON_OBJECT('b', CONCAT('b', n), 'keep', n) END FROM ${NUMBERS} AS numbers WHERE n < 2500`;
}

function SeedPrices(table: Sql): Sql {
  return sql`INSERT INTO ${table} (_id, _instance, sku, price) SELECT LPAD(n, 4, '0'), '', CONCAT('sku-', n), IF(n % 7 = 0, NULL, CONCAT(n, '.5')) FROM ${NUMBERS} AS numbers WHERE n < 50`;
}

function SeedRanks(table: Sql): Sql {
  return sql`INSERT INTO ${table} (_id, _instance, sku, price, rnk) SELECT LPAD(n, 4, '0'), '', CONCAT('sku-', n), n, n % 3 FROM ${NUMBERS} AS numbers WHERE n < 50`;
}

function SeedTitles(table: Sql): Sql {
  return sql`INSERT INTO ${table} (_id, _instance, title) SELECT LPAD(n, 4, '0'), '', IF(n % 5 = 0, JSON_OBJECT('fr', n), JSON_OBJECT('fr', CONCAT('titre ', n), 'en', CONCAT('title ', n))) FROM ${NUMBERS} AS numbers WHERE n < 50`;
}

const CASES: readonly CrashCase[] = [
  { name: "create", target: ITEMS, mode: SAFE },
  {
    name: "add column with backfill",
    start: { fields: { a: "string" }, indexes: {} },
    seed: SeedExtra,
    target: { fields: { a: "string", b: "string" }, indexes: {} },
    mode: SAFE,
  },
  {
    name: "retype",
    start: {
      fields: { sku: "string", price: "string" },
      indexes: { price: {} },
    },
    seed: SeedPrices,
    target: {
      fields: { sku: "string", price: "number" },
      indexes: { price: {} },
    },
    mode: DESTRUCTIVE,
  },
  {
    name: "undeclared drop",
    start: {
      fields: { sku: "string", price: "string" },
      indexes: { price: { unique: true } },
    },
    seed: SeedPrices,
    target: { fields: { sku: "string" }, indexes: {} },
    mode: DESTRUCTIVE,
  },
  {
    name: "index add",
    start: {
      fields: { sku: "string", price: "number", rnk: "number" },
      indexes: {},
    },
    seed: SeedRanks,
    target: {
      fields: { sku: "string", price: "number", rnk: "number" },
      indexes: { price: { unique: true }, rnk: {} },
    },
    mode: SAFE,
  },
  {
    name: "index swap",
    start: {
      fields: { sku: "string", price: "number", rnk: "number" },
      indexes: { price: {} },
    },
    seed: SeedRanks,
    target: {
      fields: { sku: "string", price: "number", rnk: "number" },
      indexes: { price: { fields: ["price", "rnk"] } },
    },
    mode: SAFE,
  },
  {
    name: "index drop",
    start: {
      fields: { sku: "string", price: "number", rnk: "number" },
      indexes: { sku: { crossInstance: true }, price: {} },
    },
    seed: SeedRanks,
    target: {
      fields: { sku: "string", price: "number", rnk: "number" },
      indexes: {},
    },
    mode: SAFE,
  },
  {
    name: "trigger swap with a backfilled column",
    start: { fields: { a: "string" }, indexes: {} },
    seed: SeedExtra,
    target: { fields: { a: "string", b: "string" }, indexes: {} },
    mode: SAFE,
    watched: true,
  },
  {
    name: "key-column add",
    start: { fields: { title: "object" }, indexes: {} },
    seed: SeedTitles,
    target: {
      fields: { title: "object" },
      indexes: {
        titleFr: { fields: ["title.fr"] },
        wholeTitle: { fields: ["title"] },
      },
    },
    mode: SAFE,
  },
];

/** The operations the table's capture triggers log, each once however many triggers log it. */
async function CapturedEvents(
  table: string,
  held: HeldConnection,
): Promise<string[]> {
  const { triggers } = await Snapshot(table, held);
  const events = triggers.flatMap(([name, event]) =>
    name.startsWith("ajs_chg_") ? [event] : [],
  );
  return [...new Set(events)].sort();
}

/** Whether convergence stopped because its session crashed, whatever step it reported it on. */
function IsCrash(cause: unknown): boolean {
  return (
    cause instanceof Crash || (cause instanceof Error && IsCrash(cause.cause))
  );
}

function Plan(schemaId: string, definition: TableDefinition): TablePlan {
  return BuildTablePlan(
    schemaId,
    "items",
    definition,
    ParseTable(definition, `${schemaId}.items`, GetDialect().names),
    { prefix: GetSchemaPrefix(), dialect: GetDialect() },
  ).plan;
}

/** A session whose statements that change something stop running after `budget` of them. */
function Budget(session: ConvergenceSession, budget: number): Budgeted {
  let spent = 0;
  const spend = (run: () => Promise<number>): Promise<number> => {
    if (spent >= budget) {
      return Promise.reject(new Crash(`crashed after ${spent} statements`));
    }
    spent += 1;
    return run();
  };
  return {
    session: {
      id: session.id,
      read: (statement) => session.read(statement),
      apply: (statement) => spend(() => session.apply(statement)),
      write: (statement) => spend(() => session.write(statement)),
    },
    spent: () => spent,
  };
}

/** The tables phase, then the index phase, as one registration runs them. */
async function Converge(
  session: ConvergenceSession,
  plan: TablePlan,
  mode: MigrationMode,
): Promise<void> {
  const observed = await Observe(session, plan);
  await ConvergeTable(session, { plan, observed }, mode);
  await ConvergeIndexes(session, plan, NEVER);
}

/** Drops the table, then builds the case's starting catalog and rows. */
async function Start(
  session: ConvergenceSession,
  schemaId: string,
  crash: CrashCase,
): Promise<TablePlan> {
  const target = Plan(schemaId, crash.target);
  for (const statement of RegistryStatements(GetDialect())) {
    await session.apply(statement);
  }
  await session.apply(sql`DROP TABLE IF EXISTS ${ident(target.table)}`);
  if (crash.start) {
    const start = Plan(schemaId, crash.start);
    await Converge(session, start, SAFE);
    const observed = await Observe(session, start);
    const install =
      observed &&
      PlanTriggerSwap(
        GetDialect(),
        start.table,
        CapturedColumns(GetDialect(), observed, new Set()),
        [],
        "install",
      );
    if (crash.watched && install) {
      await ApplyTriggerSwap(session, install);
    }
  }
  if (crash.seed) {
    await session.write(crash.seed(ident(target.table)));
  }
  return target;
}

describe("convergence stopped after any statement", function () {
  this.timeout(120_000);

  let connection: HeldConnection;
  let session: ConvergenceSession;

  before(async () => {
    connection = await AcquireConnection();
    session = connection;
  });

  after(() => {
    connection.release();
  });

  for (const crash of CASES) {
    it(`finishes '${crash.name}' with the catalog and rows of an uninterrupted run`, async () => {
      const schemaId = `crash_${crash.name.replaceAll(/[^a-z]/g, "_")}`;
      const plan = await Start(session, schemaId, crash);
      const counted = Budget(session, Number.POSITIVE_INFINITY);
      await Converge(counted.session, plan, crash.mode);
      const statements = counted.spent();
      expect(statements, "statements an uninterrupted run takes").to.be.above(
        0,
      );
      const reference = await Snapshot(plan.table, connection);
      await Converge(counted.session, plan, crash.mode);
      expect(counted.spent(), "a converged table takes no statement").to.equal(
        statements,
      );

      for (let budget = 0; budget < statements; budget++) {
        await Start(session, schemaId, crash);
        const crashing = Budget(session, budget);
        const stopped = await Converge(crashing.session, plan, crash.mode).then(
          () => false,
          IsCrash,
        );
        expect(stopped, `a crash after ${budget} statements`).to.equal(true);
        await session.apply(sql`UNLOCK TABLES`);
        if (crash.watched) {
          expect(
            await CapturedEvents(plan.table, connection),
            `every write is still logged after a crash after ${budget} statements`,
          ).to.deep.equal(["DELETE", "INSERT", "UPDATE"]);
        }
        await Converge(session, plan, crash.mode);
        expect(
          await Snapshot(plan.table, connection),
          `converged again after a crash after ${budget} of ${statements} statements`,
        ).to.deep.equal(reference);
      }
    });
  }
});
