import { expect } from "chai";
import {
  Schema,
  type SchemaDefinition,
} from "@antelopejs/interface-database/schema";

import { GetDialect } from "../connection";
import { param, sql } from "../statement";
import { WaitForIndexes } from "../implementations/database/schema";
import { Compiled } from "./compiled";
import { IndexName, LookedUpThrough } from "./plans";
import { Analyze, Run, StoredTable } from "./tables";

interface Owner {
  _id: string;
  name: string;
  rank: number;
  title: { fr: string };
  "title.fr"?: string;
  _instance?: string;
}

interface List {
  _id: string;
  owners: string[];
}

interface Tables {
  owners: Owner;
  lists: List;
}

interface StoredList {
  holds: string;
  stored: string | null;
  matches: string[];
}

const SCHEMA_ID = "lookup_array_key";
const INSTANCE = "one";
const OTHER_INSTANCE = "two";

const DEFINITION: SchemaDefinition = {
  owners: {
    fields: { name: "string", rank: "number", title: { fr: "string" } },
    indexes: { name: {}, rank: {}, titleFr: { fields: ["title.fr"] } },
  },
  lists: { fields: { owners: "string[]" }, indexes: {} },
};

const OWNER_NAMES = ["a", "b", "1", "true", "null", '["a"]', '{"a": 1}'];
const FOREIGN_NAMES = ["a", "c"];

/** Owners no list names, enough of them that reading them all costs more than the index does. */
const UNLISTED = Array.from({ length: 200 }, (_, n) =>
  MakeOwner(`unlisted-${n}`, 1000 + n),
);

const STORED_LISTS: StoredList[] = [
  { holds: "a repeated id", stored: '["b", "a", "b"]', matches: ["a", "b"] },
  { holds: "an unknown id", stored: '["a", "ghost"]', matches: ["a"] },
  { holds: "no value", stored: null, matches: [] },
  { holds: "a json null", stored: "null", matches: [] },
  { holds: "a listed null", stored: "[null]", matches: [] },
  { holds: "an empty list", stored: "[]", matches: [] },
  { holds: "a bare string", stored: '"a"', matches: ["a"] },
  { holds: "a bare number", stored: "1", matches: [] },
  { holds: "a number and its text", stored: '[1, "b"]', matches: ["b"] },
  { holds: "the text of a number", stored: '["1"]', matches: ["1"] },
  { holds: "a boolean", stored: "[true]", matches: [] },
  { holds: "a nested list", stored: '[["a"]]', matches: [] },
  { holds: "a listed object", stored: '[{"a": 1}]', matches: [] },
  { holds: "a bare object", stored: '{"a": 1}', matches: [] },
  { holds: "another instance's id", stored: '["c"]', matches: [] },
];

const RANKED_ID = "ranked";
const RANKED_LIST = '[1, "2", 3]';
const RANKED_MATCHES = ["b", "true"];

let schema: Schema<Tables>;

function MakeOwner(name: string, rank: number): Owner {
  return { _id: name, name, rank, title: { fr: name } };
}

/** An owner as a `without` of its rank answers it. */
function Unranked(name: string) {
  return { _id: name, _instance: INSTANCE, name, title: { fr: name } };
}

function Table<K extends keyof Tables>(table: K, instance = INSTANCE) {
  return schema.instance(instance).table(table);
}

/** The keys an index of the owners serves, and that index. */
const INDEXED_KEYS = [
  ["_id", "_id"],
  ["name", "name"],
  ["title.fr", "titleFr"],
] as const;

/** An owner as a chain of projections that leaves out its instance too answers it. */
function Bare(name: string) {
  return { _id: name, name, title: { fr: name } };
}

/** The ways of leaving an owner's rank out that keep every key an index serves. */
const PROJECTED = [
  ["a 'without'", () => Table("owners").without("rank"), Unranked],
  [
    "a 'pluck' then a 'without'",
    () => Table("owners").pluck("_id", "name", "title", "rank").without("rank"),
    Bare,
  ],
  [
    "two 'without'",
    () => Table("owners").without("rank").without("_instance"),
    Bare,
  ],
] as const;

/** The projections that leave no `title` to match by. */
const UNTITLED = [
  ["a 'without'", () => Table("owners").without("title")],
  [
    "a 'pluck' then a 'without'",
    () => Table("owners").pluck("_id", "name", "title").without("title"),
  ],
  [
    "a 'pluck' that leaves it out then a 'without'",
    () => Table("owners").pluck("_id", "name", "rank").without("rank"),
  ],
  [
    "the first of two 'without'",
    () => Table("owners").without("title").without("rank"),
  ],
  [
    "the second of two 'without'",
    () => Table("owners").without("rank").without("title"),
  ],
] as const;

function OwnersBy(otherKey: "_id" | "name" | "rank" | "title.fr") {
  return Table("lists").lookup(Table("owners"), "owners", otherKey);
}

async function MatchesById(
  stream: ReturnType<typeof OwnersBy>,
): Promise<Map<string, string[]>> {
  const lists = await stream.run();
  return new Map(
    lists.map((list) => [
      list._id,
      list.owners.map((owner) => owner._id).sort(),
    ]),
  );
}

async function StoreList(id: string, stored: string | null): Promise<void> {
  const owners =
    stored === null ? sql`NULL` : GetDialect().sql.json.parse(param(stored));
  await Run(
    sql`INSERT INTO ${StoredTable(SCHEMA_ID, "lists")} (_id, _instance, owners) VALUES (${param(id)}, ${param(INSTANCE)}, ${owners})`,
  );
}

async function SeedTables(): Promise<void> {
  schema = new Schema<Tables>(SCHEMA_ID, DEFINITION);
  await WaitForIndexes(SCHEMA_ID);
  await schema.createInstance(INSTANCE).run();
  await schema.createInstance(OTHER_INSTANCE).run();
  await Table("owners")
    .insert([...OWNER_NAMES.map(MakeOwner), ...UNLISTED])
    .run();
  await Table("owners", OTHER_INSTANCE)
    .insert(FOREIGN_NAMES.map(MakeOwner))
    .run();
  for (const { holds, stored } of STORED_LISTS) {
    await StoreList(holds, stored);
  }
  await StoreList(RANKED_ID, RANKED_LIST);
  await Analyze(SCHEMA_ID, "owners");
}

describe("a lookup on an array local key", function () {
  this.timeout(30_000);

  before(SeedTables);

  after(async () => {
    await schema.destroyInstance(INSTANCE).run();
    await schema.destroyInstance(OTHER_INSTANCE).run();
  });

  for (const [otherKey, index] of INDEXED_KEYS) {
    it(`matches '${otherKey}' against the strings the key holds, and nothing else`, async () => {
      const matches = await MatchesById(OwnersBy(otherKey));
      for (const { holds, matches: expected } of STORED_LISTS) {
        expect(matches.get(holds), holds).to.deep.equal(expected);
      }
    });

    it(`finds the rows through the index over '${otherKey}'`, async () => {
      expect(await LookedUpThrough(Compiled(OwnersBy(otherKey)))).to.deep.equal(
        [IndexName("owners", index)],
      );
    });
  }

  for (const [through, projected, answered] of PROJECTED) {
    for (const [otherKey, index] of INDEXED_KEYS) {
      it(`finds the rows of ${through} through the index over '${otherKey}'`, async () => {
        const other = projected().cast<Owner>();
        const named = Table("owners").lookup(other, "name", otherKey);
        const listed = Table("lists").lookup(other, "owners", otherKey);
        for (const owner of await named.run()) {
          expect(owner.name).to.deep.equal(answered(owner._id));
        }
        for (const { _id, owners } of await listed.run()) {
          const expected = STORED_LISTS.find((list) => list.holds === _id);
          const matches = (expected?.matches ?? []).map(answered);
          expect(owners, _id).to.have.deep.members(matches);
        }
        for (const lookedUp of [named, listed]) {
          expect(await LookedUpThrough(Compiled(lookedUp))).to.deep.equal([
            IndexName("owners", index),
          ]);
        }
      });
    }
  }

  for (const [through, untitled] of UNTITLED) {
    it(`matches nothing by a key ${through} takes away`, async () => {
      const owners = await Table("owners")
        .lookup(untitled().cast<Owner>(), "name", "title.fr")
        .run();
      expect(owners.map((owner) => owner.name)).to.deep.equal(
        owners.map(() => null),
      );
    });
  }

  it("matches a number column against the numbers the key holds", async () => {
    const matches = await MatchesById(OwnersBy("rank"));
    expect(matches.get(RANKED_ID)).to.deep.equal(RANKED_MATCHES);
  });
});
