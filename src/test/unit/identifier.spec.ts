import { expect } from "chai";

import { DIALECTS } from "../../dialect";
import { KeyColumnsIn } from "../../implementations/database/value-key";

const NAMES = DIALECTS.mysql.names;
const KeyColumnName = KeyColumnsIn(DIALECTS.mysql).name;

const LONG = "a".repeat(100);

describe("MySQL's fit", () => {
  it("passes a name that fits through untouched", () => {
    expect(NAMES.fit("orders")).to.equal("orders");
    expect(NAMES.fit("a".repeat(64))).to.equal("a".repeat(64));
  });

  it("cuts a name that does not fit to 55 characters and a digest", () => {
    const out = NAMES.fit(LONG);
    expect(out).to.have.length(64);
    expect(out.slice(0, 55)).to.equal("a".repeat(55));
    expect(out.slice(55)).to.match(/^_[0-9a-f]{8}$/);
  });

  it("is deterministic and distinguishes near-identical names", () => {
    expect(NAMES.fit(LONG)).to.equal(NAMES.fit(LONG));
    expect(NAMES.fit(LONG)).to.not.equal(NAMES.fit(`${LONG}b`));
  });

  it("counts characters, as MySQL does, not bytes", () => {
    expect(NAMES.fit("é".repeat(64))).to.equal("é".repeat(64));
    expect(Array.from(NAMES.fit("é".repeat(65)))).to.have.length(64);
  });
});

describe("generated names", () => {
  it("joins the prefix, the schema id and the table id into the table name", () => {
    expect(NAMES.table("app_", "shop", "orders")).to.deep.equal({
      table: "app_shop__orders",
    });
    expect(NAMES.table("", "shop", "orders").table).to.equal("shop__orders");
    expect(NAMES.table("", LONG, "orders").table).to.have.length(64);
  });

  it("names an index after its id, since index names are per table", () => {
    expect(NAMES.index("orders", "customerId")).to.equal("customerId");
    expect(NAMES.twin("orders", "customerId")).to.equal("customerId__g");
  });

  it("moves an index id off the name only the primary key may use", () => {
    expect(NAMES.index("orders", "primary")).to.match(/^primary_[0-9a-f]{8}$/);
    expect(NAMES.index("orders", "PRIMARY")).to.match(/^PRIMARY_[0-9a-f]{8}$/);
    expect(NAMES.index("orders", "primary")).to.not.equal(
      NAMES.index("orders", "PRIMARY"),
    );
  });

  it("names a key column readably, within the limit, and apart for each definition", () => {
    const name = KeyColumnName(["title", "fr"], "definition-1");
    expect(name).to.match(/^__k_title_fr_[0-9a-f]{8}$/);
    expect(KeyColumnName(["title", "fr"], "definition-2")).to.not.equal(name);
    expect(KeyColumnName([LONG, "x.y"], "d")).to.have.length(64);
    expect(KeyColumnName(["a b", "c`d"], "d")).to.match(/^__k_a_b_c_d_/);
  });
});
