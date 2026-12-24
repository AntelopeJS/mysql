import type { Sql } from "../statement";
import type {
  FeedLoss,
  FeedPosition,
  PollAnswer,
  PollRequest,
} from "./capture";
import { OptionalUnsignedOf, UnsignedOf } from "./log-cells";

const RECREATED =
  "the change log was recreated, altered or emptied, so the events it had not read may be gone";

/**
 * A feed's position in a log numbered once its rows committed: no `seq` ever appears below one
 * already read, so the highest one read is the whole of it. A poll answers `epoch`, `frontier` and
 * the `high_water` the reaper left for the feed's table, if it ever reaped it.
 */
export class NumberedPosition implements FeedPosition {
  #watermark: bigint;

  public constructor(
    private readonly epoch: string,
    frontier: bigint,
    private readonly read: (after: bigint, request: PollRequest) => Sql,
  ) {
    this.#watermark = frontier;
  }

  public get watermark(): bigint {
    return this.#watermark;
  }

  public poll(request: PollRequest): Sql {
    return this.read(this.#watermark, request);
  }

  /**
   * A batch that was not full moves the watermark to the frontier the same statement read, so a feed
   * whose table is quiet moves with the log. A full one moves it to the last row it scanned, and the
   * next poll reads on from there.
   */
  public record({ head, last, full }: PollAnswer): FeedLoss | undefined {
    if (String(head.get("epoch")) !== this.epoch) {
      return { reason: "restarted", because: RECREATED };
    }
    const reaped = OptionalUnsignedOf(head, "high_water");
    if (reaped !== undefined && this.#watermark < reaped) {
      const gap = { from: this.#watermark + 1n, to: reaped };
      return { reason: "lapsed", gap };
    }
    const frontier = UnsignedOf(head, "frontier");
    if (full && last !== undefined) {
      this.#watermark = last;
    } else if (frontier > this.#watermark) {
      this.#watermark = frontier;
    }
    return undefined;
  }
}
