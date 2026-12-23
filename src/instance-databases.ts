import {
  GetOptions,
  INSTANCE_PLACEHOLDER,
  type ResolvedInstanceDatabases,
} from "./config";
import {
  AcquireConnection,
  OnDriver,
  OpenDatabase,
  Read,
  RegisterBeforeDisconnect,
  type Row,
} from "./connection";
import { InstancePools } from "./instance-pools";
import { ident, sql, stored } from "./statement";

/** The instance ids the list query answered, and when. */
interface Listing {
  readonly ids: readonly string[];
  readonly readAt: number;
}

/** The database of a listed instance, for as long as a statement uses it. */
export interface InstanceDatabase {
  readonly instance: string;
  readonly database: string;
  /** Runs `work` so that every statement it runs reaches the instance's database. */
  run<T>(work: () => Promise<T>): Promise<T>;
  /** Gives the database's pool back; a second call does nothing. */
  release(): void;
}

/** How long a listing answers which ids exist before the list query runs again. */
const LISTING_TTL_MS = 30_000;

/** The least time between two reads of the list for ids it does not hold. */
const LISTING_RETRY_MS = 1_000;

let pools: InstancePools | undefined;
let listing: Listing | undefined;
let pendingListing: Promise<Listing> | undefined;

function Settings(): ResolvedInstanceDatabases {
  const settings = GetOptions().instanceDatabases;
  if (!settings) {
    throw new Error(
      "instanceDatabases is not configured, so a schema instance names no database",
    );
  }
  return settings;
}

function Pools(): InstancePools {
  pools ??= new InstancePools(Settings(), OpenDatabase);
  return pools;
}

/** Whether one connection reads every database of the server, so that an instance needs no pool of its own. */
export function ReadsTogether(): boolean {
  return GetOptions().family.databases?.kind === "together";
}

/**
 * Runs the list query with `database` as the connection's own. A connection that can change its
 * database is closed after it did, so no other statement finds it elsewhere.
 */
async function ReadFrom(database: string, query: string): Promise<Row[]> {
  if (!ReadsTogether()) {
    const lease = await Pools().lease(database);
    try {
      return await OnDriver(lease.driver, () => Read(stored(query)));
    } finally {
      lease.release();
    }
  }
  const connection = await AcquireConnection();
  try {
    await connection.apply(sql`USE ${ident(database)}`);
    return await connection.read(stored(query));
  } finally {
    connection.destroy();
  }
}

/** The ids of the list query's first column, without the rows that hold none. */
function IdsOf(rows: readonly Row[]): string[] {
  return rows.flatMap((row) => {
    const [first] = row.entries();
    const cell = first?.[1] ?? null;
    return cell === null ? [] : [String(cell)];
  });
}

async function ReadListing(): Promise<Listing> {
  const { database, query } = Settings().list;
  const rows = await (database === undefined
    ? Read(stored(query))
    : ReadFrom(database, query));
  return { ids: IdsOf(rows), readAt: Date.now() };
}

/** Reads the list once for every caller waiting on it. */
function RefreshListing(): Promise<Listing> {
  pendingListing ??= ReadListing()
    .then((read) => {
      listing = read;
      return read;
    })
    .finally(() => {
      pendingListing = undefined;
    });
  return pendingListing;
}

/** Every instance id the list query answers, read again on each call. */
export async function ListInstanceIds(): Promise<string[]> {
  return [...(await RefreshListing()).ids];
}

/**
 * Whether the list query answers an id. One a kept listing does not hold is looked for in a fresh
 * one, for an instance created since.
 */
async function IsListed(instance: string): Promise<boolean> {
  const age = Date.now() - (listing?.readAt ?? 0);
  if (listing && age < LISTING_TTL_MS) {
    if (listing.ids.includes(instance)) {
      return true;
    }
    if (age < LISTING_RETRY_MS) {
      return false;
    }
  }
  return (await RefreshListing()).ids.includes(instance);
}

/**
 * The database of an instance, refused unless the list query answers its id: the id reaches the
 * name of a database, so nothing connects on the caller's word alone.
 */
export async function DatabaseOfInstance(
  instance: string,
): Promise<InstanceDatabase> {
  if (!(await IsListed(instance))) {
    throw new Error(
      `Instance '${instance}' is not one that instanceDatabases.list.query answers, so it names no database`,
    );
  }
  const database = Settings().database.replaceAll(
    INSTANCE_PLACEHOLDER,
    () => instance,
  );
  if (ReadsTogether()) {
    return { instance, database, run: (work) => work(), release: () => {} };
  }
  const lease = await Pools().lease(database);
  return {
    instance,
    database,
    run: (work) => OnDriver(lease.driver, work),
    release: () => lease.release(),
  };
}

/** Closes every instance pool and forgets the listing; the pool of `url` is `Disconnect`'s. */
async function CloseInstancePools(): Promise<void> {
  const open = pools;
  pools = undefined;
  listing = undefined;
  await open?.end();
}

RegisterBeforeDisconnect(CloseInstancePools);
