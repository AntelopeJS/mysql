import type { ObservedTable, TableName } from "../../dialect";
import { GetDialect, type Row } from "../../connection";
import type { Sql } from "../../statement";
import type { ConvergenceSession } from "./locks";

/** What a query of the catalog answered about each table, by the table's place in the list. */
type RowsByPlace = ReadonlyMap<number, readonly Row[]>;

const NONE: readonly Row[] = [];

/**
 * Reads the columns, secondary indexes and triggers of tables out of the catalog, each table as
 * `undefined` where nothing sits at its name. It takes the same few statements however many tables
 * there are. It reads through the session that converges the tables, so it sees what that session's
 * last statement left, and a one-connection pool never waits on itself.
 */
export async function ObserveAll(
  session: ConvergenceSession,
  tables: readonly TableName[],
): Promise<(ObservedTable | undefined)[]> {
  if (tables.length === 0) {
    return [];
  }
  const { catalog } = GetDialect();
  const read = async (
    statement: (tables: readonly TableName[]) => Sql,
  ): Promise<RowsByPlace> =>
    Map.groupBy(await session.read(statement(tables)), (row) =>
      Number(row.get("place")),
    );
  const found = await read(catalog.readTables);
  if (found.size === 0) {
    return tables.map(() => undefined);
  }
  const columns = await read(catalog.readColumns);
  const indexes = await read(catalog.readIndexes);
  const triggers: RowsByPlace = catalog.readTriggers
    ? await read(catalog.readTriggers)
    : new Map();
  return tables.map((_, place) =>
    catalog.parseTable(
      found.get(place) ?? NONE,
      columns.get(place) ?? NONE,
      indexes.get(place) ?? NONE,
      triggers.get(place) ?? NONE,
    ),
  );
}

/** Reads one table out of the catalog, as {@link ObserveAll} does. */
export async function Observe(
  session: ConvergenceSession,
  table: TableName,
): Promise<ObservedTable | undefined> {
  const [observed] = await ObserveAll(session, [table]);
  return observed;
}
