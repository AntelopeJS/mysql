import { expect } from "chai";

import { sql, stored } from "../statement";
import { OnSqlite, PerFamily } from "../test/native-sql";
import { OwnTables } from "./own-table";
import { NativeCount } from "./sales";
import { Rows, WriteFailure } from "./writes-fixture";

/** A value as the server spells it, which a read rounds past what its column can hold. */
interface EdgeCase {
  readonly native: string;
  readonly declared: "number" | "date";
  readonly value: string;
}

const BIGINT: EdgeCase = {
  native: "bigint",
  declared: "number",
  value: "9223372036854775807",
};
const DECIMAL: EdgeCase = {
  native: "decimal(20,2)",
  declared: "number",
  value: "999999999999999999.99",
};

function Cases(): readonly EdgeCase[] {
  return PerFamily({
    mysql: [
      BIGINT,
      DECIMAL,
      { ...BIGINT, native: "bigint unsigned", value: "18446744073709551615" },
      { native: "datetime", declared: "date", value: "'0001-01-01 00:00:00'" },
    ],
    postgres: [BIGINT, DECIMAL],
    sqlite: [BIGINT],
    sqlserver: [
      BIGINT,
      DECIMAL,
      { ...DECIMAL, native: "money", value: "922337203685477.5807" },
    ],
  });
}

describe("a value at the edge of its column", function () {
  this.timeout(60_000);
  const own = OwnTables();
  before(() => own.setup());
  after(() => own.teardown());

  let made = 0;
  async function EdgeTable({ native, declared, value }: EdgeCase) {
    const name = `w_edge_${made++}`;
    const rows = await own.make(
      name,
      `id int PRIMARY KEY, edge ${native} NULL, label varchar(20) NULL`,
      { edge: declared, label: "string" },
    );
    await own.run(
      `INSERT INTO sales.${name} (id, edge, label) VALUES (1, ${value}, 'a'), (2, NULL, 'b')`,
    );
    const row = await rows().get("1").run();
    const held = () =>
      NativeCount(
        sql`SELECT COUNT(*) FROM ${Rows(name)} WHERE edge = ${stored(value)}`,
      );
    return { rows, row: row ?? {}, held };
  }

  it("stays as it is where a row is written back as it was read", async () => {
    for (const edge of Cases()) {
      const { rows, row, held } = await EdgeTable(edge);
      const one = rows().get("1");
      expect(await one.update({ ...row, label: "c" }).run()).to.equal(1);
      expect(await one.replace({ ...row, label: "d" }).run()).to.equal(1);
      expect(await one.replace({ ...row, label: "d" }).run()).to.equal(0);
      expect((await one.run())?.label).to.equal("d");
      expect(await held(), edge.native).to.equal(1);
    }
  });

  it("is refused by name for a row that does not hold it, and for no row", async function () {
    if (OnSqlite()) {
      this.skip();
    }
    for (const edge of Cases()) {
      const { rows, row, held } = await EdgeTable(edge);
      const change = { edge: row.edge, label: "c" };
      for (const written of [rows(), rows().get("2"), rows().get("3")]) {
        const failure = await WriteFailure(async () => {
          await written.update(change).run();
        });
        expect(failure.kind).to.equal("invalid");
        expect(failure.fields).to.deep.equal(["edge"]);
      }
      expect(await held(), edge.native).to.equal(1);
      const labels = rows().filter((each) => each.key("label").eq("c"));
      expect(await labels.count().run()).to.equal(0);
    }
  });
});
