import type { QueryStage } from "@antelopejs/interface-database/common";
import { CROSS_INSTANCE } from "@antelopejs/interface-database/schema";

import { GetOptions, type ResolvedInstanceDatabases } from "../../config";
import { GetDialect } from "../../connection";
import type { RowStream } from "../../driver";
import {
  DatabaseOfInstance,
  type InstanceDatabase,
  ReadsTogether,
} from "../../instance-databases";
import { type CursorRequest, OpenStream } from "./cursors";
import type { TableModel } from "./fields";
import { IsString } from "./guards";
import { HoldsSchema } from "./instance-drift";
import { WaitForSchemaReady } from "./schema";
import {
  CollectSchemaIds,
  INSTANCE_STAGE,
  type OriginResolver,
  RegisteredOrigin,
  WalkStages,
} from "./selection";
import { DEFAULT_INSTANCE_ID, OptionsOf } from "./utils";

/** Where one statement runs: the database of its instance, and how the statement names a table there. */
interface InstanceRoute extends Pick<InstanceDatabase, "run" | "release"> {
  /** Absent where the instance's database is the connection's own, and a table keeps its registered name. */
  readonly resolveOrigin?: OriginResolver;
}

/** The instance a stage names, with the default one under its own id. */
function NamedInstance(stage: QueryStage): string {
  const id: unknown = OptionsOf(stage)?.id;
  if (id === CROSS_INSTANCE) {
    throw new Error(
      "A query cannot read CROSS_INSTANCE: with instanceDatabases every instance is a database of its own, and one statement reads one database",
    );
  }
  if (id === undefined || id === null) {
    return DEFAULT_INSTANCE_ID;
  }
  if (!IsString(id)) {
    throw new Error(
      `An instance id must be a string, received ${JSON.stringify(id)}`,
    );
  }
  return id;
}

/** The one instance every table of the stage tree is read in. */
function InstanceOf(stages: QueryStage[]): string {
  const named = new Set<string>();
  WalkStages(stages, (stage) => {
    if (stage.stage === INSTANCE_STAGE) {
      named.add(NamedInstance(stage));
    }
  });
  const [instance = DEFAULT_INSTANCE_ID, other] = named;
  if (other !== undefined) {
    throw new Error(
      `A query reads instance '${instance}' and instance '${other}': with instanceDatabases every instance is a database of its own, and one statement reads one database`,
    );
  }
  return instance;
}

/**
 * How a table of the database of `url` is named in another database, on an engine where a schema id
 * is the name of a database. A schema of any other database has no twin to read.
 */
function NamedIn(
  database: string,
  { defaultDatabase }: ResolvedInstanceDatabases,
): (model: TableModel) => TableModel {
  const { spelling } = GetDialect();
  return (model) => {
    const { external } = model;
    if (!external) {
      return model;
    }
    if (external.schema !== defaultDatabase) {
      throw new Error(
        `${external.label} is not in '${defaultDatabase}', the database of url, so instanceDatabases names no other database that holds it: read it through the default instance`,
      );
    }
    const label = `${spelling.identifier(database)}.${spelling.identifier(external.table)}`;
    return { ...model, external: { ...external, schema: database, label } };
  };
}

function AsRegistered(model: TableModel): TableModel {
  return model;
}

/**
 * The route of a query to the database of its instance, or nothing for the default instance, whose
 * database is the one of `url`. The caller releases it once the statement is over.
 *
 * An instance is refused before anything connects unless the list query answers it, and its
 * database is compared with every schema the query reads before the query runs there.
 */
async function RouteOf(
  stages: QueryStage[],
  settings: ResolvedInstanceDatabases,
): Promise<InstanceRoute | undefined> {
  const instance = InstanceOf(stages);
  if (instance === DEFAULT_INSTANCE_ID) {
    return undefined;
  }
  const schemaIds = CollectSchemaIds(stages);
  await Promise.all(schemaIds.map(WaitForSchemaReady));
  const target = await DatabaseOfInstance(instance);
  const together = ReadsTogether();
  const named = together ? NamedIn(target.database, settings) : AsRegistered;
  try {
    await Promise.all(
      schemaIds.map((id) =>
        HoldsSchema(target, id, named, settings.poolIdleMs),
      ),
    );
  } catch (err) {
    target.release();
    throw err;
  }
  return {
    run: (work) => target.run(work),
    release: () => target.release(),
    resolveOrigin: together
      ? (schemaId, tableId) => {
          const origin = RegisteredOrigin(schemaId, tableId);
          return { ...origin, model: named(origin.model) };
        }
      : undefined,
  };
}

/** Runs a query's work where its instance lives; at once, with nothing awaited, where instances are no databases. */
export async function InInstance<T>(
  stages: QueryStage[],
  work: (resolveOrigin?: OriginResolver) => Promise<T>,
): Promise<T> {
  const settings = GetOptions().instanceDatabases;
  const route = settings && (await RouteOf(stages, settings));
  if (!route) {
    return work();
  }
  try {
    return await route.run(() => work(route.resolveOrigin));
  } finally {
    route.release();
  }
}

/** The stream of a cursor, which gives the instance's pool back once it is closed. */
function Releasing(stream: RowStream, release: () => void): RowStream {
  return {
    next: (count) => stream.next(count),
    close: () => stream.close().finally(release),
  };
}

/**
 * Compiles a cursor where its instance lives, and has it opened there. The instance's pool stays
 * open until the cursor is closed, or until it failed to open.
 */
export async function StreamIn(
  stages: QueryStage[],
  compile: (resolveOrigin?: OriginResolver) => Promise<CursorRequest>,
): Promise<CursorRequest> {
  const settings = GetOptions().instanceDatabases;
  const route = settings && (await RouteOf(stages, settings));
  if (!route) {
    return compile();
  }
  try {
    const request = await route.run(() => compile(route.resolveOrigin));
    return {
      ...request,
      open: async (statement, batchSize) => {
        try {
          return Releasing(
            await route.run(() => OpenStream(statement, batchSize)),
            route.release,
          );
        } catch (err) {
          route.release();
          throw err;
        }
      },
    };
  } catch (err) {
    route.release();
    throw err;
  }
}
