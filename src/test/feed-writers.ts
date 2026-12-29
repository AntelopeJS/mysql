import {
  Schema,
  type SchemaDefinition,
} from "@antelopejs/interface-database/schema";

import type { HeldConnection } from "../connection";
import { EnsureTriggers } from "../implementations/database/change-log";
import { WaitForIndexes } from "../implementations/database/schema";
import { RegisteredOrigin } from "../implementations/database/selection";
import { join, param, sql } from "../statement";
import { Run, StoredTable } from "./tables";

interface Order {
  _id: string;
  name: string;
}

const SHOP = "shop";

const DEFINITION: SchemaDefinition = {
  orders: { fields: { name: "string" }, indexes: {} },
};

/** Schema, transaction writer, event helpers and lifecycle hooks for concurrent-writer feed suites. */
export function FeedWriters(
  schemaId: string,
  begin: () => Promise<HeldConnection>,
) {
  const schema = new Schema<{ orders: Order }>(schemaId, DEFINITION);
  const orders = () => schema.instance(SHOP).table("orders");
  const Changes = () => orders().changes().build();

  function Stored(id: string, name = id) {
    return { _id: id, _instance: SHOP, name };
  }

  function Added(id: string) {
    return { changeType: "added", newValue: Stored(id) };
  }

  const openWriters = new Set<{
    end(outcome: "commit" | "rollback"): Promise<void>;
  }>();

  const Writer = {
    async begin() {
      const session = await begin();
      const writer = {
        insert(...ids: string[]): Promise<void> {
          const rows = ids.map(
            (id) => sql`(${param(SHOP)}, ${param(id)}, ${param(id)})`,
          );
          return Run(
            sql`INSERT INTO ${StoredTable(schemaId, "orders")} (_instance, _id, name) VALUES ${join(rows, sql`, `)}`,
            session,
          );
        },
        rename(id: string, name: string): Promise<void> {
          return Run(
            sql`UPDATE ${StoredTable(schemaId, "orders")} SET name = ${param(name)} WHERE _instance = ${param(SHOP)} AND _id = ${param(id)}`,
            session,
          );
        },
        async end(outcome: "commit" | "rollback"): Promise<void> {
          openWriters.delete(writer);
          await session[outcome]();
          session.release();
        },
      };
      openWriters.add(writer);
      return writer;
    },
  };

  function Hooks(closeFeed: () => Promise<void>): void {
    before(async () => {
      await WaitForIndexes(schemaId);
      await schema.createInstance(SHOP).run();
      await EnsureTriggers(RegisteredOrigin(schemaId, "orders").plan);
    });

    beforeEach(async () => {
      await orders().delete().run();
    });

    afterEach(async () => {
      for (const writer of openWriters) {
        await writer.end("rollback");
      }
      await closeFeed();
    });

    after(async () => {
      await schema.destroyInstance(SHOP).run();
    });
  }

  return { orders, Changes, Writer, Stored, Added, Hooks };
}
