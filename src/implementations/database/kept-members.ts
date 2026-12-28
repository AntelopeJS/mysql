import type {
  QueryStage,
  QueryValue,
} from "@antelopejs/interface-database/common";

import type { DocumentMade } from "../../dialect/sql-row-types";
import { IsString } from "./guards";
import { ClassifyMember, type DocumentView, StageOperand } from "./member";
import { FIRST_OPERAND, FieldNames, SECOND_OPERAND } from "./stage";
import { LookupKeysOf } from "./stages-join";
import { FUNCTION_BODY, IsLambdaStage, ParameterKey } from "./value";

/** What stages that answer one row per row keep of the row they are given. */
export interface KeptMembers {
  /** The field of the row that a member of the answer holds as it was, or nothing for any other member. */
  fieldOf(member: string): string | undefined;
  /** Whether the first stage reads each field by itself, rather than out of the document of the whole row. */
  readonly byField: boolean;
  /** Whether no stage names the fields it keeps, so the answer is the row's own document but for what a stage lays or removes. */
  readonly ofRow: boolean;
  readonly merged?: DocumentMade["merged"];
}

function Only(names: readonly string[]): KeptMembers {
  return {
    fieldOf: (member) => (names.includes(member) ? member : undefined),
    byField: true,
    ofRow: false,
  };
}

function AllBut(names: readonly string[]): KeptMembers {
  return {
    fieldOf: (member) => (names.includes(member) ? undefined : member),
    byField: false,
    ofRow: true,
  };
}

/** The stages of a value chain that starts at the row `parameter`, past that start. */
function StagesOver(
  value: QueryValue,
  parameter: string,
): readonly QueryStage[] | undefined {
  const member = ClassifyMember(value);
  if (member.kind !== "proxy") {
    return undefined;
  }
  const [row, ...stages] = member.value.build();
  return row?.stage === "arg" &&
    ParameterKey(StageOperand(row, FIRST_OPERAND)) === parameter
    ? stages
    : undefined;
}

/** The field a value reads off the row `parameter`, where it is that read and nothing more. */
function FieldRead(value: QueryValue, parameter: string): string | undefined {
  const [read, ...rest] = StagesOver(value, parameter) ?? [];
  if (rest.length > 0 || read?.stage !== "obj_index") {
    return undefined;
  }
  const name = StageOperand(read, FIRST_OPERAND);
  const hasDefault = StageOperand(read, SECOND_OPERAND) !== undefined;
  return IsString(name) && !hasDefault ? name : undefined;
}

function Renamed(record: DocumentView, parameter: string): KeptMembers {
  return {
    fieldOf: (member) => {
      const held = record.own(member);
      return held?.kind === "proxy"
        ? FieldRead(held.value, parameter)
        : undefined;
    },
    byField: true,
    ofRow: false,
  };
}

/** The members a chain of merges leaves of the row, where each lays a record whose names are known. */
function Merged(merges: readonly QueryStage[]): KeptMembers | undefined {
  const laid: string[] = [];
  for (const merge of merges) {
    const record =
      merge.stage === "obj_merge"
        ? ClassifyMember(StageOperand(merge, FIRST_OPERAND))
        : undefined;
    if (record?.kind !== "record") {
      return undefined;
    }
    laid.push(...record.document.ownNames());
  }
  return { ...AllBut(laid), ...(merges.length > 0 && { merged: "row" }) };
}

function Mapped(stage: QueryStage): KeptMembers | undefined {
  const lambda = StageOperand(stage, FIRST_OPERAND);
  if (!IsLambdaStage(lambda)) {
    return undefined;
  }
  const parameter = ParameterKey(lambda.args[0][0]);
  const body = ClassifyMember(lambda.args[FUNCTION_BODY]);
  if (body.kind === "record") {
    return Renamed(body.document, parameter);
  }
  const merges = body.kind === "proxy" && StagesOver(body.value, parameter);
  return merges ? Merged(merges) : undefined;
}

const KEEPING: ReadonlyMap<
  string,
  (stage: QueryStage) => KeptMembers | undefined
> = new Map([
  ["lookup", (stage) => AllBut([LookupKeysOf(stage).localKey])],
  ["pluck", (stage) => Only(FieldNames(stage))],
  ["without", (stage) => AllBut(FieldNames(stage))],
  ["map", Mapped],
]);

/** How many stages from the first answer one row for each they are given, in their order. */
export function LeadingRowStages(stages: readonly QueryStage[]): number {
  const next = stages.findIndex(({ stage }) => !KEEPING.has(stage));
  return next < 0 ? stages.length : next;
}

/** What a run of {@link LeadingRowStages} keeps of the first one's rows, or nothing where one does not say. */
export function KeptThrough(
  stages: readonly QueryStage[],
): KeptMembers | undefined {
  const each = stages.map((stage) => KEEPING.get(stage.stage)?.(stage));
  if (!each.every((kept) => kept !== undefined)) {
    return undefined;
  }
  const merge = each.findIndex(({ merged }) => merged !== undefined);
  const readsFields = each.slice(0, merge).some(({ byField }) => byField);
  return {
    fieldOf: (member) =>
      each.reduceRight<string | undefined>(
        (name, kept) => (name === undefined ? name : kept.fieldOf(name)),
        member,
      ),
    byField: each[0]?.byField ?? false,
    ofRow: each.every(({ ofRow }) => ofRow),
    ...(merge >= 0 && { merged: readsFields ? "fields" : "row" }),
  };
}
