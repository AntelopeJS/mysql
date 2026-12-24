import type { EngineId } from "./engine";
import { ENGINE_TITLES, Ms, Ratio } from "./format";
import type { BenchRecord, CaseRecord, RoundRecord } from "./record";
import { Cell, ComparedOf, EnginesOf, type CellSummary } from "./summary";

/** The marks a pair carries in the tables. */
const SLOWER = "▲";
const OTHER_PLAN = "◇";

/** One query on one server, on the base module and on the code under test. */
export interface Pair {
  readonly query: CaseRecord;
  readonly engine: EngineId;
  readonly base: CellSummary;
  readonly head: CellSummary;
  /** Every round of the code under test took longer than every round of the base. */
  readonly slower: boolean;
  /** The two modules' statements reach the tables through other scans or indexes. */
  readonly otherAccess: boolean;
}

function SameAccess(left: CellSummary, right: CellSummary): boolean {
  return [...left.access].sort().join() === [...right.access].sort().join();
}

/** Every query on every server two modules ran on, side by side. */
export function Pairs(record: BenchRecord): Pair[] {
  return record.cases.flatMap((query) =>
    ComparedOf(record).map((engine) => {
      const base = Cell(record, query.id, engine, true);
      const head = Cell(record, query.id, engine);
      return {
        query,
        engine,
        base,
        head,
        slower: head.roundMedians[0] > base.roundMedians[1],
        otherAccess: base.error === undefined && !SameAccess(base, head),
      };
    }),
  );
}

function Side(cell: CellSummary): string {
  if (cell.error !== undefined) {
    return "refused";
  }
  return `${Ms(cell.median)}${cell.correct ? "" : " ✗"}`;
}

function PairText({ base, head, slower, otherAccess }: Pair): string {
  const ratio =
    (base.error ?? head.error) ? "" : ` (${Ratio(head.median / base.median)})`;
  const marks = [slower ? SLOWER : "", otherAccess ? OTHER_PLAN : ""].join("");
  return `${Side(base)} → ${Side(head)}${ratio}${marks ? ` ${marks}` : ""}`;
}

function PairTable(record: BenchRecord, pairs: readonly Pair[]): string[] {
  const engines = ComparedOf(record);
  const rows = record.cases.map((query) => {
    const cells = pairs.filter((pair) => pair.query.id === query.id);
    return `| \`${query.call}\` | ${query.indexed ? "declared" : "none"} | ${cells.map(PairText).join(" | ")} |`;
  });
  return [
    `| query | indexes | ${engines.map((engine) => ENGINE_TITLES[engine]).join(" | ")} |`,
    `|---|---|${engines.map(() => "---:").join("|")}|`,
    ...rows,
  ];
}

function Range([low, high]: readonly [number, number]): string {
  return `${Ms(low)} to ${Ms(high)}`;
}

/** The pairs of a mark as a list, or a line saying there is none. */
function Listed(
  pairs: readonly Pair[],
  none: string,
  text: (pair: Pair) => string,
): string[] {
  return pairs.length === 0
    ? [none]
    : pairs.map(
        (pair) =>
          `- ${ENGINE_TITLES[pair.engine]}, \`${pair.query.id}\`: ${text(pair)}`,
      );
}

/** The section of `RESULTS.md` that sets the code under test against each engine's base module. */
export function Comparison(
  record: BenchRecord,
  pairs: readonly Pair[],
): string[] {
  const bases = record.engines.flatMap(({ id, base }) =>
    base === undefined ? [] : [`${ENGINE_TITLES[id]}: ${base}`],
  );
  return [
    `Median client ms, base → head (head ÷ base). The head is this repository at ${record.revision}. The base is ${bases.join("; ")}. Each round measured both back to back on the same server and the same rows, which goes first alternating from round to round.`,
    "",
    ...PairTable(record, pairs),
    "",
    `${SLOWER} marks a query whose every head round is slower than every base round, which the noise of the rounds does not explain:`,
    "",
    ...Listed(
      pairs.filter((pair) => pair.slower),
      "None.",
      ({ base, head }) =>
        `rounds of ${Range(base.roundMedians)} ms before, ${Range(head.roundMedians)} ms after.`,
    ),
    "",
    `${OTHER_PLAN} marks a query whose statements reach a table through another scan or index:`,
    "",
    ...Listed(
      pairs.filter((pair) => pair.otherAccess),
      "None.",
      ({ base, head }) =>
        `${base.access.join(", ") || "nothing logged"} before, ${head.access.join(", ") || "nothing logged"} after.`,
    ),
    "",
  ];
}

function Load(round: RoundRecord): string {
  return Number(round.loadAverage.split(" ")[0]).toFixed(2);
}

/** The load average when each side's run started, round by round, on every engine. */
export function LoadTable(record: BenchRecord): string[] {
  const rounds = [...new Set(record.rounds.map((round) => round.round))];
  const rows = rounds.flatMap((round) =>
    EnginesOf(record).map((engine) => {
      const side = (base: boolean) =>
        record.rounds
          .filter(
            (one) =>
              one.round === round && one.engine === engine && one.base === base,
          )
          .map(Load)
          .join(", ") || "–";
      return `| ${round + 1} | ${ENGINE_TITLES[engine]} | ${side(true)} | ${side(false)} |`;
    }),
  );
  return [
    "| round | server | load, base run | load, head run |",
    "|---:|---|---:|---:|",
    ...rows,
  ];
}
