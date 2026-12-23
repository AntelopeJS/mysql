import { type Sql, int, join, param, sql } from "../../statement";
import { type CharSet, Complement, LINE_ENDS, Overlaps } from "./char-set";
import { type Branch, IsAny, PatternOf, Unmatchable } from "./pattern";
import { BINARY } from "./text";

const ANY_TEXT = "%";
const ESCAPE = "\\";
/** What `LIKE` reads as more than itself, inside a class or outside one. */
const SPECIAL = /[%_[\]^\\-]/g;
const LINES = sql`N'%[' + NCHAR(10) + NCHAR(13) + NCHAR(8232) + NCHAR(8233) + N']%' ${BINARY}`;

function Written(unit: number): string {
  return String.fromCharCode(unit).replace(SPECIAL, `${ESCAPE}$&`);
}

function Ranges(set: CharSet): string {
  return set
    .map(([low, high]) =>
      low === high ? Written(low) : `${Written(low)}-${Written(high)}`,
    )
    .join("");
}

/** One character of a set. The set or what it leaves out is written, whichever holds no NUL. */
function OneOf(set: CharSet): string {
  if (IsAny(set)) {
    return "_";
  }
  if (set.length === 1 && set[0][0] === set[0][1] && set[0][0] !== 0) {
    return Written(set[0][0]);
  }
  return set.at(0)?.[0] === 0
    ? `[^${Ranges(Complement(set))}]`
    : `[${Ranges(set)}]`;
}

/** The collation of the pattern settles the comparison, whichever the text has. */
function Like(text: Sql, pattern: string): Sql {
  return sql`${text} LIKE ${param(pattern)} ${BINARY} ESCAPE N'\\'`;
}

/** The whole pattern of a branch, any text standing for each run. */
function Outline({ items, fromStart, toEnd }: Branch): string {
  const inside = items
    .map(({ set, isRun }) => (isRun ? ANY_TEXT : OneOf(set)))
    .join("");
  return `${fromStart ? "" : ANY_TEXT}${inside}${toEnd ? "" : ANY_TEXT}`;
}

const DOT = Complement(LINE_ENDS);

function IsDot(set: CharSet): boolean {
  return JSON.stringify(set) === JSON.stringify(DOT);
}

/** A text whose runs of `.` stay on one line: the line the branch is bound to, or any of them. */
function OnOneLine(text: Sql, branch: Branch): Sql {
  const pattern = Outline(branch);
  if (branch.fromStart && branch.toEnd) {
    return sql`(${Like(text, pattern)} AND ${text} NOT LIKE ${LINES})`;
  }
  const ended = sql`PATINDEX(${LINES}, ${text} + NCHAR(10)) - 1`;
  if (branch.fromStart) {
    return Like(sql`LEFT(${text}, ${ended})`, pattern);
  }
  if (branch.toEnd) {
    const last = sql`PATINDEX(${LINES}, REVERSE(${text}) + NCHAR(10)) - 1`;
    return Like(sql`RIGHT(${text}, ${last})`, pattern);
  }
  const lines = sql`STRING_SPLIT(TRANSLATE(${text}, NCHAR(13) + NCHAR(8232) + NCHAR(8233), REPLICATE(NCHAR(10), 3)), NCHAR(10))`;
  return sql`(${Like(text, pattern)} AND (${text} NOT LIKE ${LINES} OR EXISTS (SELECT 1 FROM ${lines} AS l WHERE ${Like(sql`l.[value]`, pattern)})))`;
}

/** A text between two bound ends of a known length, of which every character is one of the run's. */
function OnlyOf(text: Sql, branch: Branch, run: number): Sql {
  const { items } = branch;
  const none = `${ANY_TEXT}${OneOf(Complement(items[run].set))}${ANY_TEXT}`;
  const around = items.length - 1;
  const length = sql`DATALENGTH(${text}) / 2 - ${int(around)}`;
  const between = sql`SUBSTRING(${text}, ${int(run + 1)}, ${length})`;
  return sql`(CASE WHEN ${Like(text, Outline(branch))} THEN CASE WHEN ${Like(between, none)} THEN 0 ELSE 1 END END = 1)`;
}

function Matches(text: Sql, branch: Branch): Sql {
  const runs = branch.items.filter(({ isRun }) => isRun);
  if (runs.every(({ set }) => IsAny(set))) {
    return Like(text, Outline(branch));
  }
  const isOnLines =
    runs.every(({ set }) => IsDot(set)) &&
    branch.items.every(({ set }) => !Overlaps(set, LINE_ENDS));
  if (isOnLines) {
    return OnOneLine(text, branch);
  }
  if (runs.length === 1 && branch.fromStart && branch.toEnd) {
    return OnlyOf(
      text,
      branch,
      branch.items.findIndex(({ isRun }) => isRun),
    );
  }
  throw new Unmatchable("repeats a class of characters between others");
}

/**
 * Whether a text matches a JavaScript pattern, by `LIKE` alone: SQL Server had no regular expression
 * before 2025. A pattern `LIKE` cannot tell is refused, never answered wrong.
 */
export function MatchesByLike(text: Sql, pattern: string): Sql {
  try {
    const { branches, ignoresCase } = PatternOf(pattern);
    const read = ignoresCase ? sql`UPPER(${text})` : text;
    const tests = branches.map((branch) => Matches(read, branch));
    return tests.length === 0
      ? sql`(${text} IS NULL AND 1 = 0)`
      : sql`(${join(tests, sql` OR `)})`;
  } catch (error) {
    if (!(error instanceof Unmatchable)) {
      throw error;
    }
    throw new Error(
      `match() on this SQL Server tests a pattern with LIKE, since only SQL Server 2025 has regular expressions, in a database of compatibility level 170: the pattern '${pattern}' ${error.message}`,
      { cause: error },
    );
  }
}
