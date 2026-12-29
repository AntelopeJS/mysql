import {
  Schema,
  type SchemaDefinition,
} from "@antelopejs/interface-database/schema";

import { param, sql } from "../statement";
import { NativeSql, Padded } from "./native-sql";
import { Numbers, Run, StoredTable } from "./tables";

export interface Item {
  _id: string;
  n: number;
  pad: string;
}

export interface Tables {
  items: Item;
}

export const DEFINITION: SchemaDefinition = {
  items: { fields: { n: "number", pad: "string" }, indexes: {} },
};

/** One schema over a table of `rows` rows, each `padding` characters wide, in the default instance. */
export async function Seeded(
  schemaId: string,
  rows: number,
  padding: number,
): Promise<Schema<Tables>> {
  const schema = new Schema<Tables>(schemaId, DEFINITION);
  await schema.instance().table("items").get("absent").run();
  const places = String(rows).length;
  await Run(
    sql`INSERT INTO ${StoredTable(schemaId, "items")} (_id, _instance, n, pad, _extra) SELECT ${Padded(sql`n`, places)}, '', n, ${NativeSql().repeated("x", padding)}, '{}' FROM ${Numbers(places)} AS numbers WHERE n < ${param(rows)} ORDER BY n`,
  );
  return schema;
}
