import { ValueProxy } from "@antelopejs/interface-database";

import { Read } from "../connection";
import { sql } from "../statement";
import { OnSqlServer } from "./native-sql";
import { First, type ValueStageTable } from "./value-stage-table";

/** The compatibility level of SQL Server 2025, whose databases know regular expressions. */
const KNOWS_PATTERNS = 170;

/** Whether the live database has regular expressions, as every engine but an earlier SQL Server does. */
export async function KnowsPatterns(): Promise<boolean> {
  if (!OnSqlServer()) {
    return true;
  }
  const [row] = await Read(
    sql`SELECT compatibility_level AS level FROM sys.databases WHERE database_id = DB_ID()`,
  );
  return Number(row.get("level")) >= KNOWS_PATTERNS;
}

/** A text and a literal pattern, whose match JavaScript's own `RegExp` decides. */
export type PatternCase = readonly [string, string];

/** A text as its code points, which names an invisible or a look-alike character unambiguously. */
function CodePoints(text: string): string {
  return Array.from(
    text,
    (char) =>
      `U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}`,
  ).join(" ");
}

/** How many cases one statement matches at once: a PostgreSQL function takes 100 arguments at most. */
const CASES_PER_STATEMENT = 100;

/**
 * What the module answers for each case, in one statement per batch. A batch the server refuses is
 * matched again one case per statement, so a pattern it cannot read is named alone.
 */
async function Answers(
  table: ReturnType<typeof ValueStageTable>,
  batch: readonly PatternCase[],
): Promise<unknown[]> {
  const matches = () =>
    batch.map(([text, pattern]) => ValueProxy.constant(text).match(pattern));
  const together = await First(table.rows().map(matches).run()).catch(
    () => undefined,
  );
  if (together) {
    return together;
  }
  const alone: unknown[] = [];
  for (const [text, pattern] of batch) {
    alone.push(
      await First(
        table
          .rows()
          .map(() => ValueProxy.constant(text).match(pattern))
          .run(),
      ).catch((err: unknown) => String(err)),
    );
  }
  return alone;
}

/** The cases whose literal pattern the module matches otherwise than JavaScript's `RegExp` does, or refuses. */
export async function Mismatches(
  table: ReturnType<typeof ValueStageTable>,
  cases: readonly PatternCase[],
): Promise<string[]> {
  const mismatches: string[] = [];
  for (let first = 0; first < cases.length; first += CASES_PER_STATEMENT) {
    const batch = cases.slice(first, first + CASES_PER_STATEMENT);
    const answers = await Answers(table, batch);
    batch.forEach(([text, pattern], index) => {
      const answer = answers[index];
      if (answer !== new RegExp(pattern).test(text)) {
        mismatches.push(
          `${CodePoints(text)} against ${pattern}: ${String(answer)}`,
        );
      }
    });
  }
  return mismatches;
}

/** The members a class of {@link ClassFuzzCases} is built from: class escapes, hyphens and range ends. */
const CLASS_PARTS = ["\\d", "\\w", "\\s", "\\D", "-", ".", "a", "e", "0"];

/** Texts on every side of those members: digits, letters, a space, a hyphen, a dot and punctuation. */
const CLASS_TEXTS = [
  "-",
  ".",
  "/",
  "0",
  "5",
  "a",
  "b",
  "e",
  "f",
  "_",
  " ",
  "#",
];

/** Whether JavaScript accepts a pattern, which it does not for a range whose ends are out of order. */
function IsPattern(pattern: string): boolean {
  try {
    RegExp(pattern);
    return true;
  } catch {
    return false;
  }
}

/** Every class of three members, and every fifth of four, that JavaScript accepts, against each text. */
export function ClassFuzzCases(): PatternCase[] {
  const bodies = (length: number): string[] =>
    length === 0
      ? [""]
      : bodies(length - 1).flatMap((body) =>
          CLASS_PARTS.map((part) => body + part),
        );
  const patterns = [
    ...bodies(3),
    ...bodies(4).filter((_, index) => index % 5 === 0),
  ]
    .map((body) => `^[${body}]$`)
    .filter(IsPattern);
  return patterns.flatMap((pattern) =>
    CLASS_TEXTS.map((text): PatternCase => [text, pattern]),
  );
}
