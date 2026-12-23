import { IsString } from "../../implementations/database/guards";
import {
  IsOneTerm,
  type Sql,
  int,
  join,
  lit,
  param,
  sql,
} from "../../statement";
import type { JsonTextSyntax } from "../sql-types";
import { ConstantOf, IsText } from "./constants";
import { MayBeEscaped } from "./spelled-keys";
import { Guarded, PathTo, ReadOf } from "./sql-json-read";
import { BINARY, TextSize } from "./text";

const OR = sql` OR `;

/** What starts an escape that spells any character, one of a key included. */
const ESCAPE = sql`N'\\u'`;

function Holds(document: Sql, text: Sql): Sql {
  return sql`CHARINDEX(${text}, ${document} ${BINARY}) > 0`;
}

/** The longest text `JSON_VALUE` answers and `CHARINDEX` looks for, in UTF-16 units. */
const SIZED_TEXT = 4000;
const SIZED_BYTES = SIZED_TEXT * 2;

/** The document a text is read from, and where the read misses a string: one too long, or under a key spelled with an escape. */
interface TextSource {
  readonly document: Sql;
  readonly isMissed: Sql;
}

const sources = new WeakMap<Sql, TextSource>();

/** A document the statement computes would be computed again at each test, so it has no such text. */
function Text(value: Sql, ...keys: readonly string[]): Sql | undefined {
  const { document, path } = ReadOf(value);
  if (!IsOneTerm(document)) {
    return undefined;
  }
  const whole = [...path, ...keys];
  const text = sql`JSON_VALUE(${Guarded(document, "object")}, ${lit(PathTo(whole))}) ${BINARY}`;
  const isAbsent = sql`${text} IS NULL`;
  const isMissed = whole.some(MayBeEscaped)
    ? isAbsent
    : sql`((${TextSize(document)} > ${int(SIZED_BYTES)} OR ${Holds(document, ESCAPE)}) AND ${isAbsent})`;
  sources.set(text, { document, isMissed });
  return text;
}

/**
 * What a document's text holds wherever one of its strings is `text`, which costs a fraction of
 * parsing it: the string as it is, or an escape that may spell one of its characters. Nothing where
 * the string takes an escape itself.
 */
function Spellings(text: string): Sql[] | undefined {
  const spelled = JSON.stringify(text);
  if (spelled !== `"${text}"` || spelled.length > SIZED_TEXT) {
    return undefined;
  }
  const slash = text.includes("/") ? [sql`N'\\/'`] : [];
  return [param(spelled), ESCAPE, ...slash];
}

/** The search of the documents `texts` are read from, each once, for the constant they are compared with. */
function Searched(texts: readonly Sql[], equal: Sql): Sql | undefined {
  const constant = ConstantOf(equal);
  const spellings =
    constant && IsText(constant) && IsString(constant.carried)
      ? Spellings(constant.carried)
      : undefined;
  const documents = new Set(
    texts.flatMap((text) => sources.get(text)?.document ?? []),
  );
  return (
    spellings &&
    sql`(${join(
      [...documents].flatMap((document) =>
        spellings.map((spelling) => Holds(document, spelling)),
      ),
      OR,
    )})`
  );
}

/** How the text of a member is read without a subselect, which the server would run before it tests anything. */
export const JSON_TEXTS: JsonTextSyntax = {
  member: Text,
  orDefault: (value, def) => [...value, ...def],
  mayHold: (texts, compare, equal) => {
    const tests = texts.flatMap((text) => {
      const source = sources.get(text);
      return source ? [compare(text), source.isMissed] : [compare(text)];
    });
    const read = sql`(${join(tests, OR)})`;
    const searched = equal && Searched(texts, equal);
    return searched ? sql`(${searched} AND ${read})` : read;
  },
};
