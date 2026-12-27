import { expect } from "chai";

import { DIALECTS } from "../../dialect";
import {
  Bind as BindAs,
  Settled,
  ident,
  int,
  join,
  lit,
  param,
  sql,
  throughIndex,
} from "../../statement";
import { Bind } from "../bind";

describe("Bind", () => {
  it("turns every value into a `?` and an argument, in textual order", () => {
    const left = param("a");
    const right = param(2);
    const bound = Bind(sql`SELECT ${right}, ${left}`);
    expect(bound).to.deep.equal({ sql: "SELECT ?, ?", args: [2, "a"] });
  });

  it("gives a repeated fragment one argument per occurrence", () => {
    const guarded = sql`(${param("x")} IS NULL OR ${param("y")} = 1)`;
    const bound = Bind(sql`${guarded} AND ${param(3)} AND ${guarded}`);
    expect(bound.sql).to.equal(
      "(? IS NULL OR ? = 1) AND ? AND (? IS NULL OR ? = 1)",
    );
    expect(bound.args).to.deep.equal(["x", "y", 3, "x", "y"]);
  });

  it("leaves a `?` inside a literal as text, not as a placeholder", () => {
    const bound = Bind(sql`SELECT ${lit("a?b")}, ${param(null)}`);
    expect(bound).to.deep.equal({ sql: "SELECT 'a?b', ?", args: [null] });
  });
});

describe("a settled fragment", () => {
  it("is still written without an index the server does not have", () => {
    const { spelling } = DIALECTS.mysql;
    const page = sql`SELECT ${param(1)}${throughIndex(sql` FORCE INDEX (i)`, sql``)} LIMIT ${param(2)}`;
    const settled = Settled(page, spelling);
    expect(BindAs(settled, spelling)).to.deep.equal({
      sql: "SELECT ? FORCE INDEX (i) LIMIT ?",
      args: [1, 2],
    });
    expect(BindAs(settled, spelling, true)).to.deep.equal({
      sql: "SELECT ? LIMIT ?",
      args: [1, 2],
    });
  });
});

describe("ident", () => {
  it("quotes with backticks and doubles a backtick inside the name", () => {
    expect(Bind(ident("we`ird")).sql).to.equal("`we``ird`");
    expect(Bind(ident("my-schema.tbl")).sql).to.equal("`my-schema.tbl`");
  });

  it("refuses a NUL rather than truncating the statement", () => {
    expect(() => ident("a\0b")).to.throw(/NUL/);
  });

  it("accepts 64 characters and refuses 65, counting characters rather than bytes", () => {
    expect(Bind(ident("é".repeat(64))).sql).to.equal(`\`${"é".repeat(64)}\``);
    expect(() => Bind(ident("a".repeat(65)))).to.throw(/65 characters/);
  });
});

describe("lit", () => {
  it("doubles single quotes", () => {
    expect(Bind(lit("o'brien")).sql).to.equal("'o''brien'");
  });

  it("escapes backslashes, which the pinned sql_mode reads as escapes", () => {
    expect(Bind(lit("a\\")).sql).to.equal("'a\\\\'");
    expect(Bind(lit("a\\'b")).sql).to.equal("'a\\\\''b'");
  });

  it("refuses a NUL", () => {
    expect(() => lit("a\0b")).to.throw(/NUL/);
  });
});

describe("int", () => {
  it("writes a safe integer and refuses anything else", () => {
    expect(Bind(sql`LIMIT ${int(1000)}`).sql).to.equal("LIMIT 1000");
    expect(() => int(1.5)).to.throw(/safe integer/);
    expect(() => int(Number.NaN)).to.throw(/safe integer/);
  });
});

describe("join", () => {
  it("separates fragments and keeps their values in order", () => {
    const bound = Bind(join([param(1), ident("c"), param(2)], sql`, `));
    expect(bound).to.deep.equal({ sql: "?, `c`, ?", args: [1, 2] });
  });

  it("joins nothing into empty text", () => {
    expect(Bind(join([], sql`, `))).to.deep.equal({ sql: "", args: [] });
  });
});

describe("a statement as PostgreSQL spells it", () => {
  const { spelling } = DIALECTS.postgres;

  it("numbers its arguments, and binds one it repeats once", () => {
    const guarded = sql`(${param("x")} IS NULL OR ${param("y")} = 1)`;
    expect(Bind(sql`${guarded} AND ${guarded}`, spelling)).to.deep.equal({
      sql: "($1 IS NULL OR $2 = 1) AND ($1 IS NULL OR $2 = 1)",
      args: ["x", "y"],
    });
  });

  it("quotes a name with double quotes, up to 63 bytes", () => {
    expect(Bind(ident('we"ird'), spelling).sql).to.equal('"we""ird"');
    expect(() => Bind(ident("é".repeat(32)), spelling)).to.throw(/64 bytes/);
  });

  it("marks a literal that holds a backslash, whatever standard_conforming_strings is", () => {
    expect(Bind(lit("o'brien"), spelling).sql).to.equal("'o''brien'");
    expect(Bind(lit("a\\'b"), spelling).sql).to.equal("E'a\\\\''b'");
  });
});
