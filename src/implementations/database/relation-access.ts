import type { Session } from "../../session";
import type { RelationAccess } from "../../dialect/external";

/**
 * A relation as the server confirms what the listing read. A relation whose listed columns the
 * account may all SELECT is readable only once the server takes a `SELECT *` of it: the catalog
 * lists only the columns the account holds some privilege on, so it cannot count a column the
 * account may not touch at all. Only then are its listed columns all of its columns, so INSERT and
 * UPDATE on every listed column count only on a readable relation. An engine whose catalog tells it
 * all has nothing to confirm.
 */
export async function Confirmed<Access extends RelationAccess>(
  session: Session,
  row: Access,
): Promise<Access> {
  const { prepared } = session.dialect.external.catalog;
  if (!prepared) {
    return row;
  }
  const readable =
    row.readable &&
    (await session.prepares(prepared.selection(row.schema, row.name)));
  return {
    ...row,
    readable,
    insert: readable && row.insert,
    update: readable && row.update,
  };
}

/** Whether the account may DELETE from a relation it sees: as the catalog says, or once the server prepares one. */
export async function Deletes(
  session: Session,
  row: RelationAccess,
): Promise<boolean> {
  if (row.delete !== undefined) {
    return row.delete;
  }
  const { prepared } = session.dialect.external.catalog;
  return (
    prepared !== undefined &&
    session.prepares(prepared.deletion(row.schema, row.name))
  );
}

/** Whether the account may insert, update or delete in any of the relations, as the catalog decides each. */
export async function AnyWrite(
  session: Session,
  rows: readonly RelationAccess[],
): Promise<boolean> {
  for (const row of rows.filter((listed) => listed.insert || listed.update)) {
    const confirmed = await Confirmed(session, row);
    if (confirmed.insert || confirmed.update) {
      return true;
    }
  }
  for (const row of rows) {
    if (await Deletes(session, row)) {
      return true;
    }
  }
  return false;
}

/** Whether the account may read any of the relations, as the catalog confirms each, or sees none. */
export async function AnyRead(
  session: Session,
  rows: readonly RelationAccess[],
): Promise<boolean> {
  if (rows.length === 0) {
    return true;
  }
  for (const row of rows.filter((listed) => listed.readable)) {
    if ((await Confirmed(session, row)).readable) {
      return true;
    }
  }
  return false;
}

/**
 * The relations of `schemas`, or of every schema when absent, that the account `session` reads on
 * sees, with what it may do as the listing reads it, before {@link Confirmed}: one statement,
 * whatever the number of relations.
 */
export async function ReadRelationAccess(
  session: Session,
  schemas: readonly string[] | undefined,
): Promise<RelationAccess[]> {
  const catalog = session.dialect.external.catalog;
  const rows = await session.read(catalog.access(schemas));
  return rows.map((cells) => catalog.parseAccess(cells));
}
