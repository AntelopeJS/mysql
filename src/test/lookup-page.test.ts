import { expect } from "chai";
import { Schema } from "@antelopejs/interface-database/schema";

import { WaitForIndexes } from "../implementations/database/schema";

interface Member {
  _id: string;
  name: string;
}

interface Project {
  _id: string;
  lead: string;
  backup: string;
  rank: number;
}

const SCHEMA_ID = "lookup_page";
const INSTANCE = "one";
const MEMBER_COUNT = 5;
const PROJECT_COUNT = 30;

const schema = new Schema<{ team: Member; projects: Project }>(SCHEMA_ID, {
  team: { fields: { name: "string" }, indexes: {} },
  projects: {
    fields: { lead: "string", backup: "string", rank: "number" },
    indexes: { rank: {} },
  },
});

function MemberId(n: number): string {
  return `member-${n % MEMBER_COUNT}`;
}

function MemberName(n: number): string {
  return `Member ${n % MEMBER_COUNT}`;
}

function Team() {
  return schema.instance(INSTANCE).table("team");
}

function Projects() {
  return schema.instance(INSTANCE).table("projects");
}

/** What the page reads of project `n`. */
function Read(n: number) {
  return { rank: n, lead: MemberName(n), backup: MemberName(n + 1) };
}

const READ_ALL = Array.from({ length: PROJECT_COUNT }, (_, n) => Read(n));

/** A member as a read of the whole row answers it. */
function Whole(n: number) {
  return { _id: MemberId(n), _instance: INSTANCE, name: MemberName(n) };
}

function LookedUp(projects: ReturnType<typeof Projects>) {
  return projects.lookup(Team(), "lead", "_id").lookup(Team(), "backup", "_id");
}

/** Projects by rank, both of their members looked up and then read out of the looked-up rows. */
function Named(projects = Projects().orderBy("rank").slice(0, PROJECT_COUNT)) {
  return LookedUp(projects).map((row) => ({
    rank: row.key("rank"),
    lead: row.key("lead").key("name"),
    backup: row.key("backup").key("name"),
  }));
}

describe("a page of rows with two lookups", function () {
  this.timeout(30_000);

  before(async () => {
    await WaitForIndexes(SCHEMA_ID);
    await schema.createInstance(INSTANCE).run();
    await Team()
      .insert(
        Array.from({ length: MEMBER_COUNT }, (_, n) => ({
          _id: MemberId(n),
          name: MemberName(n),
        })),
      )
      .run();
    await Projects()
      .insert(
        Array.from({ length: PROJECT_COUNT }, (_, n) => ({
          _id: `project-${PROJECT_COUNT - n}`,
          lead: MemberId(n),
          backup: MemberId(n + 1),
          rank: n,
        })),
      )
      .run();
  });

  after(() => schema.destroyInstance(INSTANCE).run());

  it("answers the page a slice ahead of the lookups takes", async () => {
    const page = Projects().orderBy("rank").slice(4, 3);
    expect(await Named(page).run()).to.deep.equal(READ_ALL.slice(4, 7));
  });

  it("answers page after page, each run of the one statement a connection prepared for them", async () => {
    for (let from = 0; from < PROJECT_COUNT; from += 10) {
      const page = Projects().orderBy("rank").slice(from, 2);
      const moved = LookedUp(page).map((row) => ({
        lead: row.key("lead"),
        backup: row.key("backup"),
      }));
      expect(await moved.run(), `from ${from}`).to.deep.equal([
        { lead: Whole(from), backup: Whole(from + 1) },
        { lead: Whole(from + 1), backup: Whole(from + 2) },
      ]);
    }
  });

  it("answers the page a slice past the lookups takes, whatever comes before it", async () => {
    const all = Named(Projects().orderBy("rank"));
    expect(await all.slice(4, 3).run()).to.deep.equal(READ_ALL.slice(4, 7));
    expect(await all.slice(28, 9).run()).to.deep.equal(READ_ALL.slice(28));
    expect(await all.slice(2).slice(1, 4).slice(1, 9).run()).to.deep.equal(
      READ_ALL.slice(4, 7),
    );
    expect(await all.nth(6).run()).to.deep.equal(READ_ALL[6]);
  });

  it("filters, sorts and counts the looked-up rows of a page", async () => {
    const byFirst = (row: { lead: string }) => row.lead === MemberName(1);
    expect(
      await Named()
        .filter((row) => row.key("lead").eq(MemberName(1)))
        .slice(1, 2)
        .run(),
    ).to.deep.equal(READ_ALL.filter(byFirst).slice(1, 3));
    expect(
      await Named().orderBy("rank", "desc").slice(0, 2).run(),
    ).to.deep.equal([Read(29), Read(28)]);
    expect(await Named().count().run()).to.equal(PROJECT_COUNT);
  });

  it("looks up the rows of a group", async () => {
    const groups = await Projects()
      .group("lead", (rows, lead) => ({ lead, backup: lead, n: rows.count() }))
      .lookup(Team(), "lead", "_id")
      .lookup(Team(), "backup", "_id")
      .map((row) => ({
        lead: row.key("lead").key("name"),
        backup: row.key("backup").key("name"),
        n: row.key("n"),
      }))
      .run();
    expect(groups).to.have.deep.members(
      Array.from({ length: MEMBER_COUNT }, (_, n) => ({
        lead: MemberName(n),
        backup: MemberName(n),
        n: PROJECT_COUNT / MEMBER_COUNT,
      })),
    );
  });
});
