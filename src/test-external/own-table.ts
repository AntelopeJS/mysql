import {
  Schema,
  type SchemaDefinition,
} from "@antelopejs/interface-database/schema";

import { type Options, GetOptions } from "../config";
import { Connect, Write } from "../connection";
import { WaitForSchemaReady } from "../implementations/database/schema";
import { stored } from "../statement";
import { OnSqlite } from "../test/native-sql";
import type { SalesTables } from "./sales";
import { AsOwner, UrlOf } from "./tenants";

const SALES = "sales";

type Fields = SchemaDefinition[string]["fields"];

/** Tables a test makes for itself beside the client's, which the module then reads as their owner. */
export function OwnTables() {
  const made = new Set<string>();
  let restore: Options;

  const run = async (...statements: string[]): Promise<void> => {
    if (!OnSqlite()) {
      await AsOwner(statements);
      return;
    }
    for (const statement of statements) {
      await Write(stored(statement));
    }
  };

  return {
    /** Runs statements as the tables' owner. */
    run,
    async setup(): Promise<void> {
      const { url, catalog } = GetOptions();
      restore = { mode: "external", url, catalog };
      if (!OnSqlite()) {
        await Connect({ ...restore, url: UrlOf() });
      }
    },
    async teardown(): Promise<void> {
      await run(...[...made].map((name) => `DROP TABLE ${SALES}.${name}`));
      made.clear();
      await Connect(restore);
    },
    /** Creates a table and answers it registered alone, with `fields` and its `_id`. */
    async make(name: string, columns: string, fields: Fields, options = "") {
      await run(`CREATE TABLE ${SALES}.${name} (${columns}) ${options}`);
      made.add(name);
      const schema = new Schema<SalesTables>(SALES, {
        [name]: { fields: { _id: "string", ...fields }, indexes: {} },
      });
      await WaitForSchemaReady(SALES);
      return () => schema.instance().table(name);
    },
  };
}
