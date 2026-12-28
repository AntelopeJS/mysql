const DEFAULT_PORT = "5432";

const UNANSWERED_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT"]);

const AUTHORIZATION_REFUSED = "28000";
/** Ends the server's message whether it takes this client over SSL only or not at all. */
const UNENCRYPTED_MARKER = "no encryption";

/** One sentence per server code that a person configuring `url` can act on. */
const SENTENCES = new Map<string, string>([
  ["28P01", "wrong user or password"],
  ["3D000", "the database does not exist"],
]);

function Endpoint(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname}:${parsed.port || DEFAULT_PORT}`;
  } catch {
    return "the configured host";
  }
}

function Sentence(
  code: string,
  message: string,
  url: string,
): string | undefined {
  if (UNANSWERED_CODES.has(code)) {
    return `the server is not answering at ${Endpoint(url)}`;
  }
  if (code === AUTHORIZATION_REFUSED && message.includes(UNENCRYPTED_MARKER)) {
    return `${message}: the server may require SSL`;
  }
  return SENTENCES.get(code);
}

/**
 * Words a failed first connection for the person who configured `url`, keeping the original code.
 *
 * A wrong password, a missing database and a server that does not answer each read as one sentence.
 * Anything else keeps the driver's own message, with a hint where the server refused a connection
 * without encryption.
 */
export function DescribeConnectFailure(err: Error, url: string): string {
  const code = "code" in err ? String(err.code) : undefined;
  if (!code) {
    return err.message;
  }
  const sentence = Sentence(code, err.message, url) ?? err.message;
  return `${sentence} (${code})`;
}
