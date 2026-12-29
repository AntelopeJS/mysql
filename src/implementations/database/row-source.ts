import assert from "node:assert";

import type { Dialect } from "../../dialect";
import { type Sql, sql } from "../../statement";
import { Cast, WithDefault } from "./coerce";
import { Defaulted } from "./readings";
import { DocumentKeys, type TableModel } from "./fields";
import type { KeyColumn, KeyPart, TypedRead, ValueKey } from "./paths";
import { KeyAt, SortTerms, TypedKeyReference } from "./json";
import { KeyColumnsIn, ValueReferenceOf } from "./value-key";
import {
  DEFAULT_INSTANCE_ID,
  EXTRA_COLUMN,
  ID_COLUMN,
  INSTANCE_COLUMN,
} from "./utils";
import {
  type Compiled,
  type LaidMembers,
  QualifiedColumn,
  type ValuePath,
  type ValueReference,
} from "./sql";
import {
  BOOL,
  FLOAT,
  IsJsonBacked,
  JsonOf,
  OPAQUE,
  KeyTypesOf,
  type KeyTypes,
  type SqlType,
  TEXT,
} from "./types";

/**
 * Field access over a row, so the same expression compiler works against typed columns and
 * against a JSON value.
 */
export interface RowSource {
  /** A member, or `def` where it is absent; `nextAlias` names a table holding a computed value once. */
  field(name: string, def?: Compiled, nextAlias?: () => string): Compiled;
  dynamicField(
    key: Compiled,
    def?: Compiled,
    nextAlias?: () => string,
  ): Compiled;
  toJson(): Compiled;
  /**
   * {@link RowSource.toJson} less the members `names`, whose columns it never reads. Absent where the
   * row is one value already, which holds them.
   */
  toJsonWithout?(names: readonly string[]): Compiled;
  keyTypes(): KeyTypes | undefined;
}

export interface DocumentMember extends Compiled {
  name: string;
}

function MemberKeyTypes(members: DocumentMember[]): KeyTypes {
  const keyTypes: Record<string, SqlType> = {};
  for (const member of members) {
    keyTypes[member.name] = member.type;
  }
  return keyTypes;
}

/**
 * Materializes named members as one JSON document.
 *
 * A member that is SQL NULL is absent, and a JSON-backed member keeps the nulls inside it.
 * `overflow` is merged in beside them, for the unstructured column a table carries beside its
 * declared fields; its keys are unknown, so they are absent from the returned type.
 */
export function BuildDocument(
  dialect: Dialect,
  members: DocumentMember[],
  overflow?: Sql,
): Compiled {
  const parts = members.map((member) => ({
    name: member.name,
    value: Cast(dialect, member, OPAQUE).sql,
    container: IsJsonBacked(member.type),
  }));
  return {
    sql: dialect.sql.json.document(parts, overflow),
    type: JsonOf(MemberKeyTypes(members)),
    object: true,
  };
}

export const PATH_SEPARATOR = ".";

/**
 * Reads a field by the name an index, a sort or a lookup takes: a member by its exact name where the
 * row declares one, and otherwise a dotted name as a path below its first segment, as an index field
 * is read. So `title.fr` names the key column an index over it holds, and sorts by the nested value.
 */
export function NamedField(
  dialect: Dialect,
  source: RowSource,
  name: string,
): Compiled {
  const [head, ...rest] = name.split(PATH_SEPARATOR);
  const declared = source.keyTypes();
  if (rest.length === 0 || (declared && Object.hasOwn(declared, name))) {
    return source.field(name);
  }
  return rest.reduce(
    (value, segment) => new JsonRowSource(dialect, value).field(segment),
    source.field(head),
  );
}

/** Names a key in the message {@link Defaulted} raises for a default the column cannot hold. */
export function KeySubject(name: string): string {
  return `The default for key '${name}'`;
}

/** How a row source reaches one physical column, as the type that column holds. */
export type ColumnAddress = (column: string, type: SqlType) => Compiled;

/** A column of a real table row, which already is the type it was declared as. */
export function AliasedColumns(alias: string): ColumnAddress {
  return (column, type) => ({ sql: QualifiedColumn(alias, column), type });
}

/**
 * A column of a **logged** row: a physical row the change log's triggers stored as one JSON image.
 *
 * Each member is read back with the compiler's own reading of the JSON value the trigger wrote, so
 * it is the type the column holds. A JSON-backed member is unboxed: the image holds it in a
 * one-element array, or as its JSON text where the column nests too deep for that array, which
 * keeps a column holding SQL NULL apart from one holding a JSON null.
 *
 * A row logged before a field of `model` was declared has no member for the field's column, and
 * holds the field in its `_extra` member instead, as the table did then. The field is read from
 * there, as a member of that type, so the event shows what the row held. A member the image has
 * wins, even one holding SQL NULL.
 */
export function LoggedColumns(
  dialect: Dialect,
  row: Sql,
  model: TableModel,
): ColumnAddress {
  const { json } = dialect.sql;
  const fields = new Map(
    Object.entries(model.fields).map(([name, spec]) => [spec.column, name]),
  );
  const extra = dialect.capture.unbox(json.member(row, EXTRA_COLUMN));
  return (column, type) => {
    const member = json.member(row, column);
    const logged = IsJsonBacked(type)
      ? dialect.capture.unbox(member)
      : json.as(member, type.kind);
    const field = fields.get(column);
    if (field === undefined) {
      return { sql: logged, type };
    }
    const kept = json.member(extra, field);
    const moved = IsJsonBacked(type) ? kept : json.as(kept, type.kind);
    return {
      sql: sql`(CASE WHEN ${json.hasKey(row, column)} THEN ${logged} ELSE ${moved} END)`,
      type,
    };
  };
}

/**
 * The key columns of a table as one row of it addresses them, the value keys among them, and the
 * columns its multi-valued indexes cover.
 */
export interface RowKeys {
  readonly alias: string;
  readonly columns: readonly KeyColumn[];
  readonly values: readonly ValueKey[];
  readonly elements: readonly string[];
}

/**
 * One part of an index key, read off a row: the value it compares, the terms it orders by, and for
 * a value of no declared type the value key a selection by it is narrowed through.
 */
export interface IndexedValue {
  readonly value: Compiled;
  readonly order: readonly Sql[];
  readonly ranked?: ValueReference;
}

/** The type each typed key column's read has. */
function KeyReadType(read: TypedRead): SqlType {
  switch (read) {
    case "text":
    case "string":
      return TEXT;
    case "double":
      return FLOAT;
    case "bool":
      return BOOL;
  }
}

function IsTypedRead(read: KeyColumn["read"]): read is TypedRead {
  return (
    read === "text" || read === "string" || read === "double" || read === "bool"
  );
}

/** Shared dynamic-member lookup for row sources backed by a dialect and a document view. */
abstract class DynamicRowSource implements RowSource {
  public constructor(protected readonly dialect: Dialect) {}

  public abstract field(
    name: string,
    def?: Compiled,
    nextAlias?: () => string,
  ): Compiled;

  public dynamicField(
    key: Compiled,
    def?: Compiled,
    nextAlias?: () => string,
  ): Compiled {
    const name = Cast(this.dialect, key, TEXT).sql;
    return WithDefault(
      this.dialect,
      {
        sql: this.dialect.sql.json.dynamicMember(this.toJson().sql, name),
        type: OPAQUE,
      },
      def,
      nextAlias,
    );
  }

  public abstract toJson(): Compiled;
  public abstract keyTypes(): KeyTypes | undefined;
}

/** Shared base for table row sources whose document is built from a fixed list of field names. */
export abstract class TableRowSource extends DynamicRowSource {
  protected abstract fieldNames(): string[];

  protected members(): DocumentMember[] {
    return this.fieldNames().map((name) => ({
      name,
      ...this.field(name),
    }));
  }

  public toJson(): Compiled {
    return this.toJsonWithout([]);
  }

  public abstract toJsonWithout(names: readonly string[]): Compiled;

  public keyTypes(): KeyTypes {
    return MemberKeyTypes(this.members());
  }
}

/**
 * A row of a table the adapter owns: declared fields are their own typed columns, anything else a
 * member of the overflow column. `keys` are the table's key columns where the row is the table
 * itself, so a read that a key column holds can name it; a subselect over the table leaves them
 * out of its select list.
 */
export class ColumnRowSource extends TableRowSource {
  public constructor(
    dialect: Dialect,
    private readonly address: ColumnAddress,
    private readonly table: TableModel,
    private readonly keys?: RowKeys,
  ) {
    super(dialect);
  }

  public field(name: string, def?: Compiled): Compiled {
    if (name === ID_COLUMN) {
      return Defaulted(
        this.dialect,
        this.address(ID_COLUMN, TEXT),
        def,
        KeySubject(name),
      );
    }
    if (name === INSTANCE_COLUMN) {
      return Defaulted(this.dialect, this.instance(), def, KeySubject(name));
    }
    if (Object.hasOwn(this.table.fields, name)) {
      const spec = this.table.fields[name];
      return Defaulted(
        this.dialect,
        this.declared(spec.column, spec.type),
        def,
        KeySubject(name),
      );
    }
    const overflow = this.overflow();
    const member: Compiled = {
      sql: this.dialect.sql.json.member(overflow, name),
      type: OPAQUE,
      path: this.path(EXTRA_COLUMN, overflow, [name]),
    };
    return WithDefault(this.dialect, member, def);
  }

  private keyRead(read: TypedRead, value: Sql): Compiled {
    const columns = KeyColumnsIn(this.dialect);
    return {
      sql: (columns.read ?? columns.held)(read, value),
      type: KeyReadType(read),
    };
  }

  /** A declared column, with the key column over it or the path a read below it starts from. */
  private declared(column: string, type: SqlType): Compiled {
    const value = this.address(column, type);
    if (IsJsonBacked(type)) {
      return { ...value, path: this.path(column, value.sql, []) };
    }
    if (type.kind !== "text" || !this.keys) {
      return value;
    }
    const key = KeyAt(this.keys.alias, this.keys.columns, column, [], "text");
    return key ? { ...value, key } : value;
  }

  /** A read of `path` below the physical column `source`, which `document` reads. */
  private path(source: string, document: Sql, path: string[]): ValuePath {
    const keys = this.keys;
    const column = keys && {
      alias: keys.alias,
      keys: keys.columns,
      values: keys.values,
      elements: keys.elements,
      source,
    };
    return { document, path, column };
  }

  /**
   * The instance a row is in, as the caller sees it: the default instance is stored as the empty
   * string so it compares like any other, and is answered as SQL NULL so a document carries the
   * instance it came from only when there is a named one to carry. Every name sorts above the empty
   * string, so `>` is what tells one: PostgreSQL bounds an index by it, and by `<>` it cannot.
   */
  private instance(): Compiled {
    const column = this.address(INSTANCE_COLUMN, TEXT).sql;
    const unnamed = this.dialect.sql.scalar.bind.text(DEFAULT_INSTANCE_ID);
    return {
      sql: sql`NULLIF(${column}, ${unnamed})`,
      type: TEXT,
      stored: { column, present: sql`${column} > ${unnamed}` },
    };
  }

  private overflow(): Sql {
    return this.address(EXTRA_COLUMN, OPAQUE).sql;
  }

  protected fieldNames(): string[] {
    return DocumentKeys(this.table);
  }

  /** The overflow can hold a key of any name, so the names are removed from the document too. */
  public toJsonWithout(names: readonly string[]): Compiled {
    const { json } = this.dialect.sql;
    const document = BuildDocument(
      this.dialect,
      this.members().filter(({ name }) => !names.includes(name)),
      sql`COALESCE(${this.overflow()}, ${json.emptyObject})`,
    );
    return { ...document, sql: json.removeKeys(document.sql, names) };
  }

  /**
   * One part of a declared index read off this row: a stored column as itself, a typed key's part as
   * the value it reads beside the key column a comparison can be served by and the rows are ordered
   * by, and a value key's part as the JSON value itself, ordered by the value key's columns. Where
   * the row is not the table itself, the value is read in full and ordered by.
   */
  public indexed(part: Exclude<KeyPart, { kind: "instance" }>): IndexedValue {
    switch (part.kind) {
      case "stored":
      case "elements": {
        const value = this.field(part.field);
        return { value, order: SortTerms(this.dialect, value) };
      }
      case "expression": {
        const value = NamedField(this.dialect, this, part.field);
        return { value, order: SortTerms(this.dialect, value) };
      }
      case "value":
        return this.valued(part.field, part.key);
      case "key":
        return this.keyed(part.key);
    }
  }

  private keyed(key: KeyColumn): IndexedValue {
    assert(IsTypedRead(key.read), "A key part keys on a typed read");
    const read = this.dialect.sql.json.member(
      this.address(key.source, OPAQUE).sql,
      ...key.path,
    );
    const value = this.keyRead(key.read, read);
    if (!this.keys) {
      return { value, order: SortTerms(this.dialect, value) };
    }
    const reference = TypedKeyReference(this.keys.alias, key);
    return { value: { ...value, key: reference }, order: [reference.column] };
  }

  /** The value as the same name reads it without the index, so the index never changes what it reads. */
  private valued(field: string, key: ValueKey): IndexedValue {
    const value = NamedField(this.dialect, this, field);
    if (!this.keys) {
      return { value, order: SortTerms(this.dialect, value) };
    }
    const ranked = ValueReferenceOf(this.keys.alias, key);
    return {
      value,
      order: [ranked.text, ranked.number],
      ranked,
    };
  }
}

/** A row that is one JSON value, as a projection or a nested document yields it. */
export class JsonRowSource extends DynamicRowSource {
  public constructor(
    dialect: Dialect,
    private readonly value: Compiled,
  ) {
    super(dialect);
  }

  /** A member, read from the document the value itself was read from where it still is a read. */
  public field(
    name: string,
    def?: Compiled,
    nextAlias?: () => string,
  ): Compiled {
    const parent = this.toJson();
    const path: ValuePath = parent.path
      ? { ...parent.path, path: [...parent.path.path, name] }
      : { document: parent.sql, path: [name] };
    const raw: Compiled = {
      sql: this.dialect.sql.json.member(path.document, ...path.path),
      type: OPAQUE,
      path,
      ...(parent.computed && { computed: parent.computed }),
    };
    return WithDefault(
      this.dialect,
      Cast(this.dialect, raw, this.fieldType(name)),
      def,
      nextAlias,
    );
  }

  private fieldType(name: string): SqlType {
    const keyTypes = this.keyTypes();
    if (!keyTypes || !Object.hasOwn(keyTypes, name)) {
      return OPAQUE;
    }
    return keyTypes[name];
  }

  public toJson(): Compiled {
    return Cast(
      this.dialect,
      this.value,
      this.value.type.kind === "json" ? this.value.type : OPAQUE,
    );
  }

  public keyTypes(): KeyTypes | undefined {
    return KeyTypesOf(this.value.type);
  }
}

/**
 * A member laid over an object by a `merge`, as the merged document answers it: a number, as it was
 * laid, and an instant straight from it where the engine says how.
 */
export function MergedMember(dialect: Dialect, member: Compiled): Compiled {
  if (member.type.kind === "float") {
    const { scalar } = dialect.sql;
    return { sql: scalar.documentFloat(member.sql), type: member.type };
  }
  const { laidInstant } = dialect.sql.json;
  if (member.type.kind === "timestamp" && laidInstant) {
    return { sql: laidInstant(member.sql), type: member.type };
  }
  const held = Cast(dialect, member, OPAQUE).sql;
  return Cast(
    dialect,
    { sql: sql`COALESCE(${held}, ${dialect.sql.json.null})`, type: OPAQUE },
    member.type,
  );
}

/**
 * A merged row whose laid members are read as the values the `merge` laid, and whose other known
 * members are read from what it was merged from, so that such a read merges nothing. A key neither
 * knows is read from the merged row, which holds the last member of a repeated key, where a read of
 * what it was merged from takes the first on MariaDB.
 */
export class LaidRowSource extends JsonRowSource {
  public constructor(
    dialect: Dialect,
    merged: Compiled,
    protected readonly laid: LaidMembers,
  ) {
    super(dialect, merged);
  }

  public override field(
    name: string,
    def?: Compiled,
    nextAlias?: () => string,
  ): Compiled {
    const member = this.laid.members.get(name);
    if (member) {
      const value = MergedMember(this.dialect, member);
      return WithDefault(this.dialect, value, def, nextAlias);
    }
    const over = new JsonRowSource(this.dialect, this.laid.over);
    return Object.hasOwn(over.keyTypes() ?? {}, name)
      ? over.field(name, def, nextAlias)
      : super.field(name, def, nextAlias);
  }
}

/**
 * A merged row whose members are all read from what it was merged from, so that a read merges nothing.
 * `onMerged` hears of each read that takes a merged member.
 */
export class MergedRowSource extends LaidRowSource {
  public constructor(
    dialect: Dialect,
    merged: Compiled,
    laid: LaidMembers,
    private readonly onMerged: () => void,
  ) {
    super(dialect, merged, laid);
  }

  public override toJson(): Compiled {
    this.onMerged();
    return super.toJson();
  }

  public override field(
    name: string,
    def?: Compiled,
    nextAlias?: () => string,
  ): Compiled {
    if (!this.laid.members.has(name)) {
      const over = new JsonRowSource(this.dialect, this.laid.over);
      return over.field(name, def, nextAlias);
    }
    this.onMerged();
    return super.field(name, def, nextAlias);
  }
}
