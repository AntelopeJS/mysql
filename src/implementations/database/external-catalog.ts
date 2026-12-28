import { GetDialect, Read, type Row } from "../../connection";
import { PoolSession } from "../../session";
import type { Sql } from "../../statement";
import type {
  CatalogColumn,
  CatalogIndex,
  NamedRelation,
  ReadOfRelations,
  ReferenceRow,
  RelationRow,
} from "../../dialect/external";
import { Confirmed } from "./relation-access";

/**
 * What registration knows about a relation it reads and never alters.
 *
 * `key` is the primary key's columns, else those of the unique index that identifies a row as one
 * would; absent when neither exists, which is every view. `indexes` lists each usable index's
 * leading columns, for the declared-index warning. `uniqueColumns` lists the columns a unique index
 * is over alone.
 */
export interface CatalogRelation {
  row: RelationRow;
  columns: CatalogColumn[];
  key?: readonly string[];
  indexes: (readonly string[])[];
  uniqueColumns: readonly string[];
}

/** A unique index that names a row as a primary key does: over whole, `NOT NULL` columns. */
function IsCandidateKey(index: CatalogIndex): boolean {
  return index.unique && index.total && index.notNull;
}

/** Fewest columns first, then by name, so the same catalog always yields the same key. */
function ByKeyPreference(left: CatalogIndex, right: CatalogIndex): number {
  const width = left.columns.length - right.columns.length;
  return width !== 0 ? width : left.name.localeCompare(right.name);
}

/** The primary key, else the preferred candidate key, else nothing. */
export function KeyOf(indexes: CatalogIndex[]): CatalogIndex | undefined {
  const primary = indexes.find((index) => index.primary);
  if (primary) {
    return primary;
  }
  return indexes.filter(IsCandidateKey).sort(ByKeyPreference)[0];
}

/** The relations a listing statement answers, each {@link Confirmed}. */
async function ParseRelations(statement: Sql): Promise<RelationRow[]> {
  const session = PoolSession();
  const catalog = session.dialect.external.catalog;
  const parsed: RelationRow[] = [];
  for (const cells of await session.read(statement)) {
    parsed.push(await Confirmed(session, catalog.parseRelation(cells)));
  }
  return parsed;
}

/** The relations named `schema.name`, as the listing reads them; a name the account cannot see is absent. */
export function ReadNamedRelationRows(
  names: readonly string[],
): Promise<RelationRow[]> {
  return ParseRelations(GetDialect().external.catalog.namedRelations(names));
}

export function ReadRelationRows(
  schemas: readonly string[] | undefined,
): Promise<RelationRow[]> {
  return ParseRelations(GetDialect().external.catalog.relations(schemas));
}

/** How many relations one statement reads, which bounds how long it runs and how much it answers. */
const RELATIONS_AT_ONCE = 100;

/** What `statement` answers about each relation, in their order. */
async function ReadEach(
  relations: readonly NamedRelation[],
  statement: ReadOfRelations,
  atOnce = RELATIONS_AT_ONCE,
): Promise<Row[][]> {
  const read: Row[][] = [];
  for (let start = 0; start < relations.length; start += atOnce) {
    const batch = relations.slice(start, start + atOnce);
    const byPlace = Map.groupBy(await Read(statement(batch)), (row) =>
      Number(row.get("place") ?? 0),
    );
    read.push(...batch.map((_, place) => byPlace.get(place) ?? []));
  }
  return read;
}

/** The JSON columns of the relations whose own statement or checks tell them. */
async function ReadJsonColumns(
  relations: readonly RelationRow[],
): Promise<ReadonlyMap<RelationRow, ReadonlySet<string>>> {
  const json = GetDialect().external.catalog.jsonColumns;
  if (!json) {
    return new Map();
  }
  const checked = relations.filter(
    (row) => row.kind !== "view" && row.readable,
  );
  const read = await ReadEach(checked, json.read, json.atOnce);
  return new Map(checked.map((row, index) => [row, json.parse(read[index])]));
}

/** The type a JSON column has in the catalog of an engine that keeps one. */
const JSON_TYPE = "json";

/** The columns of each relation, in their order. */
export async function ReadColumns(
  relations: readonly RelationRow[],
): Promise<CatalogColumn[][]> {
  const catalog = GetDialect().external.catalog;
  const read = await ReadEach(relations, catalog.columns);
  const json = await ReadJsonColumns(relations);
  return relations.map((relation, index) => {
    const named = json.get(relation);
    const columns = read[index].map((column) => catalog.parseColumn(column));
    return columns.map((column) =>
      named?.has(column.name)
        ? {
            ...column,
            native: JSON_TYPE,
            dataType: JSON_TYPE,
            compared: JSON_TYPE,
          }
        : column,
    );
  });
}

/** The indexes of each relation, in their order. */
export async function ReadIndexes(
  relations: readonly NamedRelation[],
): Promise<CatalogIndex[][]> {
  const catalog = GetDialect().external.catalog;
  const read = await ReadEach(relations, catalog.indexes);
  return read.map((rows) => catalog.parseIndexes(rows));
}

/** The foreign keys out of and into each relation, in their order. */
export async function ReadReferences(
  relations: readonly NamedRelation[],
): Promise<ReferenceRow[][]> {
  const catalog = GetDialect().external.catalog;
  const read = await ReadEach(relations, catalog.references);
  return read.map((rows) => catalog.parseReferences(rows));
}

function RelationOf(
  row: RelationRow,
  columns: CatalogColumn[],
  indexes: CatalogIndex[],
): CatalogRelation {
  return {
    row,
    columns,
    key: KeyOf(indexes)?.columns,
    indexes: indexes
      .filter((index) => index.serves)
      .map((index) => index.columns),
    uniqueColumns: indexes
      .filter(
        ({ unique, total, columns: over }) =>
          unique && total && over.length === 1,
      )
      .map(({ columns: [column] }) => column),
  };
}

/**
 * Reads the columns, key and indexes of relations out of the catalog, in the order of their names,
 * each as nothing when the account sees no relation of that name. Only the catalog is read.
 */
export async function ReadRelations(
  names: readonly NamedRelation[],
): Promise<(CatalogRelation | undefined)[]> {
  if (names.length === 0) {
    return [];
  }
  const rows = await ReadNamedRelationRows(
    names.map(({ schema, name }) => `${schema}.${name}`),
  );
  const found = names.map(({ schema, name }) =>
    rows.find((row) => row.schema === schema && row.name === name),
  );
  const present = found.filter((row) => row !== undefined);
  const [columns, indexes] = await Promise.all([
    ReadColumns(present),
    ReadIndexes(present),
  ]);
  const relations = new Map(
    present.map((row, index) => [
      row,
      RelationOf(row, columns[index], indexes[index]),
    ]),
  );
  return found.map((row) => row && relations.get(row));
}
