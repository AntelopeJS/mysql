import { sql } from "../statement";
import { Schemas, WaitForIndexes } from "../implementations/database/schema";
import { BEFORE, CONTENDED } from "./contention-schema";
import { BuiltObject, Padded } from "./native-sql";
import { Numbers, Run, StoredTable } from "./tables";

/** The table as {@link BEFORE} declares it, with 3000 rows over two instances holding `b` in `_extra`. */
export async function Prepare(schemaId: string): Promise<void> {
  const table = StoredTable(schemaId);
  await Run(sql`DROP TABLE IF EXISTS ${table}`);
  await Schemas.register(schemaId, BEFORE);
  await WaitForIndexes(schemaId);
  const note = BuiltObject({ text: sql`CONCAT('note ', n)` });
  const extra = BuiltObject({ b: sql`CONCAT('b-', n % 100)`, note });
  await Run(
    sql`INSERT INTO ${table} (_id, _instance, a, _extra) SELECT ${Padded(sql`n`, 4)}, CASE WHEN n % 2 = 0 THEN '' ELSE 'tenant' END, CONCAT('a-', n), ${extra} FROM ${Numbers(4)} AS numbers WHERE n < 3000`,
  );
}

export async function RegisterHere(schemaId: string): Promise<void> {
  await Schemas.register(schemaId, CONTENDED);
  await WaitForIndexes(schemaId);
}
