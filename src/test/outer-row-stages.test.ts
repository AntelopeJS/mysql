import type { ValueProxy } from "@antelopejs/interface-database";
import {
  AllBySlug,
  BySlug,
  ByText,
  CountsByKind,
  EachOwner,
  ExpectEach,
  type Item,
  type KindCount,
  KindsViewed,
  type Owner,
  Items,
  Seed,
  SortedByKind,
  Stored,
  Unseed,
  Viewed,
} from "./outer-row-fixture";
import { OnPostgres } from "./native-sql";

/** The groups a query that reads the outer row folds its items into, by kind. */
function KindGroups(owner: ValueProxy<Owner>) {
  return Items()
    .filter((item) => item.key("views").eq(owner.key("take")))
    .group("kind", (stream, kind) => ({ kind, count: stream.count() }));
}

async function CountAfterGroup(): Promise<void> {
  const read = await EachOwner((owner) => KindGroups(owner).count());
  ExpectEach(read, (take) => KindsViewed(take).length);
}

async function FilterAfterGroup(): Promise<void> {
  const read = await EachOwner((owner) =>
    KindGroups(owner).filter((group) => group.key("count").gt(1)),
  );
  ExpectEach(
    read.map((row) => ({ id: row.id, value: SortedByKind(row.value) })),
    (take) => CountsByKind(Viewed(take)).filter((group) => group.count > 1),
  );
}

/** Kinds from the last by text. A missing kind sorts lowest, but highest on PostgreSQL. */
function Descending(left: KindCount, right: KindCount): number {
  if (left.kind === null || right.kind === null) {
    return (left.kind === null) === OnPostgres() ? -1 : 1;
  }
  return ByText(right.kind, left.kind);
}

async function OrderAndSliceAfterGroup(): Promise<void> {
  const read = await EachOwner((owner) =>
    KindGroups(owner).orderBy("kind", "desc").slice(0, 2),
  );
  ExpectEach(read, (take) =>
    CountsByKind(Viewed(take)).sort(Descending).slice(0, 2),
  );
}

async function MapAfterGroup(): Promise<void> {
  const read = await EachOwner((owner) =>
    KindGroups(owner).map((group) => group.key("kind")),
  );
  ExpectEach(
    read.map((row) => ({ id: row.id, value: [...row.value].sort(ByText) })),
    KindsViewed,
  );
}

/** `o3` reads no item, so the default stands in for the maximum of none. */
async function DefaultAfterAggregate(): Promise<void> {
  const read = await EachOwner((owner) =>
    Items()
      .filter((item) => item.key("views").eq(owner.key("take")))
      .max("views")
      .default(-1),
  );
  ExpectEach(read, (take) => (Viewed(take).length > 0 ? take : -1));
}

/** The first `take` items of `take` views by slug, bounded by a count the outer row holds. */
function Sliced(owner: ValueProxy<Owner>) {
  return Items()
    .filter((item) => item.key("views").eq(owner.key("take")))
    .orderBy("slug")
    .slice(0, owner.key("take"));
}

function SlicedItems(take: number): Item[] {
  return BySlug(Viewed(take)).slice(0, take);
}

async function OrderAfterComputedSlice(): Promise<void> {
  const read = await EachOwner((owner) =>
    Sliced(owner).orderBy("slug", "desc"),
  );
  ExpectEach(read, (take) => SlicedItems(take).reverse().map(Stored));
}

/**
 * Two constant slices, then one the outer row bounds, over the documents a pluck makes. MariaDB walks
 * those rows as documents of no table.
 */
function SlicedThrice(owner: ValueProxy<Owner>) {
  return Items()
    .orderBy("slug")
    .pluck("slug", "kind")
    .slice(3, 6)
    .slice(0, 5)
    .slice(0, owner.key("take"));
}

function PluckedThrice(take: number): Pick<Item, "slug" | "kind">[] {
  return AllBySlug()
    .slice(3, 8)
    .slice(0, take)
    .map(({ slug, kind }) => ({ slug, kind }));
}

async function OrderAfterThreeSlices(): Promise<void> {
  const read = await EachOwner((owner) =>
    SlicedThrice(owner).orderBy("slug", "desc"),
  );
  ExpectEach(read, (take) => PluckedThrice(take).reverse());
}

async function OrderAfterThreeSlicesAndFilter(): Promise<void> {
  const read = await EachOwner((owner) =>
    SlicedThrice(owner)
      .filter((item) => item.key("kind").ne("a"))
      .orderBy("slug", "desc"),
  );
  ExpectEach(read, (take) =>
    PluckedThrice(take)
      .filter((item) => item.kind !== "a")
      .reverse(),
  );
}

async function FilterAfterComputedSlice(): Promise<void> {
  const read = await EachOwner((owner) =>
    Sliced(owner).filter((item) => item.key("kind").ne("a")),
  );
  ExpectEach(read, (take) =>
    SlicedItems(take)
      .filter((item) => item.kind !== "a")
      .map(Stored),
  );
}

async function MapAfterComputedSlice(): Promise<void> {
  const read = await EachOwner((owner) =>
    Sliced(owner).map((item) => item.key("slug")),
  );
  ExpectEach(read, (take) => SlicedItems(take).map((item) => item.slug));
}

async function DistinctAfterComputedSlice(): Promise<void> {
  const read = await EachOwner((owner) => Sliced(owner).distinct("kind"));
  ExpectEach(
    read.map((row) => ({ id: row.id, value: [...row.value].sort(ByText) })),
    (take) =>
      [...new Set(SlicedItems(take).map((item) => item.kind))].sort(ByText),
  );
}

async function CountAfterComputedSlice(): Promise<void> {
  const read = await EachOwner((owner) => Sliced(owner).count());
  ExpectEach(read, (take) => SlicedItems(take).length);
}

async function GroupAfterComputedSlice(): Promise<void> {
  const read = await EachOwner((owner) =>
    Sliced(owner).group("kind", (stream, kind) => ({
      kind,
      count: stream.count(),
    })),
  );
  ExpectEach(
    read.map((row) => ({ id: row.id, value: SortedByKind(row.value) })),
    (take) => CountsByKind(SlicedItems(take)),
  );
}

/** A filter after the slice walks its rows twice, and `getAll` still reads the index's fields. */
async function GetAllAfterComputedSlice(): Promise<void> {
  const read = await EachOwner((owner) =>
    Sliced(owner)
      .filter((item) => item.key("views").ge(0))
      .getAll(
        [
          ["a", 2],
          ["c", 2],
          ["c", 3],
        ],
        "kindViews",
      )
      .map((item) => item.key("_id")),
  );
  ExpectEach(
    read.map((row) => ({ id: row.id, value: [...row.value].sort() })),
    (take) =>
      SlicedItems(take)
        .filter((item) =>
          ["a/2", "c/2", "c/3"].includes(`${item.kind}/${item.views}`),
        )
        .map((item) => item._id)
        .sort(),
  );
}

async function BetweenAfterComputedSlice(): Promise<void> {
  const read = await EachOwner((owner) =>
    Sliced(owner)
      .between("slug", "slug-04", "slug-12")
      .map((item) => item.key("_id")),
  );
  ExpectEach(
    read.map((row) => ({ id: row.id, value: [...row.value].sort() })),
    (take) =>
      SlicedItems(take)
        .filter((item) => item.slug >= "slug-04" && item.slug < "slug-12")
        .map((item) => item._id)
        .sort(),
  );
}

async function GetAfterComputedSlice(): Promise<void> {
  const read = await EachOwner((owner) => Sliced(owner).get("i2"));
  ExpectEach(read, (take) => {
    const found = SlicedItems(take).find((item) => item._id === "i2");
    return found ? Stored(found) : null;
  });
}

/** Only the bound reads the outer row: the first `take` items of all, by slug. */
async function GroupAfterSliceBoundByOuterRow(): Promise<void> {
  const read = await EachOwner((owner) =>
    Items()
      .orderBy("slug")
      .slice(0, owner.key("take"))
      .map((item) => ({ sort: item.key("kind") }))
      .group("sort", (stream, sort) => ({
        kind: sort,
        count: stream.count(),
      })),
  );
  ExpectEach(
    read.map((row) => ({ id: row.id, value: SortedByKind(row.value) })),
    (take) => CountsByKind(AllBySlug().slice(0, take)),
  );
}

describe("stages after a nested group, aggregate or computed slice that reads its outer row", function () {
  this.timeout(30_000);

  before(Seed);

  after(Unseed);

  it("counts the groups", CountAfterGroup);
  it("filters the groups", FilterAfterGroup);
  it("orders and slices the groups", OrderAndSliceAfterGroup);
  it("maps the groups", MapAfterGroup);
  it("defaults the maximum of the rows", DefaultAfterAggregate);
  it("orders the rows a computed slice keeps", OrderAfterComputedSlice);
  it(
    "orders the plucked rows three slices keep, the last bounded by the outer row",
    OrderAfterThreeSlices,
  );
  it(
    "filters, then orders the plucked rows those slices keep",
    OrderAfterThreeSlicesAndFilter,
  );
  it("filters the rows a computed slice keeps", FilterAfterComputedSlice);
  it("maps the rows a computed slice keeps", MapAfterComputedSlice);
  it("dedups the rows a computed slice keeps", DistinctAfterComputedSlice);
  it("counts the rows a computed slice keeps", CountAfterComputedSlice);
  it("groups the rows a computed slice keeps", GroupAfterComputedSlice);
  it(
    "selects the rows a computed slice keeps by an index of two fields",
    GetAllAfterComputedSlice,
  );
  it(
    "selects the rows a computed slice keeps between two slugs",
    BetweenAfterComputedSlice,
  );
  it("gets one row a computed slice keeps", GetAfterComputedSlice);
  it(
    "groups the rows a slice bounded by the outer row alone keeps",
    GroupAfterSliceBoundByOuterRow,
  );
});
