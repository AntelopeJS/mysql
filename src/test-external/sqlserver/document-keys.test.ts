import { expect } from "chai";
import type { ValueProxy } from "@antelopejs/interface-database";
import {
  Schema,
  type SchemaDefinition,
} from "@antelopejs/interface-database/schema";

import { WaitForSchemaReady } from "../../implementations/database/schema";
import { Compiled } from "../../test/compiled";
import { IndexesSought } from "../../test/plans";
import { RegisterSales, type SalesRow } from "../sales";
import { RunAsOwner } from "./owner";

const SALES = "sales";

interface KeyCase {
  readonly native: string;
  readonly declared: "string" | "number" | "date";
  /** The value of the row numbered `n`. */
  readonly value: string;
}

/** An indexed column of each way a value is converted before the server compares it. */
const CASES = {
  narrow: {
    native: "varchar(20)",
    declared: "string",
    value: "CONCAT('k', n)",
  },
  wide: { native: "nvarchar(20)", declared: "string", value: "CONCAT('k', n)" },
  guid: {
    native: "uniqueidentifier",
    declared: "string",
    value: "CONVERT(uniqueidentifier, CONVERT(binary(16), n))",
  },
  whole: { native: "int", declared: "number", value: "n" },
  large: { native: "bigint", declared: "string", value: "n" },
  price: { native: "money", declared: "number", value: "n" },
  exact: { native: "decimal(12,2)", declared: "number", value: "n + 0.12" },
  moment: {
    native: "datetime",
    declared: "date",
    value: "DATEADD(day, n, '2000-01-01')",
  },
} satisfies Record<string, KeyCase>;

const NAMES = Object.keys(CASES);
const ROWS = 5_000;

const DEFINITION: SchemaDefinition = {
  t_keys: {
    fields: {
      _id: "string",
      id: "number",
      ...Object.fromEntries(
        Object.entries(CASES).map(([name, { declared }]) => [name, declared]),
      ),
    },
    indexes: {},
  },
};

describe("an index of SQL Server, by a key read from a document the statement built", function () {
  this.timeout(60_000);
  let schema: Schema<{ t_keys: SalesRow }>;
  const rows = () => schema.instance().table("t_keys");
  const lastRows = (name: string) =>
    rows()
      .filter((row) => row.key("id").gt(ROWS - 2))
      .orderBy("id")
      .pluck(name);

  before(async () => {
    const columns = Object.entries(CASES);
    await RunAsOwner(
      "DROP TABLE IF EXISTS sales.t_keys",
      `CREATE TABLE sales.t_keys (id int PRIMARY KEY, ${columns.map(([name, { native }]) => `${name} ${native}`).join(", ")})`,
      `INSERT INTO sales.t_keys SELECT n, ${columns.map(([, { value }]) => value).join(", ")} FROM (SELECT TOP (${ROWS}) CAST(ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) AS int) AS n FROM sys.all_columns AS a CROSS JOIN sys.all_columns AS b) AS s`,
      ...NAMES.map(
        (name) => `CREATE INDEX keys_${name} ON sales.t_keys (${name})`,
      ),
    );
    schema = new Schema<{ t_keys: SalesRow }>(SALES, DEFINITION);
    await WaitForSchemaReady(SALES);
  });

  after(async () => {
    await RunAsOwner("DROP TABLE IF EXISTS sales.t_keys");
    await RegisterSales();
  });

  for (const name of NAMES) {
    it(`finds the rows of '${name}' in a lookup and in a filter`, async () => {
      const lookedUp = lastRows(name).lookup(rows(), name, name);
      const withoutId = lastRows(name).lookup(rows().without("id"), name, name);
      const filtered = lastRows(name).map((row: ValueProxy<SalesRow>) => ({
        [name]: rows()
          .filter((other) => other.key(name).eq(row.key(name)))
          .nth(0),
      }));
      for (const query of [lookedUp, withoutId, filtered]) {
        const found = await query.run();
        expect(found.map((row) => row[name]?._id)).to.deep.equal([
          `${ROWS - 1}`,
          `${ROWS}`,
        ]);
        expect(await IndexesSought(Compiled(query))).to.include(`keys_${name}`);
      }
    });

    it(`finds the rows of '${name}' a list names`, async () => {
      const lookedUp = lastRows(name)
        .map((row: ValueProxy<SalesRow>) => ({
          found: [row.key(name), null, "none"],
        }))
        .lookup(rows().pluck("_id", name), "found", name);
      const found = await lookedUp.run();
      expect(
        found.map((row) => row.found.map(({ _id }: SalesRow) => _id)),
      ).to.deep.equal([[`${ROWS - 1}`], [`${ROWS}`]]);
      expect(await IndexesSought(Compiled(lookedUp))).to.include(
        `keys_${name}`,
      );
    });
  }
});
