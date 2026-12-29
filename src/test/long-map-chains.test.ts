import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";
import type { ValueProxy } from "@antelopejs/interface-database";

const INSTANCE = "one";
const ROW_COUNT = 24;

/** Each map a server merges multiplies the time of a row, so this many of them would take it hours. */
const MAP_COUNT = 14;

interface Row {
  _id: string;
  n: number;
}

interface Mapped {
  n: number;
  total: number;
}

const schema = new Schema<{ rows: Row }>("long_map_chains", {
  rows: { fields: { n: "number" }, indexes: {} },
});

const Rows = () => schema.instance(INSTANCE).table("rows");

const ROWS: Row[] = Array.from({ length: ROW_COUNT }, (_, n) => ({
  _id: `row-${String(n).padStart(2, "0")}`,
  n,
}));

const Added = (row: ValueProxy<Mapped>) => ({
  n: row.key("n"),
  total: row.key("total").add(row.key("n")),
});

/** The rows through {@link MAP_COUNT} maps, each of which reads the members the one before it computed. */
function Chain() {
  let chain = Rows().map((row) => ({ n: row.key("n"), total: row.key("n") }));
  for (let maps = 1; maps < MAP_COUNT; maps++) {
    chain = chain.map(Added);
  }
  return chain;
}

const Expected = (n: number): Mapped => ({ n, total: n * MAP_COUNT });

const ByN = (left: Mapped, right: Mapped) => left.n - right.n;

describe("a long chain of maps", function () {
  this.timeout(30_000);

  before(async () => {
    await schema.createInstance(INSTANCE).run();
    await Rows().insert(ROWS).run();
  });
  after(() => schema.destroyInstance(INSTANCE).run());

  it("answers every row", async () => {
    const rows = await Chain().run();

    expect(rows.sort(ByN)).to.deep.equal(ROWS.map(({ n }) => Expected(n)));
  });

  it("answers the rows a filter after it keeps", async () => {
    const rows = await Chain()
      .filter((row) => row.key("total").ge(MAP_COUNT * (ROW_COUNT - 2)))
      .run();

    expect(rows.sort(ByN)).to.deep.equal([
      Expected(ROW_COUNT - 2),
      Expected(ROW_COUNT - 1),
    ]);
  });

  it("answers a page of the rows a filter after it keeps", async () => {
    const rows = await Chain()
      .filter((row) => row.key("total").ge(MAP_COUNT * (ROW_COUNT - 2)))
      .slice(0, 2)
      .run();

    expect(rows.sort(ByN)).to.deep.equal([
      Expected(ROW_COUNT - 2),
      Expected(ROW_COUNT - 1),
    ]);
  });
});
