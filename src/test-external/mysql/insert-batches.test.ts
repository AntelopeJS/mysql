import { expect } from "chai";

import { stored } from "../../statement";
import { OwnTables } from "../own-table";
import { Received } from "../received";
import { Native } from "../sales";
import { Failure, WriteFailure } from "../writes-fixture";

const own = OwnTables();

const NUMBERED = "id int AUTO_INCREMENT PRIMARY KEY, v int";
const NUMBERED_FIELDS = { id: "number", v: "number" } as const;

/** The `_id` the table's rows hold for each `v`, in the order of the `v`s asked for. */
async function HeldFor(name: string, values: number[]): Promise<string[]> {
  const rows = await Native(stored(`SELECT id, v FROM sales.${name}`));
  return values.map((v) => String(rows.find((row) => Number(row.v) === v)?.id));
}

describe("an external insert of several documents", function () {
  this.timeout(60_000);
  before(() => own.setup());
  after(() => own.teardown());

  it("sends as many statements as an insert of one, where the server generates the keys", async () => {
    const table = await own.make("b_numbered", NUMBERED, NUMBERED_FIELDS);
    const values = Array.from({ length: 100 }, (_, v) => v + 1);
    const one = await Received(() => table().insert({ v: 0 }).run());
    const several = await Received(() =>
      table()
        .insert(values.map((v) => ({ v })))
        .run(),
    );
    expect(several.sets).to.have.length(one.sets.length);
    expect(several.answer).to.deep.equal(await HeldFor("b_numbered", values));
  });

  it("sends as many statements as an insert of one, where the documents give their keys", async () => {
    const table = await own.make(
      "b_given",
      "code varchar(10) PRIMARY KEY, v int",
      { code: "string", v: "number" },
    );
    const codes = Array.from({ length: 100 }, (_, v) => `c${(v * 37) % 101}`);
    const one = await Received(() =>
      table().insert({ code: "one", v: 0 }).run(),
    );
    const several = await Received(() =>
      table()
        .insert(codes.map((code, v) => ({ code, v })))
        .run(),
    );
    expect(several.sets).to.have.length(one.sets.length);
    expect(several.answer).to.deep.equal(codes);
  });

  it("leaves no prepared statement on the server for each size of a large batch, stored or refused", async () => {
    const table = await own.make("b_sizes", NUMBERED, NUMBERED_FIELDS);
    const prepared = async () => {
      const [status] = await Native(
        stored("SHOW GLOBAL STATUS LIKE 'Prepared_stmt_count'"),
      );
      return Number(status.Value);
    };
    const documents = (count: number) =>
      Array.from({ length: count }, (_, v) => ({ v }));
    await table().insert(documents(100)).run();
    const before = await prepared();
    for (let count = 101; count <= 120; count++) {
      await table().insert(documents(count)).run();
      const taken = documents(count).map(({ v }) => ({ id: 1, v }));
      const failure = await WriteFailure(async () => {
        await table().insert(taken).run();
      });
      expect(failure.kind).to.equal("duplicate");
    }
    expect((await prepared()) - before).to.be.below(5);
  });

  it("leaves each document the defaults of the columns it does not name", async () => {
    const table = await own.make(
      "b_uneven",
      "id int AUTO_INCREMENT PRIMARY KEY, v int, n int DEFAULT 7, m int DEFAULT 8",
      { ...NUMBERED_FIELDS, n: "number", m: "number" },
    );
    const ids = await table()
      .insert([
        { v: 1, n: 1 },
        { v: 2, m: 2 },
        { v: 3, n: null },
      ])
      .run();
    expect(ids).to.deep.equal(await HeldFor("b_uneven", [1, 2, 3]));
    const rows = await table().orderBy("v").run();
    expect(rows.map((row) => [row.n ?? null, row.m])).to.deep.equal([
      [1, 8],
      [7, 2],
      [null, 8],
    ]);
  });

  it("stores none of them when one in the middle takes a key that is taken", async () => {
    const table = await own.make("b_taken", NUMBERED, NUMBERED_FIELDS);
    await table().insert({ id: 5, v: 0 }).run();
    const failure = await WriteFailure(async () => {
      await table()
        .insert([{ v: 1 }, { id: 4, v: 2 }, { id: 5, v: 3 }, { id: 6, v: 4 }])
        .run();
    });
    expect(failure.kind).to.equal("duplicate");
    expect(failure.constraint).to.equal("PRIMARY");
    expect((await table().run()).map((row) => row.v)).to.deep.equal([0]);
  });

  it("answers the number the server gives a key of 0", async () => {
    const table = await own.make("b_zero", NUMBERED, NUMBERED_FIELDS);
    const ids = await table()
      .insert([
        { id: 5, v: 1 },
        { id: 0, v: 2 },
        { id: 90, v: 3 },
      ])
      .run();
    expect(ids).to.deep.equal(await HeldFor("b_zero", [1, 2, 3]));
    expect(await table().count().run()).to.equal(3);
  });

  it("stores once what comes before a refused document, on an engine that rolls nothing back", async () => {
    const table = await own.make(
      "b_refused",
      NUMBERED,
      NUMBERED_FIELDS,
      "ENGINE = MyISAM",
    );
    await own.run(
      "CREATE TRIGGER sales.b_refusing BEFORE INSERT ON sales.b_refused FOR EACH ROW IF NEW.v = 2 THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'no two'; END IF",
    );
    const failure = await Failure(async () => {
      await table()
        .insert([{ v: 1 }, { v: 2 }, { v: 3 }])
        .run();
    });
    expect(failure.message).to.contain("no two");
    expect((await table().run()).map((row) => row.v)).to.deep.equal([1]);
  });
});
