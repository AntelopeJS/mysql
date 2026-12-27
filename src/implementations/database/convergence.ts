import type { MigrationMode } from "../../config";
import { Bind, type Sql } from "../../statement";
import type {
  BackfillSyntax,
  Dialect,
  ObservedColumn,
  ObservedIndex,
  ObservedTable,
  RetypedColumn,
} from "../../dialect";
import { TableLabel } from "../../dialect/names";
import { IsKeyColumnSignature } from "./paths";
import type { DeclaredColumn, IndexPlan, TablePlan } from "./plan";
import {
  CapturedColumns,
  PlanTriggerSwap,
  type TriggerSwap,
} from "./change-log";

const VENDOR = "antelopejs:";
const DESTRUCTIVE: MigrationMode = "destructive";

/** The comment of a declared column whose field may still sit in `_extra` on some rows. */
export const PENDING = `${VENDOR}1:pending`;

/** The statements that change one column or index, in order. */
interface Statements<Kind extends string> {
  readonly kind: Kind;
  readonly target: string;
  readonly statements: readonly Sql[];
}

/**
 * One step of the tables phase. Every step but `backfill` and `swapTriggers` is
 * statements the server applies atomically one by one. `backfill` moves the column's field out of `_extra` in chunks, each a
 * statement that can run again, then runs `settle`, which clears the pending comment; until then
 * the next convergence backfills again. `swapTriggers` replaces a watched table's triggers while it
 * holds the table, each statement atomic and the whole planned again from the catalog.
 */
export type TableStep =
  | Statements<
      | "createTable"
      | "addColumn"
      | "dropStaleKeys"
      | "dropObsoleteIndexes"
      | "retypeColumn"
      | "dropColumn"
      | "addKeyColumn"
    >
  | {
      readonly kind: "backfill";
      readonly target: string;
      readonly column: DeclaredColumn;
      readonly moves: BackfillSyntax;
      readonly settle: readonly Sql[];
    }
  | {
      readonly kind: "swapTriggers";
      readonly target: string;
      readonly swap: TriggerSwap;
    };

/** One step of the background index phase. */
export type IndexStep = Statements<
  "addIndex" | "swapIndex" | "renameIndex" | "dropIndex" | "dropKeyColumn"
>;

/** The next step of the tables phase, if any, and what the plan leaves in place and reports. */
export interface TableAdvice {
  readonly step?: TableStep;
  readonly warnings: readonly string[];
}

/** A table's plan beside what the catalog holds of it. */
interface PlanView {
  readonly dialect: Dialect;
  readonly plan: TablePlan;
  readonly observed: ObservedTable;
}

interface TableView extends PlanView {
  readonly mode: MigrationMode;
}

interface IndexView extends PlanView {
  readonly skipped: ReadonlySet<string>;
  readonly keepsUndeclared: boolean;
}

type Rule<View, Step> = (view: View) => Step | undefined;

/** The comment that marks a table as this module's, naming the schema and table it stores. */
export function OwnershipComment(plan: TablePlan): string {
  return `${VENDOR}1:table:${JSON.stringify([plan.schemaId, plan.tableId])}`;
}

function IsAdapterSigned(comment: string): boolean {
  return comment.startsWith(VENDOR);
}

/** The names of `named`, as the engine compares them. */
function FoldedNames(
  { dialect }: Pick<PlanView, "dialect">,
  named: readonly { readonly name: string }[],
): Set<string> {
  return new Set(named.map(({ name }) => dialect.names.fold(name)));
}

function ColumnNamed(
  { dialect, observed }: PlanView,
  name: string,
): ObservedColumn | undefined {
  const { fold } = dialect.names;
  return observed.columns.find((column) => fold(column.name) === fold(name));
}

function IndexNamed(
  { dialect, observed }: PlanView,
  name: string,
): ObservedIndex | undefined {
  const { fold } = dialect.names;
  return observed.indexes.find((index) => fold(index.name) === fold(name));
}

function DeclaredColumns(plan: TablePlan): DeclaredColumn[] {
  return plan.columns.filter(
    (column): column is DeclaredColumn => column.role === "declared",
  );
}

function PhysicalType(view: TableView, column: DeclaredColumn): string {
  const { sql, spelling } = view.dialect;
  return Bind(sql.physical(column.type), spelling).sql.toLowerCase();
}

/** Declared columns the catalog holds with another type than the declaration's. */
function Retyped(view: TableView): DeclaredColumn[] {
  return DeclaredColumns(view.plan).filter((column) => {
    const found = ColumnNamed(view, column.name);
    return found !== undefined && found.type !== PhysicalType(view, column);
  });
}

function IsKeyColumn(column: ObservedColumn): boolean {
  return column.generated && IsKeyColumnSignature(column.comment);
}

/** Key columns the module made that no declared index keys on any more. */
function StaleKeys(view: PlanView): ObservedColumn[] {
  const wanted = FoldedNames(view, view.plan.keyColumns);
  return view.observed.columns.filter(
    (column) =>
      IsKeyColumn(column) && !wanted.has(view.dialect.names.fold(column.name)),
  );
}

/** Columns that are neither declared, reserved, nor a key column. */
function Undeclared(view: TableView): ObservedColumn[] {
  const known = FoldedNames(view, [
    ...view.plan.columns,
    ...view.plan.keyColumns,
  ]);
  return view.observed.columns.filter(
    (column) =>
      !known.has(view.dialect.names.fold(column.name)) && !IsKeyColumn(column),
  );
}

/** The indexes the index phase would replace, or drop as signed and undeclared. */
function ObsoleteIndexes({ dialect, plan, observed }: PlanView): string[] {
  const { fold } = dialect.names;
  const signatures = new Map(
    plan.indexes.map((index) => [fold(index.name), index.signature]),
  );
  return observed.indexes.flatMap(({ name, comment }) => {
    const signature = signatures.get(fold(name));
    const isObsolete =
      signature === undefined
        ? IsAdapterSigned(comment)
        : signature !== comment;
    return isObsolete ? [name] : [];
  });
}

/**
 * The indexes any of whose parts is one of `columns`. The catalog names no column of a part that is
 * an expression, which only an obsolete index can key on a column that goes.
 */
function IndexesOver(view: PlanView, columns: readonly string[]): string[] {
  const { fold } = view.dialect.names;
  const dropped = new Set(columns.map(fold));
  const obsolete = new Set(ObsoleteIndexes(view));
  return view.observed.indexes
    .filter(({ name, columns: parts }) =>
      parts.some((part) =>
        part === undefined ? obsolete.has(name) : dropped.has(fold(part)),
      ),
    )
    .map((index) => index.name);
}

function AddColumn(view: TableView): TableStep | undefined {
  const missing = view.plan.columns.find(
    (column) => !ColumnNamed(view, column.name),
  );
  if (!missing) {
    return undefined;
  }
  const statements = view.dialect.ddl.addColumn(view.plan, missing, PENDING);
  return { kind: "addColumn", target: missing.name, statements };
}

/**
 * Before a retype or a column drop, drops the key columns no index needs any more and the indexes
 * over them: a key column over a dropped column blocks the drop, and one over a retyped column
 * would be read with the new type by every write until the index phase dropped it.
 */
function DropStaleKeys(view: TableView): TableStep | undefined {
  const destructiveChange =
    Retyped(view).length > 0 || Undeclared(view).length > 0;
  if (view.mode !== DESTRUCTIVE || !destructiveChange) {
    return undefined;
  }
  const stale = StaleKeys(view).map((column) => column.name);
  if (stale.length === 0) {
    return undefined;
  }
  const indexes = IndexesOver(view, stale);
  return {
    kind: "dropStaleKeys",
    target: stale.join(", "),
    statements: view.dialect.ddl.dropColumns(view.plan, stale, indexes),
  };
}

/**
 * Before a retype, drops the indexes the index phase would replace or drop anyway, on an engine that
 * otherwise builds them again over the column's new type.
 */
function DropObsoleteIndexes(view: TableView): TableStep | undefined {
  const { ddl } = view.dialect;
  if (
    !ddl.dropBeforeRetype ||
    view.mode !== DESTRUCTIVE ||
    Retyped(view).length === 0
  ) {
    return undefined;
  }
  const obsolete = ObsoleteIndexes(view);
  if (obsolete.length === 0) {
    return undefined;
  }
  return {
    kind: "dropObsoleteIndexes",
    target: obsolete.join(", "),
    statements: [ddl.dropBeforeRetype(view.plan, obsolete)],
  };
}

/** What the catalog holds that reads a column: the plan's key columns over it, and the indexes over either. */
function RetypedOf(view: TableView, found: ObservedColumn): RetypedColumn {
  const { fold } = view.dialect.names;
  const keyColumns = view.plan.keyColumns.flatMap((key) =>
    fold(key.source) === fold(found.name) && ColumnNamed(view, key.name)
      ? [key.name]
      : [],
  );
  return {
    type: found.type,
    keyColumns,
    indexes: IndexesOver(view, [found.name, ...keyColumns]),
  };
}

/** Retypes a column in place; a pending column stays pending, so its backfill still runs. */
function RetypeColumn(view: TableView): TableStep | undefined {
  const [column] = Retyped(view);
  const found = column && ColumnNamed(view, column.name);
  if (view.mode !== DESTRUCTIVE || !found) {
    return undefined;
  }
  const { ddl } = view.dialect;
  const statements = ddl.modifyColumn(
    view.plan,
    column,
    found.comment,
    RetypedOf(view, found),
  );
  return { kind: "retypeColumn", target: column.name, statements };
}

function Backfill(view: TableView): TableStep | undefined {
  const pending = DeclaredColumns(view.plan).find(
    (column) => ColumnNamed(view, column.name)?.comment === PENDING,
  );
  const found = pending && ColumnNamed(view, pending.name);
  const { backfill, modifyColumn } = view.dialect.ddl;
  if (!found || !backfill) {
    return undefined;
  }
  return {
    kind: "backfill",
    target: pending.name,
    column: pending,
    moves: backfill,
    settle: modifyColumn(view.plan, pending, "", RetypedOf(view, found)),
  };
}

function DropUndeclared(view: TableView): TableStep | undefined {
  const [column] = Undeclared(view);
  if (view.mode !== DESTRUCTIVE || !column) {
    return undefined;
  }
  const indexes = IndexesOver(view, [column.name]);
  const { ddl } = view.dialect;
  const statements = ddl.dropColumns(view.plan, [column.name], indexes);
  return { kind: "dropColumn", target: column.name, statements };
}

/**
 * Brings a watched table's triggers in line with its columns. A trigger can only be created over
 * columns that exist and must stop reading a column before it is dropped, so this runs once every
 * declared column is added and retyped, and before a backfill moves values into a new column or an
 * undeclared column is dropped.
 */
function SwapTriggers(view: TableView): TableStep | undefined {
  const { dialect, plan, observed } = view;
  if (observed.triggers.length === 0) {
    return undefined;
  }
  const dropping = new Set(
    view.mode === DESTRUCTIVE
      ? Undeclared(view).map((column) => column.name)
      : [],
  );
  const captured = CapturedColumns(dialect, observed, dropping);
  const swap = PlanTriggerSwap(
    dialect,
    plan.table,
    captured,
    observed.triggers,
    "converge",
  );
  return swap && { kind: "swapTriggers", target: plan.table, swap };
}

function AddKeyColumn(view: TableView): TableStep | undefined {
  const missing = view.plan.keyColumns.find(
    (key) => !ColumnNamed(view, key.name),
  );
  const add = missing && view.dialect.ddl.addKeyColumn?.(view.plan, missing);
  return (
    add && { kind: "addKeyColumn", target: missing.name, statements: [add] }
  );
}

/**
 * The tables phase: one rule per kind of step, in the order steps are taken. The first rule with
 * something to do names the next step. Columns come first and key columns last, so every key
 * column reads a column of its declared type; a watched table's triggers follow its columns.
 */
const TABLE_RULES: readonly Rule<TableView, TableStep>[] = [
  AddColumn,
  DropStaleKeys,
  DropObsoleteIndexes,
  RetypeColumn,
  SwapTriggers,
  Backfill,
  DropUndeclared,
  AddKeyColumn,
];

/** Whether the catalog holds `index` as the plan signs it, complete, so it serves reads and checks writes. */
function Serves(index: IndexPlan, found: ObservedIndex | undefined): boolean {
  return found?.valid === true && found.comment === index.signature;
}

/** What sits at the name an index's replacement is built under, on an engine that builds one. */
function ReplacementOf(
  view: IndexView,
  index: IndexPlan,
): ObservedIndex | undefined {
  const name = view.dialect.names.replacement?.(index.name);
  return name === undefined ? undefined : IndexNamed(view, name);
}

function DropStep(view: IndexView, name: string): IndexStep {
  const drop = view.dialect.ddl.dropIndex(view.plan, name);
  return { kind: "dropIndex", target: name, statements: [drop] };
}

/** Puts a replacement that is ready in the place of its index, which goes first where it is still there. */
function AdoptReplacement(view: IndexView): IndexStep | undefined {
  const { renameIndex } = view.dialect.ddl;
  for (const index of Building(view)) {
    const current = IndexNamed(view, index.name);
    const replacement = ReplacementOf(view, index);
    const isReady = !Serves(index, current) && Serves(index, replacement);
    if (!isReady || !replacement || !renameIndex) {
      continue;
    }
    if (current) {
      return DropStep(view, current.name);
    }
    const rename = renameIndex(view.plan, replacement.name, index.name);
    return { kind: "renameIndex", target: index.name, statements: [rename] };
  }
  return undefined;
}

/** Drops what a build that failed left behind: a replacement nothing waits for, or an index that serves no read. */
function DropLeftover(view: IndexView): IndexStep | undefined {
  const leftovers = Building(view).flatMap((index) => {
    const current = IndexNamed(view, index.name);
    const replacement = ReplacementOf(view, index);
    return [
      ...(replacement ? [replacement.name] : []),
      ...(current && !current.valid ? [current.name] : []),
    ];
  });
  const name = leftovers.find((one) => !IsSkipped(view, one));
  return name === undefined ? undefined : DropStep(view, name);
}

function AddIndex(view: IndexView): IndexStep | undefined {
  const index = Building(view).find((wanted) => !IndexNamed(view, wanted.name));
  if (!index) {
    return undefined;
  }
  const statements = view.dialect.ddl.addIndex(view.plan, index);
  return { kind: "addIndex", target: index.name, statements };
}

/** Replaces an index whose signature differs, an unsigned one at a declared name included. */
function SwapIndex(view: IndexView): IndexStep | undefined {
  const index = Building(view).find(
    (wanted) => !Serves(wanted, IndexNamed(view, wanted.name)),
  );
  const replaced = index && IndexNamed(view, index.name);
  if (!replaced) {
    return undefined;
  }
  const statements = view.dialect.ddl.swapIndex(view.plan, index, replaced);
  return { kind: "swapIndex", target: index.name, statements };
}

/** Drops an index the module signed that nothing declares any more; an unsigned one is left alone. */
function DropIndex(view: IndexView): IndexStep | undefined {
  if (view.keepsUndeclared) {
    return undefined;
  }
  const { fold, replacement } = view.dialect.names;
  const wanted = new Set(
    view.plan.indexes.flatMap(({ name }) => [
      fold(name),
      ...(replacement ? [fold(replacement(name))] : []),
    ]),
  );
  const index = view.observed.indexes.find(
    (found) =>
      IsAdapterSigned(found.comment) &&
      !wanted.has(fold(found.name)) &&
      !IsSkipped(view, found.name),
  );
  return index && DropStep(view, index.name);
}

/** Drops a stale key column once no index keys on it. */
function DropKeyColumn(view: IndexView): IndexStep | undefined {
  if (view.keepsUndeclared) {
    return undefined;
  }
  const { fold } = view.dialect.names;
  const keyed = new Set(
    view.observed.indexes.flatMap((index) =>
      index.columns.flatMap((column) => (column ? [fold(column)] : [])),
    ),
  );
  const column = StaleKeys(view).find(
    (stale) => !keyed.has(fold(stale.name)) && !IsSkipped(view, stale.name),
  );
  if (!column) {
    return undefined;
  }
  const statements = view.dialect.ddl.dropColumns(view.plan, [column.name], []);
  return { kind: "dropKeyColumn", target: column.name, statements };
}

/**
 * Pure. Whether the catalog already holds every unique index the plan declares, each as the plan
 * signs it, so no write to the table can store a duplicate whatever the index phase still has to do.
 */
export function HoldsUniqueIndexes(
  dialect: Dialect,
  plan: TablePlan,
  observed: ObservedTable | undefined,
): boolean {
  return plan.indexes
    .filter((index) => index.unique)
    .every(
      (index) =>
        observed !== undefined &&
        Serves(index, IndexNamed({ dialect, plan, observed }, index.name)),
    );
}

function IsSkipped({ dialect, skipped }: IndexView, name: string): boolean {
  return skipped.has(dialect.names.fold(name));
}

/** The declared indexes this phase still tries to build. */
function Building(view: IndexView): IndexPlan[] {
  return view.plan.indexes.filter((index) => !IsSkipped(view, index.name));
}

/**
 * The index phase: what an earlier build left first, then builds, then drops, so no declared index
 * waits on the drop of an undeclared one.
 */
const INDEX_RULES: readonly Rule<IndexView, IndexStep>[] = [
  AdoptReplacement,
  DropLeftover,
  AddIndex,
  SwapIndex,
  DropIndex,
  DropKeyColumn,
];

function FirstStep<View, Step>(
  rules: readonly Rule<View, Step>[],
  view: View,
): Step | undefined {
  for (const rule of rules) {
    const step = rule(view);
    if (step) {
      return step;
    }
  }
  return undefined;
}

function AssertOwned({ dialect, plan, observed }: PlanView): void {
  if (dialect.ddl.owns(OwnershipComment(plan), observed)) {
    return;
  }
  throw new Error(
    `Table '${TableLabel(plan)}' already exists and was not created by @antelopejs/sql for '${plan.schemaId}.${plan.tableId}'; rename or drop it, or set another schemaPrefix`,
  );
}

function AssertSafe(view: TableView): void {
  const [column] = Retyped(view);
  const found = column && ColumnNamed(view, column.name);
  if (view.mode === DESTRUCTIVE || !found) {
    return;
  }
  throw new Error(
    `Column '${column.name}' on '${TableLabel(view.plan)}' is ${found.type} but the schema declares ${PhysicalType(view, column)}; set migrations: "destructive" to alter it`,
  );
}

function Warnings(view: TableView): string[] {
  if (view.mode === DESTRUCTIVE) {
    return [];
  }
  return Undeclared(view).map(
    (column) =>
      `Column '${column.name}' on '${TableLabel(view.plan)}' is no longer declared and was left in place; set migrations: "destructive" to drop it`,
  );
}

/**
 * Pure. The next step that brings a table closer to its plan, from what the catalog holds now, or
 * none once it matches. Nothing but the catalog records progress, so a run that stopped anywhere is
 * finished by planning again. Throws, before any step, for a table the module does not own and, in
 * `safe` mode, for a column whose type changed.
 */
export function NextTableStep(
  dialect: Dialect,
  mode: MigrationMode,
  plan: TablePlan,
  observed: ObservedTable | undefined,
): TableAdvice {
  if (!observed) {
    const statements = dialect.ddl.createTable(plan, OwnershipComment(plan));
    return {
      step: { kind: "createTable", target: plan.table, statements },
      warnings: [],
    };
  }
  const view: TableView = { dialect, mode, plan, observed };
  AssertOwned(view);
  AssertSafe(view);
  return { step: FirstStep(TABLE_RULES, view), warnings: Warnings(view) };
}

/**
 * Pure. The next index step for a table whose columns converged, or none. `skipped` names the
 * indexes and key columns this phase already failed on, which it leaves for the next registration.
 * `keepsUndeclared` leaves out the drops, for a definition that may not be the newest one.
 */
export function NextIndexStep(
  dialect: Dialect,
  plan: TablePlan,
  observed: ObservedTable,
  skipped: ReadonlySet<string>,
  keepsUndeclared = false,
): IndexStep | undefined {
  const folded = new Set([...skipped].map(dialect.names.fold));
  return FirstStep(INDEX_RULES, {
    dialect,
    plan,
    observed,
    skipped: folded,
    keepsUndeclared,
  });
}
