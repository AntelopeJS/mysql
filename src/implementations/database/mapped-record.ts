import type { QueryStage } from "@antelopejs/interface-database/common";
import { IsQueryStage } from "@antelopejs/interface-database/common";

import { ident, sql } from "../../statement";
import type { DecodingContext } from "./context";
import { OrElse, WithDefault } from "./coerce";
import { ClassifyMember, type Member, StageOperand } from "./member";
import { ProjectedRelation, type Relation } from "./relation";
import { Fenced, IsBounded, RenderColumns } from "./render";
import { JsonRowSource } from "./row-source";
import { type Compiled, OverMembers, QualifiedColumn } from "./sql";
import { FIRST_OPERAND } from "./stage";
import { IsJsonBacked } from "./types";
import { ParameterKey, type RecordedFunction } from "./value";
import { InPlaceFor } from "./wrap";

/** The stages of a group's stream whose answer does not hold the order of its rows. */
const UNORDERED: ReadonlySet<string> = new Set([
  "distinct",
  "count",
  "sum",
  "avg",
  "min",
  "max",
]);

/**
 * Whether a mapper answers a list of the rows of its group, whose order is the one they are read in.
 * `stream` is the key the mapper's stream parameter is bound under.
 */
function CollectsRows(value: Member, stream: string): boolean {
  switch (value.kind) {
    case "list":
      return value.items().some((item) => CollectsRows(item, stream));
    case "record":
      return value.document
        .entries()
        .some(([, item]) => CollectsRows(item, stream));
    case "proxy":
    case "query":
      return StagesCollectRows(value.value.build(), stream);
    default:
      return false;
  }
}

function StagesCollectRows(stages: QueryStage[], stream: string): boolean {
  const [head, ...rest] = stages;
  if (
    IsQueryStage(head, "arg") &&
    ParameterKey(head.args[FIRST_OPERAND]) === stream
  ) {
    return !rest.some(({ stage }) => UNORDERED.has(stage));
  }
  return stages.some((stage) =>
    stage.args.some((_, index) =>
      CollectsRows(ClassifyMember(StageOperand(stage, index)), stream),
    ),
  );
}

/** Field access over a document whose members are still at hand, each read where it is rather than out of the document. */
class RecordRowSource extends JsonRowSource {
  readonly #document: Compiled;

  public constructor(dialect: Relation["dialect"], document: Compiled) {
    super(dialect, document);
    this.#document = document;
  }

  public override field(
    name: string,
    def?: Compiled,
    nextAlias?: () => string,
  ): Compiled {
    const { parts } = this.#document;
    const member = parts?.values[parts.names?.indexOf(name) ?? -1];
    return member
      ? WithDefault(this.dialect, member, def, nextAlias)
      : super.field(name, def, nextAlias);
  }
}

/**
 * A member as a column that tells two values apart exactly where the document would. An absent JSON
 * value is the document's null. A text of a table the adapter owns already compares by its
 * characters, and stays a column its index can serve.
 */
function MemberColumn({ dialect, table }: Relation, member: Compiled) {
  const { json, scalar } = dialect.sql;
  if (IsJsonBacked(member.type)) {
    return OrElse(dialect, member.sql, json.null, member.type);
  }
  if (member.type.kind === "float") {
    return scalar.documentFloat(member.sql);
  }
  return member.type.kind === "text" && !table
    ? scalar.exactText(member.sql)
    : member.sql;
}

/**
 * Wraps a relation that yields a record, as a derived table of one typed column per member rather
 * than of one document, so the engine groups and reduces the members themselves. The order is
 * dropped where no row bound reads it, since no group keeps it.
 */
function NestedRecord(
  relation: Relation,
  record: Compiled,
  context: DecodingContext,
): Relation {
  const alias = context.nextAlias();
  const members: Compiled[] = [];
  const document = OverMembers(record, (member) => {
    const name = `c${members.push(member) - 1}`;
    return { sql: QualifiedColumn(alias, name), type: member.type };
  });
  const columns = members.map(
    (member, index) =>
      sql`${MemberColumn(relation, member)} AS ${ident(`c${index}`)}`,
  );
  const rows = IsBounded(relation) ? relation : { ...relation, orderBy: [] };
  const wrapped = ProjectedRelation(
    relation.dialect,
    sql`(${RenderColumns(
      Fenced(rows, members, { offset: 0, answered: true }),
      columns,
    )})`,
    alias,
    document,
    new RecordRowSource(relation.dialect, document),
  );
  wrapped.single = relation.single;
  wrapped.absent = relation.absent;
  return wrapped;
}

/**
 * The rows of a mapped record a group reads member by member, or nothing where it reads them as
 * documents: where no `map` built a record; where the mapper collects rows, since reading members
 * lets the engine pick another scan, and so another order for those lists; and where the engine
 * reads the rows in place.
 */
export function RecordRows(
  relation: Relation,
  mapper: RecordedFunction,
  context: DecodingContext,
): Relation | undefined {
  const [[stream], body] = mapper.args;
  const record = relation.mappedRecord;
  const readsOuterRow =
    context.readsOuterRow || relation.readsOuterRow === true;
  return record &&
    !InPlaceFor(context, readsOuterRow) &&
    !CollectsRows(ClassifyMember(body), ParameterKey(stream))
    ? NestedRecord(relation, record, context)
    : undefined;
}
