import { CodeOf } from "../probe";
import { ServerNumberOf } from "./errors";
import { EndpointOf } from "./options";

/** What a failed connection means to who wrote the URL. */
export type ConnectFailure =
  | "credentials"
  | "database"
  | "certificate"
  | "unanswered";

/** The codes `tedious` gives a sign-in the server refused, and a server that did not answer. */
const REFUSED = "ELOGIN";
const UNANSWERED: ReadonlySet<string> = new Set([
  "ESOCKET",
  "ETIMEOUT",
  "EINSTLOOKUP",
  "ECONNREFUSED",
  "ENOTFOUND",
  "ETIMEDOUT",
]);

/** The numbers of the errors that say a sign-in named a database the server does not have or open to it. */
const NO_DATABASE: ReadonlySet<number | undefined> = new Set([4060, 4064]);

/** What the codes of Node.js say of a certificate it does not trust, or one of another host. */
const CERTIFICATE_CODES =
  /^(?:DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_\w+|CERT_\w+|ERR_TLS_CERT_\w+)$/;

/** An error, what caused it, and what each of those was caused by. */
function* Causes(error: Error): Generator<Error> {
  yield error;
  const together: unknown[] =
    error instanceof AggregateError ? error.errors : [];
  for (const cause of [error.cause, ...together]) {
    if (cause instanceof Error) {
      yield* Causes(cause);
    }
  }
}

function HasCertificateCode(error: Error): boolean {
  const code = CodeOf(error);
  return code !== undefined && CERTIFICATE_CODES.test(code);
}

/** Whether `tedious` or Node.js failed, whose errors all carry a code, and not the reading of the URL. */
export function HasFailedToConnect(error: Error): boolean {
  return [...Causes(error)].some((cause) => CodeOf(cause) !== undefined);
}

/** What a failed connection means, or nothing where only its own message says it. */
export function ConnectFailureOf(error: Error): ConnectFailure | undefined {
  const causes = [...Causes(error)];
  if (causes.some(HasCertificateCode)) {
    return "certificate";
  }
  const code = causes.map(CodeOf).find((one) => one !== undefined);
  if (code === REFUSED) {
    return causes.some((cause) => NO_DATABASE.has(ServerNumberOf(cause)))
      ? "database"
      : "credentials";
  }
  return code !== undefined && UNANSWERED.has(code) ? "unanswered" : undefined;
}

const SENTENCES: Record<ConnectFailure, (url: string) => string> = {
  credentials: () => "wrong user or password",
  database: () =>
    "the database does not exist, or the user may not connect to it",
  certificate: () =>
    "the server's certificate is not one this machine trusts: install its authority, or set trustServerCertificate=true in the url to accept any",
  unanswered: (url) => `the server is not answering at ${EndpointOf(url)}`,
};

/** The error nearest to what went wrong: `tedious` wraps the one of Node.js in one of its own. */
export function DeepestFailure(error: Error): Error {
  return (
    [...Causes(error)].findLast((cause) => CodeOf(cause) !== undefined) ?? error
  );
}

/** Words a failed first connection for the person who configured `url`, keeping the original code. */
export function DescribeConnectFailure(error: Error, url: string): string {
  const failure = ConnectFailureOf(error);
  if (!failure) {
    return error.message;
  }
  return `${SENTENCES[failure](url)} (${CodeOf(DeepestFailure(error)) ?? error.message})`;
}
