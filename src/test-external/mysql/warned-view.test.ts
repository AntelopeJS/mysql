import { expect } from "chai";
import {
  Schema,
  type SchemaDefinition,
} from "@antelopejs/interface-database/schema";

import { GetDialect, Read } from "../../connection";
import { WaitForSchemaReady } from "../../implementations/database/schema";
import { param, sql } from "../../statement";
import { OwnTables } from "../own-table";

const own = OwnTables();

const SALES = "sales";

const DEFINITION: SchemaDefinition = {
  m_deep_view: { fields: { id: "number", doc: "string" }, indexes: {} },
};

/** Deeper than MySQL and MariaDB 11.8 build. */
const TOO_DEEP = `${"[".repeat(101)}${"]".repeat(101)}`;

function Ending(read: Promise<readonly unknown[]>): Promise<string> {
  return read.then(
    (rows) => `${rows.length} row`,
    (err: unknown) =>
      err instanceof Error && GetDialect().capture.tooDeep(err)
        ? "too deep"
        : String(err),
  );
}

describe("a read of a client's view that calls a JSON function", function () {
  this.timeout(60_000);
  before(() => own.setup());
  after(async () => {
    await own.run("DROP VIEW IF EXISTS sales.m_deep_view");
    await own.teardown();
  });

  it("fails as a statement that calls the function itself does", async () => {
    await own.make(
      "m_deep",
      "id int NOT NULL PRIMARY KEY, doc longtext NOT NULL",
      { id: "number", doc: "string" },
    );
    await own.run(
      `INSERT INTO sales.m_deep VALUES (1, '${TOO_DEEP}')`,
      "CREATE VIEW sales.m_deep_view AS SELECT id, CAST(JSON_EXTRACT(doc, '$') AS CHAR) AS doc FROM sales.m_deep",
    );
    const schema = new Schema<Record<"m_deep_view", { doc: string }>>(
      SALES,
      DEFINITION,
    );
    await WaitForSchemaReady(SALES);
    expect(await Ending(schema.instance().table("m_deep_view").run())).to.equal(
      await Ending(
        Read(sql`SELECT JSON_EXTRACT(${param(TOO_DEEP)}, '$') AS doc`),
      ),
    );
  });
});
