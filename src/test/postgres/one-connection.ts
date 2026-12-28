import { GetOptions, type Options } from "../../config";
import type { Driver } from "../../driver";

/** Runs `work` on a pool of one connection to the database under test, opened with `options` over its own. */
export async function WithOneConnection<T>(
  options: Pick<Options, "url" | "pool">,
  work: (driver: Driver) => Promise<T>,
): Promise<T> {
  const configured = GetOptions();
  const { family } = configured;
  const client = await family.load();
  const driver = await client.Open(
    { ...configured, ...options, pool: { ...options.pool, max: 1 } },
    family.name,
  );
  try {
    return await work(driver);
  } finally {
    await driver.end();
  }
}
