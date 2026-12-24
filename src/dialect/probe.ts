import type { ProbeAnswer } from "@antelopejs/interface-database-catalog";

import { IsString } from "../implementations/database/guards";

/** The message of a failure that says nothing and carries no code. */
const UNSAID = "the connection failed without a message";

/** What a probe answers once its signal has aborted. */
export function Aborted(): ProbeAnswer {
  return { outcome: "unreachable", message: "The probe was aborted." };
}

/** The code a client library or Node gave an error. */
export function CodeOf(error: Error): string | undefined {
  if (!("code" in error)) {
    return undefined;
  }
  return IsString(error.code) ? error.code : undefined;
}

/**
 * What a failure says, never empty. Node fails a host name with several addresses, such as
 * `localhost`, with an `AggregateError` whose own message is empty, so its errors speak for it.
 */
export function MessageOf(error: Error): string {
  const message =
    error instanceof AggregateError && error.message === ""
      ? error.errors
          .map((each) =>
            MessageOf(each instanceof Error ? each : new Error(String(each))),
          )
          .join("; ")
      : error.message;
  return message === "" ? (CodeOf(error) ?? UNSAID) : message;
}
