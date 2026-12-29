import { expect } from "chai";

import { ident, param, sql, stored } from "../../statement";
import { OwnTables } from "../own-table";
import { Native } from "../sales";
import { Rows, WriteFailure } from "../writes-fixture";

const NATIVES = ["timestamptz", "timestamp", "date"];
const LAST_DATE = "275760-09-13";
const UNREAD = ["infinity", "-infinity", "275760-09-14", "294276-12-31"];
const READ = ["2026-01-01", "0044-03-15 BC", LAST_DATE];

describe("a null written over a date of PostgreSQL that no Date holds", function () {
  this.timeout(60_000);
  const own = OwnTables();
  before(() => own.setup());
  after(() => own.teardown());

  let made = 0;
  async function DateTable(native: string, value: string) {
    const name = `w_unread_${made++}`;
    const rows = await own.make(
      name,
      `id int PRIMARY KEY, "edge at" ${native} NULL, label varchar(20) NULL`,
      { "edge at": "date", label: "string" },
    );
    await own.run(
      `INSERT INTO sales.${name} VALUES (1, '${value}', 'a'), (2, '2026-01-01', 'a')`,
    );
    const row = (await rows().get("1").run()) ?? {};
    const held = async () => {
      const kept = sql`${ident("edge at")} = ${param(value)}::${stored(native)}`;
      const [first, second] = await Native(
        sql`SELECT label, COALESCE(${kept}, false)::text AS kept FROM ${Rows(name)} ORDER BY id`,
      );
      return [first.kept, first.label, second.label];
    };
    return { rows, row, held };
  }

  for (const native of NATIVES) {
    it(`is refused by name in a ${native}, and no row changes`, async () => {
      for (const value of UNREAD) {
        const { rows, row, held } = await DateTable(native, value);
        const one = rows().get("1");
        expect(JSON.stringify(row)).to.contain('"edge at":null');
        const sent = { _id: "1", "edge at": null, label: "b" };
        const writes = {
          "the row as read": () => one.update({ ...row, label: "b" }).run(),
          "the row replaced": () => one.replace({ ...row, label: "b" }).run(),
          "the row through JSON": () => one.replace(sent).run(),
          "a null": () => one.update(sent).run(),
          "a null over every row": () =>
            rows().update({ "edge at": null, label: "b" }).run(),
          "the field left out": () => one.replace({ label: "b" }).run(),
          "an upsert": () => rows().insert(sent, { conflict: "update" }).run(),
          "a replacing upsert": () =>
            rows().insert(sent, { conflict: "replace" }).run(),
          "a replacing upsert without the field": () =>
            rows()
              .insert({ _id: "1", label: "b" }, { conflict: "replace" })
              .run(),
        };
        for (const [written, write] of Object.entries(writes)) {
          const failure = await WriteFailure(async () => {
            await write();
          });
          expect(failure.kind, written).to.equal("invalid");
          expect(failure.fields, written).to.deep.equal(["edge at"]);
          expect(failure.message).to.match(/sales\.w_unread_\d+\.edge at'/);
          expect(await held(), written).to.deep.equal(["true", "a", "a"]);
        }
      }
    });

    it(`is stored over any other ${native}, and over a NULL`, async () => {
      for (const value of READ) {
        const { rows, held } = await DateTable(native, value);
        const cleared = { "edge at": null, label: "b" };
        expect(await rows().update(cleared).run()).to.equal(2);
        expect(await held(), value).to.deep.equal(["false", "b", "b"]);
        const again = { _id: "1", "edge at": null, label: "c" };
        await rows().insert(again, { conflict: "update" }).run();
        expect(await held(), value).to.deep.equal(["false", "c", "b"]);
      }
    });

    it(`leaves other writes over an unread ${native} alone`, async () => {
      const { rows, held } = await DateTable(native, "infinity");
      const one = rows().get("1");
      expect(await one.update({ label: "b" }).run()).to.equal(1);
      expect(await held()).to.deep.equal(["true", "b", "a"]);
      const dated = { "edge at": new Date("2026-02-01"), label: "c" };
      expect(await one.update(dated).run()).to.equal(1);
      expect((await one.run())?.["edge at"]).to.deep.equal(dated["edge at"]);
    });
  }

  it("does not keep a replace from resetting the column to its default", async () => {
    const day = "'2026-03-01'";
    const { rows } = await DateTable(`date DEFAULT ${day}`, "infinity");
    const one = rows().get("1");
    expect(await one.replace({ label: "b" }).run()).to.equal(1);
    const reset = new Date("2026-03-01");
    expect((await one.run())?.["edge at"]).to.deep.equal(reset);
  });
});
