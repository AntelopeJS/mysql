import { type Context, createContext, Script } from "node:vm";

import { IsObject } from "../../implementations/database/guards";

/** Patterns a process keeps compiled, which a statement asks for again on each row. */
const MAX_PATTERNS = 256;

/**
 * How long one call to SQLite may go back over texts to match patterns, over all its rows, since it
 * holds the process meanwhile.
 */
const LONGEST_MS = 1000;

/** What a match that never goes back takes at most, which no table is too large for. */
const ONE_CALL_MS = 0.002;
const ONE_CHARACTER_MS = 0.00001;

/** The steps a match runs without a watch, which take it some tens of milliseconds at most. */
const FEW_STEPS = 1e7;

/** The flags a pattern may open with on every engine, as `(?i)` does to ignore case. */
const LEADING_FLAGS = /^\(\?([ims]+)\)/;

/** An escape, a class, and the opening of a group, whose characters repeat nothing. */
const UNREPEATING = /\\.|\[(?:\\.|[^\\\]])*\]|\(\?/gs;
const BACK_REFERENCE = /^\\[1-9k]/;
const REPEATED_GROUP = /\)[*+{]/;
/** Where the engine may go on in more than one way. */
const CHOICES = /[*+?{|]/g;

interface Pattern {
  readonly regexp: RegExp;
  /** The most steps a match takes on a text of a length, or infinitely many where no power of the length bounds them. */
  readonly steps: (length: number) => number;
}

/**
 * Bounds what the engine tries, which goes back to each choice it made. A choice has at most one
 * outcome more than the text has characters, and a search starts at each character. A group that
 * repeats makes its choices again each time.
 */
function StepsOf({ source, flags }: RegExp): Pattern["steps"] {
  const syntax = source.replace(UNREPEATING, (read) => {
    if (read === "(?") {
      return "(";
    }
    return BACK_REFERENCE.test(read) ? ".+" : ".";
  });
  if (REPEATED_GROUP.test(syntax)) {
    return () => Infinity;
  }
  const isAnchored =
    syntax.startsWith("^") && !syntax.includes("|") && !flags.includes("m");
  const choices = (syntax.match(CHOICES)?.length ?? 0) + (isAnchored ? 0 : 1);
  return (length) => syntax.length * (length + 2) ** choices;
}

const patterns = new Map<string, Pattern>();

function Compiled(text: string): Pattern {
  const known = patterns.get(text);
  if (known) {
    return known;
  }
  if (patterns.size >= MAX_PATTERNS) {
    patterns.clear();
  }
  const [opening = "", flags = ""] = LEADING_FLAGS.exec(text) ?? [];
  const regexp = new RegExp(text.slice(opening.length), flags);
  const compiled = { regexp, steps: StepsOf(regexp) };
  patterns.set(text, compiled);
  return compiled;
}

const WATCHED = new Script("run()");
let watched: Context | undefined;

/** Runs `run`, and ends it after `ms`, which the engine allows even within a match. */
function Watched(run: () => void, ms: number): void {
  watched ??= createContext({});
  watched.run = run;
  WATCHED.runInContext(watched, { timeout: Math.max(1, Math.ceil(ms)) });
}

function TooLong(pattern: string): Error {
  return new Error(
    `matching the pattern ${JSON.stringify(pattern)} took longer than ${LONGEST_MS} ms in one statement, and SQLite holds the process meanwhile: match fewer or shorter texts, or a pattern that repeats no group that itself repeats`,
  );
}

let spentMs = 0;

/** Gives the matches of the next call to SQLite their whole time. */
export function RestartMatching(): void {
  spentMs = 0;
}

/** Whether a text matches a pattern, or a refusal once the call to SQLite spent its time on matches. */
export function Matches(text: string, pattern: string): boolean {
  const { regexp, steps } = Compiled(pattern);
  let isMatch = false;
  const run = () => {
    const start = performance.now();
    isMatch = regexp.test(text);
    const readMs = ONE_CALL_MS + text.length * ONE_CHARACTER_MS;
    spentMs += Math.max(0, performance.now() - start - readMs);
  };
  if (steps(text.length) <= FEW_STEPS) {
    run();
  } else {
    try {
      Watched(run, LONGEST_MS - spentMs);
    } catch (error) {
      throw IsObject(error) &&
        "code" in error &&
        error.code === "ERR_SCRIPT_EXECUTION_TIMEOUT"
        ? TooLong(pattern)
        : error;
    }
  }
  if (spentMs > LONGEST_MS) {
    throw TooLong(pattern);
  }
  return isMatch;
}
