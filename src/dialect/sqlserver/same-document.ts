import { type Sql, ident, int, join, sql } from "../../statement";
import { BINARY } from "./text";

const COMMA = sql`, `;

/** How many levels of a document are compared by value; what nests deeper is compared as text. */
const LEVELS = 8;

/** The types `OPENJSON` gives a value: 2 is a number, and a list or an object is above 3. */
const NUMBER = 2;
const LAST_SCALAR = 3;

function Level(depth: number): Sql {
  return ident(`l${depth}`);
}

/** A text the server does not take for equal to one that only differs in the spaces it ends with. */
function Ended(text: Sql): Sql {
  return sql`${text} ${BINARY} + N'.'`;
}

/** A value as two spellings of it share it. A number is the `float` nearest to it, and 0 for -0. */
function ValueAt(depth: number): Sql {
  const value = sql`${Level(depth)}.[value]`;
  const number = sql`CONVERT(nvarchar(32), TRY_CAST(${value} AS float) + 0, 3)`;
  const whole =
    depth === LEVELS
      ? sql` OR ${Level(depth)}.[type] > ${int(LAST_SCALAR)}`
      : sql``;
  return sql`WHEN ${Level(depth)}.[type] = ${int(NUMBER)} THEN ${Ended(sql`ISNULL(CAST(${number} AS nvarchar(max)), ${value})`)} WHEN ${Level(depth)}.[type] <= ${int(LAST_SCALAR)}${whole} THEN ${Ended(value)}`;
}

/** The scalars and the empty lists and objects of a document, each a row of its path, its types and its value. */
function Leaves(document: Sql): Sql {
  const depths = Array.from({ length: LEVELS + 1 }, (_, depth) => depth);
  const nested = depths.slice(1).map((depth) => {
    const outer = Level(depth - 1);
    return sql`OUTER APPLY OPENJSON(CASE WHEN ${outer}.[type] > ${int(LAST_SCALAR)} THEN ${outer}.[value] END) AS ${Level(depth)}`;
  });
  const columns = [
    ...depths.flatMap((depth) => [
      sql`${Ended(sql`${Level(depth)}.[key]`)} AS ${ident(`k${depth}`)}`,
      sql`${Level(depth)}.[type] AS ${ident(`t${depth}`)}`,
    ]),
    sql`CASE ${join([...depths].reverse().map(ValueAt), sql` `)} END AS v`,
  ];
  return sql`SELECT ${join(columns, COMMA)} FROM OPENJSON(N'[' + ${document} + N']') AS ${Level(0)} ${join(nested, sql` `)}`;
}

/**
 * Whether two documents hold the same values, however each spells them: the order of its keys, its
 * spaces, its escapes and the digits of a number past a `float` leave no difference. Two SQL NULLs
 * are the same.
 */
export function SameDocument(left: Sql, right: Sql): Sql {
  const [some, other] = [Leaves(left), Leaves(right)];
  return sql`(CASE WHEN EXISTS (SELECT ${left} INTERSECT SELECT ${right}) THEN 1 WHEN ${left} IS NULL OR ${right} IS NULL THEN 0 WHEN EXISTS (${some} EXCEPT ${other}) OR EXISTS (${other} EXCEPT ${some}) THEN 0 ELSE 1 END = 1)`;
}
