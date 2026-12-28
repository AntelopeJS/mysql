# @antelopejs/sql

The SQL backend of AntelopeJS, on PostgreSQL, MySQL, MariaDB, SQLite and SQL Server. It implements `@antelopejs/interface-database` on tables it owns, and `@antelopejs/interface-database-catalog` on an existing database it was pointed at (external mode). It runs on `pg` for PostgreSQL, on `mysql2` for MySQL and MariaDB, on `node:sqlite` for SQLite and on `tedious` for SQL Server, and loads only the one its URL names.

## Layout

- `src/index.ts` and `src/config.ts`: the module's entry and its configuration.
- `src/implementations/database/`: the Database interface, owned and external mode, change feeds included.
- `src/implementations/catalog/`: the catalog interface.
- `src/dialect/`: what each engine does its own way, in `postgres/`, `mysql/`, `mariadb/`, `sqlite/` and `sqlserver/`: its SQL, and the driver over its client library. An algorithm that engines share lives outside it, once.
- `src/connection.ts` and `src/driver.ts`: the pool, over the driver of the configured engine.
- `src/probe.ts`: the connection probe, exported as `dist/probe`; each engine's own sits in its directory.
- `src/test/`: tests against a live server, `*.test.ts`, with unit specs in `src/test/unit/`. `src/test-external/` holds the external-mode tests. A directory `mysql/`, `postgres/`, `sqlite/` or `sqlserver/` of either holds the tests only that family of engines runs.
- `docs/`: user-facing reference, indexed in `README.md`. `bench/`: benchmarks.

## Tests

Every `*.test.ts` needs a real server. Build, then run one file:

```bash
pnpm run build
MYSQL_TEST_URL=mysql://root:<password>@127.0.0.1:<port>/mysql pnpm exec ajs module test . -f dist/test/<file>.test.js
```

Without `MYSQL_TEST_URL`, the run starts a `MYSQL_TEST_IMAGE` container, `mysql:8.4` by default. Both take the other engines too: `postgres://…` or `postgres:18-alpine`, `sqlserver://…`, and `sqlite:file`. With `MYSQL_TEST_KEEP=1`, the container stays up and the next run of its image starts in about 2 seconds, so start no server of your own to run several files; `docker rm -f $(docker ps -aq --filter label=org.testcontainers.container-hash)` removes the kept ones. Remove them before you run another image, since several database servers at once can run an orb out of memory. Prefix the command with `MYSQL_TEST_MODE=external` for a file of `dist/test-external/`. A change to SQL is proven on each engine it reaches. `pnpm test` runs every suite on every image in Docker, which is CI's job, two or three `Test` legs per image. `pnpm run test:unit` runs the unit specs with no server.

<!-- antelopejs-guardrails:start -->
<!-- Managed by @antelopejs/tooling-configs. `antelopejs-sync` rewrites everything between these markers; write repository-specific guidance outside them. -->

## Guardrails

CI runs `pnpm run checks` in full on every pull request and reports what failed. The commit hook formats and lints the staged files. Locally, check only what you touched, one test file and not the suite, as the [`verify-changes`](.agents/skills/verify-changes/SKILL.md) skill says.

### Comments

Say it in code: a constraint in a type, a lint rule or a test, a public item's contract in TSDoc. Other comments are lint directives naming their rules, `@ts-expect-error <reason>`, `SAFETY: <reason>` above a type assertion, and license or tool directives. A reason states what the code does now.

### Tests

Each test names the wrong implementation it fails on, or is deleted. Drive behaviour through the public interface. An invariant over many files is a lint rule.

### Review

No tool checks these:

- A type guard checks the nested elements and values it claims.
- A no-upward import rule rejects same-tier peers; probe it with an import.
- A finding only an evasion or a patched internal can trigger goes under Attention and never blocks.

### Suppressions

`guardrails.suppressions.json` caps lint directives, `@ts-expect-error`, `SAFETY:` comments and rules a lint config turns off. Over a cap, fix the code or remove another suppression of that kind; only the operator raises a number. After removing suppressions, run `pnpm run suppressions:update` and commit the file.

### Budgets

`guardrails.budgets.json` holds performance budgets, every number a ceiling the tests read. Bring a measurement back under its budget; a pull request that raises one fails `checks` unless a commit message or the pull request body has a `Budget-Raise: <reason>` line.

<!-- antelopejs-guardrails:end -->
