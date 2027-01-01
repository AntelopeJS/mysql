import {
  Rebound,
  type Sql,
  type SqlValue,
  ident,
  join,
  param,
  sql,
} from "../../statement";
import { ArrayText } from "./sql-scalar";
import { SPELLING } from "./spelling";

const COMMA = sql`, `;

/** What a poll reads its own values through: a name no compiled stage takes. */
const POLLS = ident("shared_polls");
const PLACE = ident("place");

/**
 * Joins a poll to the values each feed asked it with. They reach it as text: a poll casts every
 * value but those it compares with a text column. PostgreSQL plans the poll once, and reads once
 * the parts of it that hold no such value.
 */
export function SharedPoll(
  poll: Sql,
  asked: readonly (readonly SqlValue[])[],
): Sql {
  const [first] = asked;
  const varying = first.flatMap((value, index) =>
    asked.some((values) => values[index] !== value) ? [index] : [],
  );
  const columns = new Map(
    varying.map((index) => [index, ident(`value_${index}`)]),
  );
  const lists = varying.map(
    (index) =>
      sql`${param(ArrayText(asked.map((values) => values[index])))}::text[]`,
  );
  const own = Rebound(poll, SPELLING, (index) => {
    const column = columns.get(index);
    return column && sql`${POLLS}.${column}`;
  });
  return sql`SELECT ${POLLS}.${PLACE}, a.* FROM unnest(${join(lists, COMMA)}) WITH ORDINALITY AS ${POLLS} (${join([...columns.values(), PLACE], COMMA)})
CROSS JOIN LATERAL (SELECT p.*, extract(epoch FROM clock_timestamp() - statement_timestamp()) * 1000 AS spent_ms FROM (${own}) AS p) AS a
ORDER BY ${POLLS}.${PLACE}, a.seq`;
}
