import { expect } from "chai";
import type { Query } from "@antelopejs/interface-database";
import {
  CROSS_INSTANCE,
  type InstanceId,
  Schema,
} from "@antelopejs/interface-database/schema";

import { type Sql, int, sql } from "../../statement";
import { AcquireConnection, type HeldConnection } from "../../connection";
import { WaitForIndexes } from "../../implementations/database/schema";
import { Compiled, CompiledWrite } from "../compiled";
import { RowsReadByWrite, RunsOfKeySelection } from "../plans";
import { Analyze, Run, StoredTable } from "../tables";

interface Event {
  _id: string;
  at?: Date;
  status?: string;
  n?: number;
}

const SCHEMA_ID = "write-plans";
const START = Date.UTC(2026, 0, 1);

const schema = new Schema<{ events: Event }>(SCHEMA_ID, {
  events: {
    fields: { at: "date", status: "string", n: "number" },
    indexes: { at: { crossInstance: true }, status: {} },
  },
});
const events = (instance: InstanceId) =>
  schema.instance(instance).table("events");
type Events = ReturnType<typeof events>;
type Selection = ReturnType<Events["filter"]>;

/** Adds rows `from` to `to` less one, each a second after the last, in the instance an expression of `k` names. */
function Seed(
  instance: Sql,
  status: Sql,
  from: number,
  to: number,
  held?: HeldConnection,
) {
  return Run(
    sql`INSERT INTO ${StoredTable(SCHEMA_ID, "events")} (_instance, _id, at, status, n) SELECT ${instance}, md5(k::text), to_timestamp(${int(START / 1000)} + k), ${status}, k FROM generate_series(${int(from)}, ${int(to - 1)}) AS k`,
    held,
  );
}

const WRITES = {
  delete: (rows) => rows.delete(),
  update: (rows) => rows.update({ n: -1 }),
} satisfies Record<string, (rows: Selection) => Query<number>>;

/** A write reads each row of its range a few times at most, and a scan of an instance reads far more. */
const MOST_READ = 4000;

/** How long a write of rows the statistics do not know of may take. */
const LIMIT_MS = 20_000;

async function Limited(statement: Sql): Promise<number> {
  const held = await AcquireConnection();
  try {
    await held.apply(sql`SET statement_timeout = ${int(LIMIT_MS)}`);
    return await held.write(statement);
  } finally {
    await held.apply(sql`RESET statement_timeout`);
    held.release();
  }
}

describe("the plan of a write of a few rows", function () {
  this.timeout(60_000);

  const ROWS = 60_000;
  const WRITTEN = 1000;
  let written = 0;

  function Range(rows: Events, count: number): Selection {
    const from = new Date(START + written * 1000);
    written += count;
    const to = new Date(START + written * 1000);
    return rows.filter((row) =>
      row.key("at").ge(from).and(row.key("at").lt(to)),
    );
  }

  before(async () => {
    await WaitForIndexes(SCHEMA_ID);
    await Seed(sql`'i' || k % 2`, sql`'old'`, 0, ROWS);
    await Analyze(SCHEMA_ID, "events");
  });

  after(() => events(CROSS_INSTANCE).delete().run());

  const SELECTIONS = {
    "a range of one instance": () => Range(events("i0"), 2 * WRITTEN),
    "a range of every instance": () => Range(events(CROSS_INSTANCE), WRITTEN),
    "a bounded range of one instance": () =>
      Range(events("i0"), 3 * WRITTEN).slice(0, WRITTEN),
  };

  for (const [selection, Selected] of Object.entries(SELECTIONS)) {
    for (const [name, Write] of Object.entries(WRITES)) {
      it(`reads none of the rows it keeps, in ${name} of ${selection}`, async () => {
        const { statement } = CompiledWrite(Write(Selected()));
        expect(await RowsReadByWrite(statement)).to.be.at.most(MOST_READ);
      });

      it(`reads none of the rows it keeps as it runs again, in ${name} of ${selection}`, async () => {
        const { again } = CompiledWrite(Write(Selected()));
        expect(await RowsReadByWrite(again?.() ?? sql``)).to.be.at.most(
          MOST_READ,
        );
      });
    }
  }
});

describe("a table vacuumed while the insert that refills it is open", function () {
  this.timeout(60_000);

  const ROWS = 300;
  const WRITTEN = 30;
  const stored = StoredTable(SCHEMA_ID, "events");

  const Selected = () =>
    events("i0")
      .orderBy("at")
      .slice(0, events("i0").count())
      .filter((row) => row.key("n").lt(WRITTEN));

  const Page = () =>
    events("i0")
      .filter((row) => row.key("n").lt(WRITTEN))
      .orderBy("at")
      .slice(0, WRITTEN);

  const ONE_SCAN_PER_WRITTEN_ROW = ROWS * WRITTEN;

  before(async () => {
    await WaitForIndexes(SCHEMA_ID);
    await Run(sql`ALTER TABLE ${stored} SET (autovacuum_enabled = false)`);
  });

  after(() => events(CROSS_INSTANCE).delete().run());

  beforeEach(async () => {
    await Run(sql`TRUNCATE ${stored}`);
    await Seed(sql`'i0'`, sql`'old'`, 0, ROWS);
    await Run(sql`DELETE FROM ${stored}`);
    const refill = await AcquireConnection();
    try {
      await refill.begin("session");
      await Seed(sql`'i0'`, sql`'old'`, 0, ROWS, refill);
      await Run(sql`VACUUM ANALYZE ${stored}`);
      await refill.commit();
    } finally {
      refill.release();
    }
  });

  for (const [name, Write] of Object.entries(WRITES)) {
    it(`selects its keys once, in ${name} by a computed bound and a filter`, async () => {
      const { statement } = CompiledWrite(Write(Selected()));
      expect(await RunsOfKeySelection(statement)).to.equal(1);
    });

    it(`selects its keys once as it runs again, in ${name} by a computed bound and a filter`, async () => {
      const { again } = CompiledWrite(Write(Selected()));
      expect(await RunsOfKeySelection(again?.() ?? sql``)).to.equal(1);
    });

    it(`chooses the page once, in ${name} by a filter, a sort and a bound`, async () => {
      const { statement } = CompiledWrite(Write(Page()));
      expect(await RowsReadByWrite(statement)).to.be.at.most(
        ONE_SCAN_PER_WRITTEN_ROW,
      );
    });

    it(`chooses the page once as it runs again, in ${name} by a filter, a sort and a bound`, async () => {
      const { again } = CompiledWrite(Write(Page()));
      expect(await RowsReadByWrite(again?.() ?? sql``)).to.be.at.most(
        ONE_SCAN_PER_WRITTEN_ROW,
      );
    });
  }

  it("chooses the page once, in a read by a filter, a sort and a bound", async () => {
    expect(await RowsReadByWrite(Compiled(Page()))).to.be.at.most(
      ONE_SCAN_PER_WRITTEN_ROW,
    );
  });
});

describe("a write of an instance filled since the last ANALYZE, which counted a row in each", function () {
  this.timeout(60_000);

  const ROWS = 3000;
  const stored = StoredTable(SCHEMA_ID, "events");

  const Old = () => events("new").filter((row) => row.key("status").eq("old"));
  const SELECTIONS = {
    "a bound": () => events("new").slice(0, ROWS),
    "a filter and a bound": () => Old().slice(0, ROWS),
    "a bound and a filter": () =>
      events("new")
        .slice(0, ROWS)
        .filter((row) => row.key("status").eq("old")),
    "a bound over every instance": () =>
      events(CROSS_INSTANCE)
        .filter((row) => row.key("status").eq("old"))
        .slice(0, ROWS),
  };

  before(async () => {
    await WaitForIndexes(SCHEMA_ID);
    await Run(sql`ALTER TABLE ${stored} SET (autovacuum_enabled = false)`);
  });

  after(() => events(CROSS_INSTANCE).delete().run());

  beforeEach(async () => {
    await Run(sql`TRUNCATE ${stored}`);
    await Seed(sql`'i' || k`, sql`'new'`, 0, ROWS);
    await Analyze(SCHEMA_ID, "events");
    await Seed(sql`'new'`, sql`'old'`, ROWS, 2 * ROWS);
  });

  for (const [selection, Selected] of Object.entries(SELECTIONS)) {
    for (const [name, Write] of Object.entries(WRITES)) {
      it(`reads each row once, in ${name} by ${selection}`, async () => {
        const { statement } = CompiledWrite(Write(Selected()));
        expect(await RowsReadByWrite(statement)).to.be.at.most(2 * ROWS);
      });

      it(`reads each row once as it runs again, in ${name} by ${selection}`, async () => {
        const { again } = CompiledWrite(Write(Selected()));
        expect(await RowsReadByWrite(again?.() ?? sql``)).to.be.at.most(
          2 * ROWS,
        );
      });
    }
  }
});

describe("a write of rows added since the last ANALYZE", function () {
  this.timeout(60_000);

  const ROWS = 100_000;

  const Old = () => events("new").filter((row) => row.key("status").eq("old"));
  const SELECTIONS = {
    "a filter": Old,
    "a filter and a bound": () => Old().slice(0, ROWS),
  };

  before(async () => {
    await WaitForIndexes(SCHEMA_ID);
    await Run(
      sql`ALTER TABLE ${StoredTable(SCHEMA_ID, "events")} SET (autovacuum_enabled = false)`,
    );
  });

  after(() => events(CROSS_INSTANCE).delete().run());

  beforeEach(async () => {
    await Run(sql`TRUNCATE ${StoredTable(SCHEMA_ID, "events")}`);
    await Seed(sql`'i' || k % 5`, sql`'new'`, 0, ROWS / 2);
    await Analyze(SCHEMA_ID, "events");
    await Seed(sql`'new'`, sql`'old'`, ROWS, 2 * ROWS);
  });

  for (const [selection, Selected] of Object.entries(SELECTIONS)) {
    for (const [name, Write] of Object.entries(WRITES)) {
      it(`ends, in ${name} by ${selection}`, async () => {
        const { statement } = CompiledWrite(Write(Selected()));
        expect(await Limited(statement)).to.equal(ROWS);
      });

      it(`ends as it runs again, in ${name} by ${selection}`, async () => {
        const { again } = CompiledWrite(Write(Selected()));
        expect(await Limited(again?.() ?? sql``)).to.equal(ROWS);
      });
    }
  }
});
