import { expect } from "chai";

import { OnSqlite } from "../test/native-sql";
import { OwnTables } from "./own-table";
import { WriteFailure } from "./writes-fixture";

const own = OwnTables();

const FIELDS = { id: "number", big: "number" } as const;
const COLUMNS = "id int NOT NULL PRIMARY KEY, big bigint";

/** Past every whole number a bigint holds. */
const PAST = 1e19;
/** 2^63, the first whole number past them. */
const FIRST_PAST = 2 ** 63;

const STORED = [
  "-9223372036854775808",
  "-9205000000000000000",
  "0",
  "9205000000000000000",
  "9220000000000000000",
  "9223372036854775807",
];

describe("a number near the ends of an external bigint column", function () {
  this.timeout(60_000);
  let bigs: Awaited<ReturnType<typeof own.make>>;

  before(async () => {
    await own.setup();
    bigs = await own.make("v_bigs", COLUMNS, FIELDS);
    await own.run(
      `INSERT INTO sales.v_bigs VALUES ${STORED.map((big, id) => `(${id}, ${big})`).join(", ")}`,
    );
  });
  after(() => own.teardown());

  for (const [operator, number, ids] of [
    ["gt", 9.21e18, [4, 5]],
    ["ge", 9.22e18, [4, 5]],
    ["lt", 9.21e18, [0, 1, 2, 3]],
    ["le", 9.22e18, [0, 1, 2, 3, 4]],
    ["eq", 9.22e18, [4]],
    ["eq", -FIRST_PAST, [0]],
    ["eq", PAST, []],
    ["gt", PAST, []],
    ["le", PAST, [0, 1, 2, 3, 4, 5]],
    ["lt", -9.21e18, [0]],
    ["gt", -9.21e18, [1, 2, 3, 4, 5]],
    ["lt", -PAST, []],
    ["ge", -PAST, [0, 1, 2, 3, 4, 5]],
  ] as const) {
    it(`compares ${operator} ${number} by its value`, async () => {
      const rows = await bigs()
        .filter((row) => row.key("big")[operator](number))
        .run();
      expect(rows.map((row) => row.id)).to.have.members([...ids]);
    });
  }

  it("refuses a written number past them, naming its field", async function () {
    if (OnSqlite()) {
      this.skip();
    }
    const failure = await WriteFailure(async () => {
      await bigs().insert({ id: 9, big: FIRST_PAST }).run();
    });
    expect(failure.kind).to.equal("invalid");
    expect(failure.fields).to.deep.equal(["big"]);
  });
});
