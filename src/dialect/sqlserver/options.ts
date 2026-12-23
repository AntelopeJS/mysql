import type { ConnectionConfiguration, ConnectionOptions } from "tedious";

/** The options of `tedious` that say how a server is reached, which a project may set. */
type ReachOption =
  | "appName"
  | "cancelTimeout"
  | "connectTimeout"
  | "connectionRetryInterval"
  | "connector"
  | "cryptoCredentialsDetails"
  | "encrypt"
  | "instanceName"
  | "localAddress"
  | "maxRetriesOnTransientErrors"
  | "multiSubnetFailover"
  | "packetSize"
  | "readOnlyIntent"
  | "serverName"
  | "trustServerCertificate"
  | "workstationId";

/** What a project may set of the connections to SQL Server. */
export interface SqlServerPoolSettings extends Pick<
  ConnectionOptions,
  ReachOption
> {
  /** How `tedious` signs in, such as with Microsoft Entra. Defaults to the user and password of the URL. */
  readonly authentication?: ConnectionConfiguration["authentication"];
  /** How many connections the pool opens at most. Defaults to 10. */
  readonly connectionLimit?: number;
}

const SETTINGS: Readonly<Record<keyof SqlServerPoolSettings, true>> = {
  appName: true,
  authentication: true,
  cancelTimeout: true,
  connectTimeout: true,
  connectionLimit: true,
  connectionRetryInterval: true,
  connector: true,
  cryptoCredentialsDetails: true,
  encrypt: true,
  instanceName: true,
  localAddress: true,
  maxRetriesOnTransientErrors: true,
  multiSubnetFailover: true,
  packetSize: true,
  readOnlyIntent: true,
  serverName: true,
  trustServerCertificate: true,
  workstationId: true,
};

export const DEFAULT_CONNECTION_LIMIT = 10;
const DEFAULT_PORT = 1433;
const STRICT = "strict";
/** The largest packet an encrypted connection takes. Rows arrive in a third less time than in the client's 4 KB. */
const PACKET_BYTES = 16_383;

/** Where a URL points and how it signs in, before any pool setting. */
interface Address {
  readonly server: string;
  readonly port?: number;
  readonly database?: string;
  readonly user: string;
  readonly password: string;
  readonly parameters: ReadonlyMap<string, string>;
}

function Flag(name: string, value: string): boolean {
  if (value !== "true" && value !== "false") {
    throw new Error(
      `The URL's ${name} must be true or false, received '${value}'`,
    );
  }
  return value === "true";
}

/** What each parameter of a URL sets. */
const PARAMETERS: ReadonlyMap<string, (value: string) => ConnectionOptions> =
  new Map<string, (value: string) => ConnectionOptions>([
    ["appname", (value) => ({ appName: value })],
    [
      "encrypt",
      (value) => ({
        encrypt: value === STRICT ? value : Flag("encrypt", value),
      }),
    ],
    ["instancename", (value) => ({ instanceName: value })],
    [
      "trustservercertificate",
      (value) => ({
        trustServerCertificate: Flag("trustServerCertificate", value),
      }),
    ],
  ]);

const DOMAIN = "domain";

function AddressOf(url: string): Address {
  const { hostname, port, pathname, username, password, searchParams } =
    new URL(url);
  if (hostname === "") {
    throw new Error(
      "The URL names no server: write sqlserver://<host>/<database>",
    );
  }
  const parameters = new Map(
    [...searchParams].map(([name, value]) => [name.toLowerCase(), value]),
  );
  for (const name of parameters.keys()) {
    if (name !== DOMAIN && !PARAMETERS.has(name)) {
      throw new Error(
        `The URL's parameter '${name}' names no setting of SQL Server, which takes encrypt, trustServerCertificate, instanceName, appName and domain`,
      );
    }
  }
  return {
    server: decodeURIComponent(hostname).replace(/^\[|\]$/g, ""),
    port: port === "" ? undefined : Number(port),
    database: decodeURIComponent(pathname.slice(1)) || undefined,
    user: decodeURIComponent(username),
    password: decodeURIComponent(password),
    parameters,
  };
}

/** The host and the port a URL names, for a message. */
export function EndpointOf(url: string): string {
  try {
    const { server, port, parameters } = AddressOf(url);
    const instance = parameters.get("instancename");
    return instance === undefined
      ? `${server}:${port ?? DEFAULT_PORT}`
      : `${server}\\${instance}`;
  } catch {
    return "the configured host";
  }
}

function SignInOf({
  user,
  password,
  parameters,
}: Address): NonNullable<ConnectionConfiguration["authentication"]> {
  const domain = parameters.get(DOMAIN);
  return domain === undefined
    ? { type: "default", options: { userName: user, password } }
    : { type: "ntlm", options: { userName: user, password, domain } };
}

/**
 * How `tedious` reaches the server a URL names. What the URL says wins over the same setting of the
 * pool. A named instance has a port of its own, which the server's browser service answers.
 */
export function ConfigurationOf(
  url: string,
  pool: SqlServerPoolSettings,
): ConnectionConfiguration & { readonly options: ConnectionOptions } {
  const address = AddressOf(url);
  const { authentication, connectionLimit: _limit, ...reach } = pool;
  const options = [...address.parameters].reduce<ConnectionOptions>(
    (stated, [name, value]) => ({
      ...stated,
      ...PARAMETERS.get(name)?.(value),
    }),
    reach,
  );
  const port =
    address.port ??
    (options.instanceName === undefined ? DEFAULT_PORT : undefined);
  return {
    server: address.server,
    authentication: authentication ?? SignInOf(address),
    options: {
      packetSize: PACKET_BYTES,
      ...options,
      database: address.database,
      port,
    },
  };
}

/** Refuses a setting the module sets itself, and one `tedious` has no use for, by its name. */
export function AssertPoolSettings(
  url: string,
  pool: SqlServerPoolSettings,
): void {
  ConfigurationOf(url, pool);
  const refused = Object.keys(pool).filter(
    (name) => !Object.hasOwn(SETTINGS, name),
  );
  if (refused.length > 0) {
    throw new Error(
      `pool.${refused.join(", pool.")} cannot be set on SQL Server, which takes ${Object.keys(SETTINGS).join(", ")}`,
    );
  }
  const { connectionLimit } = pool;
  if (
    connectionLimit !== undefined &&
    (!Number.isSafeInteger(connectionLimit) || connectionLimit < 1)
  ) {
    throw new Error(
      `pool.connectionLimit must be a positive safe integer, received ${String(connectionLimit)}`,
    );
  }
}
