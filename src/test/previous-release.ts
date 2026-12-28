import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

import { CROSS_INSTANCE } from "@antelopejs/interface-database/schema";
import type {
  Schema,
  SchemaDefinition,
} from "@antelopejs/interface-database/schema";

import {
  MODULE_VARIABLE,
  SCHEMA_VARIABLE,
  URL_VARIABLE,
} from "./contention-schema";

export interface Book {
  _id: string;
  title: string;
  isbn: string;
  cover?: string;
  pages?: number | null;
  price?: number;
  isOpen?: boolean;
  printed?: Date;
  tags?: string[];
  name?: { fr: string; en?: string };
  origin?: string | null;
  notes?: {
    depth: { list: (number | string | null | Record<string, boolean>)[] };
  };
  "name.fr"?: string;
}

/** A row of the table that declares no field, whose whole document is stored as JSON. */
interface Note {
  _id: string;
  book: string;
  stars: number;
  text: string | null;
}

export interface Tables {
  books: Book;
  notes: Note;
}

/** Every type a field takes, and an index of each kind: plain, compound, unique, multiple, below an object and undeclared. */
export const DEFINITION: SchemaDefinition = {
  books: {
    fields: {
      title: "string",
      isbn: "string",
      cover: "string",
      pages: "number",
      price: "number",
      isOpen: "boolean",
      printed: "date",
      tags: "string[]",
      name: { fr: "string", en: "string" },
    },
    indexes: {
      title: {},
      isbn: { unique: true },
      pagesOpen: { fields: ["pages", "isOpen"] },
      tags: { multi: true },
      nameFr: { fields: ["name.fr"] },
      origin: {},
    },
  },
  notes: { fields: {}, indexes: { book: {}, stars: {} } },
};

const BOOKS: Book[] = Array.from({ length: 24 }, (_, n) => ({
  _id: `book-${String(n).padStart(2, "0")}`,
  title: `${["émile", "Zoé", "a_b%", "😀 title"][n % 4]} ${n}`,
  isbn: `isbn-${n}`,
  cover: `note-${String(n + 10).padStart(2, "0")}`,
  pages: n % 7 === 0 ? null : (n * 13) % 100,
  price: n / 8 + 0.1,
  isOpen: n % 3 === 0,
  printed: new Date(Date.UTC(1950 + n * 3, n % 12, 1, 2, 3, 4, n)),
  tags: n % 5 === 0 ? [] : [`t${n % 3}`, `t${n % 4}`],
  name: n % 6 === 0 ? { fr: `nom ${n}` } : { fr: `nom ${n}`, en: `name ${n}` },
  origin: n % 4 === 0 ? null : `origin-${n % 5}`,
  notes: { depth: { list: [n, `${n}`, null, { "a.b": n === 1 }] } },
}));

const NOTES: Note[] = Array.from({ length: 30 }, (_, n) => ({
  _id: `note-${String(n).padStart(2, "0")}`,
  book: `book-${String(n % 26).padStart(2, "0")}`,
  stars: n % 5,
  text: n % 4 === 0 ? null : `text ${n}`,
}));

/** The instances the rows are in: the default one, and two with a name. */
export const INSTANCES = [undefined, "one", "a longer instance, née d'hier"];

/** Writes the rows into every instance, with an update, a replacement and a deletion among them. */
export async function Write(schema: Schema<Tables>): Promise<void> {
  for (const id of INSTANCES) {
    const instance = schema.instance(id);
    await schema.createInstance(id).run();
    await instance.table("books").insert(BOOKS).run();
    await instance.table("notes").insert(NOTES).run();
    await instance.table("books").get("book-03").update({ pages: 5 }).run();
    await instance.table("books").get("book-04").delete().run();
  }
}

/** What reads of each kind answer, in an order each one defines, as the JSON text of an object of answers. */
export async function Answers(schema: Schema<Tables>): Promise<string> {
  const books = schema.instance("one").table("books");
  const notes = schema.instance("one").table("notes");
  const queries = {
    rows: books.orderBy("_id"),
    unnamed: schema.instance().table("books").orderBy("_id"),
    named: schema.instance(INSTANCES[2]).table("notes").orderBy("_id"),
    title: books.orderBy("title").pluck("_id"),
    titles: books.getAll(["Zoé 1", "a_b% 2"], "title").orderBy("_id"),
    pages: books.orderBy("_id").orderBy("pagesOpen", "desc").pluck("_id"),
    between: books.between("name.fr", "nom 1", "nom 3").orderBy("_id"),
    tagged: books
      .filter((row) => row.key("tags").includes("t2"))
      .orderBy("_id"),
    origin: books
      .filter((row) => row.key("origin").eq("origin-2"))
      .orderBy("_id"),
    printed: books.map((row) => row.key("printed").year()).max(),
    total: books.sum("pages"),
    notes: notes.orderBy("stars").orderBy("_id"),
    covers: books.orderBy("_id").lookup(notes, "cover", "_id"),
    count: schema.instance(CROSS_INSTANCE).table("notes").count(),
  };
  const answers: string[] = [];
  for (const [name, query] of Object.entries(queries)) {
    answers.push(`"${name}":${JSON.stringify(await query.run())}`);
  }
  return `{${answers.join(",")}}`;
}

const INTERFACES = path.join(__dirname, "previous-release-interfaces.js");
const WRITING_PROCESS = path.join(__dirname, "previous-release-child.js");

/** Writes a schema through a published module, in a process of its own, and answers its {@link Answers}. */
export async function WrittenByPublished(
  module: string,
  url: string,
  schemaId: string,
): Promise<string> {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["--require", INTERFACES, WRITING_PROCESS],
    {
      env: {
        ...process.env,
        [MODULE_VARIABLE]: module,
        [URL_VARIABLE]: url,
        [SCHEMA_VARIABLE]: schemaId,
      },
      maxBuffer: 1 << 26,
    },
  );
  return stdout.trimEnd().split("\n").at(-1) ?? "";
}
