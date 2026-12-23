import { expect } from "chai";
import { setTimeout as delay } from "node:timers/promises";

import { GetOptions } from "../../config";
import { ConvergingProcess } from "../converging-process";
import { WaitingAlters } from "../table-sessions";
import { PhysicalName } from "../tables";
import {
  FIELDS,
  HoldWrites,
  ReleaseWrites,
  Reset,
  Sync,
  UNINDEXED,
  WaitUntil,
} from "./indexes-fixture";

const LOCK_TIMEOUT_MS = 200;

describe("a definition that alters a table a write holds longer than lock_timeout", () => {
  it("converges once the write ends", async () => {
    const schemaId = "lock_timeout_held";
    await Reset(schemaId);
    await Sync(schemaId, UNINDEXED);
    const writes = await HoldWrites(schemaId);
    const url = new URL(GetOptions().url);
    url.searchParams.set("lock_timeout", String(LOCK_TIMEOUT_MS));
    const converging = new ConvergingProcess();
    await converging.ready();
    converging.start({
      options: { url: url.toString() },
      schemaId,
      definition: {
        items: { fields: { ...FIELDS, label: "string" }, indexes: {} },
      },
    });
    const table = PhysicalName(schemaId);
    await WaitUntil(async () => (await WaitingAlters(table)).length > 0);
    await delay(LOCK_TIMEOUT_MS * 2);
    await ReleaseWrites(writes);

    expect(await converging.ended()).to.equal("converged");
  });
});
