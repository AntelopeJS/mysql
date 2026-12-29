import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

interface Doc {
  _id: string;
  divisor: number;
  nums: number[];
  quotients: number[];
}

const schema = new Schema<{ items: Doc }>("computed_numbers", {
  items: {
    fields: { divisor: "number", nums: "number[]", quotients: "number[]" },
    indexes: {},
  },
});
const Items = () => schema.instance("one").table("items");

const NUMERATORS = Array.from({ length: 300 }, (_, at) => at - 20);
/**
 * Divisors whose quotients JavaScript writes with 16 and 17 digits, with a few decimals, as prices
 * are, with an exponent, and as whole numbers past 2^53.
 */
const DIVISORS = [3, 7, 100, 0.007, 1e7, 3e6, 1e-17, 3e-18];

const ROWS = DIVISORS.map((divisor) => ({
  _id: String(divisor),
  divisor,
  nums: NUMERATORS,
  quotients: NUMERATORS.map((number) => number / divisor),
}));

describe("a list of numbers the query computes", function () {
  this.timeout(60_000);

  before(async () => {
    await schema.createInstance("one").run();
    await Items().insert(ROWS).run();
  });

  after(() => schema.destroyInstance("one").run());

  for (const { _id, divisor, quotients } of ROWS) {
    it(`equals the same constant list and the same stored one, divided by ${divisor}`, async () => {
      const [read] = await Items()
        .filter((row) => row.key("_id").eq(_id))
        .map((row) => {
          const computed = row
            .key("nums")
            .map((number) => number.div(row.key("divisor")));
          return {
            computed,
            constant: computed.eq(quotients),
            stored: computed.eq(row.key("quotients")),
          };
        })
        .run();
      expect(read.computed).to.deep.equal(quotients.map((one) => one + 0));
      expect(read).to.include({ constant: true, stored: true });
    });
  }
});
