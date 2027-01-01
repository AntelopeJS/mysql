import type { QueryStage } from "@antelopejs/interface-database/common";
import { CROSS_INSTANCE } from "@antelopejs/interface-database/schema";

import { Logger } from "../../logger";
import type { Sql } from "../../statement";
import type { Dialect } from "../../dialect";
import type {
  FeedGap,
  FeedLoss,
  FeedPosition,
  PollRequest,
} from "../../dialect/capture";
import { StateOf } from "../../dialect/log-cells";
import { TableLabel } from "../../dialect/names";
import { GetOptions, IsExternal, type ResolvedOptions } from "../../config";
import {
  GetDialect,
  IsDisconnecting,
  OnDedicatedConnection,
  RegisterBeforeDisconnect,
  type Row,
  Write,
} from "../../connection";
import type { TablePlan } from "./plan";
import type { TableModel } from "./fields";
import type { RowObject } from "./result";
import type { TableOrigin } from "./relation";
import { WaitForSchemaReady } from "./schema";
import { RegisteredOrigin } from "./selection";
import { EnsureTriggers } from "./change-log";
import { SubscribeToChanges } from "./change-loop";
import { Sequence } from "./sequencer";
import { Rest } from "./feed-rest";
import {
  MayShare,
  ReadPollOf,
  SharedLimit,
  type Sharing,
} from "./shared-polls";
import { CompileFeed, type FeedPlan } from "./feed-pipeline";
import {
  type FeedTarget,
  type LoggedEvent,
  ReadPoll,
  RequestOf,
} from "./feed-poll";
import {
  AssertDistinctInstanceId,
  DEFAULT_INSTANCE_ID,
  OptionsOf,
} from "./utils";
import { IsString } from "./guards";

/**
 * Why a feed stopped, and therefore what a read arriving after it is told.
 * `lapsed` and `restarted` are losses and raise, naming the feed and the range that went;
 * `tooDeep` raises, naming the last `seq` the feed got past; `closed` is an ending and resolves
 * an empty batch.
 */
type FeedEnd =
  | { reason: "closed" }
  | (FeedLoss & { target: FeedTarget })
  | { reason: "tooDeep"; target: FeedTarget; after: bigint };

const CLOSED: FeedEnd = { reason: "closed" };

const EMPTY = 0;

/** The events a narrow poll reads, so the one it fails on is the one too deep to build. */
const NARROW_LIMIT = 1;

const POLL_FAILED = "a change feed's poll failed and will be retried";

const EXTERNAL_FEED =
  'Change feeds are not available in mode "external": an external instance keeps no change log on the client\'s database';

/**
 * Everything a feed reaches outside itself, injected as one **named** object.
 *
 * Production supplies none of it. A spec supplies all of it, which is what lets the watermark, the
 * lag ending and the restart ending be stated without a server, and they have to be stated
 * somewhere, because **the conformance suite reaches none of them**. It rides on the state rather
 * than on module scope, so a spec's seam cannot outlive its own call.
 */
export interface FeedEnvironment {
  dialect: () => Dialect;
  origin: (schemaId: string, tableId: string) => TableOrigin;
  install: (plan: TablePlan) => Promise<void>;
  /** Numbers every row that committed, where the log is numbered, then answers where the log stands. */
  open: () => Promise<FeedPosition>;
  /** Reads a poll, in one statement with those of other feeds where it is given how its feed shares. */
  read: (statement: Sql, sharing?: Sharing) => Promise<Row[]>;
  subscribe: (table: string, wake: () => void) => Promise<() => void>;
}

/** The connected server, which a test wraps to watch what a feed reads. */
export const LIVE: FeedEnvironment = {
  dialect: GetDialect,
  origin: RegisteredOrigin,
  install: async (plan) => {
    await EnsureTriggers(plan);
    await Write(GetDialect().capture.birth);
  },
  open: () =>
    OnDedicatedConnection(async (session) => {
      const { capture } = GetDialect();
      if (capture.numbering) {
        await Sequence(session, capture.numbering, "wait");
      }
      return capture.position(StateOf(await session.read(capture.opening)));
    }),
  read: ReadPollOf,
  subscribe: SubscribeToChanges,
};

interface FeedState {
  chain: Promise<unknown>;
  target?: FeedTarget;
  plan?: FeedPlan;
  /** What each poll asks for, until the plan or the size of its batch changes. */
  request?: PollRequest;
  /** The declaration `plan` was compiled from, which a registration of the table replaces. */
  model?: TableModel;
  position?: FeedPosition;
  buffer: RowObject[];
  end?: FeedEnd;
  wake?: () => void;
  woken: boolean;
  /** How many polls in a row were full. After one, the log may hold more, so the next runs without a wait. */
  fullBatches: number;
  /**
   * Whether the feed polls one event at a time, as it does from the first poll that failed on a
   * document deeper than the server builds, so it delivers every event before that one.
   */
  narrow: boolean;
  sharing: Sharing;
  ending: Promise<void>;
  endNow: () => void;
  unsubscribe?: () => void;
  env: FeedEnvironment;
}

/** A feed whose `Open` has run, which is the only state a poll is ever made from. */
interface OpenFeed extends FeedState {
  target: FeedTarget;
  plan: FeedPlan;
  model: TableModel;
  position: FeedPosition;
}

function IsOpen(state: FeedState): state is OpenFeed {
  return (
    state.target !== undefined &&
    state.plan !== undefined &&
    state.model !== undefined &&
    state.position !== undefined
  );
}

/**
 * How many ended feeds keep their entry before the oldest is dropped.
 * No forgotten-range guard beside it: a feed that re-opens costs an object, not a connection.
 */
const REMEMBERED_ENDINGS = 1024;

const feeds = new Map<number, FeedState>();

/** The feeds subscribed to their table's changes, whose polls may share a statement. */
const subscribed = new Set<FeedState>();

const retired: number[] = [];

let isSweeping = false;

function Ignore() {}

function Named(target: FeedTarget): string {
  return `${target.schemaId}.${target.tableId}`;
}

/** Names the range that went, which is the whole reason the reaper records a high-water at all. */
function LapsedMessage(target: FeedTarget, gap: FeedGap): string {
  return `change feed on '${Named(target)}' fell behind the retention window (changeRetentionMs): events ${gap.from} through ${gap.to} were reaped before it read them, so it cannot continue; re-open the feed`;
}

function TooDeepMessage(target: FeedTarget, after: bigint): string {
  return `change feed on '${Named(target)}' cannot deliver its next event after seq ${after}: the event's document nests deeper than the server builds a JSON document (100 levels on MySQL), so it cannot continue; re-open the feed to read on from the newest event`;
}

function RestartedMessage(target: FeedTarget, because: string): string {
  return `change feed on '${Named(target)}' cannot continue: ${because}; re-open the feed`;
}

function Registered(reqId: number, env?: FeedEnvironment): FeedState {
  const known = feeds.get(reqId);
  if (known) {
    return known;
  }
  let endNow = Ignore;
  const ending = new Promise<void>((resolve) => {
    endNow = resolve;
  });
  const state: FeedState = {
    chain: Promise.resolve(),
    buffer: [],
    woken: false,
    fullBatches: 0,
    narrow: false,
    sharing: { apartUntil: 0, isSuspect: false },
    ending,
    endNow,
    env: env ?? LIVE,
  };
  feeds.set(reqId, state);
  return state;
}

export function IsRegisteredFeed(reqId: number): boolean {
  return feeds.has(reqId);
}

/** Records an ending and drops the oldest once the registry is over its bound. */
function Forget(reqId: number) {
  retired.push(reqId);
  while (retired.length > REMEMBERED_ENDINGS) {
    const dropped = retired.shift();
    if (dropped === undefined) {
      break;
    }
    feeds.delete(dropped);
  }
}

/** Ends the feed once, stops its wakes, and releases whatever read is waiting on it. */
function Retire(reqId: number, state: FeedState, end: FeedEnd) {
  if (!state.end) {
    state.end = end;
    Forget(reqId);
  }
  state.unsubscribe?.();
  state.unsubscribe = undefined;
  subscribed.delete(state);
  state.endNow();
  Wake(state);
}

/**
 * Releases a feed that is waiting, and remembers the wakeup for one that is not.
 * Without the flag a wake landing mid-poll is dropped and the next wait runs in full.
 */
function Wake(state: FeedState) {
  state.woken = true;
  const waiting = state.wake;
  state.wake = undefined;
  waiting?.();
}

/** Resolves on a wake for this feed, once `rest` calls it, or on the feed ending. */
function Waited(
  state: FeedState,
  rest: (wake: () => void) => () => void,
): Promise<void> {
  if (state.woken) {
    state.woken = false;
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const stop = rest(() => {
      state.wake = undefined;
      resolve();
    });
    state.wake = () => {
      stop();
      resolve();
    };
  });
}

/** Whether either side passed the feed's stages: a row entering or leaving them is delivered. */
function Admitted(event: LoggedEvent): boolean {
  return event.old?.matched === true || event.new?.matched === true;
}

/**
 * One logged event as the contract's `Changes<T>`.
 * The two sides follow the operation rather than the membership, and an absent side stays absent.
 */
function Delivered(event: LoggedEvent): RowObject {
  const change: RowObject = { changeType: event.op };
  if (event.op !== "added") {
    change.oldValue = event.old?.doc ?? null;
  }
  if (event.op !== "removed") {
    change.newValue = event.new?.doc ?? null;
  }
  return change;
}

/** The most events the next poll reads: a statement that may hold those of many feeds reads fewer of each. */
function BatchSize(
  { narrow, sharing }: FeedState,
  { changeBatchSize }: ResolvedOptions,
  shares: boolean,
): number {
  if (narrow) {
    return NARROW_LIMIT;
  }
  return shares
    ? Math.min(changeBatchSize, SharedLimit(sharing, subscribed.size))
    : changeBatchSize;
}

/**
 * One poll: read what the feed's position asks for, let it check that nothing was lost and move past
 * what was scanned, admitted or not, and buffer what arrived.
 */
async function Poll(
  reqId: number,
  state: OpenFeed,
  options: ResolvedOptions,
): Promise<void> {
  const { env, target, plan, position, fullBatches } = state;
  const shares = MayShare(env.dialect(), plan, fullBatches);
  const limit = BatchSize(state, options, shares);
  if (state.request?.limit !== limit) {
    state.request = RequestOf(
      plan,
      target,
      limit,
      options.changePollIntervalMs,
    );
  }
  const rows = await state.env.read(
    position.poll(state.request),
    shares ? state.sharing : undefined,
  );
  const { head, scanned } = ReadPoll(rows, plan.decode);
  const full = scanned.length >= limit;
  const loss = position.record({ head, last: scanned.at(-1)?.seq, full });
  if (loss) {
    Retire(reqId, state, { ...loss, target });
    return;
  }
  state.fullBatches = full ? state.fullBatches + 1 : 0;
  for (const event of scanned) {
    if (Admitted(event)) {
      state.buffer.push(Delivered(event));
    }
  }
}

/**
 * Polls with the table's declaration as it is registered now. A registration of the table since the
 * plan was compiled gives it another model, and the stages are compiled again against it, so a field
 * declared since then is read from its column once values move there.
 */
async function Polled(
  reqId: number,
  state: OpenFeed,
  stages: QueryStage[],
  options: ResolvedOptions,
): Promise<void> {
  const { schemaId, tableId } = state.target;
  const origin = state.env.origin(schemaId, tableId);
  if (origin.model !== state.model) {
    state.plan = CompileFeed(Between(stages), origin, state.env.dialect());
    state.model = origin.model;
    state.request = undefined;
  }
  return Poll(reqId, state, options);
}

const ROOT_LENGTH = 3;

function RootId(stages: QueryStage[], index: number): string {
  const id: unknown = OptionsOf(stages[index])?.id;
  return IsString(id) ? id : "";
}

/** The stages between the `schema`/`instance`/`table` prefix and the trailing `changes`. */
function Between(stages: QueryStage[]): QueryStage[] {
  return stages.slice(ROOT_LENGTH, stages.length - 1);
}

/** The stored instance a feed reads, as its root's `instance` stage names it. */
function InstanceOf(stages: QueryStage[]): FeedTarget["instance"] {
  const id: unknown = OptionsOf(stages[1])?.id;
  if (id === CROSS_INSTANCE) {
    return CROSS_INSTANCE;
  }
  if (id === undefined || id === null) {
    return DEFAULT_INSTANCE_ID;
  }
  if (!IsString(id)) {
    throw new Error("An instance id must be a string or CROSS_INSTANCE");
  }
  return id;
}

/** Asks for the wakes of the feed's table, and gives them up at once when the feed ended meanwhile. */
async function Subscribe(state: FeedState, target: FeedTarget): Promise<void> {
  const stop = await state.env.subscribe(TableLabel(target.table), () =>
    Wake(state),
  );
  if (state.end) {
    stop();
  } else {
    state.unsubscribe = stop;
    subscribed.add(state);
  }
}

/**
 * Opens the feed: install the table's triggers, number everything already committed where the log
 * is numbered, take the feed's position in the log, and subscribe to the table's changes.
 *
 * A change committed before this point is not delivered. One whose transaction is still open is
 * numbered once it commits, so it is delivered: the at-least-once edge, in the right direction.
 * Numbering what committed is what an open waits on, so it takes longer the more rows no feed
 * and no reaper pass has numbered yet. A feed closed while it opened never subscribes: the clock
 * would otherwise tick for it until the pool ends.
 */
async function Open(state: FeedState, stages: QueryStage[]): Promise<void> {
  const schemaId = RootId(stages, 0);
  const tableId = RootId(stages, 2);
  const instance = InstanceOf(stages);
  await WaitForSchemaReady(schemaId);
  if (IsExternal()) {
    throw new Error(EXTERNAL_FEED);
  }
  const origin = state.env.origin(schemaId, tableId);
  const dialect = state.env.dialect();
  if (instance !== CROSS_INSTANCE) {
    AssertDistinctInstanceId(instance, dialect.names);
  }
  const plan = CompileFeed(Between(stages), origin, dialect);
  await state.env.install(origin.plan);
  const position = await state.env.open();
  const target: FeedTarget = {
    schemaId,
    tableId,
    table: origin.plan,
    instance,
  };
  state.target = target;
  state.plan = plan;
  state.model = origin.model;
  state.position = position;
  if (!state.end) {
    await Subscribe(state, target);
  }
}

/**
 * Opens the feed, and ends it when the open fails: a read that rejects has released its feed, and
 * the consumer never reads it again nor closes it.
 */
async function Opened(
  reqId: number,
  state: FeedState,
  stages: QueryStage[],
): Promise<void> {
  try {
    await Open(state, stages);
  } catch (err) {
    Retire(reqId, state, CLOSED);
    throw err;
  }
}

/**
 * Answers a poll that failed on a document deeper than the server builds. A poll of a batch says
 * only that some event in it is too deep, so the feed reads on one event at a time, at once, and
 * delivers every event before that one. A poll of one event names it, and ends the feed after the
 * last event it got past.
 */
function Deepened(reqId: number, state: OpenFeed): void {
  if (!state.narrow) {
    state.narrow = true;
    state.fullBatches = 1;
    return;
  }
  Retire(reqId, state, {
    reason: "tooDeep",
    target: state.target,
    after: state.position.watermark,
  });
}

function Ended(end: FeedEnd): RowObject[] {
  switch (end.reason) {
    case "closed":
      return [];
    case "lapsed":
      throw new Error(LapsedMessage(end.target, end.gap));
    case "restarted":
      throw new Error(RestartedMessage(end.target, end.because));
    case "tooDeep":
      throw new Error(TooDeepMessage(end.target, end.after));
  }
}

/**
 * Answers the events one poll admitted, waiting for as long as it takes for one, with a transient
 * failure retried not fatal. It never waits for more once it holds one, so each event is handed
 * over as it arrives. The poll is raced against the feed's own ending, since `pool.end()` abandons
 * queued acquisitions.
 */
async function Advance(
  reqId: number,
  state: FeedState,
  stages: QueryStage[],
  options: ResolvedOptions,
): Promise<RowObject[]> {
  if (isSweeping || IsDisconnecting()) {
    Retire(reqId, state, CLOSED);
  }
  for (;;) {
    if (state.end) {
      return Ended(state.end);
    }
    if (state.buffer.length > EMPTY) {
      return state.buffer.splice(EMPTY);
    }
    if (!IsOpen(state)) {
      await Opened(reqId, state, stages);
      continue;
    }
    state.woken = false;
    let hasFailed = false;
    const open = state;
    await Promise.race([
      Polled(reqId, open, stages, options).catch((err: unknown) => {
        if (err instanceof Error && open.env.dialect().capture.tooDeep(err)) {
          Deepened(reqId, open);
        } else if (!open.end) {
          open.fullBatches = 0;
          hasFailed = true;
          Logger.Warn(POLL_FAILED, err);
        }
      }),
      state.ending,
    ]);
    if (
      state.buffer.length === EMPTY &&
      !state.end &&
      state.fullBatches === 0
    ) {
      const dialect = state.env.dialect();
      await Waited(state, (wake) => Rest(dialect, options, hasFailed, wake));
    }
  }
}

/**
 * Answers the next events of the feed named by `reqId`, opening it on the first read. A read hands
 * over the events one poll admitted, in log order, and an empty answer means the feed was closed.
 *
 * Every read on one `reqId` is chained onto the last, the open included: two overlapping reads
 * would both poll from the same watermark, deliver the same events twice and advance it once. The
 * consumer's `next()` prevents neither.
 *
 * The options are read here, synchronously, so a spec can drive a feed through a temporary
 * configuration without the set outliving the call.
 */
export function ReadFeedEvents(
  reqId: number,
  stages: QueryStage[],
  env?: FeedEnvironment,
): Promise<RowObject[]> {
  const options = GetOptions();
  const state = Registered(reqId, env);
  const next = state.chain.then(() => Advance(reqId, state, stages, options));
  state.chain = next.then(Ignore, Ignore);
  return next;
}

/**
 * Closes the feed named by `reqId`, behind whatever read is still in flight on it.
 *
 * Total, as the contract requires, and deliberately **not** chained the way a cursor's close is: a
 * feed's pending read may be waiting indefinitely on a quiet table, so a close that queued behind
 * it would never run. Ending the state and waking the waiter is what lets that read resolve.
 */
export function CloseOneFeed(reqId: number): Promise<void> {
  Retire(reqId, Registered(reqId), CLOSED);
  return Promise.resolve();
}

/**
 * Ends every feed, and is registered to run before the pool is ended.
 *
 * A feed holds no connection between polls, so this exists so an abandoned feed's pending read
 * resolves an empty batch instead of being left suspended forever, and so a read starting during
 * the sweep, or after it while the disconnect still waits for something else, ends rather than
 * opening a connection the teardown will not wait for. Teardown is an ending, not a loss, which is
 * why it resolves rather than rejects.
 */
export async function CloseAllFeeds(): Promise<void> {
  isSweeping = true;
  try {
    for (const [reqId, state] of feeds.entries()) {
      Retire(reqId, state, CLOSED);
    }
    await Promise.resolve();
  } finally {
    isSweeping = false;
  }
}

RegisterBeforeDisconnect(CloseAllFeeds);
