import { expect } from "chai";
import { ValueProxy } from "@antelopejs/interface-database";
import { Schema } from "@antelopejs/interface-database/schema";

import { ValueStageTable } from "../value-stage-table";

const table = ValueStageTable("sqlite-match-limit");

/** A pattern whose time doubles with each character, on a text that keeps it for about ten seconds. */
const DOUBLING = "(a+)+$";
const HELD = `${"a".repeat(30)}!`;

/** Far longer than the module lets one statement match for, and far shorter than the pattern takes. */
const PROMPT_MS = 3000;

function Matched(text: string, pattern: string): PromiseLike<boolean[]> {
  return table
    .rows()
    .map(() => ValueProxy.constant(text).match(pattern))
    .run();
}

/** What a request was refused with, and how long it took. */
async function Refused(work: () => PromiseLike<object | number>) {
  const start = performance.now();
  const message = await work().then(() => "answered", String);
  return { message, ms: performance.now() - start };
}

describe("how long SQLite matches a pattern", function () {
  this.timeout(60_000);
  before(() => table.setup());
  after(() => table.teardown());

  it("fails the statement whose pattern takes too long, and goes on with the next", async () => {
    const { message, ms } = await Refused(() => Matched(HELD, DOUBLING));
    expect(message).to.contain("took longer than 1000 ms");
    expect(ms).to.be.below(PROMPT_MS);
    expect(await Matched("aaa", DOUBLING)).to.deep.equal([true]);
  });

  it("counts the time of every row of the statement together, in a read, a cursor and a write", async () => {
    const schema = new Schema<{ texts: { _id: string; text: string } }>(
      "sqlite-match-rows",
      { texts: { fields: { text: "string" }, indexes: {} } },
    );
    const texts = schema.instance().table("texts");
    const slow = " ".repeat(30_000);
    await texts.delete().run();
    await texts
      .insert(Array.from({ length: 60 }, () => ({ text: `${slow}!` })))
      .run();
    const found = () => texts.filter((row) => row.key("text").match("\\s+$"));
    const uses = [
      () => found().run(),
      () => found().cursor().next(),
      () => found().delete().run(),
    ];
    for (const use of uses) {
      const { message, ms } = await Refused(use);
      expect(message).to.contain("took longer than 1000 ms");
      expect(ms).to.be.below(PROMPT_MS);
    }
    expect(await texts.count().run()).to.equal(60);
  });

  it("takes every pattern JavaScript does, however it repeats", async () => {
    const host = `${"sub-domain.".repeat(20)}example`;
    const cases = [
      ["aé@b-c.com", "^[^@\\s]+@([\\w-]+\\.)+[\\w-]{2,4}$", true],
      [host, "^[\\w-]+(\\.[\\w-]+)*$", true],
      [`${host}!`, "^[\\w-]+(\\.[\\w-]+)*$", false],
      ["2026-12-25", "^(?<year>\\d{4})-(?:\\d\\d-?){2}$", true],
      ["abcabc", "^(abc)\\1$", true],
      ["price: 12", "(?<=price: )\\d+(?!\\d)", true],
      ["LINE\nnext", "(?im)^next$", true],
      [`${"word ".repeat(20_000)}end`, "\\bend$", true],
      [`${"word ".repeat(20_000)}end`, "\\w+$", true],
    ] as const;
    for (const [text, pattern, expected] of cases) {
      expect(await Matched(text, pattern), pattern).to.deep.equal([expected]);
    }
  });
});
