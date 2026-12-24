import { expect } from "chai";
import type { Query } from "@antelopejs/interface-database";
import { Schema } from "@antelopejs/interface-database/schema";

const INSTANCE = "one";

interface Sale {
  _id: string;
  city?: string;
  kind: string;
  value: number;
  /** Undeclared, so each engine reads it out of a JSON document. */
  score: number;
}

/** Untyped, as the interface types no aggregate as the operand of a comparison. */
const schema = new Schema("group_nested_aggregate", {
  sales: {
    fields: { city: "string", kind: "string", value: "number" },
    indexes: { cityKind: { fields: ["city", "kind"] } },
  },
});

/** Two sales have no city, and share a group of their own. */
const SALES: Sale[] = [
  { _id: "1", city: "liege", kind: "x", value: 10, score: 1 },
  { _id: "2", city: "liege", kind: "y", value: 20, score: 5 },
  { _id: "3", city: "liege", kind: "y", value: 60, score: 3 },
  { _id: "4", city: "namur", kind: "x", value: 5, score: 2 },
  { _id: "5", city: "namur", kind: "x", value: 7, score: 2 },
  { _id: "6", kind: "y", value: 4, score: 9 },
  { _id: "7", kind: "x", value: 9, score: 4 },
];

function Sales() {
  return schema.instance(INSTANCE).table("sales");
}

/** The rows of one group, as the callback of a `group` is given them. */
type Rows = Parameters<Parameters<ReturnType<typeof Sales>["group"]>[1]>[0];

type Item = number | string | boolean | Date;

type Answer = Item | Item[];

interface Chain {
  readonly name: string;
  readonly build: (rows: Rows) => Query<Answer>;
  /** What JavaScript computes from the group's sales. */
  readonly answer: (sales: readonly Sale[]) => Answer;
}

const Values = (sales: readonly Sale[]) => sales.map(({ value }) => value);
const Least = (sales: readonly Sale[]) => Math.min(...Values(sales));
const Sum = (values: readonly number[]) =>
  values.reduce((sum, value) => sum + value, 0);
const Mean = (sales: readonly Sale[]) => Sum(Values(sales)) / sales.length;

const CHAINS: readonly Chain[] = [
  {
    name: "the greatest distance from the least value",
    build: (rows) =>
      rows.map((row) => row.key("value").sub(rows.min("value"))).max(),
    answer: (sales) =>
      Math.max(...Values(sales).map((value) => value - Least(sales))),
  },
  {
    name: "the rows at or above the average",
    build: (rows) =>
      rows.filter((row) => row.key("value").ge(rows.avg("value"))).count(),
    answer: (sales) =>
      Values(sales).filter((value) => value >= Mean(sales)).length,
  },
  {
    name: "an undeclared field beside its greatest value",
    build: (rows) =>
      rows.map((row) => row.key("score").sub(rows.max("score"))).sum(),
    answer: (sales) => {
      const scores = sales.map(({ score }) => score);
      return Sum(scores.map((score) => score - Math.max(...scores)));
    },
  },
  {
    name: "each row's distance from the least value",
    build: (rows) => rows.map((row) => row.key("value").sub(rows.min("value"))),
    answer: (sales) => Values(sales).map((value) => value - Least(sales)),
  },
  {
    name: "the kinds of the rows above the average, once each",
    build: (rows) =>
      rows
        .filter((row) => row.key("value").ge(rows.avg("value")))
        .distinct("kind"),
    answer: (sales) => [
      ...new Set(
        sales
          .filter(({ value }) => value >= Mean(sales))
          .map(({ kind }) => kind),
      ),
    ],
  },
  {
    name: "whether each row passes the least value, once each",
    build: (rows) =>
      rows.map((row) => row.key("value").gt(rows.min("value"))).distinct(),
    answer: (sales) => [
      ...new Set(Values(sales).map((value) => value > Least(sales))),
    ],
  },
  {
    name: "an aggregate that reads one of its own",
    build: (rows) =>
      rows
        .filter((row) =>
          row
            .key("value")
            .ge(
              rows
                .filter((other) => other.key("value").gt(rows.min("value")))
                .avg("value"),
            ),
        )
        .count(),
    answer: (sales) => {
      const above = sales.filter(({ value }) => value > Least(sales));
      return Values(sales).filter((value) => value >= Mean(above)).length;
    },
  },
  {
    name: "how many rows each row passes, which reads both rows",
    build: (rows) =>
      rows.map((row) =>
        rows.filter((other) => other.key("value").lt(row.key("value"))).count(),
      ),
    answer: (sales) =>
      Values(sales).map(
        (value) => Values(sales).filter((other) => other < value).length,
      ),
  },
];

/** The answers by group, a collected list in the order of its text, since a group keeps none. */
function ByGroup(
  groups: readonly { readonly group: string; readonly answer: Answer }[],
): Record<string, Answer> {
  return Object.fromEntries(
    groups.map(({ group, answer }) => [
      group,
      Array.isArray(answer)
        ? answer.toSorted((a, b) => String(a).localeCompare(String(b)))
        : answer,
    ]),
  );
}

/** What JavaScript computes from each group of the sales. */
function Expected(
  { answer }: Chain,
  groupOf: (sale: Sale) => string,
): Record<string, Answer> {
  const groups = Object.entries(Object.groupBy(SALES, groupOf));
  return ByGroup(
    groups.map(([group, sales = []]) => ({ group, answer: answer(sales) })),
  );
}

const NO_CITY = "none";

describe("an aggregate of a group's rows inside another", function () {
  this.timeout(30_000);

  before(async () => {
    await schema.createInstance(INSTANCE).run();
    await Sales().insert(SALES).run();
  });

  after(() => schema.destroyInstance(INSTANCE).run());

  for (const chain of CHAINS) {
    it(`answers ${chain.name}`, async () => {
      const groups = await Sales()
        .group("city", (rows, city) => ({
          group: city.default(NO_CITY),
          answer: chain.build(rows),
        }))
        .run();
      expect(ByGroup(groups)).to.deep.equal(
        Expected(chain, ({ city = NO_CITY }) => city),
      );
    });

    it(`answers ${chain.name} by an index of two fields`, async () => {
      const groups = await Sales()
        .group("cityKind", (rows, key) => ({
          group: key.key("city").default(NO_CITY).concat(key.key("kind")),
          answer: chain.build(rows),
        }))
        .run();
      expect(ByGroup(groups)).to.deep.equal(
        Expected(chain, ({ city = NO_CITY, kind }) => city + kind),
      );
    });
  }
});
