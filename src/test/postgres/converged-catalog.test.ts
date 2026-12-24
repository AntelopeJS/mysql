import { expect } from "chai";
import type { SchemaDefinition } from "@antelopejs/interface-database/schema";

import { type Sql, ident, sql } from "../../statement";
import { PhysicalName, Run, StoredTable } from "../tables";
import { Catalog, FIELDS, Reset, Sync } from "./indexes-fixture";

const SCHEMA_ID = "converged_catalog";
const FRESH_ID = "converged_catalog_fresh";

type Indexes = SchemaDefinition[string]["indexes"];

function Indexed(indexes: Indexes): SchemaDefinition {
  return { items: { fields: FIELDS, indexes } };
}

const BOTH = Indexed({ sku: {}, price: {} });

const items = () => StoredTable(SCHEMA_ID);

/** A name in the schema the tables live in, as a statement of the test's own writes it. */
function Placed(name: string): Sql {
  return sql`${ident(PhysicalName(SCHEMA_ID).namespace ?? "")}.${ident(name)}`;
}

/** An index as the catalog has it, with the name of its schema and its own identity left out. */
async function Stored(schemaId: string) {
  const namespace = PhysicalName(schemaId).namespace ?? "";
  const indexes = await Catalog(schemaId);
  return indexes.map(({ name, definition, signature, valid }) => ({
    name,
    definition: definition.replaceAll(namespace, "schema"),
    signature,
    valid,
  }));
}

/** The names and identities of the indexes, which only a build changes. */
async function Identities(): Promise<Map<string, string>> {
  const indexes = await Catalog(SCHEMA_ID);
  return new Map(indexes.map(({ name, oid }) => [name, oid]));
}

interface CatalogCase {
  readonly title: string;
  readonly start?: SchemaDefinition;
  /** What another hand, or a process that stopped, left in the catalog. */
  readonly left?: () => readonly Sql[];
  readonly target?: SchemaDefinition;
  /** The hand-made indexes the convergence leaves where they are. */
  readonly kept?: readonly string[];
  /** The index that ends with the identity of one the catalog held before, under that name. */
  readonly reused?: readonly [name: string, before: string];
}

const CASES: readonly CatalogCase[] = [
  {
    title: "leaves a hand-made index alone",
    left: () => [
      sql`CREATE INDEX operator_hunch ON ${items()} (price DESC)`,
      sql`CREATE INDEX items_price_by_hand ON ${items()} (price)`,
    ],
    kept: ["items_price_by_hand", "operator_hunch"],
    reused: ["items_price", "items_price"],
  },
  {
    title: "takes over a hand-made index at a name it derives",
    start: Indexed({ sku: {} }),
    left: () => [sql`CREATE INDEX items_price ON ${items()} (price DESC)`],
  },
  {
    title: "clears a replacement a stopped rebuild left behind",
    left: () => [sql`CREATE INDEX items_price__next ON ${items()} (price)`],
    reused: ["items_price", "items_price"],
  },
  {
    title: "swaps in a ready replacement when a crash left the index missing",
    left: () => [
      sql`ALTER INDEX ${Placed("items_price")} RENAME TO items_price__next`,
    ],
    reused: ["items_price", "items_price__next"],
  },
  {
    title: "drops an index whose declaration is gone",
    target: Indexed({ sku: {} }),
    reused: ["items_sku", "items_sku"],
  },
  {
    title: "drops the __g twin once an index is no longer crossInstance",
    start: Indexed({ sku: { crossInstance: true }, price: {} }),
    reused: ["items_sku", "items_sku"],
  },
  {
    title: "rebuilds an index that becomes unique",
    target: Indexed({ sku: { unique: true }, price: {} }),
    reused: ["items_price", "items_price"],
  },
  {
    title: "rebuilds an index that is no longer unique",
    start: Indexed({ sku: { unique: true }, price: {} }),
    reused: ["items_price", "items_price"],
  },
];

describe("the catalog a convergence leaves on PostgreSQL", function () {
  this.timeout(30_000);

  beforeEach(async () => {
    await Reset(SCHEMA_ID);
    await Reset(FRESH_ID);
  });

  after(async () => {
    await Reset(SCHEMA_ID);
    await Reset(FRESH_ID);
  });

  for (const one of CASES) {
    const { start = BOTH, target = BOTH, kept = [] } = one;
    it(`${one.title}`, async () => {
      await Sync(SCHEMA_ID, start);
      const built = await Identities();
      for (const statement of one.left?.() ?? []) {
        await Run(statement);
      }
      const before = await Identities();
      await Sync(SCHEMA_ID, target);
      await Sync(FRESH_ID, target);
      const after = await Stored(SCHEMA_ID);
      expect(
        after.filter(({ name }) => !kept.includes(name)),
        "the indexes of a table created from the target",
      ).to.deep.equal(await Stored(FRESH_ID));
      expect(after.map(({ name }) => name)).to.include.members([...kept]);
      const identities = await Identities();
      for (const name of kept) {
        expect(identities.get(name), name).to.equal(before.get(name));
      }
      if (one.reused) {
        const [name, was] = one.reused;
        expect(identities.get(name), `${name}, not built again`).to.equal(
          before.get(was) ?? built.get(was),
        );
      }
    });
  }

  it("refuses a changed type in safe mode, naming the column and the mode that would change it", async () => {
    await Sync(SCHEMA_ID, BOTH);
    const failure = await Sync(SCHEMA_ID, {
      items: { fields: { ...FIELDS, price: "string" }, indexes: {} },
    }).then(() => "converged", String);
    expect(failure)
      .to.match(/price/)
      .and.to.match(/destructive/);
  });

  it("refuses a table at its name that the module never created", async () => {
    await Sync(SCHEMA_ID, { other: { fields: {}, indexes: {} } });
    await Run(sql`CREATE TABLE ${items()} (label text)`);
    await Run(sql`INSERT INTO ${items()} (label) VALUES ('theirs')`);
    const failure = await Sync(SCHEMA_ID, BOTH).then(() => "converged", String);
    expect(failure).to.match(/'converged_catalog\.items'.*was not created by/);
  });
});
