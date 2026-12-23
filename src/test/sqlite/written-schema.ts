import { Schema } from "@antelopejs/interface-database/schema";

export const SCHEMA_ID = "two_processes";

/** The one row every writer updates. */
export const COUNTED = "counted";

export interface Written {
  _id: string;
  writer: string;
  n: number;
}

interface Counter {
  _id: string;
  n: number;
}

const schema = new Schema<{ rows: Written; counters: Counter }>(SCHEMA_ID, {
  rows: {
    fields: { writer: "string", n: "number" },
    indexes: { writer: {} },
  },
  counters: { fields: { n: "number" }, indexes: {} },
});

export const Rows = () => schema.instance().table("rows");
export const Counters = () => schema.instance().table("counters");
