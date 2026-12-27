import { expect } from "chai";

import { GetOptions } from "../../config";
import { StartRelayTo } from "../../test-external/relays";

describe("a MySQL pool that ends", () => {
  it("ends while it opens a connection to a server that went away", async () => {
    const options = GetOptions();
    const { family } = options;
    const url = new URL(options.url);
    const relay = await StartRelayTo(Number(url.port));
    url.port = String(relay.port);
    const client = await family.load();
    const driver = await client.Open(
      { ...options, url: url.toString(), pool: {} },
      family.name,
    );
    const held = await driver.acquire();
    await relay.close();
    const opening = driver.acquire().then(
      () => "opened",
      () => "refused",
    );
    held.destroy();
    await driver.end();
    expect(await opening).to.equal("refused");
  });
});
