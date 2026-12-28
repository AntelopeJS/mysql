import { existsSync, readdirSync, readFileSync } from "node:fs";
import path, { type PlatformPath } from "node:path";

import { IsDocument, IsString } from "../../implementations/database/guards";

const TEST_FILE = /\.(test|spec)\.(js|ts)$/;

/** The engine families that have tests only they run, each in a directory of this name. */
const FAMILIES = ["mysql", "postgres", "sqlite", "sqlserver"] as const;

export type Family = (typeof FAMILIES)[number];

/** What the images of SQL Server are named after, which is no engine. */
const SQL_SERVER_IMAGE = "mcr.microsoft.com/mssql/";

/** The family of the server under test, by its URL, else by the image a run starts. */
function FamilyUnderTest(): Family {
  const { MYSQL_TEST_URL: url, MYSQL_TEST_IMAGE: image = "" } = process.env;
  const server = url ?? image;
  if (server.startsWith(SQL_SERVER_IMAGE)) {
    return "sqlserver";
  }
  return FAMILIES.find((family) => server.startsWith(family)) ?? "mysql";
}

/** Whether a family runs a test file: any but one in a directory named for another family. */
export function RunsOn(
  family: Family,
  file: string,
  platform: PlatformPath,
): boolean {
  const directory = platform.basename(platform.dirname(file));
  return !FAMILIES.some((other) => other !== family && other === directory);
}

/** Every test file under `dir`, in its subdirectories too, or none when `dir` is missing. */
function Walk(dir: string): string[] {
  if (!existsSync(dir)) {
    return [];
  }
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return Walk(file);
    }
    return TEST_FILE.test(entry.name) ? [file] : [];
  });
}

/** The interfaces the manifest of the package in the current directory lists in `antelopeJs.implements`. */
function ImplementedInterfaces(): string[] {
  const manifest: unknown = JSON.parse(readFileSync("package.json", "utf8"));
  const antelopeJs: unknown = IsDocument(manifest)
    ? manifest.antelopeJs
    : undefined;
  const names: unknown = IsDocument(antelopeJs)
    ? antelopeJs.implements
    : undefined;
  return Array.isArray(names) ? names.filter(IsString) : [];
}

/** The directory of the `package.json` of the package `name` resolves to from the current one. */
function PackageRoot(name: string): string {
  let dir = path.dirname(require.resolve(name, { paths: ["."] }));
  while (!existsSync(path.join(dir, "package.json"))) {
    dir = path.dirname(dir);
  }
  return dir;
}

/**
 * The `<unit>\t<file>` line `scripts/test.sh` deals a test file by, for a `file` named the way
 * `platform` names paths: a file directly under `dist/test`, or in a family's directory there, is a
 * unit of its own, by its path from `dist/test`, and any other file belongs to the `rest` unit. The
 * line writes the file with `/` on every platform, the separator test.sh matches and Git Bash
 * passes on to `ajs`.
 */
export function UnitLine(file: string, platform: PlatformPath): string {
  const root = platform.join("dist", "test");
  const holders = [root, ...FAMILIES.map((name) => platform.join(root, name))];
  const spelled = (name: string) => name.split(platform.sep).join("/");
  const unit = holders.includes(platform.dirname(file))
    ? spelled(platform.relative(root, file))
    : "rest";
  return `${unit}\t${spelled(file)}`;
}

/** The specs that need no server, which `scripts/test.sh` runs once by itself and not on each image. */
const UNIT_SPECS = path.join("dist", "test", "unit") + path.sep;

/** The files under `dir` that a family runs. */
function FilesOf(family: Family, dir: string): string[] {
  return Walk(dir).filter((file) => RunsOn(family, file, path));
}

/**
 * The lines of every test file `family` runs of the package in the current directory: those of
 * `dist/test` but its unit specs, then the conformance files under `dist/tests` of each interface in
 * `antelopeJs.implements`.
 */
function TestFileLines(family: Family): string[] {
  return [
    ...FilesOf(family, path.join("dist", "test"))
      .filter((file) => !file.startsWith(UNIT_SPECS))
      .map((file) => UnitLine(file, path)),
    ...ImplementedInterfaces().flatMap((name) =>
      Walk(path.join(PackageRoot(name), "dist", "tests")).map(
        (file) => `rest\t${file}`,
      ),
    ),
  ];
}

/** The `-f <file>` arguments of `ajs module test` for the external-mode suite. */
function ExternalArguments(family: Family): string[] {
  return FilesOf(family, path.join("dist", "test-external")).map(
    (file) => `-f ${file.split(path.sep).join("/")}`,
  );
}

if (require.main === module) {
  const lines =
    process.argv[2] === "external" ? ExternalArguments : TestFileLines;
  process.stdout.write(
    lines(FamilyUnderTest())
      .map((line) => `${line}\n`)
      .join(""),
  );
}
