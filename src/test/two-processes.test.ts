import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { expect } from "chai";

import { GetOptions } from "../config";
import { WaitForSchemaReady } from "../implementations/database/schema";
import { IsInMemory } from "./sqlite/file";
import { Delivered } from "./watch";
import {
  COUNTED,
  Counters,
  Rows,
  SCHEMA_ID,
  type Written,
} from "./written-schema";

const WRITERS = ["left", "right"];
const WRITES = 300;
const CHILD = path.join(__dirname, "writing-child.js");

/** Runs one writing process to its end, and answers what it wrote on stderr. */
async function Write(writer: string): Promise<string> {
  const { stderr } = await promisify(execFile)(process.execPath, [
    CHILD,
    GetOptions().url,
    writer,
    String(WRITES),
  ]);
  return stderr;
}

/** The numbers of the rows a writer inserted, in the order the feed delivered them. */
function DeliveredFrom(writer: string, delivered: readonly Written[]) {
  return delivered.filter((row) => row.writer === writer).map((row) => row.n);
}

describe("two processes that write one database at once", function () {
  this.timeout(60_000);

  before(async function () {
    if (IsInMemory()) {
      this.skip();
    }
    await WaitForSchemaReady(SCHEMA_ID);
    await Counters().insert({ _id: COUNTED, n: 0 }).run();
  });

  it("lose no write, meet no error, and a feed of a third delivers every row once, each writer's in the order it wrote them", async () => {
    const feed = Rows().changes().cursor();
    const first = feed.next();
    await Rows().insert({ _id: "opening", writer: "test", n: 0 }).run();
    const writing = Promise.all(WRITERS.map(Write));
    const delivered: Written[] = [];
    for (let next = first; ; next = feed.next()) {
      const { newValue } = await Delivered(next);
      if (newValue && newValue._id !== "opening") {
        delivered.push(newValue);
      }
      if (delivered.length === WRITERS.length * WRITES) {
        break;
      }
    }
    await feed.return();

    expect(await writing).to.deep.equal(WRITERS.map(() => ""));
    expect(await Counters().get(COUNTED).run()).to.deep.equal({
      _id: COUNTED,
      n: WRITERS.length * WRITES,
    });
    const inserted = Array.from({ length: WRITES }, (_, n) => n);
    for (const writer of WRITERS) {
      expect(DeliveredFrom(writer, delivered)).to.deep.equal(inserted);
    }
  });
});
