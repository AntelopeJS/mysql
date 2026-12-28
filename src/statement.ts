/** What the driver binds. Booleans, JSON and dates are encoded by the dialect before they get here. */
export type SqlValue = string | number | bigint | null | Buffer;

/** A statement ready for the driver: its text and the arguments its placeholders stand for. */
export interface Bound {
  readonly sql: string;
  readonly args: SqlValue[];
}

/** How an engine writes the parts of a statement whose text depends on it. */
export interface Spelling {
  /** A quoted identifier; refuses a name longer than the engine accepts. */
  identifier(name: string): string;
  /** A quoted string literal. */
  literal(text: string): string;
  /** The placeholder of the argument at a position, counted from 1. */
  placeholder(position: number): string;
  /**
   * Whether a placeholder names its argument, so a value repeated in the text is one argument.
   * PostgreSQL then sees a repeated expression as the same expression, as a `GROUP BY` needs.
   */
  readonly namesArguments: boolean;
}

const NUL = "\0";

/**
 * An SQL statement or a fragment of one, held as its parts until an engine's {@link Spelling}
 * writes it: an identifier, a string literal, a bound value, or text around other fragments.
 *
 * Only the constructors in this file make one: the `sql` tag over literal template text, `ident`,
 * `lit`, `int`, `stored`, `param` and `join`. A string never type-checks where an `Sql` is expected, and lint
 * refuses an `Sql` interpolated into a plain template literal, so caller data reaches a statement
 * only as a bound value. A fragment may be repeated anywhere, and is shared rather than copied.
 */
abstract class Sql {
  protected abstract writeTo(binder: Binder): void;

  public static Write(fragment: Sql, binder: Binder): void {
    fragment.writeTo(binder);
  }
}

export type { Sql };

class Identifier extends Sql {
  public constructor(private readonly name: string) {
    super();
  }

  protected writeTo(binder: Binder): void {
    binder.text(binder.spelling.identifier(this.name));
  }
}

class Literal extends Sql {
  public constructor(private readonly content: string) {
    super();
  }

  protected writeTo(binder: Binder): void {
    binder.text(binder.spelling.literal(this.content));
  }
}

class BoundValue extends Sql {
  /** The last statement the value was written in, and the position it was given there. */
  public statement = 0;
  public position = 0;

  public constructor(public readonly value: SqlValue) {
    super();
  }

  protected writeTo(binder: Binder): void {
    binder.value(this);
  }
}

/** Text that reads through an index by name, and the text that stands for it where the index is missing. */
class ThroughIndex extends Sql {
  public constructor(
    private readonly through: Sql,
    private readonly without: Sql,
  ) {
    super();
  }

  protected writeTo(binder: Binder): void {
    Sql.Write(binder.isIndexMissing ? this.without : this.through, binder);
  }
}

/** Text around other fragments. A query makes hundreds, so one keeps the arrays its call already made. */
class Template extends Sql {
  /** `texts` holds the text before each fragment, then the text after the last one. */
  public constructor(
    private readonly texts: readonly string[],
    private readonly fragments: readonly Sql[],
  ) {
    super();
  }

  /** The text of a fragment that is text alone, if it is one. */
  public static PlainText(fragment: Sql): string | undefined {
    return fragment instanceof Template && fragment.fragments.length === 0
      ? fragment.texts[0]
      : undefined;
  }

  /** The fragment `call` holds between exactly `opening` and a closing parenthesis, if it is such a call. */
  public static Operand(call: Sql, opening: string): Sql | undefined {
    return call instanceof Template &&
      call.fragments.length === 1 &&
      call.texts[0] === opening &&
      call.texts[1] === ")"
      ? call.fragments[0]
      : undefined;
  }

  /** The fragment with `part` replaced wherever it is shared in it, each of its own parts read once. */
  public static Replace(
    fragment: Sql,
    part: Sql,
    by: Sql,
    seen: Map<Sql, Sql> = new Map([[part, by]]),
  ): Sql {
    const known = seen.get(fragment);
    if (known) {
      return known;
    }
    let replaced = fragment;
    if (fragment instanceof Template) {
      const parts = fragment.fragments.map((each) =>
        Template.Replace(each, part, by, seen),
      );
      if (parts.some((each, index) => each !== fragment.fragments[index])) {
        replaced = new Template(fragment.texts, parts);
      }
    }
    seen.set(fragment, replaced);
    return replaced;
  }

  protected writeTo(binder: Binder): void {
    const { texts, fragments } = this;
    binder.text(texts[0]);
    for (let index = 0; index < fragments.length; index += 1) {
      Sql.Write(fragments[index], binder);
      binder.text(texts[index + 1]);
    }
  }
}

const NOTHING: readonly Sql[] = [];

function RefuseNul(text: string, what: string): void {
  if (text.includes(NUL)) {
    throw new Error(`${what} cannot contain NUL characters`);
  }
}

/** Composes a fragment from literal template text and the fragments interpolated into it. */
export function sql(
  strings: TemplateStringsArray,
  ...fragments: readonly Sql[]
): Sql {
  return new Template(strings, fragments);
}

/** One identifier, quoted as the engine quotes it. Refuses a NUL, which no engine accepts in a name. */
export function ident(name: string): Sql {
  RefuseNul(name, "Identifiers");
  return new Identifier(name);
}

/**
 * A string literal for text the module itself writes: JSON paths, index signatures, comments,
 * session settings. Caller data is bound with {@link param}, never quoted.
 */
export function lit(text: string): Sql {
  RefuseNul(text, "String literals");
  return new Literal(text);
}

/** An integer literal, for widths and limits the module computes; refuses anything but a safe integer. */
export function int(value: number): Sql {
  if (!Number.isSafeInteger(value)) {
    throw new Error(
      `Expected a safe integer for an SQL literal, received ${String(value)}`,
    );
  }
  return new Template([String(value)], NOTHING);
}

/**
 * SQL text the module did not write: what the engine's own catalog answers, such as the default
 * expression of a column, or a statement of the project's configuration. Caller data is never such
 * text.
 */
export function stored(text: string): Sql {
  RefuseNul(text, "Stored SQL");
  return new Template([text], NOTHING);
}

/** A bound value: it reaches the server as an argument, never as statement text. */
export function param(value: SqlValue): Sql {
  return new BoundValue(value);
}

/**
 * A fragment that counts on an index the server may not have. {@link Bind} writes `through`, or
 * `without` for a driver that sends the statement again because the index is missing.
 */
export function throughIndex(through: Sql, without: Sql): Sql {
  return new ThroughIndex(through, without);
}

/** Joins fragments with a separator that is text alone, as `Array.prototype.join` does for text. */
export function join(fragments: readonly Sql[], separator: Sql): Sql {
  const between = Template.PlainText(separator);
  if (between === undefined) {
    throw new Error("A separator is text alone");
  }
  const texts = fragments.map((_, index) => (index === 0 ? "" : between));
  texts.push("");
  return new Template(texts, [...fragments]);
}

/** How many statements were written, which tells a value's place in one from its place in another. */
let written = 0;

/** One statement being written as an engine spells it, and what its placeholders stand for. */
class Binder {
  public readonly args: SqlValue[] = [];
  public sql = "";
  private readonly statement = (written += 1);

  public constructor(
    public readonly spelling: Spelling,
    public readonly isIndexMissing = false,
  ) {}

  public text(text: string): void {
    this.sql += text;
  }

  public value(bound: BoundValue): void {
    if (bound.statement !== this.statement || !this.spelling.namesArguments) {
      bound.statement = this.statement;
      bound.position = this.args.push(bound.value);
    }
    this.text(this.spelling.placeholder(bound.position));
  }
}

/**
 * A fragment being written with its values left out, so its text falls into the pieces between them.
 * Each piece is joined rather than appended to: V8 keeps an appended string as the tree of its parts,
 * and walks it again in every statement that repeats the piece.
 */
class Settler extends Binder {
  public readonly values: BoundValue[] = [];
  private readonly pieces: string[][] = [[]];

  public override text(text: string): void {
    this.pieces[this.values.length].push(text);
  }

  public override value(bound: BoundValue): void {
    this.values.push(bound);
    this.pieces.push([]);
  }

  /** The text before each value, then the text after the last one. */
  public texts(): string[] {
    return this.pieces.map((parts) => parts.join(""));
  }
}

/**
 * Writes a statement as an engine spells it, with its arguments in the order of their placeholders.
 * Where `isIndexMissing`, each {@link throughIndex} is written without its index.
 */
export function Bind(
  statement: Sql,
  spelling: Spelling,
  isIndexMissing = false,
): Bound {
  const binder = new Binder(spelling, isIndexMissing);
  Sql.Write(statement, binder);
  return { sql: binder.sql, args: binder.args };
}

/**
 * The same fragment with everything but its values already written, for one that many statements of
 * one engine repeat.
 */
export function Settled(fragment: Sql, spelling: Spelling): Sql {
  const settle = (isIndexMissing: boolean) => {
    const settler = new Settler(spelling, isIndexMissing);
    Sql.Write(fragment, settler);
    return new Template(settler.texts(), settler.values);
  };
  return throughIndex(settle(false), settle(true));
}

/**
 * The same statement with other text in place of some of its values, for a spelling that names its
 * arguments: `by` answers it for the value at an index of the arguments {@link Bind} gives, or
 * nothing to leave the value bound.
 */
export function Rebound(
  statement: Sql,
  spelling: Spelling,
  by: (index: number) => Sql | undefined,
): Sql {
  const settler = new Settler(spelling);
  Sql.Write(statement, settler);
  const fragments = new Map(
    [...new Set(settler.values)].map((value, index) => [
      value,
      by(index) ?? value,
    ]),
  );
  return new Template(
    settler.texts(),
    settler.values.map((value) => fragments.get(value) ?? value),
  );
}

/** The operand of a call of one operand written as `opening`, such as `to_jsonb(`; undefined for any other fragment. */
export function OperandOf(call: Sql, opening: string): Sql | undefined {
  return Template.Operand(call, opening);
}

/** A fragment that reads `by` wherever it was composed from `part` itself. */
export function Replaced(fragment: Sql, part: Sql, by: Sql): Sql {
  return Template.Replace(fragment, part, by);
}

const MARKED_IDENTIFIER = "i";

/** Frames each mark in {@link Identity} with a character no identifier, literal or template holds. */
const MARKED: Spelling = {
  identifier: (name) => `${NUL}${MARKED_IDENTIFIER}${name}${NUL}`,
  literal: (text) => `${NUL}l${text}${NUL}`,
  placeholder: () => `${NUL}?${NUL}`,
  namesArguments: false,
};

/**
 * A text two fragments share when every engine spells them alike, bound values aside, and that a
 * fragment's text holds wherever it holds the other fragment. For comparing fragments, never to run.
 */
export function Identity(statement: Sql): string {
  return Bind(statement, MARKED).sql;
}

/** What a statement is made of: its text at the even places, and a mark at each odd one. */
function Pieces(statement: Sql): string[] {
  return Identity(statement).split(NUL);
}

/** Whether a fragment is one identifier behind another, such as a column behind its table's alias. */
export function IsQualifiedName(statement: Sql): boolean {
  const [before, qualifier, dot, name, after, ...rest] = Pieces(statement);
  return (
    before === "" &&
    dot === "." &&
    after === "" &&
    rest.length === 0 &&
    qualifier.startsWith(MARKED_IDENTIFIER) &&
    name.startsWith(MARKED_IDENTIFIER)
  );
}

/** Whether a fragment is one name, constant or argument, which a statement repeats at no cost. */
export function IsOneTerm(statement: Sql): boolean {
  return Pieces(statement).every(
    (piece, place) => place % 2 !== 0 || !/[\s(]/.test(piece),
  );
}

/** Whether a fragment holds a query of its own. */
export function HoldsSubselect(statement: Sql): boolean {
  return Pieces(statement).some(
    (piece, place) => place % 2 === 0 && /\bSELECT\b/.test(piece),
  );
}

/** Whether a fragment holds a query that reads a table, rather than a value it holds in one row. */
export function ReadsTable(statement: Sql): boolean {
  const pieces = Pieces(statement);
  return pieces.some(
    (piece, place) =>
      place % 2 === 0 &&
      /\bFROM $/.test(piece) &&
      pieces[place + 1]?.startsWith(MARKED_IDENTIFIER),
  );
}
