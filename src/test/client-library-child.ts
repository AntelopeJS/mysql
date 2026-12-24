import { Schema } from "@antelopejs/interface-database/schema";

import { construct, destroy } from "../index";
import { SCHEMA_VARIABLE, URL_VARIABLE } from "./contention-schema";

const CLIENT_LIBRARY = /[\\/]node_modules[\\/](mysql2|pg|tedious)[\\/]/;

/** The client libraries this process has loaded any file of. */
function Loaded(): string[] {
  const names = Object.keys(require.cache).map(
    (file) => CLIENT_LIBRARY.exec(file)?.[1],
  );
  return [...new Set(names.filter((name) => name !== undefined))];
}

/** Constructs the module on the database the test names, writes and reads a row, and prints {@link Loaded}. */
async function Main(): Promise<void> {
  await construct({ url: process.env[URL_VARIABLE] });
  const schema = new Schema<{ items: { _id: string } }>(
    process.env[SCHEMA_VARIABLE] ?? "",
    { items: { fields: {}, indexes: {} } },
  );
  const items = schema.instance().table("items");
  await items.insert({ _id: "one" }).run();
  await items.get("one").run();
  await destroy();
  process.stdout.write(`\n${Loaded().join(",")}`);
}

Main().catch((err: unknown) => {
  process.stderr.write(String(err));
  process.exit(1);
});
