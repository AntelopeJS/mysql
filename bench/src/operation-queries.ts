import { setTimeout as sleep } from "node:timers/promises";
import type { Stream, ValueProxy } from "@antelopejs/interface-database";

import {
  BookId,
  CATEGORIES,
  Category,
  INDEXES,
  NoteId,
  Review,
  ReviewId,
  ShelfId,
  ShelvedBooks,
  SMALL_INSTANCE_ID,
  SMALL_ROWS,
  TitleFr,
  type StoredReview,
} from "./dataset";
import { Spelled } from "./nested-queries";
import {
  BARE_TABLE,
  FilteredBook,
  IdOf,
  Ids,
  INDEXED_TABLE,
  PAGE,
  PlainTitle,
  Repeated,
  type Open,
  type QuerySpec,
  type QueryTables,
} from "./query";

/** `category n` for each category, sorted, counting the books `kept` accepts. */
function CountedCategories(
  rows: number,
  kept: (book: number) => boolean,
): string[] {
  const counts = Array.from({ length: CATEGORIES }, () => 0);
  for (let book = 0; book < rows; book++) {
    counts[book % CATEGORIES] += kept(book) ? 1 : 0;
  }
  return counts.map((count, at) => `${Category(at)} ${count}`).sort();
}

interface CategoryCount {
  readonly category: string;
  readonly books: number;
}

function CountedGroup(
  grouped: (tables: QueryTables) => Promise<readonly CategoryCount[]>,
): Open {
  return Repeated(async (tables) => {
    const groups = await grouped(tables);
    return () =>
      groups.map(({ category, books }) => `${category} ${books}`).sort();
  });
}

function CountCategory<Row>(rows: Stream<Row>, category: ValueProxy<string>) {
  return { category, books: rows.count() };
}

/** The titles of the first {@link PAGE} books. */
function PageOfTitles(rows: number): string[] {
  return Array.from({ length: PAGE }, (_, book) => TitleFr(book, rows));
}

const SMALL_BOOKS = Array.from({ length: SMALL_ROWS }, (_, book) =>
  BookId(book),
);

const INSERTED = 100;

/** Reviews no other query meets, under ids past every seeded one. */
function ExtraReviews(rows: number): StoredReview[] {
  return Array.from({ length: INSERTED }, (_, extra) => ({
    ...Review(extra, rows),
    _id: `review-extra-${extra}`,
  }));
}

/** The writes of another instance a quiet feed's log holds. */
const OTHER_WRITES = 6000;
/** Long enough for a feed to read twice where the log stands, at the slowest engine's default interval. */
const STANDING_MS = 12_000;
const PROBE_GAP_MS = 100;
/** How long a feed may take to open, or to deliver a write. */
const DELIVERY_DEADLINE_MS = 60_000;

/** Answers `work`, or fails past the deadline: a feed that lost an event waits for it forever. */
async function InTime<T>(expected: string, work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const overdue = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(
        new Error(`the feed did not ${expected} in ${DELIVERY_DEADLINE_MS} ms`),
      );
    }, DELIVERY_DEADLINE_MS);
  });
  try {
    return await Promise.race([work, overdue]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A feed on the small instance's notes, and runs that each write one note and wait for its event.
 * With `busy`, another instance first fills the log of the same table.
 */
function Watched(busy: boolean): Open {
  return async ({ notes, smallNotes }) => {
    let writes = 0;
    const write = async () => {
      const label = `write ${Date.now()} ${++writes}`;
      await smallNotes.get(NoteId(0)).update({ label }).run();
      return label;
    };
    const feed = smallNotes.changes().cursor();
    const delivery = async (label: string) => {
      for (;;) {
        const step = await feed.next();
        if (step.done || step.value.newValue?.label === label) {
          return step.value?.newValue;
        }
      }
    };
    const delivered = (label: string) =>
      InTime("deliver a write", delivery(label));
    let opened = false;
    const first = InTime("open", feed.next()).finally(() => {
      opened = true;
    });
    while (!opened) {
      await write();
      await Promise.race([first, sleep(PROBE_GAP_MS)]);
    }
    await first;
    await delivered(await write());
    if (busy) {
      await notes
        .between("_id", NoteId(0), NoteId(OTHER_WRITES))
        .update({ label: `busy ${Date.now()}` })
        .run();
      await sleep(STANDING_MS);
      await delivered(await write());
    }
    return {
      run: async () => {
        const note = await delivered(await write());
        return () => [IdOf(note)];
      },
      close: async () => {
        await feed.return();
      },
    };
  };
}

/** What a project asks beside the nested fields, each on the one table that shows it. */
export const OPERATIONS: readonly QuerySpec[] = [
  {
    kind: "get",
    question: "id",
    form: "get",
    call: () => "get(id)",
    tables: BARE_TABLE,
    open: Repeated(async ({ books, rows }) => {
      const book = await books.get(BookId(FilteredBook(rows))).run();
      return () => [IdOf(book)];
    }),
    expected: (rows) => [BookId(FilteredBook(rows))],
  },
  {
    kind: "get",
    question: "title",
    form: "getAll",
    call: () => `getAll([20 titles], "${INDEXES.title}")`,
    tables: INDEXED_TABLE,
    open: Repeated(async ({ books, rows }) => {
      const found = await books.getAll(PageOfTitles(rows), INDEXES.title).run();
      return () => Ids(found).sort();
    }),
    expected: () => Array.from({ length: PAGE }, (_, book) => BookId(book)),
  },
  {
    kind: "lookup",
    question: "ids",
    form: "list",
    call: () => `lookup(books, "books", "_id"), a list of 6 ids a row`,
    tables: BARE_TABLE,
    open: Repeated(async ({ books, shelves }) => {
      const page = await shelves
        .slice(0, PAGE)
        .lookup(books, "books", "_id")
        .run();
      return () =>
        page
          .map((shelf) => [shelf._id, ...Ids(shelf.books).sort()].join(" "))
          .sort();
    }),
    expected: (rows) =>
      Array.from({ length: PAGE }, (_, shelf) =>
        [ShelfId(shelf), ...ShelvedBooks(shelf, rows).sort()].join(" "),
      ),
  },
  {
    kind: "group",
    question: "category",
    form: "field",
    call: () => `group("category", count)`,
    tables: BARE_TABLE,
    open: CountedGroup(({ books }) =>
      books.group("category", CountCategory).run(),
    ),
    expected: (rows) => CountedCategories(rows, () => true),
  },
  {
    kind: "group",
    question: "category",
    form: "mapped",
    call: () =>
      `map({ category, title: ${Spelled("title", "keys")} }).group("category", count)`,
    tables: BARE_TABLE,
    open: CountedGroup(({ books }) =>
      books
        .map((row) => ({
          category: row.key("category"),
          title: PlainTitle(row),
        }))
        .group("category", CountCategory)
        .run(),
    ),
    expected: (rows) => CountedCategories(rows, () => true),
  },
  {
    kind: "group",
    question: "half",
    form: "filtered",
    call: () => `group("category", rows.filter(key("_id").lt(v)).count())`,
    tables: BARE_TABLE,
    open: CountedGroup(({ books, rows: total }) =>
      books
        .group("category", (rows, category) => ({
          category,
          books: rows
            .filter((row) => row.key("_id").lt(BookId(Math.floor(total / 2))))
            .count(),
        }))
        .run(),
    ),
    expected: (rows) =>
      CountedCategories(rows, (book) => book < Math.floor(rows / 2)),
  },
  {
    kind: "instance",
    question: "small",
    form: "filter",
    call: () => `filter(key("_instance").eq(id)), across instances`,
    tables: BARE_TABLE,
    open: Repeated(async ({ everyBook }) => {
      const found = await everyBook
        .filter((row) => row.key("_instance").eq(SMALL_INSTANCE_ID))
        .run();
      return () => Ids(found).sort();
    }),
    expected: () => SMALL_BOOKS,
  },
  {
    kind: "instance",
    question: "small",
    form: "getAll",
    call: () => `getAll(["", id], "_instance"), across instances`,
    tables: BARE_TABLE,
    open: Repeated(async ({ everyBook }) => {
      const found = await everyBook
        .getAll(["", SMALL_INSTANCE_ID], "_instance")
        .run();
      return () => Ids(found).sort();
    }),
    expected: () => SMALL_BOOKS,
  },
  {
    kind: "write",
    question: "one",
    form: "update",
    call: () => "get(id).update({ rating })",
    tables: BARE_TABLE,
    open: async ({ reviews, rows }) => {
      let rating = 0;
      return {
        run: async () => {
          const id = ReviewId(FilteredBook(rows));
          const updated = await reviews
            .get(id)
            .update({ rating: ++rating })
            .run();
          return () => [`${updated}`];
        },
        close: async () => {},
      };
    },
    expected: () => ["1"],
  },
  {
    kind: "write",
    question: "hundred",
    form: "insert",
    call: () => "insert([100 rows]), then getAll(ids).delete()",
    tables: BARE_TABLE,
    open: Repeated(async ({ reviews, rows }) => {
      const ids = await reviews.insert(ExtraReviews(rows)).run();
      const deleted = await reviews.getAll(ids).delete().run();
      return () => [`${ids.length} ${deleted}`];
    }),
    expected: () => [`${INSERTED} ${INSERTED}`],
  },
  {
    kind: "feed",
    question: "own",
    form: "changes",
    call: () => "changes(): a write, until its event arrives",
    tables: BARE_TABLE,
    open: Watched(false),
    expected: () => [NoteId(0)],
  },
  {
    kind: "feed",
    question: "quiet",
    form: "changes",
    call: () => "the same, after 6,000 writes of another instance",
    tables: BARE_TABLE,
    open: Watched(true),
    expected: () => [NoteId(0)],
  },
];
