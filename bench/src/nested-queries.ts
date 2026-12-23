import type { Table, ValueProxy } from "@antelopejs/interface-database";
import {
  LocalizationModifier,
  unlockrequest,
} from "@antelopejs/interface-database-decorators";

import {
  BookId,
  HeadingFr,
  INDEXES,
  LocalizedBook,
  PATHS,
  ReviewedBooks,
  ReviewId,
  TitleFr,
  type StoredBook,
} from "./dataset";
import {
  BOTH_TABLES,
  FilteredBook,
  IdOf,
  Ids,
  PAGE,
  PlainTitle,
  Repeated,
  type Identified,
  type Open,
  type QuerySpec,
} from "./query";

/** `title` is the book's own `title.fr`; `heading` is the `title.fr` `@Localized` keeps in `_internal`. */
export type FieldKey = keyof typeof PATHS;

/**
 * How the query names the field. `path` hands the stage the dotted path, or the index name where
 * the table declares one, as `orderBy` and `lookup` take them. `keys` chains `key()` down the stored
 * path in an expression. `decorators` is the expression `unlockrequest` builds, with its fallback.
 */
export type QueryForm = "path" | "keys" | "decorators";

/** `title` as the decorators read it in French: the `fr` text, else the `en` fallback. */
function LocalizedTitle(row: ValueProxy<StoredBook>): ValueProxy<string> {
  return unlockrequest(LocalizedBook, row.cast<LocalizedBook>(), "title", [
    { modifier: LocalizationModifier, args: ["fr"] },
  ]);
}

function PlainHeading(row: ValueProxy<StoredBook>): ValueProxy<string> {
  return row.key("_internal").key("data").key("title").key("fr");
}

/**
 * The books typed with each dotted path as a key: `lookup` types its other key as a key of the
 * other row, and a nested path is a key of none.
 */
function Dotted(books: Table<StoredBook>) {
  return books.cast<StoredBook & Record<(typeof PATHS)[FieldKey], string>>();
}

/** `review -> book` per answered review, sorted: a page without `orderBy` may be any 20 reviews. */
function Pair(review: Identified, book: Identified | null | undefined): string {
  return `${IdOf(review)} -> ${IdOf(book)}`;
}

/** The ids of the first {@link PAGE} books by a text, given the text of each book. */
function FirstByText(rows: number, text: (book: number) => string): string[] {
  return Array.from({ length: rows }, (_, book) => book)
    .sort((left, right) => (text(left) < text(right) ? -1 : 1))
    .slice(0, PAGE)
    .map(BookId);
}

/** The pairs a lookup of the first {@link PAGE} reviews answers, by the key they name their book with. */
function ExpectedPairs(rows: number, key: "byTitle" | "byHeading"): string[] {
  return Array.from(
    { length: PAGE },
    (_, review) =>
      `${ReviewId(review)} -> ${BookId(ReviewedBooks(review, rows)[key])}`,
  ).sort();
}

type Expression = (row: ValueProxy<StoredBook>) => ValueProxy<string>;

/** What each field is read by: its expressions by form, its text, and the review key naming it. */
interface FieldReading {
  readonly expressions: Partial<
    Record<(typeof EXPRESSION_FORMS)[number], Expression>
  >;
  readonly text: (book: number, rows: number) => string;
  readonly reviewKey: "bookTitle" | "bookHeading";
  readonly reviewed: "byTitle" | "byHeading";
}

const FIELDS: Record<FieldKey, FieldReading> = {
  title: {
    expressions: { keys: PlainTitle },
    text: TitleFr,
    reviewKey: "bookTitle",
    reviewed: "byTitle",
  },
  heading: {
    expressions: { keys: PlainHeading, decorators: LocalizedTitle },
    text: HeadingFr,
    reviewKey: "bookHeading",
    reviewed: "byHeading",
  },
};

const SORT_KEY = "sortKey";
const EXPRESSION_FORMS = ["keys", "decorators"] as const;

function Filter(field: FieldKey, read: Expression): Open {
  return Repeated(async ({ books, rows }) => {
    const found = await books
      .filter((row) =>
        read(row).eq(FIELDS[field].text(FilteredBook(rows), rows)),
      )
      .run();
    return () => Ids(found).sort();
  });
}

function OrderByPath(field: FieldKey): Open {
  return Repeated(async ({ books, indexed }) => {
    const page = await books
      .orderBy(indexed ? INDEXES[field] : PATHS[field])
      .slice(0, PAGE)
      .run();
    return () => Ids(page);
  });
}

function OrderByExpression(read: Expression): Open {
  return Repeated(async ({ books }) => {
    const page = await books
      .map((row) => ({ _id: row.key("_id"), [SORT_KEY]: read(row) }))
      .orderBy(SORT_KEY)
      .slice(0, PAGE)
      .run();
    return () => Ids(page);
  });
}

function LookupPath(field: FieldKey): Open {
  const key = FIELDS[field].reviewKey;
  return Repeated(async ({ books, reviews }) => {
    const page = await reviews
      .slice(0, PAGE)
      .lookup(Dotted(books), key, PATHS[field])
      .run();
    return () => page.map((review) => Pair(review, review[key])).sort();
  });
}

function JoinExpression(field: FieldKey, read: Expression): Open {
  return Repeated(async ({ books, reviews }) => {
    const page = await reviews
      .slice(0, PAGE)
      .joinInner(
        books,
        (review, book) => read(book).eq(review.key(FIELDS[field].reviewKey)),
        (review, book) => ({ review, book }),
      )
      .run();
    return () => page.map(({ review, book }) => Pair(review, book)).sort();
  });
}

/** How a call spells the read of a field. */
export function Spelled(field: FieldKey, form: QueryForm): string {
  if (form === "decorators") {
    return `unlockrequest(…, "title", fr)`;
  }
  return field === "title"
    ? `key("title").key("fr")`
    : `key("_internal")…key("fr")`;
}

/** The queries on one nested field, in each form the interface offers. */
export function NestedSpecs(field: FieldKey): QuerySpec[] {
  const reading = FIELDS[field];
  const asked = { question: field, tables: BOTH_TABLES };
  const sorted = (rows: number) =>
    FirstByText(rows, (book) => reading.text(book, rows));
  const paired = (rows: number) => ExpectedPairs(rows, reading.reviewed);
  const found = (rows: number) => [BookId(FilteredBook(rows))];
  const expressions = EXPRESSION_FORMS.flatMap((form) => {
    const read = reading.expressions[form];
    return read ? [{ form, read, spelled: Spelled(field, form) }] : [];
  });
  return [
    ...expressions.map(({ form, read, spelled }): QuerySpec => ({
      ...asked,
      kind: "filter",
      form,
      call: () => `filter(${spelled}.eq(v))`,
      open: Filter(field, read),
      expected: found,
    })),
    {
      ...asked,
      kind: "orderBy",
      form: "path",
      call: (indexed) =>
        `orderBy("${indexed ? INDEXES[field] : PATHS[field]}")`,
      open: OrderByPath(field),
      expected: sorted,
    },
    ...expressions.map(({ form, read, spelled }): QuerySpec => ({
      ...asked,
      kind: "orderBy",
      form,
      call: () => `map({ sortKey: ${spelled} }).orderBy("sortKey")`,
      open: OrderByExpression(read),
      expected: sorted,
    })),
    {
      ...asked,
      kind: "lookup",
      form: "path",
      call: () => `lookup(books, …, "${PATHS[field]}")`,
      open: LookupPath(field),
      expected: paired,
    },
    ...expressions.map(({ form, read, spelled }): QuerySpec => ({
      ...asked,
      kind: "lookup",
      form,
      call: () => `joinInner(books, ${spelled}.eq(review.key))`,
      open: JoinExpression(field, read),
      expected: paired,
    })),
  ];
}
