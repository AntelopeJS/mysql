import { Logger } from "../logger";

type LogLevel = "Info" | "Warn" | "Error";

/** Runs `work` with lines sent to `Logger[level]` recorded, and answers them. */
export async function CaptureLogs(
  level: LogLevel,
  work: () => PromiseLike<void>,
): Promise<string[]> {
  const lines: string[] = [];
  const original = Logger[level].bind(Logger);
  Logger[level] = (...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  };
  try {
    await work();
  } finally {
    Logger[level] = original;
  }
  return lines;
}

/** Runs `work` with lines sent to `Logger.Warn` recorded, and answers them. */
export function CaptureWarnings(
  work: () => PromiseLike<void>,
): Promise<string[]> {
  return CaptureLogs("Warn", work);
}
