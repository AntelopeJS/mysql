import { type Flavour, type Held, FamilyDialect, SPELLING } from "../mysql";
import type {
  CollectedRows,
  HashRow,
  HeldKeys,
  HeldTexts,
} from "../sql-in-place-types";
import {
  Bind,
  HoldsSubselect,
  type Sql,
  ident,
  int,
  join,
  lit,
  sql,
} from "../../statement";
import { IsoText } from "../mysql/sql-time";
import { CATALOG } from "./catalog";
import { ESCAPED_KEYS, EveryKey } from "./escaped-keys";
import { BINARY_COLLATION, Json } from "./json-text";
import { KeyPath, RereadKeys } from "./key-paths";
import {
  CanonicalNumber,
  IsNumber,
  JsonEquals,
  JsonHash,
  JsonNumber,
} from "./numbers";

/**
 * The largest `group_concat_max_len`, 1 GiB. MariaDB builds `JSON_ARRAYAGG` and `JSON_OBJECTAGG` on
 * its group concatenation, which truncates an aggregate at this many bytes. A larger value is
 * clamped, which a session that starts in strict mode refuses.
 */
const UNBOUNDED_AGGREGATE_BYTES = 1073741824;

/**
 * The leading characters of a text MariaDB sorts by, past which it sorts two texts as equal. Its
 * sort with a `LIMIT` reads `max_sort_length / 4` characters, and its other sorts read
 * `max_sort_length` bytes, at most four per character.
 */
const SORTED_TEXT_CHARS = 4096;

const SORT_BYTES = SORTED_TEXT_CHARS * 4;

/**
 * The least sort buffer a session keeps. A sort needs about fifteen times `max_sort_length` for each
 * text it sorts by, whatever the values' length, and fails with `Out of sort memory` below it, so this
 * holds a sort by eight texts. It is MariaDB's default, so only a server set lower spends more.
 */
const SORT_BUFFER_BYTES = 2097152;

/**
 * The most warnings MariaDB lists for a statement, its largest `max_error_count`. A read finds a cut
 * aggregate or a too-deep document only among the warnings MariaDB lists.
 */
const LISTED_WARNINGS = 65535;

/** MariaDB's statement timeout, in seconds, which a fraction of a second refines. */
const MS_PER_SECOND = 1000;

/**
 * MariaDB 11.8's JSON functions refuse a document of 32 nested containers, and its `json_valid`
 * check with them; 12.3 nests deeper, and the lower limit holds on both.
 */
const MAX_JSON_NESTING = 31;

/** A statement that writes, changes or locks a table, which MySQL's read timeout never bounds. */
const WRITES =
  /^\s*(INSERT|UPDATE|DELETE|REPLACE|CREATE|ALTER|DROP|TRUNCATE|RENAME|LOCK)\b/i;

/**
 * `max_statement_time` bounds every statement, so a write lifts it for itself and stays as unbounded
 * as it is on MySQL, whose `max_execution_time` bounds `SELECT` alone.
 */
function Uncapped(statement: Sql): Sql {
  return WRITES.test(Bind(statement, SPELLING).sql)
    ? sql`SET STATEMENT max_statement_time = 0 FOR ${statement}`
    : statement;
}

/** `max_statement_time` stopped a statement. */
const STATEMENT_TIMEOUT = 1969;

const OFFSET_CHARS = 6;
const ZONE_OFFSET = lit(`[+-][0-9]{2}:[0-9]{2}$`);
const UTC_DESIGNATOR = /Z$/;

/**
 * A JSON value, or SQL NULL where it is the JSON `null`. MariaDB compares a JSON string by its
 * unquoted text, where `"null"` equals the JSON `null`, so the value is compared as bytes and read
 * back as JSON. It is compacted first: MariaDB keeps the text a client wrote to a JSON column,
 * whitespace around a `null` included.
 */
function Present(value: Sql): Sql {
  return Json(PresentText(value));
}

/** The compacted text of {@link Present}, SQL NULL where the value is absent. */
function PresentText(value: Sql): Sql {
  return sql`NULLIF(CAST(JSON_COMPACT(${value}) AS BINARY), 'null')`;
}

/**
 * Whether one element of the array equals the element as JSON does. `JSON_CONTAINS` would also
 * find it inside a nested array or object, and MariaDB has no `MEMBER OF`. The element goes through
 * `JSON_ARRAY` so a scalar and a JSON value both arrive as JSON. A value that is not an array holds
 * only itself, as MySQL's `MEMBER OF` reads it.
 */
function Includes(array: Sql, element: Sql): Sql {
  const member = ident("__member");
  const value = ident("value");
  const sought = sql`JSON_EXTRACT(JSON_ARRAY(${element}), '$[0]')`;
  return HeldOnce([array, sought], (list, one) => {
    const elements = sql`JSON_TABLE(${list}, '$[*]' COLUMNS (${value} JSON PATH '$')) AS ${member}`;
    const found = sql`EXISTS (SELECT 1 FROM ${elements} WHERE ${JsonEquals(sql`${member}.${value}`, one)})`;
    return sql`(CASE WHEN ${list} IS NULL OR ${element} IS NULL THEN NULL WHEN JSON_TYPE(${list}) = 'ARRAY' THEN ${found} ELSE ${JsonEquals(list, one)} END)`;
  });
}

/**
 * MariaDB keeps every copy of a nested query a statement spells in memory, and {@link JsonEquals}
 * spells its operands over a hundred times, so a one-row table holds the value. A number has many
 * spellings of 0, where any other falsy value has one compact text.
 */
function Truthy(value: Sql): Sql {
  const alias = ident("__truth");
  const column = ident("value");
  const held = Json(sql`${alias}.${column}`);
  const truthy = sql`CASE WHEN ${IsNumber(held)} THEN NOT ${JsonEquals(held, lit("0"))} ELSE CAST(JSON_COMPACT(${held}) AS BINARY) NOT IN ('null', 'false', '""') END`;
  return sql`(SELECT ${truthy} FROM JSON_TABLE(${value}, '$' COLUMNS (${column} JSON PATH '$')) AS ${alias})`;
}

/**
 * The elements of the rows a condition keeps. `JSON_ARRAYAGG` keeps an element per row, where
 * `GROUP_CONCAT` leaves a SQL NULL out. An absent element is spelled with a space, so a dedup tells
 * it from a JSON null.
 */
function CollectKept(element: Sql, distinct: boolean, kept: Sql): Sql {
  const text = sql`CASE WHEN ${kept} THEN COALESCE(${DedupText(element)}, ' null') END`;
  const elements = distinct ? sql`DISTINCT ${text}` : text;
  return Json(
    sql`CONCAT('[', COALESCE(GROUP_CONCAT(${elements} SEPARATOR ','), ''), ']')`,
  );
}

/**
 * `JSON_ARRAYAGG` takes an order on MariaDB. A dedup keeps one element per text and one absent
 * element, apart from a JSON null, as MySQL's does; MariaDB keeps an object's keys in the order they
 * were written, so two objects that differ only in that order are both kept.
 */
function Collect(
  element: Sql,
  ordinal: Sql | undefined,
  distinct: boolean,
  kept?: Sql,
): Sql {
  if (kept) {
    return CollectKept(element, distinct, kept);
  }
  if (distinct) {
    return sql`COALESCE(JSON_ARRAYAGG(DISTINCT ${element}), JSON_ARRAY())`;
  }
  const order = ordinal === undefined ? sql`` : sql` ORDER BY ${ordinal}`;
  return sql`COALESCE(JSON_ARRAYAGG(${element}${order}), JSON_ARRAY())`;
}

/**
 * The offsets MySQL's cast takes, in minutes east of UTC, `-00:00` excepted; it reads any other as no
 * instant.
 */
const EARLIEST_OFFSET_MINUTES = -840;
const NEGATIVE_ZERO_OFFSET = lit("-00:00");
const LATEST_OFFSET_MINUTES = 840;
const MINUTES_PER_HOUR = 60;

/** The largest row count, which stands for none where an offset needs one. */
const NO_LIMIT = sql`18446744073709551615`;

/**
 * MariaDB's `JSON_ARRAYAGG` takes a dedup, an order and a `LIMIT`, so a nested query is aggregated in
 * the select that reads the outer row rather than in a derived table, which MariaDB cannot correlate.
 * A dedup keeps one element per text and one absent element, apart from a JSON null, as a dedup at
 * the top does.
 */
function CollectInPlace(element: Sql, rows: CollectedRows): Sql {
  const value = rows.distinct ? sql`DISTINCT ${element}` : element;
  const order = rows.order ? sql` ORDER BY ${rows.order}` : sql``;
  const bounded = rows.offset !== undefined || rows.count !== undefined;
  const count = rows.count === undefined ? NO_LIMIT : int(rows.count);
  const limit = bounded
    ? sql` LIMIT ${int(rows.offset ?? 0)}, ${count}`
    : sql``;
  return sql`COALESCE(JSON_ARRAYAGG(${value}${order}${limit}), JSON_ARRAY())`;
}

/** MariaDB stores JSON as text, and a dedup compares that text in the binary collation. */
function DedupText(json: Sql): Sql {
  return sql`CONVERT(${json} USING utf8mb4) COLLATE ${ident(BINARY_COLLATION)}`;
}

/** A text's CRC-32, which MariaDB can key where it cannot key the `LONGTEXT` a JSON text is. */
function Hash(text: Sql): Sql {
  return sql`CRC32(COALESCE(${text}, ''))`;
}

const HASH_COLUMN = ident("h");

/**
 * A `JSON_TABLE` of one element. MariaDB keys a derived table joined after it on its `'$[*]'`
 * column, and keys none for a `'$'` row path.
 */
function OneHash(text: Sql, alias: string): HashRow {
  return {
    from: sql`JSON_TABLE(JSON_ARRAY(${Hash(text)}), '$[*]' COLUMNS (${HASH_COLUMN} INT UNSIGNED PATH '$'))`,
    hash: sql`${ident(alias)}.${HASH_COLUMN}`,
  };
}

/** MariaDB merges a derived table into the query that reads it unless the table has a `LIMIT`. */
function Materialized(select: Sql): Sql {
  return sql`${select} LIMIT ${NO_LIMIT}`;
}

function HashedKey(hash: Sql, key: readonly Sql[]): Sql {
  return sql`JSON_ARRAY(${join([hash, ...key], sql`, `)})`;
}

/**
 * The most bytes an element spends beyond its quoted key parts: its brackets, a CRC-32 of up to
 * 10 digits, and the separator before each key part and after the element.
 */
const HASHED_KEY_BYTES = 14;
const KEY_PART_BYTES = 2;

/** The brackets of the held array and of the one-row array that holds it. */
const HELD_ARRAY_BYTES = 4;

/**
 * Each element's length is bounded from its key parts, as `JSON_ARRAY` quotes them, rather than
 * measured, which would hash every row's key text once more.
 */
function HeldFits(key: readonly Sql[]): Sql {
  const quoted = key.map((part) => sql`LENGTH(JSON_QUOTE(${part}))`);
  const element = sql`${join(quoted, sql` + `)} + ${int(HASHED_KEY_BYTES + KEY_PART_BYTES * key.length)}`;
  return sql`(SUM(${element}) + ${int(HELD_ARRAY_BYTES)} <= @@max_allowed_packet)`;
}

const HELD_KEYS = ident("held");

function KeyPart(part: number): Sql {
  return ident(`k${part}`);
}

/**
 * The array is read from the one-row table's column as it is, where the walk of a JSON value reads
 * it through `JSON_EXTRACT`, which parses it again for each select that reads it.
 */
function HeldArray(array: Sql, parts: number, alias: string): HeldKeys {
  const held = sql`${ident(alias)}.${HELD_KEYS}`;
  const keys = Array.from({ length: parts }, (_, part) => part);
  const columns = join(
    [
      sql`${HASH_COLUMN} INT UNSIGNED PATH '$[0]'`,
      ...keys.map(
        (part) =>
          sql`${KeyPart(part)} LONGTEXT COLLATE ${ident(BINARY_COLLATION)} PATH ${lit(`$[${part + 1}]`)}`,
      ),
    ],
    sql`, `,
  );
  return {
    from: sql`JSON_TABLE(JSON_ARRAY(${array}), '$[*]' COLUMNS (${HELD_KEYS} JSON PATH '$'))`,
    rows: (at) => ({
      from: sql`JSON_TABLE(${held}, '$[*]' COLUMNS (${columns}))`,
      hash: sql`${ident(at)}.${HASH_COLUMN}`,
      key: keys.map((part) => sql`${ident(at)}.${KeyPart(part)}`),
    }),
  };
}

/**
 * MariaDB's cast reads a zone offset and drops it, so the offset is subtracted from the local time,
 * and a `Z` is dropped since the session is UTC. `CONVERT_TZ` would leave an instant before 1970
 * unshifted.
 */
function Instant(text: Sql): Sql {
  const local = sql`CAST(LEFT(${text}, CHAR_LENGTH(${text}) - ${int(OFFSET_CHARS)}) AS DATETIME(6))`;
  const offset = sql`RIGHT(${text}, ${int(OFFSET_CHARS)})`;
  const hours = sql`CAST(SUBSTRING(${offset}, 2, 2) AS SIGNED)`;
  const minutes = sql`CAST(SUBSTRING(${offset}, 5, 2) AS SIGNED)`;
  const east = sql`(IF(LEFT(${offset}, 1) = '-', -1, 1) * (${hours} * ${int(MINUTES_PER_HOUR)} + ${minutes}))`;
  const valid = sql`${minutes} < ${int(MINUTES_PER_HOUR)} AND ${east} BETWEEN ${int(EARLIEST_OFFSET_MINUTES)} AND ${int(LATEST_OFFSET_MINUTES)} AND ${offset} <> ${NEGATIVE_ZERO_OFFSET}`;
  const shifted = sql`(CASE WHEN ${valid} THEN TIMESTAMPADD(MINUTE, -${east}, ${local}) END)`;
  return sql`(CASE WHEN ${text} REGEXP ${ZONE_OFFSET} THEN ${shifted} ELSE CAST(REPLACE(${text}, 'Z', '') AS DATETIME(6)) END)`;
}

/**
 * The instant cut to the milliseconds its ISO text holds, without the text read back:
 * {@link Instant} spells its text 14 times, so each `merge` an instant passed through would multiply
 * the statement by that.
 */
function LaidInstant(instant: Sql): Sql {
  return sql`CAST(REPLACE(${IsoText(instant)}, 'Z', '') AS DATETIME(6))`;
}

const HELD_TEXT = sql`LONGTEXT COLLATE utf8mb4_nopad_bin`;

/** How each kind of held value goes into the array, and the column type that reads it back. */
const HOLDINGS: Record<
  Held["kind"],
  { readonly value: (value: Sql) => Sql; readonly type: Sql }
> = {
  json: { value: (value) => value, type: sql`JSON` },
  jsonText: { value: (value) => sql`CAST(${value} AS CHAR)`, type: HELD_TEXT },
  text: { value: (value) => value, type: HELD_TEXT },
};

/**
 * The values go into one JSON array, which `JSON_TABLE` reads back as the table's one row: MariaDB
 * reads an outer column inside `JSON_TABLE` but not inside a derived table. The array nests a
 * `json` value one level deeper, and holds a `jsonText` value as a string.
 */
function Hold(columns: readonly Held[]): Sql {
  const values = join(
    columns.map((held) => HOLDINGS[held.kind].value(held.value)),
    sql`, `,
  );
  const definitions = columns.map(
    (held, position) =>
      sql`${ident(held.name)} ${HOLDINGS[held.kind].type} PATH ${lit(`$[${position}]`)}`,
  );
  return sql`JSON_TABLE(JSON_ARRAY(${values}), '$' COLUMNS (${join(definitions, sql`, `)}))`;
}

const HELD_ONCE = "__held";

function HeldOnce(values: readonly Sql[], read: (...held: Sql[]) => Sql): Sql {
  const columns: Held[] = [];
  const held = values.map((value, position) => {
    if (!HoldsSubselect(value)) {
      return value;
    }
    const name = `v${position}`;
    columns.push({ name, value, kind: "jsonText" });
    return Json(sql`${ident(HELD_ONCE)}.${ident(name)}`);
  });
  return columns.length === 0
    ? read(...held)
    : sql`(SELECT ${read(...held)} FROM ${Hold(columns)} AS ${ident(HELD_ONCE)})`;
}

/**
 * The texts of a JSON array of `parts` texts, or of each such array a JSON array holds, read back
 * in the binary collation a table's columns compare in.
 */
function TextColumns(
  array: Sql,
  rows: "$" | "$[*]",
  parts: number,
  alias: string,
): HeldTexts {
  const names = Array.from({ length: parts }, (_, part) => ident(`e${part}`));
  const definitions = names.map(
    (name, part) =>
      sql`${name} LONGTEXT COLLATE ${ident(BINARY_COLLATION)} PATH ${lit(`$[${part}]`)}`,
  );
  return {
    from: sql`JSON_TABLE(COALESCE(${array}, JSON_ARRAY()), ${lit(rows)} COLUMNS (${join(definitions, sql`, `)}))`,
    columns: names.map((name) => sql`${ident(alias)}.${name}`),
  };
}

/** MariaDB 11.8 LTS and 12.3 LTS. */
const MARIADB: Flavour = {
  id: "mariadb",
  name: "MariaDB",
  binaryCollation: BINARY_COLLATION,
  jsonType: sql`JSON COLLATE utf8mb4_nopad_bin`,
  maxJsonNesting: MAX_JSON_NESTING,
  tooDeepErrno: 4040,
  warnsTooDeep: true,
  heldNesting: 1,
  multiValuedIndex: false,
  namesExpressionDefaults: true,
  lastTimestamp: Date.UTC(2106, 1, 7, 6, 28, 15, 999),
  pinned: [
    sql`group_concat_max_len = ${int(UNBOUNDED_AGGREGATE_BYTES)}`,
    sql`max_sort_length = ${int(SORT_BYTES)}`,
    sql`max_error_count = ${int(LISTED_WARNINGS)}`,
    sql`sort_buffer_size = GREATEST(@@session.sort_buffer_size, ${int(SORT_BUFFER_BYTES)})`,
  ],
  readTimeout: (ms) =>
    sql`max_statement_time = ${int(ms)} / ${int(MS_PER_SECOND)}`,
  uncapped: Uncapped,
  readTimeoutErrnos: [STATEMENT_TIMEOUT],
  checkViolation: {
    errno: 4025,
    named: /^CONSTRAINT `(.*)` failed for /s,
  },
  jsonEquals: (left, right) => HeldOnce([left, right], JsonEquals),
  jsonUnchanged: (stored, written) =>
    sql`COALESCE(${stored} = CONCAT(${written}, ''), ${stored} IS NULL AND ${written} IS NULL)`,
  heldOnce: HeldOnce,
  json: Json,
  keyPath: KeyPath,
  rereadKeys: RereadKeys,
  escapedKeys: ESCAPED_KEYS,
  memberKeys: EveryKey,
  present: Present,
  absent: (value) => sql`(${PresentText(value)} IS NULL)`,
  value: (document, path) => sql`JSON_VALUE(${document}, ${path})`,
  valueIsRead: false,
  number: JsonNumber,
  canonicalNumber: (value) => HeldOnce([value], CanonicalNumber),
  keepsInText: (value) => !Object.is(value, -0),
  boolean: (truth) =>
    sql`(CASE ${truth} WHEN TRUE THEN ${Json(lit("true"))} WHEN FALSE THEN ${Json(lit("false"))} END)`,
  includes: Includes,
  truthy: Truthy,
  collect: Collect,
  collectsDistinct: true,
  inPlace: {
    collect: CollectInPlace,
    reversesTies: true,
    dedupText: DedupText,
    hash: Hash,
    hashRow: OneHash,
    materialized: Materialized,
    hashedKey: HashedKey,
    held: HeldArray,
    heldFits: HeldFits,
    heldTexts: (array, parts, alias) => TextColumns(array, "$", parts, alias),
    heldElements: (array, parts, alias) =>
      TextColumns(array, "$[*]", parts, alias),
  },
  returning: true,
  aggregatesGroupTerms: false,
  lateral: false,
  outerInTableFunction: true,
  nestedLoopJoin: { jsonHash: (value) => HeldOnce([value], JsonHash) },
  hold: Hold,
  holdBare: (held) =>
    sql`JSON_TABLE(${held.value}, '$' COLUMNS (${ident(held.name)} JSON PATH '$'))`,
  tabled: Json,
  instant: Instant,
  laidInstant: LaidInstant,
  instantText: (date) =>
    date.toISOString().replace("T", " ").replace(UTC_DESIGNATOR, ""),
  matches: (text, pattern) => sql`(${text} REGEXP CONCAT('(?-i)', ${pattern}))`,
  captured: (group) => `\\${group}`,
  ...CATALOG,
};

/** MariaDB 11.8 LTS and 12.3 LTS. */
export const mariadb = FamilyDialect(MARIADB);
