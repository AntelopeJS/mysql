import type { QueryStage } from "@antelopejs/interface-database/common";

import type { Sql } from "../../statement";
import {
  AcquireConnection,
  GetDialect,
  type HeldConnection,
  OnDedicatedConnection,
} from "../../connection";
import { ReapOnce } from "../../implementations/database/reaper";
import {
  CloseOneFeed,
  type FeedEnvironment,
  LIVE,
  ReadFeedEvents,
} from "../../implementations/database/feeds";
import { sql } from "../../statement";
import { Pause } from "../watch";
import { WithOptions } from "../unit/spec-fixture";

/** The events one poll reads at most, few enough that a test's writes fill several. */
export const BATCH_SIZE = 2;

/** A poll far more often than PostgreSQL announces, so a feed reads on with nothing to wake it. */
const POLLING = { changePollIntervalMs: 10, changeBatchSize: BATCH_SIZE };

/** More polls than a feed needs to read the log past what a test wrote, and wait again. */
const ENOUGH_POLLS = 10;

const DEADLINE_MS = 10_000;
const TICK_MS = 5;

let nextReqId = -900_000;

/** A feed's id no other test reads by. */
export function NextReqId(): number {
  nextReqId -= 1;
  return nextReqId;
}

/** Answers what one read of the feed delivers, in batches of {@link BATCH_SIZE}. */
export function ReadEvents(
  reqId: number,
  stages: QueryStage[],
  env?: FeedEnvironment,
): Promise<unknown[]> {
  return WithOptions(POLLING, () => ReadFeedEvents(reqId, stages, env));
}

/** Deletes every row the change log holds, as a reaper past its retention does. */
export async function ReapEverything(): Promise<boolean> {
  return OnDedicatedConnection((session) => ReapOnce(session, GetDialect(), 0));
}

/** A connection in a transaction that has drawn its id, which orders it among the open ones. */
export async function BegunWithXid(): Promise<HeldConnection> {
  const connection = await AcquireConnection();
  await connection.begin("session");
  await connection.apply(sql`SELECT pg_current_xact_id()`);
  return connection;
}

/** A feed read to its end in the background, which counts its polls and keeps their statements. */
export class PolledFeed {
  readonly delivered: unknown[] = [];
  failure?: unknown;
  private readonly reqId = NextReqId();
  private readonly polls: Sql[] = [];
  private finished = 0;
  private readonly reading: Promise<void>;

  private constructor(private readonly stages: QueryStage[]) {
    this.reading = this.consume().catch((err: unknown) => {
      this.failure = err;
    });
  }

  /** Answers the feed once it has polled past what was committed before it opened. */
  static async open(stages: QueryStage[]): Promise<PolledFeed> {
    const feed = new PolledFeed(stages);
    await feed.settles();
    return feed;
  }

  /** The statement of the latest poll. */
  get latestPoll(): Sql {
    return this.polls[this.polls.length - 1];
  }

  /** Waits for as many polls as let the feed deliver whatever has committed, or for its end. */
  async settles(): Promise<void> {
    const enough = this.finished + ENOUGH_POLLS;
    await this.until(
      () => this.failure !== undefined || this.finished >= enough,
    );
  }

  /** What the feed delivered once it holds `count` events, and has polled on without another. */
  async receives(count: number): Promise<unknown[]> {
    await this.until(() => this.delivered.length >= count);
    await this.settles();
    return [...this.delivered];
  }

  async close(): Promise<void> {
    await CloseOneFeed(this.reqId);
    await this.reading;
  }

  private async until(isReached: () => boolean): Promise<void> {
    const deadline = Date.now() + DEADLINE_MS;
    while (!isReached()) {
      if (Date.now() > deadline) {
        throw new Error(
          `the feed delivered ${this.delivered.length} events in ${this.finished} polls, then ${String(this.failure ?? "nothing more")}`,
        );
      }
      await Pause(TICK_MS);
    }
  }

  private async consume(): Promise<void> {
    const env: FeedEnvironment = {
      ...LIVE,
      read: async (statement) => {
        this.polls.push(statement);
        const rows = await LIVE.read(statement);
        this.finished += 1;
        return rows;
      },
    };
    for (;;) {
      const events = await ReadEvents(this.reqId, this.stages, env);
      if (events.length === 0) {
        return;
      }
      this.delivered.push(...events);
    }
  }
}
