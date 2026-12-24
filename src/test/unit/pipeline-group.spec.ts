import { expect } from "chai";

import { DIALECTS } from "../../dialect";
import { Compile, CompiledRelation, Other, Root } from "./pipeline-fixture";

const FROM_PEOPLE =
  "FROM `directory__people` AS `t0` WHERE (`t0`.`_instance` = ?)";

describe("the group stage", () => {
  it("groups by the declared column and selects it as the group value", () => {
    expect(
      Compile(
        Root().group("name", (stream, name) => ({ name, n: stream.count() })),
      ),
    ).to.deep.equal({
      sql: `SELECT JSON_OBJECT('name', CAST(JSON_QUOTE(MIN(\`t0\`.\`name\`)) AS JSON), 'n', CAST(CAST(COUNT((CASE WHEN (\`t0\`.\`name\` <=> \`t0\`.\`name\`) THEN 1 END)) AS DOUBLE) AS JSON)) AS \`value\` ${FROM_PEOPLE} GROUP BY \`t0\`.\`name\``,
      args: [""],
    });
  });

  it("groups by every part of a compound index, in its order, and hands the mapper a document of them", () => {
    const sql = Compile(
      Root().group("byAgeActive", (stream, group) => ({ group })),
    ).sql;
    expect(sql).to.include(
      "JSON_OBJECT('age', CAST(MIN((`t0`.`age` + 0e0)) AS JSON), 'isActive', CAST((MIN(`t0`.`isActive`)) <> 0 AS JSON))",
    );
    expect(sql).to.match(/GROUP BY `t0`\.`age`, `t0`\.`isActive`$/);
  });

  it("yields one row per group, so a count after it counts the groups", () => {
    const relation = CompiledRelation(
      Root().group("name", (stream, name) => ({ name })),
    );
    expect(relation.single).to.equal(false);
    expect(
      Compile(
        Root()
          .group("name", (stream, name) => ({ name }))
          .count(),
      ).sql,
    ).to.match(
      /^SELECT CAST\(COUNT\(\*\) AS DOUBLE\) AS `value` FROM \(SELECT /,
    );
  });

  it("drops the order ahead of it in the select that groups, since an order term beside a GROUP BY is no group's", () => {
    const sql = Compile(
      Root()
        .orderBy("age")
        .group("name", (stream, name) => ({ name })),
    ).sql;
    expect(sql).to.include(`${FROM_PEOPLE} GROUP BY \`t0\`.\`name\``);
    expect(sql).to.not.include("ORDER BY");
  });
});

describe("the derived table a group reads a mapped record from", () => {
  const Reduced = () =>
    Root()
      .map((row) => ({ name: row.key("name"), next: row.key("age").add(1) }))
      .group("name", (rows) => [rows.min("next"), rows.max("next")]);

  it("is left to the engine when every member is a column", () => {
    const query = Root()
      .map((row) => ({ name: row.key("name"), age: row.key("age") }))
      .group("name", (rows) => rows.sum("age"));
    const { sql } = Compile(query, DIALECTS.postgres);
    expect(sql).to.match(/GROUP BY `t1`\.`c0`$/);
    expect(sql).to.not.include("OFFSET");
  });

  it("is fenced on PostgreSQL when a member is computed, so several aggregates compute it once", () => {
    expect(Compile(Reduced(), DIALECTS.postgres).sql).to.match(
      /OFFSET 0\) AS `t1` GROUP BY/,
    );
  });

  it("is fenced on MariaDB, which stores it, only for a member that runs a query", () => {
    const queried = Root()
      .map((row) => ({ name: row.key("name"), others: Other().count() }))
      .group("name", (rows) => [rows.min("others"), rows.max("others")]);
    const bounds = [Reduced(), queried].map(
      (query) => Compile(query, DIALECTS.mariadb).sql.match(/LIMIT/g)?.length,
    );
    expect(bounds).to.deep.equal([undefined, 1]);
  });
});

describe("a group after a map, whose mapper collects its rows", () => {
  const Mapped = () => Root().map((row) => ({ age: row.key("age") }));
  const DOCUMENT_ROWS = "FROM (SELECT JSON_OBJECT('age'";

  it("reads the documents, which keeps the order of the rows it collects", () => {
    const query = Mapped().group("age", (rows, age) => ({
      age,
      nested: [rows.map((row) => row.key("age"))],
    }));
    expect(Compile(query).sql).to.include(DOCUMENT_ROWS);
  });

  it("reads the members when the rows are deduped, since that sorts them", () => {
    const query = Mapped().group("age", (rows) => rows.distinct("age"));
    expect(Compile(query).sql).to.not.include(DOCUMENT_ROWS);
  });
});

describe("a group's sub-stream", () => {
  it("counts rows after a map, skipping none the map yields as null", () => {
    const sql = Compile(
      Root().group("name", (stream) => ({
        n: stream.map((row) => row.key("nickname")).count(),
      })),
    ).sql;
    expect(sql).to.include(
      "'n', CAST(CAST(COUNT((CASE WHEN (`t0`.`name` <=> `t0`.`name`) THEN 1 END)) AS DOUBLE) AS JSON)",
    );
  });

  it("counts the values a pending distinct chose rather than the rows", () => {
    expect(
      Compile(
        Root().group("name", (stream) => ({
          n: stream.distinct("age").count(),
        })),
      ).sql,
    ).to.include("COUNT(DISTINCT (`t0`.`age` + 0e0))");
  });

  it("adds up a group's declared column as the whole-stream sum does", () => {
    const inGroup = Compile(
      Root().group("name", (stream) => ({ total: stream.sum("age") })),
    ).sql;
    expect(inGroup).to.include("CAST(COALESCE(SUM(`t0`.`age`), 0) AS DOUBLE)");
  });

  it("adds up the distinct values once a distinct is pending", () => {
    expect(
      Compile(
        Root().group("name", (stream) => ({
          total: stream.distinct("age").sum(),
        })),
      ).sql,
    ).to.include("SUM(DISTINCT `t0`.`age`)");
  });

  it("collects a stream it did not reduce into a JSON array, deduplicated by a distinct", () => {
    const relation = CompiledRelation(
      Root().group("name", (stream) => ({ ages: stream.distinct("age") })),
    );
    expect(relation.projection?.type).to.deep.equal({
      kind: "json",
      keys: { ages: { kind: "array", elem: { kind: "float" } } },
    });
    const sql = Compile(
      Root().group("name", (stream) => ({ ages: stream.distinct("age") })),
    ).sql;
    expect(sql).to.include(
      "JSON_OBJECTAGG(LPAD(`t2`.`_row`, 20, '0'), CAST((`t0`.`age` + 0e0) AS JSON))",
    );
    expect(sql).to.include(
      "LEFT JOIN (SELECT `t1`.`value` AS `value`, ROW_NUMBER() OVER () AS `_row` FROM (SELECT DISTINCT CAST((`t0`.`age` + 0e0) AS JSON) AS `value` FROM `directory__people` AS `t0` WHERE (`t0`.`_instance` = ?)) AS `t1`) AS `t2` ON (`t2`.`value` <=> CAST((`t0`.`age` + 0e0) AS JSON))",
    );
  });

  it("refuses a stage it cannot take, naming the stage and the position", () => {
    expect(() =>
      Compile(Root().group("name", (stream) => ({ kept: stream.slice(0, 2) }))),
    ).to.throw(
      "The 'slice' stage cannot appear in a group's sub-stream, though it is legal on the query outside the group",
    );
  });

  it("refuses a filter after a distinct, whose dedup only the terminal spells", () => {
    expect(() =>
      Compile(
        Root().group("name", (stream) => ({
          kept: stream.distinct("age").filter((age) => age.gt(1)),
        })),
      ),
    ).to.throw(
      "The 'filter' stage cannot follow a 'distinct' in a group's sub-stream: filter the rows first",
    );
  });
});
