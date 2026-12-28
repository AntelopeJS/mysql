import { expect } from "chai";

import { DIALECTS } from "../../dialect";
import { Compile, Other, Root } from "./pipeline-fixture";

for (const engine of ["postgres", "mysql"] as const) {
  it(`a sorted page after a lookup and a merge is chosen before its rows are looked up on ${engine}`, () => {
    const page = Root()
      .lookup(Other(), "name", "name")
      .map((person) => person.merge({ rev: "x" }))
      .orderBy("age")
      .slice(0, 5);
    expect(Compile(page, DIALECTS[engine]).sql).to.match(
      /ORDER BY .* LIMIT [^()]*\) AS .t\d+. LEFT JOIN LATERAL/,
    );
  });
}

for (const engine of ["postgres", "mysql", "mariadb", "sqlite"] as const) {
  const dialect = DIALECTS[engine];

  describe(`the stages after a projection on ${engine}`, () => {
    it("filter the rows as the query that filters them first", () => {
      const after = Root()
        .pluck("_id", "name")
        .filter((person) => person.key("name").eq("Ann"));
      const first = Root()
        .filter((person) => person.key("name").eq("Ann"))
        .pluck("_id", "name");
      expect(Compile(after, dialect)).to.deep.equal(Compile(first, dialect));
    });

    it("filter by the field a record renamed, through two projections", () => {
      const after = Root()
        .map((person) => ({ label: person.key("name") }))
        .map((row) => ({ title: row.key("label") }))
        .filter((row) => row.key("title").eq("Ann"));
      const first = Root()
        .filter((person) => person.key("name").eq("Ann"))
        .map((person) => ({ label: person.key("name") }))
        .map((row) => ({ title: row.key("label") }));
      expect(Compile(after, dialect)).to.deep.equal(Compile(first, dialect));
    });

    it("count the rows and make no document of them", () => {
      const merged = Root().map((person) => person.merge({ rev: "x" }));
      expect(Compile(merged.count(), dialect)).to.deep.equal(
        Compile(Root().count(), dialect),
      );
    });

    it("count a page sorted by what a nested query laid", () => {
      const page = Root()
        .map((person) =>
          person.merge({
            named: Other()
              .filter((other) => other.key("name").eq(person.key("name")))
              .count(),
          }),
        )
        .orderBy("named")
        .slice(0, 5);
      if (engine !== "mariadb") {
        const { sql } = Compile(page, dialect);
        expect(sql.match(/\bCOUNT\(/g)).to.have.lengthOf(1);
      }
      expect(Compile(page.count(), dialect).sql).to.match(/\bLIMIT\b/);
    });

    it("sort a page by a merged member in the select that merges its rows", () => {
      const page = Root()
        .map((person) => person.merge({ next: person.key("age").add(1) }))
        .orderBy("next")
        .slice(0, 5);
      const { sql } = Compile(page, dialect);
      expect(sql.match(/directory__people|"people"/g)).to.have.lengthOf(1);
      expect(sql.match(/\bORDER BY\b/g)).to.have.lengthOf(1);
      expect(sql).to.not.match(/\bORDER BY\b.*\bvalue\b/);
    });
  });
}
