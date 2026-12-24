import { Client, type ClientConfig } from "pg";

import {
  type ConnectionSsl,
  IsUnusableSsl,
  type UnusableSsl,
} from "../connection-parameters";
import { IsString } from "../../../implementations/database/guards";
import type { PostgresPoolSettings } from "../options";

const URL_ADVICE =
  "write ssl=true or an sslmode for TLS, ssl=0 or sslmode=disable for none, or ssl=no-verify";

const POOL_ADVICE = "set pool.ssl to true, false or an object of TLS options";

/** One place an `ssl` setting can come from, the config `pg` reads it from, and how to fix it. */
interface SslSource {
  readonly name: string;
  readonly config: ClientConfig;
  readonly advice: string;
}

/** Text quoted, so `"false"` cannot be read as the boolean the advice asks for. */
function Described(ssl: UnusableSsl): string {
  return IsString(ssl) ? JSON.stringify(ssl) : String(ssl);
}

/**
 * The `ssl` setting `pg` would connect with under `config` when it is one `pg` cannot use, read from
 * `pg`'s own connection parameters after every conversion it makes. The client is built without the
 * config's `stream`, which `pg` would call, and it never connects. A config `pg` cannot read is left
 * for `pg` to refuse at connect.
 */
function UnusableIn(config: ClientConfig): string | undefined {
  let ssl: ConnectionSsl;
  try {
    ssl = new Client({ ...config, stream: undefined }).connectionParameters.ssl;
  } catch {
    return undefined;
  }
  return IsUnusableSsl(ssl) ? Described(ssl) : undefined;
}

/**
 * Where an `ssl` setting can come from, in the order to blame them: `url` alone, as the change-feed
 * listener connects; `pool.connectionString`, which replaces `url` in the pool; and `url` with `pool`
 * merged over it, as the pool connects.
 */
function Sources(url: string, pool: PostgresPoolSettings): SslSource[] {
  const { connectionString } = pool;
  return [
    {
      name: "config.url sets ssl to ",
      config: { connectionString: url },
      advice: URL_ADVICE,
    },
    ...(connectionString
      ? [
          {
            name: "config.pool.connectionString sets ssl to ",
            config: { connectionString },
            advice: URL_ADVICE,
          },
        ]
      : []),
    {
      name: "config.pool.ssl is ",
      config: { connectionString: url, ...pool },
      advice: POOL_ADVICE,
    },
  ];
}

/** Refuses an `ssl` setting `pg` would end the process on, naming where it comes from. */
export function AssertUsable(url: string, pool: PostgresPoolSettings): void {
  for (const { name, config, advice } of Sources(url, pool)) {
    const unusable = UnusableIn(config);
    if (unusable !== undefined) {
      throw new Error(`${name}${unusable}, which pg cannot use: ${advice}`);
    }
  }
}
