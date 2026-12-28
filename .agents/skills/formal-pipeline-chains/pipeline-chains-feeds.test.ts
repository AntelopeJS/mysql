import { expect } from "chai";
import fc from "fast-check";

import { Streamed } from "./build";
import { Bounds, Lanes } from "./bounds";
import { FEED_DRAW, ResolveFeed, Script } from "./draw";
import {
  type Doc,
  Delivered,
  Evaluate,
  type FeedEvent,
  IdOf,
  type Stage,
  type Write,
} from "./model";
import { Reader } from "./reader";
import { Fixture, type Handles, TABLES } from "./seed";

/** The feeds that run side by side, each over tables of its own: a script waits far more than it works. */
const FIXTURES = Array.from({ length: 6 }, (_, lane) =>
  Fixture(`pipeline_chains_feeds_${lane}`),
);

/** Longer than the change clock's tick, so an event that is coming has come. */
const QUIET_MS = 300;
const OPEN_ATTEMPTS = 10;
const DELIVERY_MS = 20_000;
const KINDS = [undefined, "a", "b", "c"];
const IDS = ["i00", "i01", "i02", "i03", "x00", "x01"];
const NUMBERS = [0, 1, 2, 3, 4];
const OWNERS = [undefined, "o1", "o2", "o3", "o4", "missing"];

/** Every document a write can leave in the table, in the order the probe tries them. */
function Candidates(): Doc[] {
  return IDS.flatMap((_id) =>
    NUMBERS.flatMap((n) =>
      KINDS.flatMap((kind) =>
        OWNERS.map((ownerId) => {
          const doc: Doc = { _id, n, slug: `s-${_id}` };
          if (kind !== undefined) {
            doc.kind = kind;
          }
          if (ownerId !== undefined) {
            doc.ownerId = ownerId;
          }
          return doc;
        }),
      ),
    ),
  );
}

/** A document some write can leave in the table whose image the chain passes, if any. */
function Probe(stages: readonly Stage[]): Doc | undefined {
  return Candidates().find(
    (doc) => Evaluate(stages, [doc], TABLES, undefined).length === 1,
  );
}

async function Cleared(handles: Handles): Promise<void> {
  await handles.items().delete().run();
}

/**
 * Inserts the probe until the feed delivers an event, deleting it between attempts, each attempt
 * waiting twice as long as the one before. Leaves the probe in the table.
 */
async function Probed(
  handles: Handles,
  reader: Reader,
  probe: Doc,
): Promise<void> {
  for (let attempt = 0; attempt < OPEN_ATTEMPTS; attempt += 1) {
    await handles.items().insert(probe).run();
    if (await reader.next(QUIET_MS * 2 ** attempt)) {
      return;
    }
    await Cleared(handles);
  }
  throw new Error(`the feed did not open within ${OPEN_ATTEMPTS} attempts`);
}

async function Delivery(reader: Reader): Promise<FeedEvent> {
  const event = await reader.next(DELIVERY_MS);
  if (!event) {
    throw new Error(`the feed delivered no event of its open within ${DELIVERY_MS} ms`);
  }
  return event;
}

/**
 * Waits until the feed is open and every event of the writes that opened it is read. A feed opens
 * when it is first read, and a write before that is not delivered, so a document the chain passes
 * is inserted until an event comes. Those writes only insert and delete, so an update of the probe
 * fences them off: every event before its `modified` is theirs, and the reference names the
 * events after it. With no such document no write of the script is delivered either, and a pause
 * is as good.
 */
async function Opened(
  handles: Handles,
  reader: Reader,
  stages: readonly Stage[],
): Promise<void> {
  const probe = Probe(stages);
  if (!probe) {
    await reader.drain(QUIET_MS);
    return;
  }
  await Probed(handles, reader, probe);
  const id = IdOf(probe);
  const fence: Write[] = [
    { kind: "update", id, changes: { slug: "s-fence" } },
    { kind: "delete", id },
  ];
  for (const write of fence) {
    await Written(handles, write);
  }
  const events = Delivered(stages, [{ kind: "insert", doc: probe }, ...fence], TABLES);
  const marker = events.findIndex((event) => event.changeType === "modified");
  if (marker < 0) {
    throw new Error("the reference delivers no event for the update of the probe");
  }
  while ((await Delivery(reader)).changeType !== "modified") {
    continue;
  }
  for (let left = events.length - marker - 1; left > 0; left -= 1) {
    await Delivery(reader);
  }
}

async function Written(handles: Handles, write: Write): Promise<void> {
  const items = handles.items();
  if (write.kind === "insert") {
    await items.insert(write.doc).run();
  } else if (write.kind === "update") {
    await items.get(write.id).update(write.changes).run();
  } else {
    await items.get(write.id).delete().run();
  }
}

async function Received(reader: Reader, count: number): Promise<FeedEvent[]> {
  const events: FeedEvent[] = [];
  while (events.length < count) {
    const event = await reader.next(DELIVERY_MS);
    if (!event) {
      break;
    }
    events.push(event);
  }
  events.push(...(await reader.drain(QUIET_MS)));
  return events;
}

/** What a feed over `stages` delivers for the `writes`, beside the events the reference names. */
async function Observed(
  handles: Handles,
  stages: readonly Stage[],
  writes: readonly Write[],
): Promise<{ events: FeedEvent[]; expected: FeedEvent[]; message: string }> {
  const expected = Delivered(stages, writes, TABLES);
  await Cleared(handles);
  const reader = new Reader(
    Streamed(stages, handles).changes().cursor(),
  );
  try {
    await Opened(handles, reader, stages);
    for (const write of writes) {
      await Written(handles, write);
    }
    const events = await Received(reader, expected.length);
    const message = JSON.stringify({ stages, writes, expected, events });
    return { events, expected, message };
  } finally {
    await reader.close();
  }
}

describe("a change feed over a chain of stages on a real server", function () {
  this.timeout(0);

  before(() => Promise.all(FIXTURES.map((fixture) => fixture.seed([]))));
  after(() => Promise.all(FIXTURES.map((fixture) => fixture.unseed())));

  it("delivers the events the reference evaluator expects", async () => {
    const lanes = await Promise.allSettled(
      Lanes(Bounds("FEEDS_RUNS", 30, false), FIXTURES.length).map(
        (bounds, lane) =>
          fc.assert(
            fc.asyncProperty(FEED_DRAW, async (draw) => {
              const seen = await Observed(
                FIXTURES[lane].handles,
                ResolveFeed(draw),
                Script(draw),
              );
              expect(seen.events, seen.message).to.deep.equal(seen.expected);
            }),
            bounds,
          ),
      ),
    );
    for (const lane of lanes) {
      if (lane.status === "rejected") {
        throw lane.reason;
      }
    }
  });

  it("delivers both images of an update that leaves and enters a filter before two merges", async () => {
    const seen = await Observed(
      FIXTURES[0].handles,
      [
        { kind: "filter", field: "kind", compare: "eq", value: "a" },
        {
          kind: "merge",
          name: "m",
          expression: { kind: "number", value: 1 },
        },
        {
          kind: "merge",
          name: "o",
          expression: { kind: "text", value: "y" },
        },
      ],
      [
        { kind: "insert", doc: { _id: "i00", n: 1, slug: "s-i00", kind: "a" } },
        { kind: "update", id: "i00", changes: { kind: "b" } },
        { kind: "update", id: "i00", changes: { kind: "a" } },
        { kind: "delete", id: "i00" },
      ],
    );
    expect(seen.events, seen.message).to.deep.equal(seen.expected);
  });
});
