import { expect } from "chai";

import type { Driver, HeldConnection, Row } from "../../driver";
import { DIALECTS } from "../../dialect";
import { Bind, type Bound, param, sql } from "../../statement";
import { OnDriver } from "../../connection";
import {
  ReadPollOf,
  type Sharing,
} from "../../implementations/database/shared-polls";

const DIALECT = DIALECTS.postgres;

/** Far longer than a shared statement may spend on one poll. */
const LONG_MS = 1000;

/** A refusal as the server words one, which a lost connection has no severity or state for. */
const REFUSED = Object.assign(new Error("refused"), {
  severity: "ERROR",
  code: "22021",
});

/** The feeds a statement reads for, which each bind their name as their one value. */
function FeedsOf({ args }: Bound): string[] {
  return String(args.at(0)).replaceAll(/["{}]/g, "").split(",");
}

/** A server that answers each feed its own name, and what `asked` was told of the statements it ran. */
function Server(fails: (feeds: string[]) => boolean, slow?: string) {
  const ran: string[][] = [];
  const read = (feeds: string[]): Row[] => {
    let spent = 0;
    return feeds.map((name, index) => {
      spent += name === slow ? LONG_MS : 0;
      return new Map<string, string | number>([
        ["place", String(index + 1)],
        ["spent_ms", String(spent)],
        ["name", name],
      ]);
    });
  };
  const connection: Pick<HeldConnection, "read" | "release"> = {
    read: (statement) => {
      const feeds = FeedsOf(Bind(statement, DIALECT.spelling));
      ran.push(feeds);
      return fails(feeds)
        ? Promise.reject(REFUSED)
        : Promise.resolve(read(feeds));
    },
    release: () => {},
  };
  const driver: Driver = {
    dialect: DIALECT,
    poolAdvice: "",
    acquire: () => Promise.reject(new Error("no connection")),
    idle: () => ({ read: connection.read, write: () => Promise.resolve(0) }),
    end: () => Promise.resolve(),
  };
  return { driver, ran };
}

interface Feed {
  readonly name: string;
  readonly sharing: Sharing;
}

function Named(name: string): Feed {
  return { name, sharing: { apartUntil: 0, isSuspect: false } };
}

function Feeds(count: number): Feed[] {
  return Array.from({ length: count }, (_, index) => Named(`f${index}`));
}

/** What each feed's read answers when all ask at once: the name it was handed, or `failed`. */
function AskedAtOnce(driver: Driver, feeds: readonly Feed[]) {
  return OnDriver(driver, () =>
    Promise.all(
      feeds.map((feed) =>
        ReadPollOf(
          sql`SELECT ${param(feed.name)}::text AS name`,
          feed.sharing,
        ).then(
          (rows) => rows.map((row) => row.get("name")),
          () => "failed",
        ),
      ),
    ),
  );
}

function Own(feeds: readonly Feed[]) {
  return feeds.map(({ name }) => [name]);
}

describe("the polls feeds ask for at once", () => {
  it("are read as one statement up to a bound, each feed getting its own rows", async () => {
    const { driver, ran } = Server(() => false);
    const feeds = Feeds(120);
    expect(await AskedAtOnce(driver, feeds)).to.deep.equal(Own(feeds));
    expect(ran.map((each) => each.length)).to.deep.equal([50, 50, 20]);
  });

  it("are read once for the feeds that ask the same", async () => {
    const { driver, ran } = Server(() => false);
    const feeds = [Named("a"), Named("b"), Named("a")];
    expect(await AskedAtOnce(driver, feeds)).to.deep.equal(Own(feeds));
    expect(ran).to.deep.equal([["a", "b"]]);
  });

  it("fail only for the feed whose own poll fails, which reads alone from then on", async () => {
    const { driver, ran } = Server((asked) => asked.includes("f1"));
    const feeds = Feeds(3);
    const answers = [["f0"], "failed", ["f2"]];
    expect(await AskedAtOnce(driver, feeds)).to.deep.equal(answers);
    ran.length = 0;
    const later = [...feeds, Named("f3"), Named("f4")];
    expect(await AskedAtOnce(driver, later)).to.deep.equal([
      ...answers,
      ["f3"],
      ["f4"],
    ]);
    expect(ran).to.have.deep.members([["f1"], ["f0", "f2", "f3", "f4"]]);
  });

  it("are read apart once two statements in a row failed that no poll alone does", async () => {
    const { driver, ran } = Server((asked) => asked.length > 1);
    const feeds = Feeds(3);
    const shares: number[] = [];
    for (let round = 0; round < 3; round += 1) {
      ran.length = 0;
      expect(await AskedAtOnce(driver, feeds)).to.deep.equal(Own(feeds));
      shares.push(ran.filter((asked) => asked.length > 1).length);
    }
    expect(shares).to.deep.equal([1, 1, 0]);
  });

  it("no longer wait for a feed that was slow to read", async () => {
    const { driver, ran } = Server(() => false, "f1");
    const feeds = Feeds(3);
    await AskedAtOnce(driver, feeds);
    ran.length = 0;
    await AskedAtOnce(driver, feeds);
    expect(ran).to.have.deep.members([["f1"], ["f0", "f2"]]);
  });
});
