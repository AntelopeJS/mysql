import { expect } from "chai";
import { DuplicateKeyError } from "@antelopejs/interface-database";

import { DIALECTS } from "../../dialect";
import { DuplicateKeyFailure } from "../../implementations/database/duplicate-key";
import { ExecuteAtomicWrite } from "../../implementations/database/writes-atomic";
import { PlanOf } from "./pipeline-fixture";
import { BinlogFormatRefusal } from "../../dialect/mysql/driver/warnings";
import type { TableOrigin } from "../../implementations/database/relation";

function classify(error: Error) {
  return DIALECTS.mysql.errors.classify(error);
}

/** An error as the driver raises one the server answered. */
function ServerError(errno: number, message: string): Error {
  return Object.assign(new Error(message), { errno, sqlState: "23000" });
}

const PEOPLE: TableOrigin = {
  schemaId: "directory",
  tableId: "people",
  model: { fields: {} },
  plan: PlanOf("people"),
  index: (name) => [name],
};

describe("A driver error", () => {
  it("names the key a duplicate entry was refused by, quotes in the value and all", () => {
    const refused = ServerError(
      1062,
      "Duplicate entry 'it's' for key 'directory__people.title'",
    );
    expect(classify(refused)).to.deep.equal({ kind: "duplicate" });
    expect(
      DIALECTS.mysql.errors.duplicated(refused, "directory__people"),
    ).to.deep.equal({ index: "title", isPrimary: false });
  });

  it("names the key where the server folds the table's name, as MySQL does on Windows", () => {
    const refused = ServerError(
      1062,
      "Duplicate entry 'x' for key 'shop__lineitems.bySku'",
    );
    expect(
      DIALECTS.mysql.errors.duplicated(refused, "shop__lineItems"),
    ).to.deep.equal({ index: "bySku", isPrimary: false });
  });

  it("takes only the table's own name off a key, where both hold the separator", () => {
    const { errors } = DIALECTS.mysql;
    const refused = ServerError(
      1062,
      "Duplicate entry 'x' for key 'shop__a.b.c.PRIMARY'",
    );
    expect(errors.duplicated(refused, "shop__a.b")).to.deep.equal({
      index: "c.PRIMARY",
      isPrimary: false,
    });
    expect(errors.duplicated(refused, "shop__a.b.c")).to.deep.equal({
      index: "PRIMARY",
      isPrimary: true,
    });
  });

  it("reads a deadlock and a lock wait apart", () => {
    expect(classify(ServerError(1213, "Deadlock found"))).to.deep.equal({
      kind: "deadlock",
    });
    expect(
      classify(ServerError(1205, "Lock wait timeout exceeded")),
    ).to.deep.equal({ kind: "lockWait" });
  });

  it("reads a refusal of the statement-format binary log as its own kind", () => {
    expect(
      classify(
        ServerError(
          1665,
          "Cannot execute statement: impossible to write to binary log since BINLOG_FORMAT = STATEMENT",
        ),
      ),
    ).to.deep.equal({ kind: "binlogFormat" });
  });

  it("reads an error with no SQL state, or one that ended the connection, as the connection's", () => {
    expect(
      classify(Object.assign(new Error("read ECONNRESET"), { errno: -104 })),
    ).to.deep.equal({
      kind: "connection",
    });
    const fatal = Object.assign(ServerError(1053, "Server shutdown"), {
      fatal: true,
    });
    expect(classify(fatal)).to.deep.equal({ kind: "connection" });
  });
});

describe("A failed write", () => {
  it("answers a declared unique index's duplicate by the index and its fields", () => {
    const failure = DuplicateKeyFailure(
      ServerError(
        1062,
        "Duplicate entry 'Dr' for key 'directory__people.title'",
      ),
      PEOPLE,
      DIALECTS.mysql,
    );
    expect(failure).to.be.instanceOf(DuplicateKeyError);
    expect(failure.message).to.include("title");
  });

  it("answers the primary key's duplicate as _id", () => {
    const failure = DuplicateKeyFailure(
      ServerError(
        1062,
        "Duplicate entry '-a' for key 'directory__people.PRIMARY'",
      ),
      PEOPLE,
      DIALECTS.mysql,
    );
    expect(failure).to.be.instanceOf(DuplicateKeyError);
    expect(failure.message).to.include("_id");
  });

  it("leaves a duplicate on an index it did not declare unchanged", () => {
    const error = ServerError(
      1062,
      "Duplicate entry 'x' for key 'directory__people.other'",
    );
    expect(DuplicateKeyFailure(error, PEOPLE, DIALECTS.mysql)).to.equal(error);
  });

  it("names the field and the width when a value is too wide for a unique index's key", () => {
    const key = PlanOf("people").keyColumns.find(
      (column) => column.source === "meta" && "fit" in column,
    );
    const failure = DuplicateKeyFailure(
      ServerError(
        1406,
        `Data too long for column '${key?.name ?? ""}' at row 1`,
      ),
      PEOPLE,
      DIALECTS.mysql,
    );
    expect(failure.message).to.match(
      /'meta\.title' is longer than \d+ characters unique index 'title'/,
    );
  });
});

describe("An atomic mutation's outcome", () => {
  it("rethrows the statement-format binary log's refusal, which did not apply", async () => {
    const refusal = new BinlogFormatRefusal(
      ServerError(1665, "Cannot execute statement"),
    );
    const outcome = await ExecuteAtomicWrite(DIALECTS.mysql, () =>
      Promise.reject(refusal),
    ).then(String, (err: unknown) => err);
    expect(outcome).to.equal(refusal);
  });

  it("is applied for a matched row and not applied for none", async () => {
    expect(
      await ExecuteAtomicWrite(DIALECTS.mysql, () => Promise.resolve(1)),
    ).to.equal("applied");
    expect(
      await ExecuteAtomicWrite(DIALECTS.mysql, () => Promise.resolve(0)),
    ).to.equal("not-applied");
  });

  it("is unknown when the connection failed, since the write may have committed", async () => {
    const lost = Object.assign(new Error("Connection lost"), { fatal: true });
    expect(
      await ExecuteAtomicWrite(DIALECTS.mysql, () => Promise.reject(lost)),
    ).to.equal("unknown");
  });

  it("rethrows an error the server answered, since the statement did not apply", async () => {
    const refused = ServerError(1406, "Data too long");
    const outcome = ExecuteAtomicWrite(DIALECTS.mysql, () =>
      Promise.reject(refused),
    );
    let thrown: unknown;
    try {
      await outcome;
    } catch (error) {
      thrown = error;
    }
    expect(thrown).to.equal(refused);
  });
});
