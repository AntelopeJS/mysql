import { expect } from "chai";
import {
  DescribeRelations,
  ListRelations,
} from "@antelopejs/interface-database-catalog";
import {
  Schema,
  type SchemaDefinition,
} from "@antelopejs/interface-database/schema";

import { GetOptions } from "../config";
import { Connect } from "../connection";
import { WaitForSchemaReady } from "../implementations/database/schema";
import {
  DEFAULT_PORTS,
  OnMysql,
  OnSqlServer,
  OnSqlite,
  Quoted,
  ServerEngine,
} from "../test/native-sql";
import { OwnTables } from "./own-table";
import { StartRelayTo } from "./relays";

const SALES = "sales";

/** More relations than one statement of the catalog reads. */
const NUMBERED = 105;

const FEW = 2;
const MANY = 22;

/** What MariaDB needs for each table to tell its JSON columns: `SHOW CREATE TABLE`, then the warnings of that. */
const MARIADB_STATEMENTS_EACH = 2;

/** Round trips a connection may take that none of the relations is the cause of. */
const LEEWAY = 4;

/** Names a server may take for one another, or misread: another case, an accent, a dot and quotes. */
const ALIKE = ["reads_e", "reads_é", "reads.e", "reads 'e'"];
const ALIKE_BY_CASE = "READS_E";

/** Where a packet of MySQL's protocol names its command, and the command that runs a prepared statement. */
const COMMAND_AT = 4;
const EXECUTE = 0x17;

function Numbered(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `reads_${index}`);
}

function TableOf(name: string): string {
  return `${SALES}.${Quoted(name)}`;
}

/** Tells whether a chunk a client sent runs a statement; a check of the account's access is prepared only. */
function StatementTest(): (chunk: Buffer) => boolean {
  return OnMysql() ? (chunk) => chunk[COMMAND_AT] === EXECUTE : () => true;
}

function DefinitionOf(count: number): SchemaDefinition {
  return Object.fromEntries(
    Numbered(count).map((name) => [
      name,
      { fields: { _id: "string", v: "number" }, indexes: {} },
    ]),
  );
}

async function Register(count: number): Promise<void> {
  new Schema(SALES, DefinitionOf(count));
  await WaitForSchemaReady(SALES);
}

async function Describe(count: number): Promise<void> {
  await DescribeRelations(Numbered(count).map((name) => `${SALES}.${name}`));
}

describe("the reads of a catalog of many relations", function () {
  this.timeout(120_000);

  const tables = OwnTables();
  let names: string[];

  before(async () => {
    await tables.setup();
    const folds =
      OnSqlite() ||
      OnSqlServer() ||
      (OnMysql() &&
        (await ListRelations([SALES])).every(
          ({ name }) => name !== "COUNTRIES",
        ));
    names = folds ? ALIKE : [...ALIKE, ALIKE_BY_CASE];
    await tables.run(
      ...Numbered(NUMBERED).map(
        (name, index) =>
          `CREATE TABLE ${TableOf(name)} (k${index} int NOT NULL PRIMARY KEY, v int)`,
      ),
      ...names.map(
        (name, index) =>
          `CREATE TABLE ${TableOf(name)} (c${index} int NOT NULL PRIMARY KEY, up int, CONSTRAINT reads_fk_${index} FOREIGN KEY (up) REFERENCES ${OnSqlite() ? "" : `${SALES}.`}${Quoted(names[Math.max(index - 1, 0)])} (c${Math.max(index - 1, 0)}))`,
      ),
    );
  });

  after(async () => {
    await tables.run(
      ...[...names].reverse().map((name) => `DROP TABLE ${TableOf(name)}`),
      ...Numbered(NUMBERED).map((name) => `DROP TABLE ${TableOf(name)}`),
    );
    await tables.teardown();
  });

  it("give each relation its own key, past the last one that a statement reads", async () => {
    const listed = await ListRelations([SALES]);
    const keys = new Map(listed.map(({ name, key }) => [name, key?.columns]));
    expect(Numbered(NUMBERED).map((name) => keys.get(name))).to.deep.equal(
      Numbered(NUMBERED).map((_, index) => [`k${index}`]),
    );
  });

  it("tell apart relations whose names are alike, and answer a reference for both of its ends", async () => {
    const described = await DescribeRelations(
      names.map((name) => `${SALES}.${name}`),
    );
    const byName = new Map(
      described.map((relation) => [relation.name, relation]),
    );
    const last = names.length - 1;
    const read = names.map((name) => {
      const relation = byName.get(name);
      return {
        columns: relation?.columns.map((column) => column.name),
        key: relation?.key?.columns,
        to: relation?.references.map((reference) => reference.to),
        from: relation?.referencedBy.map(
          (reference) => reference.from.relation,
        ),
      };
    });
    expect(read).to.deep.equal(
      names.map((_, index) => ({
        columns: [`c${index}`, "up"],
        key: [`c${index}`],
        to: [
          {
            relation: `${SALES}.${names[Math.max(index - 1, 0)]}`,
            columns: [`c${Math.max(index - 1, 0)}`],
          },
        ],
        from: [
          ...(index === 0 ? [`${SALES}.${names[0]}`] : []),
          ...(index < last ? [`${SALES}.${names[index + 1]}`] : []),
        ],
      })),
    );
  });

  it("run as many statements for many relations as for few, but for those MariaDB tells JSON by", async function () {
    if (OnSqlite()) {
      this.skip();
    }
    const each =
      (await ServerEngine()) === "MariaDB" ? MARIADB_STATEMENTS_EACH : 0;
    const { url: direct, catalog } = GetOptions();
    const url = new URL(direct);
    const runs = StatementTest();
    let ran = 0;
    const relay = await StartRelayTo(
      Number(url.port || DEFAULT_PORTS.get(url.protocol)),
      (chunk, fromClient) => {
        ran += fromClient && runs(chunk) ? 1 : 0;
        return false;
      },
    );
    url.hostname = "127.0.0.1";
    url.port = String(relay.port);
    const ranBy = async (work: () => Promise<void>) => {
      const before = ran;
      await work();
      return ran - before;
    };
    try {
      await Connect({ mode: "external", url: url.toString(), catalog });
      await Register(MANY);
      await Describe(MANY);
      for (const read of [Register, Describe]) {
        const few = await ranBy(() => read(FEW));
        const many = await ranBy(() => read(MANY));
        expect(few, read.name).to.be.above(0);
        expect(many - few, read.name).to.be.at.most(
          each * (MANY - FEW) + LEEWAY,
        );
      }
    } finally {
      await Connect({ mode: "external", url: direct, catalog });
      await relay.close();
    }
  });
});
