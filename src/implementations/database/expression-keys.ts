import type { Dialect } from "../../dialect";
import { Bind, type Sql, ident } from "../../statement";
import type { TableModel } from "./fields";
import type { KeyPart } from "./paths";
import { type ColumnAddress, ColumnRowSource, NamedField } from "./row-source";
import { IsJsonBacked, type KeyTypes, KeyTypesOf, TIMESTAMP } from "./types";
import { EXTRA_COLUMN, ID_COLUMN, RESERVED_COLUMNS } from "./utils";

const PATH_SEPARATOR = ".";

/** The table's own columns, unqualified, as an index expression names them. */
const IndexedColumns: ColumnAddress = (column, type) => ({
  sql: ident(column),
  type,
});

/**
 * Refuses a path through a declared value that has no members, such as `name.fr` over a `string`.
 * Its read is always NULL, and an engine may refuse it in an index expression, which would stop the
 * schema's index phase.
 */
function AssertPathHasMembers(
  dialect: Dialect,
  indexId: string,
  field: string,
  row: ColumnRowSource,
): void {
  const segments = field.split(PATH_SEPARATOR);
  let keys: KeyTypes | undefined = row.keyTypes();
  for (const [depth, segment] of segments.slice(0, -1).entries()) {
    if (!keys || !Object.hasOwn(keys, segment)) {
      return;
    }
    const type = keys[segment];
    if (!IsJsonBacked(type)) {
      const owner = segments.slice(0, depth + 1).join(PATH_SEPARATOR);
      const declared = Bind(dialect.sql.physical(type), dialect.spelling).sql;
      throw new Error(
        `Index '${indexId}' keys on '${field}', but '${owner}' is declared as a ${declared} with no members; index a declared field instead`,
      );
    }
    keys = KeyTypesOf(type);
  }
}

/** What an index keys an undeclared name on, whether that is a JSON value, and whether a read compiles to it. */
interface KeyExpression {
  readonly sql: Sql;
  readonly isJson: boolean;
  readonly isRead: boolean;
}

/**
 * The expression an index keys an undeclared name on: the read the statements it serves make of the
 * same name, so `orderBy`, `getAll`, `between` and `lookup` compile to it.
 *
 * A date member below a declared field is the exception. Its read parses text into an instant,
 * which PostgreSQL refuses in an index expression, and a failed build stops the schema's index
 * phase. Its key is the stored JSON member instead, a JSON null read as absent as the typed read
 * does: the index builds and keeps `unique`, and serves no read.
 */
function Expression(
  dialect: Dialect,
  indexId: string,
  field: string,
  row: ColumnRowSource,
): KeyExpression {
  const [head] = field.split(PATH_SEPARATOR);
  if (RESERVED_COLUMNS.includes(head)) {
    throw new Error(
      `Index '${indexId}' keys on '${field}', which reads the reserved column '${head}' the adapter owns; index a declared field instead`,
    );
  }
  AssertPathHasMembers(dialect, indexId, field, row);
  const read = NamedField(dialect, row, field);
  const cut = field.lastIndexOf(PATH_SEPARATOR);
  if (read.type.kind !== TIMESTAMP.kind || cut < 0) {
    return { sql: read.sql, isJson: IsJsonBacked(read.type), isRead: true };
  }
  const { json } = dialect.sql;
  const parent = NamedField(dialect, row, field.slice(0, cut));
  const document = IsJsonBacked(parent.type)
    ? parent.sql
    : json.of(parent.sql, parent.type.kind);
  const member = json.member(document, field.slice(cut + 1));
  return { sql: json.present(member), isJson: true, isRead: false };
}

/** The stored column a read of an undeclared name starts from. */
function SourceColumn(field: string, model: TableModel): string {
  const [head] = field.split(PATH_SEPARATOR);
  return Object.hasOwn(model.fields, head)
    ? model.fields[head].column
    : EXTRA_COLUMN;
}

/**
 * The key parts of a btree index over `fields`, `_instance` excluded, on an engine that serves a
 * read from an index over the expression the read compiles to: stored columns where a field is one,
 * and that expression everywhere else.
 */
export function ExpressionKeyParts(
  dialect: Dialect,
  indexId: string,
  fields: readonly string[],
  model: TableModel,
): KeyPart[] {
  const row = new ColumnRowSource(dialect, IndexedColumns, model);
  return fields.map((field): KeyPart => {
    if (field === ID_COLUMN) {
      return { kind: "stored", field, column: ID_COLUMN };
    }
    return Object.hasOwn(model.fields, field)
      ? { kind: "stored", field, column: model.fields[field].column }
      : {
          kind: "expression",
          field,
          source: SourceColumn(field, model),
          ...Expression(dialect, indexId, field, row),
        };
  });
}
