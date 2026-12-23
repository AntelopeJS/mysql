import type { CasePlan, EngineId, StatementPlan } from "./engine";
import { ENGINE_TITLES } from "./format";
import {
  ArrayOf,
  IsBoolean,
  IsNumber,
  IsString,
  Member,
  Fields,
  Optional,
} from "./guard";
import type { QueryKind } from "./query";
import {
  IsCaseTimings,
  IsSeedOutput,
  type CaseTimings,
  type SeedOutput,
} from "./results";

/** The machine a run measured on. */
export interface MachineRecord {
  readonly cpu: string;
  readonly cores: number;
  readonly memoryGb: number;
  readonly kernel: string;
  readonly node: string;
  readonly docker: string;
}

/** The knobs of a run, from the environment or their defaults. */
export interface BenchSettings {
  readonly rows: number;
  readonly rounds: number;
  readonly runs: number;
  readonly budgetMs: number;
  readonly captureRuns: number;
}

/** One server: what it is, how it was seeded, and the plans of the statements each module sent it. */
export interface EngineRecord {
  readonly id: EngineId;
  readonly image: string;
  readonly digest: string;
  readonly version: string;
  readonly indexedTableDdl: string;
  readonly seed: SeedOutput;
  readonly plans: readonly CasePlan[];
  /** The module the code under test is compared with, by version or commit, where one served this engine before. */
  readonly base?: string;
  readonly basePlans: readonly CasePlan[];
}

/** One measured `ajs` run, with what shared the machine when it started. */
export interface RoundRecord {
  readonly round: number;
  readonly engine: EngineId;
  readonly loadAverage: string;
  readonly containers: readonly string[];
  readonly cases: readonly CaseTimings[];
  /** The run loaded the engine's base module, not the code under test. */
  readonly base: boolean;
}

export interface CaseRecord {
  readonly id: string;
  readonly kind: QueryKind;
  readonly question: string;
  readonly form: string;
  /** The call a consumer writes. */
  readonly call: string;
  readonly indexed: boolean;
}

/** Everything one `pnpm run bench` measured, which the report is written from. */
export interface BenchRecord {
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly machine: MachineRecord;
  readonly settings: BenchSettings;
  readonly cases: readonly CaseRecord[];
  readonly engines: readonly EngineRecord[];
  readonly rounds: readonly RoundRecord[];
  /** The commit of the code under test. */
  readonly revision: string;
}

const IsEngineId = Member(ENGINE_TITLES);

const QUERY_KINDS: Readonly<Record<QueryKind, true>> = {
  filter: true,
  orderBy: true,
  lookup: true,
  get: true,
  group: true,
  instance: true,
  write: true,
  feed: true,
};

const AreCasePlans = ArrayOf(
  Fields<CasePlan>({
    id: IsString,
    statements: ArrayOf(
      Fields<StatementPlan>({
        text: IsString,
        plan: IsString,
        indexes: ArrayOf(IsString),
        access: ArrayOf(IsString),
      }),
    ),
    serverMs: ArrayOf(IsNumber),
    rowsExamined: ArrayOf(IsNumber),
    logged: IsNumber,
  }),
);

const IsEngineRecord = Fields<EngineRecord>({
  id: IsEngineId,
  image: IsString,
  digest: IsString,
  version: IsString,
  indexedTableDdl: IsString,
  seed: IsSeedOutput,
  plans: AreCasePlans,
  base: Optional(IsString),
  basePlans: AreCasePlans,
});

/** Whether a value read back from `out/record.json` is a run's record, every nested field included. */
export const IsBenchRecord = Fields<BenchRecord>({
  startedAt: IsString,
  finishedAt: IsString,
  machine: Fields<MachineRecord>({
    cpu: IsString,
    cores: IsNumber,
    memoryGb: IsNumber,
    kernel: IsString,
    node: IsString,
    docker: IsString,
  }),
  settings: Fields<BenchSettings>({
    rows: IsNumber,
    rounds: IsNumber,
    runs: IsNumber,
    budgetMs: IsNumber,
    captureRuns: IsNumber,
  }),
  cases: ArrayOf(
    Fields<CaseRecord>({
      id: IsString,
      kind: Member(QUERY_KINDS),
      question: IsString,
      form: IsString,
      call: IsString,
      indexed: IsBoolean,
    }),
  ),
  engines: ArrayOf(IsEngineRecord),
  rounds: ArrayOf(
    Fields<RoundRecord>({
      round: IsNumber,
      engine: IsEngineId,
      loadAverage: IsString,
      containers: ArrayOf(IsString),
      cases: ArrayOf(IsCaseTimings),
      base: IsBoolean,
    }),
  ),
  revision: IsString,
});
