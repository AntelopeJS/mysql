import { expect } from "chai";
import { QueryStage } from "@antelopejs/interface-database/common";

import { NormalizeInstanceId } from "../../implementations/database/instances";

function Created(id: string | undefined, limit?: number) {
  return NormalizeInstanceId(
    "createInstance",
    QueryStage("createInstance", { id }),
    {
      limits: limit === undefined ? undefined : { id: limit, instance: limit },
    },
  );
}

describe("NormalizeInstanceId", () => {
  it("maps an absent id to the default instance", () => {
    expect(Created(undefined)).to.equal("");
  });

  it("passes a named id through", () => {
    expect(Created("alpha")).to.equal("alpha");
  });

  it("accepts 128 characters and refuses 129 where the instance column holds 128", () => {
    expect(Created("é".repeat(128), 128)).to.equal("é".repeat(128));
    expect(() => Created("a".repeat(129), 128)).to.throw(
      /longer than 128 characters/,
    );
  });

  it("accepts an id of any length where the column holds any text", () => {
    expect(Created("a".repeat(129))).to.equal("a".repeat(129));
  });
});
