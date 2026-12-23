import { isDeepStrictEqual } from "node:util";

import { expect } from "chai";
import type { Stream, ValueProxy } from "@antelopejs/interface-database";
import type { Schema } from "@antelopejs/interface-database/schema";

import { sql, stored } from "../statement";
import { Compiled } from "../test/compiled";
import { OnPostgres, OnSqlServer, OnSqlite } from "../test/native-sql";
import { IndexesRead } from "../test/plans";
import {
  KeyIndex,
  NativeWrite,
  RegisterSales,
  type SalesRow,
  type SalesTables,
} from "./sales";
import { Reset } from "./writes-fixture";

/** How a row is found by the value a read of its column answers: in a list a lookup takes, and by a filter. */
interface Finds {
  readonly lookup: boolean;
  readonly filter: boolean;
}

type Column = "big" | "amount" | "ratio" | "at";

const WHOLE: Finds = { lookup: true, filter: true };
const ROUNDED: Finds = { lookup: false, filter: false };

/** The first row's values are read whole, and the second's rounded where the column holds more than a read answers. */
const COLUMNS: readonly (readonly [Column, readonly Finds[]])[] = [
  ["big", [WHOLE, ROUNDED]],
  ["amount", [WHOLE, ROUNDED]],
  ["ratio", [WHOLE, WHOLE]],
  ["at", [WHOLE, ROUNDED]],
];

const NAN_ROW = "3";

/** On SQLite a number column also holds text, which a read takes the leading number of. */
const TEXT_ROW = "3";

let sales: Schema<SalesTables>;

function Roundings() {
  return sales.instance().table("roundings");
}

async function FindsOf(id: string, column: Column): Promise<Finds> {
  const own = await Roundings()
    .filter((row) => row.key("_id").eq(id))
    .pluck("_id", column)
    .run();
  const read = own[0][column];
  const [{ found }] = await sales
    .instance()
    .table("flags")
    .slice(0, 1)
    .map((flag: ValueProxy<SalesRow>) => ({ found: [read, flag.key("ref")] }))
    .lookup(Roundings().pluck("_id", column), "found", column)
    .run();
  const filtered = await Roundings()
    .filter((other) => other.key(column).eq(read))
    .pluck("_id", column)
    .run();
  return {
    lookup: isDeepStrictEqual(found, own),
    filter: isDeepStrictEqual(filtered, own),
  };
}

describe("a row found by the value a read answers, through an index of an external relation", function () {
  this.timeout(30_000);

  before(async function () {
    if (OnSqlServer()) {
      this.skip();
    }
    sales = await RegisterSales();
  });

  for (const [column, finds] of COLUMNS) {
    it(`compares '${column}' in the column's own type, in a list as in a filter`, async () => {
      const found = [await FindsOf("1", column), await FindsOf("2", column)];
      expect(found).to.deep.equal(
        OnSqlite() && column === "at" ? [WHOLE, WHOLE] : finds,
      );
    });
  }

  for (const column of ["big", "amount", "ratio"] as const) {
    it(`finds the text '${column}' holds by no list and by no filter on SQLite`, async function () {
      if (!OnSqlite()) {
        this.skip();
      }
      expect(await FindsOf(TEXT_ROW, column)).to.deep.equal(ROUNDED);
    });
  }

  for (const column of ["amount", "ratio"] as const) {
    it(`finds the NaN of '${column}' by a filter and by no list`, async function () {
      if (!OnPostgres()) {
        this.skip();
      }
      expect(await FindsOf(NAN_ROW, column)).to.deep.equal({
        lookup: false,
        filter: true,
      });
    });
  }
});

describe("a lookup through a chain of projections of an external relation", function () {
  this.timeout(30_000);

  before(async () => {
    sales = await RegisterSales();
  });

  for (const [column] of COLUMNS) {
    it(`finds by '${column}' what it finds through one without`, async () => {
      for (const id of ["1", "2"]) {
        const [own] = await Roundings()
          .filter((row) => row.key("_id").eq(id))
          .pluck("_id", column)
          .run();
        const foundThrough = async (other: Stream<SalesRow>) => {
          const [{ found }] = await sales
            .instance()
            .table("flags")
            .slice(0, 1)
            .map((flag: ValueProxy<SalesRow>) => ({
              found: [own[column], flag.key("ref")],
            }))
            .lookup(other, "found", column)
            .run();
          return found.map((row: SalesRow) => row._id);
        };
        const one = await foundThrough(Roundings().without("id").cast());
        const picked = await foundThrough(
          Roundings().pluck("_id", column, "id").without("id").cast(),
        );
        const twice = await foundThrough(
          Roundings().without("id").without("_id_").cast(),
        );
        expect([picked, twice], id).to.deep.equal([one, one]);
      }
    });
  }
});

/** One row whose list of keys is looked up in `w_big`. */
function Listing(keys: string[]) {
  const db = sales.instance();
  return db
    .table("flags")
    .slice(0, 1)
    .map((flag: ValueProxy<SalesRow>) => ({
      found: [...keys, flag.key("ref")],
    }))
    .lookup(db.table("w_big").without("id"), "found", "_id");
}

describe("a bigint beyond 2^53 declared string, looked up in a table read through a without", function () {
  this.timeout(30_000);

  before(async () => {
    sales = await RegisterSales();
    await Reset();
    await NativeWrite(
      sql`INSERT INTO sales.w_big VALUES (9007199254740995, 'odd'), (9007199254740996, 'even')`,
    );
    await NativeWrite(
      stored(
        `INSERT INTO sales.w_big VALUES ${Array.from({ length: 200 }, (_, n) => `(${n + 1}, 'filler')`).join(", ")}`,
      ),
    );
  });

  after(Reset);

  it("finds its row and not the neighbour a double confuses it with, through the key's index", async () => {
    const db = sales.instance();
    const lookedUp = db
      .table("accounts")
      .filter((row) => row.key("name").eq("Acct 2"))
      .pluck("big_counter")
      .lookup(db.table("w_big").without("id"), "big_counter", "_id");
    expect(await lookedUp.run()).to.deep.equal([
      { big_counter: { _id: "9007199254740995", label: "odd" } },
    ]);
    expect(await IndexesRead(Compiled(lookedUp))).to.include(KeyIndex("w_big"));
  });

  it("finds its row by a list, through the key's index", async () => {
    const lookedUp = Listing(["9007199254740995"]);
    expect(await lookedUp.run()).to.deep.equal([
      { found: [{ _id: "9007199254740995", label: "odd" }] },
    ]);
    expect(await IndexesRead(Compiled(lookedUp))).to.include(KeyIndex("w_big"));
  });

  it("finds by a list the row whose integer key holds a text on SQLite", async function () {
    if (!OnSqlite()) {
      this.skip();
    }
    await NativeWrite(sql`INSERT INTO sales.w_big VALUES ('abc', 'text')`);
    expect(await Listing(["abc"]).run()).to.deep.equal([
      { found: [{ _id: "abc", label: "text" }] },
    ]);
  });
});
