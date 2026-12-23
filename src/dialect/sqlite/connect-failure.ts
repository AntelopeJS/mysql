import { CodeOf } from "./errors";
import { LocationOf } from "./options";

/** What Node.js answers for a file, or a folder on its path, that does not exist. */
const ABSENT = "ENOENT";

/** `SQLITE_NOTADB`: the file holds something else than a database. */
const NOT_A_DATABASE = 26;

function FileOf(url: string): string {
  const location = LocationOf(url);
  return location.kind === "memory" ? url : location.file;
}

/** Whether a file is absent or is no database, rather than one that could not be opened. */
export function IsNoDatabase(err: Error): boolean {
  return (
    ("code" in err && err.code === ABSENT) || CodeOf(err) === NOT_A_DATABASE
  );
}

/** Words a file that could not be opened for the person who configured `url`, keeping the original code. */
export function DescribeConnectFailure(err: Error, url: string): string {
  if ("code" in err && err.code === ABSENT) {
    return `there is no file at ${FileOf(url)} (${ABSENT})`;
  }
  const code = CodeOf(err);
  if (code === undefined) {
    return err.message;
  }
  return code === NOT_A_DATABASE
    ? `${FileOf(url)} is not a database (${code})`
    : `${FileOf(url)} cannot be opened: ${err.message} (${code})`;
}
