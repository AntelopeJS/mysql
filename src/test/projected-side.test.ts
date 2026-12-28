import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

import { WaitForIndexes } from "../implementations/database/schema";
import { Compiled } from "./compiled";
import { OnMysql } from "./native-sql";
import { RowsRead } from "./plans";
import { Analyze } from "./tables";

interface User {
  _id: string;
  name: string;
  rank: number;
}

interface Order {
  _id: string;
  userId: string;
  floor: number;
}

const SCHEMA_ID = "projected_side";
const INSTANCE = "one";
const USERS = 300;
const ORDERS = 10;

const schema = new Schema<{ users: User; orders: Order }>(SCHEMA_ID, {
  users: { fields: { name: "string", rank: "number" }, indexes: {} },
  orders: { fields: { userId: "string", floor: "number" }, indexes: {} },
});

function Users() {
  return schema.instance(INSTANCE).table("users");
}

function Orders() {
  return schema.instance(INSTANCE).table("orders");
}

function UserId(n: number): string {
  return `user-${String(n).padStart(3, "0")}`;
}

/** An order of each of the first users, two of them of one user, and the last of a user that is not there. */
const ALL_ORDERS = Array.from({ length: ORDERS }, (_, n): Order => ({
  _id: `order-${n}`,
  userId: n === ORDERS - 1 ? "nobody" : UserId(n === 1 ? 0 : n),
  floor: 5,
}));

const ranked = () =>
  Users().map((user) => ({
    _id: user.key("_id"),
    rank: user.key("rank"),
    kind: "user",
    next: user.key("rank").add(1),
  }));
const merged = () =>
  Users().map((user) => user.merge({ next: user.key("rank").add(1) }));

function UseTables() {
  before(async () => {
    await WaitForIndexes(SCHEMA_ID);
    await schema.createInstance(INSTANCE).run();
    await Users()
      .insert(
        Array.from({ length: USERS }, (_, n) => ({
          _id: UserId(n),
          name: UserId(USERS - 1 - n),
          rank: n,
        })),
      )
      .run();
    await Orders().insert(ALL_ORDERS).run();
    await Analyze(SCHEMA_ID, "users");
    await Analyze(SCHEMA_ID, "orders");
  });

  after(() => schema.destroyInstance(INSTANCE).run());
}

describe("the rows read for a query whose other side is projected", function () {
  this.timeout(60_000);
  UseTables();

  const sides = {
    "a pluck": () => Users().pluck("_id", "rank").cast<User>(),
    "a record": () => ranked().cast<User>(),
    "a merge": () => merged().cast<User>(),
  };
  for (const [name, side] of Object.entries(sides)) {
    const queries = {
      join: () =>
        Orders().join(
          side(),
          (order, user) => user.key("_id").eq(order.key("userId")),
          (order, user) => [order.key("_id"), user],
        ),
      "nested query": () =>
        Orders().map((order) =>
          side().filter((user) => user.key("_id").eq(order.key("userId"))),
        ),
      lookup: () => Orders().lookup(side(), "userId", "_id"),
    };
    for (const [kind, query] of Object.entries(queries)) {
      it(`are those it matches and no other: a ${kind} over ${name}`, async function () {
        if (!OnMysql()) {
          this.skip();
        }
        expect(await RowsRead(Compiled(query()))).to.be.below(USERS);
      });
    }
  }
});

describe("a query whose other side is projected", function () {
  this.timeout(60_000);
  UseTables();

  it("reads a user a left join missed as nothing, whatever its projection computes", async () => {
    const rows = await Orders()
      .join(
        ranked(),
        (order, user) => user.key("_id").eq(order.key("userId")),
        (order, user) => ({
          _id: order.key("_id"),
          user,
          kind: user.key("kind").default("none"),
          next: user.key("next").default(-1),
        }),
      )
      .orderBy("_id")
      .slice(ORDERS - 2, 2)
      .run();
    const last = ORDERS - 2;
    const found = { _id: UserId(last), rank: last, kind: "user", next: 9 };
    expect(rows[0]).to.deep.equal({
      _id: `order-${last}`,
      user: found,
      kind: "user",
      next: 9,
    });
    expect({ ...rows[1], user: rows[1].user ?? null }).to.deep.equal({
      _id: `order-${last + 1}`,
      user: null,
      kind: "none",
      next: -1,
    });
  });

  it("joins the rows its own filter kept, and misses the others", async () => {
    const kept = merged().filter((user) => user.key("rank").ge(7));
    const picked = Users()
      .filter((user) => user.key("rank").ge(7))
      .pluck("_id", "rank");
    for (const side of [kept.cast<User>(), picked.cast<User>()]) {
      const rows = await Orders()
        .join(
          side,
          (order, user) =>
            user
              .key("_id")
              .eq(order.key("userId"))
              .and(user.key("rank").gt(order.key("floor"))),
          (order, user) => ({
            _id: order.key("_id"),
            rank: user.key("rank").default(-1),
          }),
        )
        .orderBy("_id")
        .run();
      expect(rows.map(({ rank }) => rank)).to.deep.equal([
        -1, -1, -1, -1, -1, -1, -1, 7, 8, -1,
      ]);
    }
  });

  it("matches a key the projection renamed, laid or dropped by what the document holds", async () => {
    const turned = Users().map((user) => ({
      _id: user.key("name"),
      name: user.key("_id"),
    }));
    const laid = Users().map((user) => user.merge({ _id: user.key("name") }));
    for (const side of [turned.cast<User>(), laid.cast<User>()]) {
      const joined = await Orders()
        .joinInner(
          side,
          (order, user) => user.key("_id").eq(order.key("userId")),
          (order, user) => ({
            order: order.key("userId"),
            _id: user.key("_id"),
          }),
        )
        .run();
      expect(joined).to.have.lengthOf(ORDERS - 1);
      expect(joined.every(({ order, _id }) => order === _id)).to.equal(true);
      const looked = await Orders()
        .lookup(side, "userId", "_id")
        .map((order) => order.key("userId").key("_id").default("none"))
        .run();
      expect(looked).to.have.members([
        ...ALL_ORDERS.slice(0, -1).map(({ userId }) => userId),
        "none",
      ]);
    }
    const nameless = ranked().cast<User>();
    const byName = await Orders()
      .joinInner(
        nameless,
        (order, user) => user.key("name").eq(order.key("userId")),
        (order) => order,
      )
      .run();
    expect(byName).to.deep.equal([]);
    const chosen = Users()
      .pluck("_id", "rank")
      .filter((user) => user.key("rank").ge(0));
    for (const side of [nameless, chosen.cast<User>()]) {
      expect(
        await Orders()
          .lookup(side, "userId", "name")
          .map((order) => order.key("userId").default("none"))
          .distinct()
          .run(),
      ).to.deep.equal(["none"]);
    }
  });
});
