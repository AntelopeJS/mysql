const UNANSWERED_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT"]);

function Endpoint(url: string, defaultPort: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.hostname}:${parsed.port || defaultPort}`;
  } catch {
    return "the configured host";
  }
}

/** Words a failed first connection using `sentence` for engine-specific codes, keeping the code. */
export function DescribeFailure(
  err: Error,
  url: string,
  defaultPort: string,
  sentence: (code: string, message: string) => string | undefined,
): string {
  const code = "code" in err ? String(err.code) : undefined;
  if (!code) {
    return err.message;
  }
  const explained = UNANSWERED_CODES.has(code)
    ? `the server is not answering at ${Endpoint(url, defaultPort)}`
    : (sentence(code, err.message) ?? err.message);
  return `${explained} (${code})`;
}
