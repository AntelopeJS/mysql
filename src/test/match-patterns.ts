import { ValueProxy } from "@antelopejs/interface-database";

import { First, type ValueStageTable } from "./value-stage-table";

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

/** How many cases one statement matches at once. */
const CASES_PER_STATEMENT = 200;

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
