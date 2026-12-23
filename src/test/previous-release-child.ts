import assert from "node:assert";
import { Schema } from "@antelopejs/interface-database/schema";

import { IsObject } from "../implementations/database/guards";
import {
  Answers,
  DEFINITION,
  MODULE_VARIABLE,
  type Tables,
  Write,
} from "./previous-release";
import { SCHEMA_VARIABLE, URL_VARIABLE } from "./contention-schema";

/** What this process calls of a published module. */
interface Published {
  construct(options: { url: string }): Promise<void>;
  destroy(): Promise<void>;
}

function IsPublished(module: unknown): module is Published {
  return (
    IsObject(module) &&
    "construct" in module &&
    module.construct instanceof Function &&
    "destroy" in module &&
    module.destroy instanceof Function
  );
}

/**
 * Writes the schema through the published module, one change feed opened on it so its log and its
 * triggers exist, and sends what the same reads answer it.
 */
async function Main(): Promise<void> {
  const {
    [MODULE_VARIABLE]: name,
    [URL_VARIABLE]: url,
    [SCHEMA_VARIABLE]: id,
  } = process.env;
  assert(name && url && id);
  const published: unknown = await import(name);
  assert(IsPublished(published));
  await published.construct({ url });
  const schema = new Schema<Tables>(id, DEFINITION);
  await Write(schema);
  const notes = schema.instance("one").table("notes");
  const feed = notes.changes().cursor();
  const event = feed.next();
  const added = { _id: "note-99", book: "book-01", stars: 9, text: null };
  for (let isSeen = false; !isSeen;) {
    await notes.insert(added).run();
    isSeen = await Promise.race([
      event.then(() => true),
      new Promise<boolean>((resolve) => {
        setTimeout(() => resolve(false), 1000);
      }),
    ]);
    await notes.get(added._id).delete().run();
  }
  await feed.return();
  const answers = await Answers(schema);
  await published.destroy();
  process.stdout.write(`${answers}\n`);
}

Main().catch((err: unknown) => {
  process.stderr.write(err instanceof Error ? String(err.stack) : String(err));
  process.exit(1);
});
