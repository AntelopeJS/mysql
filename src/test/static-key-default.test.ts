import { expect } from "chai";
import type { ValueProxy } from "@antelopejs/interface-database";
import { Schema } from "@antelopejs/interface-database/schema";

import { ExpectEachLinkReadOnce } from "./compiled";

const INSTANCE = "one";
const ROWS = 200;
const DEPTH = 14;
/** How deep the document of the row a default answers on goes before a stored null. */
const SHALLOW = 5;

interface Nested {
  [key: string]: Nested | string | null;
}

interface Doc {
  _id: string;
  nest: Nested;
}

type Link = ValueProxy<Nested | string | null>;

const schema = new Schema<{ docs: Doc }>("static-key-default", {
  docs: { fields: {}, indexes: {} },
});

function NestOf(depth: number, leaf: string | null): Nested {
  return { k: depth === 1 ? leaf : NestOf(depth - 1, leaf) };
}

const Docs = () => schema.instance(INSTANCE).table("docs");

/** The document read `links` times through `link`, in `_id` order. */
function Chain(link: (value: Link) => Link, links = DEPTH) {
  return Docs()
    .orderBy("_id")
    .map((row) =>
      Array.from({ length: links }).reduce(
        link,
        row.key("nest").cast<Nested | string | null>(),
      ),
    );
}

const LINKS = {
  "default()": (value) =>
    value.cast<Nested>().key("k").default({}).cast<Nested | string | null>(),
  "key(k, def)": (value) =>
    value.cast<Nested>().key("k", {}).cast<Nested | string | null>(),
} satisfies Record<string, (value: Link) => Link>;

const EXPECTED = [{}, ...Array.from({ length: ROWS - 1 }, () => "w")];

describe("a chain of static-key reads each with a default", function () {
  this.timeout(120_000);

  before(async () => {
    await schema.createInstance(INSTANCE).run();
    await Docs()
      .insert(
        Array.from({ length: ROWS }, (_, n) => ({
          _id: `d-${String(n).padStart(3, "0")}`,
          nest: n === 0 ? NestOf(SHALLOW, null) : NestOf(DEPTH, "w"),
        })),
      )
      .run();
  });

  after(async () => {
    await schema.destroyInstance(INSTANCE).run();
  });

  for (const [name, link] of Object.entries(LINKS)) {
    it(`reads each link's value once through ${name}`, async () => {
      ExpectEachLinkReadOnce((links) => Chain(link, links), DEPTH);
      expect(await Chain(link).run()).to.deep.equal(EXPECTED);
    });
  }
});
