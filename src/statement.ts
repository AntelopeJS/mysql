/** What the driver binds. Booleans, JSON and dates are encoded by the dialect before they get here. */
export type SqlValue = string | number | bigint | null | Buffer;

/** A statement ready for the driver: its text and the arguments its placeholders stand for. */
export interface Bound {
  readonly sql: string;
  readonly args: readonly SqlValue[];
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

class Identifier {
  public constructor(public readonly name: string) {}
}

class Literal {
  public constructor(public readonly text: string) {}
}

class BoundValue {
  public constructor(public readonly value: SqlValue) {}
}

type Leaf = string | Identifier | Literal | BoundValue;
type Part = Leaf | Sql;

/**
 * An SQL statement or a fragment of one, held as its parts until an engine's {@link Spelling}
 * writes it.
 *
 * Only the constructors in this file make one: the `sql` tag over literal template text, `ident`,
 * `lit`, `int`, `param` and `join`. A string never type-checks where an `Sql` is expected, and lint
 * refuses an `Sql` interpolated into a plain template literal, so caller data reaches a statement
 * only as a bound value. A fragment may be repeated anywhere, and is shared rather than copied.
 */
class Sql {
  readonly #parts: readonly Part[];

  public constructor(parts: readonly Part[]) {
    this.#parts = parts;
  }

  /** The fragment `call` holds between exactly `opening` and a closing parenthesis, if it is such a call. */
  public static Operand(call: Sql, opening: string): Sql | undefined {
    const [start, operand, end] = call.#parts;
    return call.#parts.length === 3 &&
      start === opening &&
      operand instanceof Sql &&
      end === ")"
      ? operand
      : undefined;
  }

  /** Hands every leaf of the statement to `visit`, in textual order. */
  public static Visit(statement: Sql, visit: (leaf: Leaf) => void): void {
    const suspended: (readonly [readonly Part[], number])[] = [];
    let parts = statement.#parts;
    let next = 0;
    for (;;) {
      if (next < parts.length) {
        const part = parts[next];
        next += 1;
        if (part instanceof Sql) {
          suspended.push([parts, next]);
          parts = part.#parts;
          next = 0;
        } else {
          visit(part);
        }
      } else {
        const outer = suspended.pop();
        if (!outer) {
          return;
        }
        [parts, next] = outer;
      }
    }
  }
}

export type { Sql };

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
  const parts: Part[] = strings[0] === "" ? [] : [strings[0]];
  for (const [index, fragment] of fragments.entries()) {
    parts.push(fragment);
    if (strings[index + 1] !== "") {
      parts.push(strings[index + 1]);
    }
  }
  return new Sql(parts);
}

/** One identifier, quoted as the engine quotes it. Refuses a NUL, which no engine accepts in a name. */
export function ident(name: string): Sql {
  RefuseNul(name, "Identifiers");
  return new Sql([new Identifier(name)]);
}

/**
 * A string literal for text the module itself writes: JSON paths, index signatures, comments,
 * session settings. Caller data is bound with {@link param}, never quoted.
 */
export function lit(text: string): Sql {
  RefuseNul(text, "String literals");
  return new Sql([new Literal(text)]);
}

/** An integer literal, for widths and limits the module computes; refuses anything but a safe integer. */
export function int(value: number): Sql {
  if (!Number.isSafeInteger(value)) {
    throw new Error(
      `Expected a safe integer for an SQL literal, received ${String(value)}`,
    );
  }
  return new Sql([String(value)]);
}

/** A bound value: it reaches the server as an argument, never as statement text. */
export function param(value: SqlValue): Sql {
  return new Sql([new BoundValue(value)]);
}

/** Joins fragments with a separator, as `Array.prototype.join` does for text. */
export function join(fragments: readonly Sql[], separator: Sql): Sql {
  const parts: Part[] = [];
  for (const fragment of fragments) {
    if (parts.length > 0) {
      parts.push(separator);
    }
    parts.push(fragment);
  }
  return new Sql(parts);
}

/** Writes a statement as an engine spells it, with its arguments in the order of their placeholders. */
export function Bind(statement: Sql, spelling: Spelling): Bound {
  let text = "";
  const args: SqlValue[] = [];
  const positions = new Map<BoundValue, number>();
  Sql.Visit(statement, (leaf) => {
    if (leaf instanceof Identifier) {
      text += spelling.identifier(leaf.name);
    } else if (leaf instanceof Literal) {
      text += spelling.literal(leaf.text);
    } else if (leaf instanceof BoundValue) {
      const known = spelling.namesArguments ? positions.get(leaf) : undefined;
      const position = known ?? args.push(leaf.value);
      if (spelling.namesArguments) {
        positions.set(leaf, position);
      }
      text += spelling.placeholder(position);
    } else {
      text += leaf;
    }
  });
  return { sql: text, args };
}

/** The operand of a call of one operand written as `opening`, such as `to_jsonb(`; undefined for any other fragment. */
export function OperandOf(call: Sql, opening: string): Sql | undefined {
  return Sql.Operand(call, opening);
}

/** Whether a fragment is one identifier behind another, such as a column behind its table's alias. */
export function IsQualifiedName(statement: Sql): boolean {
  const leaves: Leaf[] = [];
  Sql.Visit(statement, (leaf) => {
    leaves.push(leaf);
  });
  const [qualifier, dot, name] = leaves;
  return (
    leaves.length === 3 &&
    qualifier instanceof Identifier &&
    dot === "." &&
    name instanceof Identifier
  );
}

/** Whether a fragment holds a query of its own. */
export function HoldsSubselect(statement: Sql): boolean {
  let holds = false;
  Sql.Visit(statement, (leaf) => {
    if (
      !(leaf instanceof Identifier) &&
      !(leaf instanceof Literal) &&
      !(leaf instanceof BoundValue)
    ) {
      holds ||= /\bSELECT\b/.test(leaf);
    }
  });
  return holds;
}

/** Marks each kind of leaf in {@link Identity} by a character no identifier or literal holds. */
const MARKED: Spelling = {
  identifier: (name) => `${NUL}i${name}${NUL}`,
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
