import { expect } from "chai";
import type { StagedObject } from "@antelopejs/interface-database/common";

import { DIALECTS, type Dialect } from "../../dialect";
import { Compile, Other, Root } from "./pipeline-fixture";

/** The statement past the documents it makes, from where it names the other table on. */
function FromProducts(query: StagedObject, dialect: Dialect): string {
  const { sql } = Compile(query, dialect);
  return sql.slice(sql.search(/\S*products\S* AS \S+/));
}

for (const engine of ["postgres", "mysql", "mariadb", "sqlite"] as const) {
  const dialect = DIALECTS[engine];

  const labelled = () =>
    Other().map((product) => ({
      label: product.key("name"),
      double: product.key("price").mul(2),
    }));

  describe(`the projected other side of a query on ${engine}`, () => {
    it("is filtered by the outer row before a nested query projects it", () => {
      const after = Root().map((person) =>
        Other()
          .pluck("name")
          .filter((product) => product.key("name").eq(person.key("name"))),
      );
      const first = Root().map((person) =>
        Other()
          .filter((product) => product.key("name").eq(person.key("name")))
          .pluck("name"),
      );
      expect(Compile(after, dialect)).to.deep.equal(Compile(first, dialect));
    });

    it("is looked up by the column behind the key a record renamed", () => {
      expect(
        FromProducts(Root().lookup(labelled(), "name", "label"), dialect),
      ).to.equal(FromProducts(Root().lookup(Other(), "name", "name"), dialect));
    });

    it("is joined as the table itself, on the column behind the key", () => {
      const plain = Root().joinInner(
        Other(),
        (person, product) => person.key("name").eq(product.key("name")),
        (person) => person.key("_id"),
      );
      const projected = Root().joinInner(
        labelled(),
        (person, product) => person.key("name").eq(product.key("label")),
        (person) => person.key("_id"),
      );
      expect(Compile(projected, dialect)).to.deep.equal(
        Compile(plain, dialect),
      );
    });

    it("is joined as its subselect where a query computes a member, which each read would run again", () => {
      const counted = Other().map((product) => ({
        label: product.key("name"),
        people: Root()
          .filter((person) => person.key("name").eq(product.key("name")))
          .count(),
      }));
      const joined = Root().joinInner(
        counted,
        (person, product) => person.key("name").eq(product.key("label")),
        (_, product) => [product.key("people"), product.key("people")],
      );
      const { sql } = Compile(joined, dialect);
      expect(sql).to.match(/ JOIN \(SELECT .*COUNT\(.*\) AS \S+ ON /);
    });

    if (engine === "postgres" || engine === "mysql") {
      it("is made a document once per row, however often the mapper reads it", () => {
        const joined = Root().join(
          labelled(),
          (person, product) => person.key("name").eq(product.key("label")),
          (_, product) => [product.key("double"), product.key("double")],
        );
        const { sql } = Compile(joined, dialect);
        expect(sql.match(/\bprice\b/g)).to.have.lengthOf(1);
      });
    }
  });
}
