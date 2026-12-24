import { expect } from "chai";

import { DIALECTS } from "../../dialect";
import type { CatalogColumn } from "../../dialect/external";
import { ident } from "../../statement";
import { ParseFieldType } from "../../implementations/database/fields";
import {
  Describe,
  DescribeKey,
} from "../../implementations/database/external-types";
import { AcceptedDeclarations } from "../../implementations/database/external-declarations";
import { Bind } from "../bind";
import { Column } from "./external-fixture";

const postgres = DIALECTS.postgres;

/** A type as the catalog names it, with the full spelling where it carries a modifier. */
interface NativeType {
  readonly name: string;
  readonly full?: string;
  readonly labels?: readonly string[];
  readonly element?: string;
}

interface Accepted {
  readonly declared: string;
  readonly type: NativeType;
  readonly value: string;
  readonly lossy?: RegExp;
}

interface Refused {
  readonly declared: string;
  readonly type: NativeType;
  readonly fix: RegExp;
}

const STATUS: NativeType = { name: "status", labels: ["draft", "sent"] };

const ACCEPTED: readonly Accepted[] = [
  { declared: "string", type: { name: "text" }, value: '"c"' },
  {
    declared: "string",
    type: { name: "varchar", full: "character varying(200)" },
    value: '"c"',
  },
  { declared: "string", type: { name: "citext" }, value: '"c"' },
  {
    declared: "string",
    type: { name: "bpchar", full: "character(2)" },
    value: '("c")::text',
  },
  { declared: "string", type: { name: "uuid" }, value: '("c")::text' },
  { declared: "string", type: STATUS, value: '("c")::text' },
  { declared: "string", type: { name: "int8" }, value: '("c")::text' },
  { declared: "string", type: { name: "numeric" }, value: '("c")::text' },
  { declared: "string", type: { name: "inet" }, value: '("c")::text' },
  {
    declared: "number",
    type: { name: "int4" },
    value: '("c")::double precision',
  },
  { declared: "number", type: { name: "float8" }, value: '"c"' },
  {
    declared: "number",
    type: { name: "int8" },
    value: '("c")::double precision',
    lossy: /2\^53/,
  },
  {
    declared: "number",
    type: { name: "numeric" },
    value: '("c")::double precision',
    lossy: /precision/,
  },
  {
    declared: "number",
    type: { name: "float4" },
    value: '("c")::double precision',
    lossy: /real/,
  },
  { declared: "boolean", type: { name: "bool" }, value: '"c"' },
  {
    declared: "date",
    type: { name: "timestamptz" },
    value: '"c"',
    lossy: /microseconds/,
  },
  {
    declared: "date",
    type: { name: "timestamp" },
    value: `("c" AT TIME ZONE 'UTC')`,
    lossy: /UTC/,
  },
  {
    declared: "date",
    type: { name: "date" },
    value: `(("c")::timestamp AT TIME ZONE 'UTC')`,
  },
  { declared: "object", type: { name: "jsonb" }, value: '"c"' },
  {
    declared: "any",
    type: { name: "json" },
    value: '("c")::jsonb',
    lossy: /duplicate keys/,
  },
  {
    declared: "string[]",
    type: { name: "_text", element: "text" },
    value: 'to_jsonb("c")',
  },
  {
    declared: "number[]",
    type: { name: "_int4", element: "int4" },
    value: 'to_jsonb("c")',
  },
  {
    declared: "number[]",
    type: { name: "_int8", element: "int8" },
    value: 'to_jsonb("c")',
    lossy: /2\^53/,
  },
];

const REFUSED: readonly Refused[] = [
  { declared: "number", type: { name: "uuid" }, fix: /declare it as string/ },
  {
    declared: "boolean",
    type: { name: "int4" },
    fix: /declare it as string or number/,
  },
  { declared: "date", type: { name: "text" }, fix: /declare it as string/ },
  { declared: "string", type: { name: "float8" }, fix: /declare it as number/ },
  { declared: "string", type: { name: "bytea" }, fix: /no field type reads/ },
  { declared: "string", type: { name: "jsonb" }, fix: /declare it as object/ },
  {
    declared: "date[]",
    type: { name: "_timestamptz", element: "timestamptz" },
    fix: /no field type reads/,
  },
  {
    declared: "string[]",
    type: { name: "_int8", element: "int8" },
    fix: /no field type reads/,
  },
];

function Typed({ name, full, labels, element }: NativeType): CatalogColumn {
  return Column("c", full ?? name, {
    dataType: name,
    typeSchema: labels ? "sales" : "pg_catalog",
    enumLabels: labels ?? null,
    element: element ?? null,
  });
}

function Described(declared: string, type: NativeType) {
  const kind = ParseFieldType(declared, "sales.t.c").type;
  return Describe(postgres, "c", kind, Typed(type), "sales.t.c");
}

function Offered(type: NativeType): string[] {
  return AcceptedDeclarations(postgres, Typed(type)).map(
    ({ declared }) => declared,
  );
}

describe("external column readings on PostgreSQL", () => {
  for (const { declared, type, value, lossy } of ACCEPTED) {
    const label = `a ${declared} field over ${type.full ?? type.name}`;
    it(`reads ${label} as ${value}${lossy ? ", saying what it loses" : " without loss"}`, () => {
      const descriptor = Described(declared, type);
      const read = descriptor.value(ident("c"));
      expect(Bind(read, postgres.spelling).sql).to.equal(value);
      if (lossy) {
        expect(descriptor.lossy).to.match(lossy);
      } else {
        expect(descriptor.lossy).to.equal(undefined);
      }
    });
  }

  for (const { declared, type, fix } of REFUSED) {
    it(`refuses a ${declared} field over ${type.name}, naming field, column and the fix`, () => {
      expect(() => Described(declared, type))
        .to.throw("sales.t.c")
        .and.to.match(fix);
      expect(Offered(type)).to.not.include(declared);
    });
  }
});

describe("declarations a PostgreSQL catalog offers for a column", () => {
  it("offers only what registration takes, each with the loss registration reports", () => {
    for (const { type } of [...ACCEPTED, ...REFUSED]) {
      for (const offered of AcceptedDeclarations(postgres, Typed(type))) {
        expect(
          Described(offered.declared, type).lossy,
          `${offered.declared} over ${type.name}`,
        ).to.equal(offered.lossy);
      }
    }
  });

  it("proposes the reading a person expects first", () => {
    expect(Offered({ name: "int8" })).to.deep.equal(["number", "string"]);
    expect(Offered({ name: "timestamp" })[0]).to.equal("date");
    expect(Offered(STATUS)).to.deep.equal(["string"]);
    expect(Offered({ name: "_int4", element: "int4" })[0]).to.equal("number[]");
    expect(Offered({ name: "bytea" })).to.deep.equal([]);
  });
});

describe("external key columns on PostgreSQL", () => {
  it("reads a date key as the server's text for _id", () => {
    const key = DescribeKey(postgres, Typed({ name: "date" }));
    expect(key && Bind(key.value(ident("c")), postgres.spelling).sql).to.equal(
      '("c")::text',
    );
  });

  it("offers no _id over a float column, which is no identity", () => {
    expect(DescribeKey(postgres, Typed({ name: "float8" }))).to.equal(
      undefined,
    );
  });

  it("gives a type named after an Object.prototype member no family", () => {
    for (const name of ["constructor", "toString", "__proto__"]) {
      expect(Offered({ name }), name).to.deep.equal([]);
      expect(Offered({ name: `_${name}`, element: name }), name).to.deep.equal(
        [],
      );
    }
  });
});
