import { AsyncLocalStorage } from "node:async_hooks";
import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

import { Statements } from "../diagnostics";
import { sql } from "../statement";
import { Read } from "../connection";
import { InTransaction } from "../implementations/database/transaction";

const INSTANCE = "one";
const SECRET = "caller data";

interface Note {
  _id: string;
  label: string;
}

const schema = new Schema<{ notes: Note }>("statement-diagnostics", {
  notes: { fields: { label: "string" }, indexes: {} },
});

const Notes = () => schema.instance(INSTANCE).table("notes");

describe("the statement diagnostics channel", function () {
  this.timeout(30_000);

  const caller = new AsyncLocalStorage<string[]>();
  const record = {
    start: ({ text }: { text: string }) => caller.getStore()?.push(text),
    end: () => undefined,
    asyncStart: () => undefined,
    asyncEnd: () => caller.getStore()?.push("answered"),
    error: () => caller.getStore()?.push("refused"),
  };

  async function PublishedBy<T>(work: () => Promise<T>): Promise<string[]> {
    const published: string[] = [];
    await Promise.allSettled([caller.run(published, work)]);
    return published;
  }

  before(async () => {
    await schema.createInstance(INSTANCE).run();
    Statements.subscribe(record);
  });

  after(async () => {
    Statements.unsubscribe(record);
    await schema.destroyInstance(INSTANCE).run();
  });

  it("publishes a query's statement in its caller's context, without the caller's data", async () => {
    const [read, answered, ...rest] = await PublishedBy(() =>
      Notes()
        .filter((row) => row.key("label").eq(SECRET))
        .run(),
    );
    expect(read).to.match(/^SELECT .*notes/s);
    expect(read).not.to.include(SECRET);
    expect(answered).to.equal("answered");
    expect(rest).to.deep.equal([]);
  });

  it("publishes the statements of a transaction and its commit", async () => {
    const published = await PublishedBy(() =>
      InTransaction((connection) => connection.read(sql`SELECT 1 AS one`)),
    );
    expect(published).to.deep.equal([
      "SELECT 1 AS one",
      "answered",
      "COMMIT",
      "answered",
    ]);
  });

  it("publishes a refused statement as an error", async () => {
    const published = await PublishedBy(() =>
      Read(sql`SELECT missing FROM nowhere`),
    );
    expect(published).to.deep.equal([
      "SELECT missing FROM nowhere",
      "refused",
      "answered",
    ]);
  });
});
