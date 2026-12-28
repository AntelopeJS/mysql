# Changelog

## v0.3.0

[compare changes](https://github.com/AntelopeJS/mysql/compare/v0.2.14...v0.3.0)

### ⚠️ Upgrade notes

- The package is now `@antelopejs/sql`. `@antelopejs/mysql` stops at 0.2.14, and only `@antelopejs/sql` works with `@antelopejs/interface-database` 0.5. Replace the package and keep the configuration: [the migration page](https://github.com/AntelopeJS/mysql/blob/main/docs/migration.md) lists the few keys to check. No data moves.
- On MySQL, an owned `update`, `replace` or `delete` now runs as one statement that commits as it ends, not in a transaction. A write cut off by a lost connection or a killed process may now have been applied. It used to be rolled back unless its `COMMIT` was sent. Before you retry a write that failed with `PROTOCOL_CONNECTION_LOST`, read the row: a write such as `n + 1` can apply twice. MariaDB keeps the transaction.
- A `migrations` value other than `"safe"` or `"destructive"`, such as `"Destructive"` or an empty string, now stops the start with `migrations must be one of safe, destructive`. It used to run as `"safe"`. Correct the value.
- On MySQL, MariaDB and SQL Server, when the server refuses a statement of the phase that builds the indexes, such as once the account has used up its `MAX_QUERIES_PER_HOUR`, the writes that a declared unique index would check are now refused, `because the phase that builds it failed`. They used to be stored unchecked. The phase tries again after 1 s, doubled up to 30 s, with a warning each time. Run the write again once the phase succeeds.
- On SQL Server, `gt`, `ge`, `lt` and `le` on an external `decimal`, `numeric` or `money` column now compare with a fraction as written: `price > 10.5` used to run as `price > 11`. A read, an `update` or a `delete` behind such a filter now selects other rows.
- On PostgreSQL, a query that waits for a pooled connection when the adapter disconnects or reconnects now rejects at once with `the PostgreSQL pool ended before it had a connection to give, so nothing ran`. It used to wait forever, or until `pool.connectionTimeoutMillis`. Nothing of it ran, so you can send it again.
- On PostgreSQL, an index over a nested number is built again once, at the first start with this version. The old index serves until the new one is built.
- On PostgreSQL, a number that no double holds, such as the text `"1e400"` read as a number, now reads as `null` for its row instead of failing the query.
- In external mode, `replace({ field: undefined })` now writes the column's `DEFAULT`, as leaving the field out does. Send `null` to set NULL.
- On SQLite, `ExternalWriteError.constraint` of a composite constraint now reads `a, b`, not `a, users.b`.
- `probe()` now refuses a PostgreSQL URL whose host is a Unix socket, a path that starts with `/`, as `refused` with `other`, before it connects. Probe over a TCP host instead. A URL that `pg` cannot parse is now `refused` with `other`, not `unreachable`. The `url` of an instance can still name a socket, and the `socketPath` of a MySQL or MariaDB URL is unchanged.

### 🚀 Enhancements

- SQL and cloud providers ([#229](https://github.com/AntelopeJS/mysql/pull/229))

### 🔥 Performance

- **test:** Deal the test files by their current times ([#268](https://github.com/AntelopeJS/mysql/pull/268))
- **ci:** Split each image's tests over two or three Test legs ([#269](https://github.com/AntelopeJS/mysql/pull/269))
- **database:** Read many keys of an index without copying the list for each key ([#273](https://github.com/AntelopeJS/mysql/pull/273))
- **test:** Run the unit specs in 4 s instead of 25 s ([#278](https://github.com/AntelopeJS/mysql/pull/278))
- **test:** Keep a test container for the next run with MYSQL_TEST_KEEP=1 ([#281](https://github.com/AntelopeJS/mysql/pull/281))
- **test:** Keep the test servers within the memory of an 8 GB machine ([#283](https://github.com/AntelopeJS/mysql/pull/283))
- **postgres:** Sort a nested date once where its index serves no read ([#286](https://github.com/AntelopeJS/mysql/pull/286))
- **test:** Run the feed scripts of the pipeline chains check side by side ([#282](https://github.com/AntelopeJS/mysql/pull/282))
- **mysql:** Update the taken keys of an upsert together ([#284](https://github.com/AntelopeJS/mysql/pull/284))
- **mysql:** Insert the documents of an external insert together ([#287](https://github.com/AntelopeJS/mysql/pull/287))
- **schema:** Start faster by reading all the tables of a schema at once ([#275](https://github.com/AntelopeJS/mysql/pull/275))
- **sqlite:** Let idle change feeds wait to be woken, and compile a poll once ([#280](https://github.com/AntelopeJS/mysql/pull/280))
- **lookup:** Choose the rows of a page or a filter before looking them up ([#276](https://github.com/AntelopeJS/mysql/pull/276))
- **database:** Compare a list of strings with an undeclared field once, not once per key ([#277](https://github.com/AntelopeJS/mysql/pull/277))
- **database:** Choose the rows of a page or a filter before projecting them ([#288](https://github.com/AntelopeJS/mysql/pull/288))
- **external:** Read the catalog of many existing tables at once ([#305](https://github.com/AntelopeJS/mysql/pull/305))
- **mariadb:** Read in one round trip where the statement can raise no warning ([#311](https://github.com/AntelopeJS/mysql/pull/311))
- **postgres:** Open a cursor and read its first batch in one round trip ([#313](https://github.com/AntelopeJS/mysql/pull/313))
- **database:** Match the rows of a projected query before projecting them ([#307](https://github.com/AntelopeJS/mysql/pull/307))
- **mysql:** Send an owned update, replace or delete in two round trips instead of four ([#312](https://github.com/AntelopeJS/mysql/pull/312))

### 🩹 Fixes

- **postgres:** Open the change listener like the pool, and give the log functions their own search_path ([#264](https://github.com/AntelopeJS/mysql/pull/264))
- Wrong answers, lost writes, and feed and external mode defects found in review ([#266](https://github.com/AntelopeJS/mysql/pull/266))
- **indexes:** Keep every row of a multi index's table, and converge a changed index or field ([#267](https://github.com/AntelopeJS/mysql/pull/267))
- Give a table one schema, and a field declared again the value written last ([#270](https://github.com/AntelopeJS/mysql/pull/270))
- **probe:** Refuse a Unix socket and answer a malformed URL as refused ([#290](https://github.com/AntelopeJS/mysql/pull/290))
- **mariadb:** Build a unique index on a table named as another but for an accent ([#291](https://github.com/AntelopeJS/mysql/pull/291))
- **indexes:** Refuse the writes of a unique index whose build phase failed ([#292](https://github.com/AntelopeJS/mysql/pull/292))
- **external:** Answer keyless joins, zero-date lookups, enum profiles and samples rightly ([#293](https://github.com/AntelopeJS/mysql/pull/293))
- **postgres:** Answer a query over a number no double holds, and read a declared field before its leftover ([#296](https://github.com/AntelopeJS/mysql/pull/296))
- **external:** Write the right defaults, and page an instance's database by its own indexes ([#295](https://github.com/AntelopeJS/mysql/pull/295))
- **lifecycle:** Open unread cursors, end late feeds, and close each instance pool once ([#297](https://github.com/AntelopeJS/mysql/pull/297))
- **postgres:** Bound the close of the change listener, run pool.onConnect and tell connection refusals apart ([#299](https://github.com/AntelopeJS/mysql/pull/299))
- **convergence:** Report what failed first, name what holds an index, refuse unknown migrations ([#298](https://github.com/AntelopeJS/mysql/pull/298))
- **external:** Compare numbers near the ends of a bigint by value, and tell both sides of a foreign key apart in any language ([#301](https://github.com/AntelopeJS/mysql/pull/301))
- **scripts:** Fail a test run that plans no file, and refuse bad arguments of the formal checks ([#300](https://github.com/AntelopeJS/mysql/pull/300))
- **mysql:** Read literal patterns as JavaScript, name the refused field, and take every driver option in the probe ([#303](https://github.com/AntelopeJS/mysql/pull/303))
- **sqlserver:** Read long texts whole, add money up exactly, and ask for a snapshot only once the database keeps them ([#306](https://github.com/AntelopeJS/mysql/pull/306))
- **postgres:** Refuse the queries that wait for a connection when the pool ends ([#308](https://github.com/AntelopeJS/mysql/pull/308))
- **external:** Close each access check's statement, and describe views, keys, labels and versioned tables as the server holds them ([#309](https://github.com/AntelopeJS/mysql/pull/309))
- **sqlserver:** Order a decimal column against a fraction, not a whole number ([#314](https://github.com/AntelopeJS/mysql/pull/314))
- **deps:** Move to interface-database 0.5 ([#315](https://github.com/AntelopeJS/mysql/pull/315))

### 📖 Documentation

- **changelog:** List the changes that reached main with #262 ([#263](https://github.com/AntelopeJS/mysql/pull/263))
- **agents:** Remove the kept test containers before another image ([#285](https://github.com/AntelopeJS/mysql/pull/285))

### 🏡 Chore

- **deps:** Update antelopejs packages ([#200](https://github.com/AntelopeJS/mysql/pull/200))
- **deps:** Update dependency @antelopejs/tooling-configs to ~0.12.0 ([#214](https://github.com/AntelopeJS/mysql/pull/214))
- **deps:** Update antelopejs packages ([#248](https://github.com/AntelopeJS/mysql/pull/248))
- **deps:** Update antelopejs packages ([#265](https://github.com/AntelopeJS/mysql/pull/265))
- **deps:** Update pnpm to v10.34.10 ([#272](https://github.com/AntelopeJS/mysql/pull/272))
- **deps:** Update dependency @antelopejs/interface-api to v0.4.2 ([#271](https://github.com/AntelopeJS/mysql/pull/271))
- **deps:** Update non-major dependencies ([#274](https://github.com/AntelopeJS/mysql/pull/274))

### ✅ Tests

- Start the two writing processes once the feed is open ([#262](https://github.com/AntelopeJS/mysql/pull/262))
- **probe:** Wait out a silent server for 1 s in probe-steps ([#279](https://github.com/AntelopeJS/mysql/pull/279))
- **crash:** Create the module's own objects through a registration ([#294](https://github.com/AntelopeJS/mysql/pull/294))
- Fail with the cause and leave nothing behind, and correct seven statements of the docs ([#302](https://github.com/AntelopeJS/mysql/pull/302))
- **feeds:** Keep the connected module and the time out of the change clock's spec ([#304](https://github.com/AntelopeJS/mysql/pull/304))
- Run each test where it can fail, once, and without fixed waits ([#310](https://github.com/AntelopeJS/mysql/pull/310))

#### ⚠️ Breaking Changes

- SQL and cloud providers ([#229](https://github.com/AntelopeJS/mysql/pull/229))

### ❤️ Contributors

- Antony Rizzitelli

## Unreleased

These changes reached `main` together, in the commit of [#262](https://github.com/AntelopeJS/mysql/pull/262).

### 🔥 Performance

- Read a without from the columns it keeps ([#234](https://github.com/AntelopeJS/mysql/pull/234))
- **includes:** Match a column against a constant list of its type with = ANY on PostgreSQL ([#246](https://github.com/AntelopeJS/mysql/pull/246))

### 🩹 Fixes

- Answer four PostgreSQL and group queries as JavaScript does ([#231](https://github.com/AntelopeJS/mysql/pull/231))
- **postgres:** Read only the deleted rows in a small CROSS_INSTANCE delete ([#238](https://github.com/AntelopeJS/mysql/pull/238))
- **mariadb:** Read a merged field without merging the row again ([#233](https://github.com/AntelopeJS/mysql/pull/233))
- **mariadb:** Store merged rows once ahead of a group ([#239](https://github.com/AntelopeJS/mysql/pull/239))
- **postgres:** Build a json value past 100 arguments in several calls ([#241](https://github.com/AntelopeJS/mysql/pull/241))
- **mariadb:** Spell a value once to read its truth ([#247](https://github.com/AntelopeJS/mysql/pull/247))
- Write the default an external replace resets a field to ([#244](https://github.com/AntelopeJS/mysql/pull/244))
- **postgres:** Keep the conditions of a selection on the row it writes ([#243](https://github.com/AntelopeJS/mysql/pull/243))
- **sqlserver:** Leave a deadlocked write that takes turns to the module's rerun ([#249](https://github.com/AntelopeJS/mysql/pull/249))
- **mariadb:** Hold a value that holds a query once to compare it ([#250](https://github.com/AntelopeJS/mysql/pull/250))
- **mariadb:** Read an escaped key past the keys JSON_KEYS leaves out ([#252](https://github.com/AntelopeJS/mysql/pull/252))
- **mariadb:** Read a merged date straight from what the merge laid ([#253](https://github.com/AntelopeJS/mysql/pull/253))
- **mysql:** Write a computed default in an external replace whatever the plan ([#256](https://github.com/AntelopeJS/mysql/pull/256))
- **postgres:** Test a filter after a slice again on the row it writes ([#255](https://github.com/AntelopeJS/mysql/pull/255))
- **postgres:** Find the rows of a bounded write by their whole key ([#258](https://github.com/AntelopeJS/mysql/pull/258))
- **postgres:** Choose the keys of a sorted page once ([#259](https://github.com/AntelopeJS/mysql/pull/259))
- **sqlserver:** Bound the repeat counts of a literal match() pattern ([#260](https://github.com/AntelopeJS/mysql/pull/260))
- Check instance ids and database names, and bound SQLite matching ([#261](https://github.com/AntelopeJS/mysql/pull/261))

### 📖 Documentation

- Group the engine pages and correct them against the code ([#242](https://github.com/AntelopeJS/mysql/pull/242))
- Say which deadlocked writes SQL Server and external mode run again ([#251](https://github.com/AntelopeJS/mysql/pull/251))
- Say how PostgreSQL sorts an empty list ([#254](https://github.com/AntelopeJS/mysql/pull/254))

### ✅ Tests

- **postgres:** Check that a refused insert opens no new session ([#230](https://github.com/AntelopeJS/mysql/pull/230))
- Catch three reaper bugs no suite failed on ([#232](https://github.com/AntelopeJS/mysql/pull/232))
- Compare order-independent answers with the previous release ([#240](https://github.com/AntelopeJS/mysql/pull/240))
- End the update, not the other transaction, when the runner is late ([#245](https://github.com/AntelopeJS/mysql/pull/245))
- Check the reads of a default chain without a clock ([#257](https://github.com/AntelopeJS/mysql/pull/257))
- Start the two writing processes once the feed is open ([#262](https://github.com/AntelopeJS/mysql/pull/262))

## v0.2.14

[compare changes](https://github.com/AntelopeJS/mysql/compare/v0.2.13...v0.2.14)

### 🔥 Performance

- Read instances by id through the primary key ([#196](https://github.com/AntelopeJS/mysql/pull/196))
- **lookup:** Look a list key up through the other table's index ([#197](https://github.com/AntelopeJS/mysql/pull/197))

### 📦 Build

- Publish without the compiled tests ([#195](https://github.com/AntelopeJS/mysql/pull/195))

### 🏡 Chore

- **deps:** Update dependency @antelopejs/core to v1.25.5 ([#182](https://github.com/AntelopeJS/mysql/pull/182))
- **deps:** Update dependency @antelopejs/tooling-configs to ~0.11.0 ([#183](https://github.com/AntelopeJS/mysql/pull/183))
- **deps:** Update dependency @antelopejs/tooling-configs to v0.11.8 ([#185](https://github.com/AntelopeJS/mysql/pull/185))
- **deps:** Bump api to ~1.8.0 and interface-database-decorators to ~0.6.0 ([#186](https://github.com/AntelopeJS/mysql/pull/186))
- **deps:** Update dependency @antelopejs/tooling-configs to v0.11.9 ([#189](https://github.com/AntelopeJS/mysql/pull/189))
- **deps:** Update dependency @antelopejs/interface-core to v0.5.5 ([#188](https://github.com/AntelopeJS/mysql/pull/188))
- **deps:** Update antelopejs packages ([#190](https://github.com/AntelopeJS/mysql/pull/190))
- **deps:** Update dependency @antelopejs/api to v1.8.1 ([#191](https://github.com/AntelopeJS/mysql/pull/191))
- **deps:** Update dependency @types/node to ^22.20.8 ([#192](https://github.com/AntelopeJS/mysql/pull/192))
- **deps:** Update antelopejs packages ([#194](https://github.com/AntelopeJS/mysql/pull/194))
- **deps:** Update non-major dependencies ([#193](https://github.com/AntelopeJS/mysql/pull/193))

### 🤖 CI

- Extract the timezone archive with Expand-Archive on Windows (ANT-4261) ([#187](https://github.com/AntelopeJS/mysql/pull/187))

### ❤️ Contributors

- Antony Rizzitelli

## v0.2.13

[compare changes](https://github.com/AntelopeJS/mysql/compare/v0.2.12...v0.2.13)

### 🩹 Fixes

- **probe:** Let a URL opt in to MySQL's RSA public key without TLS ([#181](https://github.com/AntelopeJS/mysql/pull/181))

### 🏡 Chore

- **deps:** Update antelopejs packages ([#179](https://github.com/AntelopeJS/mysql/pull/179))
- **deps:** Update dependency @antelopejs/tooling-configs to v0.10.23 ([#180](https://github.com/AntelopeJS/mysql/pull/180))

### ❤️ Contributors

- Antony Rizzitelli

## v0.2.12

[compare changes](https://github.com/AntelopeJS/mysql/compare/v0.2.11...v0.2.12)

### 🩹 Fixes

- **deps:** Depend on the stable @antelopejs/interface-database

### 📦 Build

- **deps:** Pin interface-database 0.4.6-next.160.ge6d2fb7 ([#178](https://github.com/AntelopeJS/mysql/pull/178))

### 🏡 Chore

- **deps:** Update antelopejs packages ([#173](https://github.com/AntelopeJS/mysql/pull/173))
- **deps:** Update antelopejs tooling configs ([#175](https://github.com/AntelopeJS/mysql/pull/175))
- **deps:** Update dependency @antelopejs/tooling-configs to v0.10.22 ([#176](https://github.com/AntelopeJS/mysql/pull/176))
- **deps:** Update dependency @antelopejs/interface-database-catalog to v0.1.2 ([#174](https://github.com/AntelopeJS/mysql/pull/174))

### ✅ Tests

- **cursors:** Size the for-await seed from the host socket buffers ([#177](https://github.com/AntelopeJS/mysql/pull/177))

### ❤️ Contributors

- Antony Rizzitelli

## v0.2.11

[compare changes](https://github.com/AntelopeJS/mysql/compare/v0.2.10...v0.2.11)

### 🩹 Fixes

- **lint:** Satisfy antelopejs(no-inherited-key-lookup) ([#172](https://github.com/AntelopeJS/mysql/pull/172))

### 📦 Build

- **deps:** Update @antelopejs/tooling-configs to 0.10.15 and sync ([#165](https://github.com/AntelopeJS/mysql/pull/165))
- **deps:** Update core to 1.25 and tooling-configs to 0.10.18 ([#170](https://github.com/AntelopeJS/mysql/pull/170))

### 🏡 Chore

- **deps:** Update dependency @antelopejs/core to v1.24.12 ([#166](https://github.com/AntelopeJS/mysql/pull/166))
- **deps:** Update dependency @antelopejs/tooling-configs to v0.10.16 ([#167](https://github.com/AntelopeJS/mysql/pull/167))
- **deps:** Update dependency @types/node to ^22.20.7 ([#169](https://github.com/AntelopeJS/mysql/pull/169))
- **deps:** Update dependency @antelopejs/tooling-configs to v0.10.19 ([#168](https://github.com/AntelopeJS/mysql/pull/168))
- **deps:** Update dependency mocha to v12 ([#148](https://github.com/AntelopeJS/mysql/pull/148))
- **deps:** Update antelopejs packages ([#171](https://github.com/AntelopeJS/mysql/pull/171))

### ❤️ Contributors

- Antony Rizzitelli

## v0.2.10

[compare changes](https://github.com/AntelopeJS/mysql/compare/v0.2.9...v0.2.10)

### 🔥 Performance

- **ci:** Run each database image's suites in its own Extra leg ([#154](https://github.com/AntelopeJS/mysql/pull/154))
- **test:** Deal each image's test files over four servers, slowest first ([#157](https://github.com/AntelopeJS/mysql/pull/157))
- **ci:** Shard the tests with test-shards, one image per Test leg ([#158](https://github.com/AntelopeJS/mysql/pull/158))

### 🩹 Fixes

- **test:** Hold the cursor test's table lock past the runner's socket buffers ([#151](https://github.com/AntelopeJS/mysql/pull/151))
- **ci:** Run the Windows tests again and stream the cursor tests past the host's socket buffers ([#163](https://github.com/AntelopeJS/mysql/pull/163))

### 📦 Build

- **deps:** Update @antelopejs/tooling-configs to 0.10.12 and sync ([#160](https://github.com/AntelopeJS/mysql/pull/160))
- **deps:** Update @antelopejs/tooling-configs to 0.10.14 and sync ([#164](https://github.com/AntelopeJS/mysql/pull/164))

### 🏡 Chore

- **deps:** Update dependency @antelopejs/api to v1.7.9 ([#143](https://github.com/AntelopeJS/mysql/pull/143))
- **deps:** Update dependency knip to v6.48.0 ([#144](https://github.com/AntelopeJS/mysql/pull/144))
- **deps:** Update tooling-configs to 0.10.7 and set the release age ([#145](https://github.com/AntelopeJS/mysql/pull/145))
- **deps:** Update antelopejs tooling configs ([#136](https://github.com/AntelopeJS/mysql/pull/136))
- **deps:** Land the open Renovate updates and fix the flaky feed chain test ([#150](https://github.com/AntelopeJS/mysql/pull/150))
- **deps:** Update antelopejs packages ([#152](https://github.com/AntelopeJS/mysql/pull/152))
- **deps:** Update dependency @types/node to ^22.20.5 ([#155](https://github.com/AntelopeJS/mysql/pull/155))
- **deps:** Update dependency typescript to v7 ([#156](https://github.com/AntelopeJS/mysql/pull/156))

### ❤️ Contributors

- Antony Rizzitelli

## v0.2.9

[compare changes](https://github.com/AntelopeJS/mysql/compare/v0.2.8...v0.2.9)

### 🩹 Fixes

- **update:** Switch the update stage on options.by ([#133](https://github.com/AntelopeJS/mysql/pull/133))
- **update:** Narrow update stages with UpdatesByFunction ([#138](https://github.com/AntelopeJS/mysql/pull/138))
- **deps:** Depend on the stable @antelopejs/interface-database

### 📖 Documentation

- **skills:** Name only tools this repo has in the formal skills ([#130](https://github.com/AntelopeJS/mysql/pull/130))

### 🏡 Chore

- **deps:** Update dependency @antelopejs/api to v1.7.8 ([#132](https://github.com/AntelopeJS/mysql/pull/132))
- **deps:** Update dependency oxlint-tsgolint to v7.0.2008 ([#135](https://github.com/AntelopeJS/mysql/pull/135))
- **deps:** Update dependency @testcontainers/mysql to v12.2.2 ([#134](https://github.com/AntelopeJS/mysql/pull/134))
- **deps:** Update dependency fast-check to v4.11.0 ([#140](https://github.com/AntelopeJS/mysql/pull/140))
- **deps:** Update dependency knip to v6.47.0 ([#141](https://github.com/AntelopeJS/mysql/pull/141))
- **deps:** Update pnpm to v10.34.9 ([#142](https://github.com/AntelopeJS/mysql/pull/142))

### 🤖 CI

- Re-sync the AntelopeJS pack for the release app ([#128](https://github.com/AntelopeJS/mysql/pull/128))
- Stop forwarding the retired RELEASE_GITHUB_TOKEN ([#129](https://github.com/AntelopeJS/mysql/pull/129))

### ❤️ Contributors

- Antony Rizzitelli

## v0.2.8

[compare changes](https://github.com/AntelopeJS/mysql/compare/v0.2.7...v0.2.8)

### 🩹 Fixes

- **ci:** Run the formal checks on Windows and size test bounds for a loaded host ([#126](https://github.com/AntelopeJS/mysql/pull/126))
- **deps:** Depend on the stable @antelopejs/interface-database-catalog

### 📖 Documentation

- **external-mode:** Name the current catalog consumers ([#124](https://github.com/AntelopeJS/mysql/pull/124))

### 📦 Build

- **ci:** Roll out trunk CI and merge queue ([#123](https://github.com/AntelopeJS/mysql/pull/123))

### ✅ Tests

- **catalog:** Run the shared fewer-than-5 profile check ([#125](https://github.com/AntelopeJS/mysql/pull/125))

### ❤️ Contributors

- Antony Rizzitelli

## v0.2.7

[compare changes](https://github.com/AntelopeJS/mysql/compare/v0.2.6...v0.2.7)

### 🩹 Fixes

- **database:** Answer false for match on a value that is not text ([#121](https://github.com/AntelopeJS/mysql/pull/121))

### ✅ Tests

- **mysql:** Cover the key read in queries nested in a group the outer row filters ([#119](https://github.com/AntelopeJS/mysql/pull/119))

### ❤️ Contributors

- Antony Rizzitelli

## v0.2.6

[compare changes](https://github.com/AntelopeJS/mysql/compare/v0.2.5...v0.2.6)

### 🩹 Fixes

- **mysql:** Answer each group's own rows where its mapper reads the key, stream or outer row ([#116](https://github.com/AntelopeJS/mysql/pull/116))
- **mysql:** Refuse on MariaDB only a group's stream read in a map's callback over an array ([#117](https://github.com/AntelopeJS/mysql/pull/117))

### 📖 Documentation

- Drop the cancelled #105 and #111 from the 0.2.5 changelog ([#115](https://github.com/AntelopeJS/mysql/pull/115))

### ❤️ Contributors

- Antony Rizzitelli

## v0.2.5

[compare changes](https://github.com/AntelopeJS/mysql/compare/v0.2.4...v0.2.5)

### 🩹 Fixes

- **probe:** Count the right to create tables as write access ([#104](https://github.com/AntelopeJS/mysql/pull/104))
- **catalog:** End an enum or integer range at values counted 5 times ([#114](https://github.com/AntelopeJS/mysql/pull/114))

### 📖 Documentation

- **agents:** Describe the repo, its layout and how to test ([#103](https://github.com/AntelopeJS/mysql/pull/103))
- **formal:** Describe nested group reads as next answers them after #111 ([#113](https://github.com/AntelopeJS/mysql/pull/113))

### 📦 Build

- Move to @antelopejs/tooling-configs 0.8 and the three-tier CI ([#101](https://github.com/AntelopeJS/mysql/pull/101))

### ✅ Tests

- Add formal targets for JSON value identity and merge on repeated keys ([#107](https://github.com/AntelopeJS/mysql/pull/107))
- **verify:** Cover the probe and the unmapped files in the verification skill ([#108](https://github.com/AntelopeJS/mysql/pull/108))
- **mariadb:** Add formal targets for cut-value reads and the unique-index gate ([#106](https://github.com/AntelopeJS/mysql/pull/106))
- **formal:** Add a formal target for stage chains and a journey for catalog roles ([#109](https://github.com/AntelopeJS/mysql/pull/109))

### 🤖 CI

- **release:** Publish without re-running the test matrix ([#100](https://github.com/AntelopeJS/mysql/pull/100))


### ❤️ Contributors

- Antony Rizzitelli

## v0.2.4

[compare changes](https://github.com/AntelopeJS/mysql/compare/v0.2.3...v0.2.4)

### 🚀 Enhancements

- **mysql:** Hand over a cursor's rows in batches ([#98](https://github.com/AntelopeJS/mysql/pull/98))

### 🩹 Fixes

- **catalog:** Fold rare category values inside the query ([#99](https://github.com/AntelopeJS/mysql/pull/99))

### ❤️ Contributors

- Antony Rizzitelli ([@Upd4ting](http://github.com/Upd4ting))

## v0.2.3

[compare changes](https://github.com/AntelopeJS/mysql/compare/v0.2.2...v0.2.3)

### 🚀 Enhancements

- **probe:** Export the connection probe the DMS connect flow calls ([#97](https://github.com/AntelopeJS/mysql/pull/97))

### 🩹 Fixes

- **mariadb:** Read a JSON number past the doubles as the greatest double without a cast ([#96](https://github.com/AntelopeJS/mysql/pull/96))

### ❤️ Contributors

- Antony Rizzitelli ([@Upd4ting](http://github.com/Upd4ting))

## v0.2.2

[compare changes](https://github.com/AntelopeJS/mysql/compare/v0.2.1...v0.2.2)

### 🔥 Performance

- **mariadb:** Respell a dedup key's numbers over its bytes, in linear time ([#77](https://github.com/AntelopeJS/mysql/pull/77))

### 🩹 Fixes

- **feeds:** Deliver the new document of an update that leaves a filter before two maps ([#78](https://github.com/AntelopeJS/mysql/pull/78))
- **mysql:** Dedup a group's collected values by the engine's own comparison ([#80](https://github.com/AntelopeJS/mysql/pull/80))
- **mariadb:** Fail a cursor whose walk was cut or nested too deep instead of reading it ([#79](https://github.com/AntelopeJS/mysql/pull/79))
- **mariadb:** Refuse an 11.8 merge of a deep operand that repeats a key, through reads, cursors and writes ([#84](https://github.com/AntelopeJS/mysql/pull/84))
- **mariadb:** Compare two JSON numbers in eq as MySQL's JSON = does ([#81](https://github.com/AntelopeJS/mysql/pull/81))
- **mysql:** Grow the sort buffer only for a statement that runs out of it ([#82](https://github.com/AntelopeJS/mysql/pull/82))
- **mysql:** Name binlog_format when a statement-format binary log refuses a write ([#85](https://github.com/AntelopeJS/mysql/pull/85))
- **mariadb:** Dedup an object holding a number spelled with an exponent as one value ([#83](https://github.com/AntelopeJS/mysql/pull/83))
- **mariadb:** Fail a cursor before it hands over a row read wrong ([#87](https://github.com/AntelopeJS/mysql/pull/87))
- **mysql:** Read a group's rows again where a nested query's row is read by its stream ([#86](https://github.com/AntelopeJS/mysql/pull/86))
- **mysql:** Log no failed connection for a cursor closed before its first read ([#92](https://github.com/AntelopeJS/mysql/pull/92))
- **mariadb:** List every warning a read raises, up to 65,535 ([#91](https://github.com/AntelopeJS/mysql/pull/91))
- **mariadb:** Compare a nested JSON number by its value as MySQL reads it ([#89](https://github.com/AntelopeJS/mysql/pull/89))
- **mariadb:** Tolerate a cursor's warnings only within one snapshot ([#90](https://github.com/AntelopeJS/mysql/pull/90))

### 📖 Documentation

- **mysql:** List the group callback shapes that answer wrong rows or fail ([#95](https://github.com/AntelopeJS/mysql/pull/95))

### ✅ Tests

- **mysql:** Pin that a change feed on a statement-format binary log names binlog_format ([#88](https://github.com/AntelopeJS/mysql/pull/88))
- **mysql:** Hold a group's distinct to twice the top-level budget, and pin a 0 and -0 key's distinct ([#94](https://github.com/AntelopeJS/mysql/pull/94))

### ❤️ Contributors

- Antony Rizzitelli ([@Upd4ting](http://github.com/Upd4ting))

## v0.2.1

[compare changes](https://github.com/AntelopeJS/mysql/compare/v0.2.0...v0.2.1)

### 🔥 Performance

- **default:** Hold a key read of a computed value once so a chain of defaults reads each link once ([#63](https://github.com/AntelopeJS/mysql/pull/63))
- **stage:** Hold a computed read once past a fixed member or a string operation ([#65](https://github.com/AntelopeJS/mysql/pull/65))

### 🩹 Fixes

- **mariadb:** Pin group_concat_max_len at its 1 GiB ceiling so a strict session accepts it ([#58](https://github.com/AntelopeJS/mysql/pull/58))
- **dialect:** Keep the last member of a key named twice where a merge rebuilds an object on MariaDB ([#57](https://github.com/AntelopeJS/mysql/pull/57))
- **dialect:** Hold a walk's source in a derived table on MySQL ([#60](https://github.com/AntelopeJS/mysql/pull/60))
- **group:** Hand the mapper 0 for a -0 in a key of declared numbers ([#64](https://github.com/AntelopeJS/mysql/pull/64))
- **dialect:** Dedup a JSON number past 2^63 on MariaDB and a decimal of another scale on MySQL as one value ([#62](https://github.com/AntelopeJS/mysql/pull/62))
- **mariadb:** Fail a plain read whose document nests past 31 containers, as MySQL does ([#66](https://github.com/AntelopeJS/mysql/pull/66))
- **config:** Refuse a statementTimeoutMs above MariaDB's one-year max_statement_time cap ([#67](https://github.com/AntelopeJS/mysql/pull/67))
- **dialect:** Dedup a number nested in an array or object by its value, not its spelling ([#59](https://github.com/AntelopeJS/mysql/pull/59))
- **dialect:** Keep an escaped key's value where a merge operand nests 31 deep on MariaDB ([#69](https://github.com/AntelopeJS/mysql/pull/69))
- **dialect:** Cast a walk's held source on MySQL so 8.4 resolves it beside a bare read of the same column ([#68](https://github.com/AntelopeJS/mysql/pull/68))
- **mariadb:** Clear a too-deep read's warning so the next table-less read on its connection answers ([#71](https://github.com/AntelopeJS/mysql/pull/71))
- **dialect:** Dedup an integer from 2^63 to 2^64 - 1 spelled as a double as one value ([#72](https://github.com/AntelopeJS/mysql/pull/72))
- **mariadb:** Fail a read whose aggregate passed max_allowed_packet instead of reading it cut ([#73](https://github.com/AntelopeJS/mysql/pull/73))
- **mariadb:** Dedup a nested number spelled with an exponent as one value ([#74](https://github.com/AntelopeJS/mysql/pull/74))
- **mariadb:** Deliver a change feed whose second map merges the row the first one merged ([#75](https://github.com/AntelopeJS/mysql/pull/75))
- **dialect:** Keep the last member where a merge operand spells a key twice 32 deep on MariaDB 12.3 ([#76](https://github.com/AntelopeJS/mysql/pull/76))

### 📖 Documentation

- Name pinned server images instead of versions in prose ([#70](https://github.com/AntelopeJS/mysql/pull/70))

### ✅ Tests

- **group:** Group [0] and [-0], and {a: 0} and {a: -0}, as one key on every server ([#61](https://github.com/AntelopeJS/mysql/pull/61))

### ❤️ Contributors

- Antony Rizzitelli ([@Upd4ting](http://github.com/Upd4ting))

## v0.2.0

[compare changes](https://github.com/AntelopeJS/mysql/compare/v0.1.2...v0.2.0)

### 🚀 Enhancements

- **deps:** ⚠️  Require interface-database 0.4 ([#33](https://github.com/AntelopeJS/mysql/pull/33))

### 🔥 Performance

- **join:** Treat a filter on `_id` as a one-row left side of a MariaDB JSON-key join ([#36](https://github.com/AntelopeJS/mysql/pull/36))
- **default:** Hold a computed value once so a chain of defaults reads each link once ([#48](https://github.com/AntelopeJS/mysql/pull/48))
- **stage:** Read a key computed from a computed key through one held value ([#50](https://github.com/AntelopeJS/mysql/pull/50))

### 🩹 Fixes

- **formal:** Load the change-feed check's output as CommonJS whatever package.json sits above TMPDIR ([#37](https://github.com/AntelopeJS/mysql/pull/37))
- **dialect:** Dedup 0 and -0 as one value at the top and in a group on both engines ([#39](https://github.com/AntelopeJS/mysql/pull/39))
- **dialect:** Group 0 and -0 as one key on MariaDB and in a compound key on MySQL ([#51](https://github.com/AntelopeJS/mysql/pull/51))
- **feeds:** End a MariaDB 11.8 feed at a projection nested past its limit, and deliver a hollow field 29 levels deep ([#41](https://github.com/AntelopeJS/mysql/pull/41))
- **json:** Read a MariaDB member under a computed key a JSON writer escapes ([#42](https://github.com/AntelopeJS/mysql/pull/42))
- **catalog:** Count privileges granted through a role, and an account name holding @ ([#43](https://github.com/AntelopeJS/mysql/pull/43))
- **dialect:** Read a constant slice of a table's rows on MariaDB without aggregating them whole past max_allowed_packet ([#45](https://github.com/AntelopeJS/mysql/pull/45))
- **bench:** Check every nested field in the run output and record guards ([#47](https://github.com/AntelopeJS/mysql/pull/47))
- **dialect:** Dedup 0 and -0 nested in an array or an object as one value ([#53](https://github.com/AntelopeJS/mysql/pull/53))
- **feeds:** Deliver a MariaDB 11.8 merge map's 31-container document ([#52](https://github.com/AntelopeJS/mysql/pull/52))
- **dialect:** Dedup the spellings of a top-level JSON number as one value on both engines ([#54](https://github.com/AntelopeJS/mysql/pull/54))
- **mariadb:** Sort texts that share their first 2,048 bytes apart, a slice's included ([#56](https://github.com/AntelopeJS/mysql/pull/56))

### 📖 Documentation

- Name the time zone tables a named zone needs, and the null it reads without them ([#44](https://github.com/AntelopeJS/mysql/pull/44))
- **mariadb:** State what each read takes from an object that names one key twice ([#49](https://github.com/AntelopeJS/mysql/pull/49))

### 📦 Build

- **deps:** ⚠️  Cap every @antelopejs range below its next minor on tooling-configs 0.7 ([#55](https://github.com/AntelopeJS/mysql/pull/55))

### ✅ Tests

- **dialect:** Map and filter a nested distinct() that reads its outer row on MariaDB ([#35](https://github.com/AntelopeJS/mysql/pull/35))
- Send off-contract values from plain-JS untyped specs instead of WithForeign ([#38](https://github.com/AntelopeJS/mysql/pull/38))
- **verify:** Build every compared journey array with GROUP_CONCAT ORDER BY ([#46](https://github.com/AntelopeJS/mysql/pull/46))
- **verify:** Read the session pin on MariaDB from its statement history ([#40](https://github.com/AntelopeJS/mysql/pull/40))

### 🤖 CI

- Run checks and tests on Windows against the runner's MySQL 8.4 ([#34](https://github.com/AntelopeJS/mysql/pull/34))

#### ⚠️ Breaking Changes

- **deps:** ⚠️  Require interface-database 0.4 ([#33](https://github.com/AntelopeJS/mysql/pull/33))
- **deps:** ⚠️  Cap every @antelopejs range below its next minor on tooling-configs 0.7 ([#55](https://github.com/AntelopeJS/mysql/pull/55))

### ❤️ Contributors

- Antony Rizzitelli ([@Upd4ting](http://github.com/Upd4ting))

## v0.1.2

[compare changes](https://github.com/AntelopeJS/mysql/compare/v0.1.1...v0.1.2)

### 🔥 Performance

- **dialect:** Look up an unindexed join on JSON-compared keys by a hash of each row's key on MariaDB ([#32](https://github.com/AntelopeJS/mysql/pull/32))

### ❤️ Contributors

- Antony Rizzitelli ([@Upd4ting](http://github.com/Upd4ting))

## v0.1.1

[compare changes](https://github.com/AntelopeJS/mysql/compare/v0.1.0...v0.1.1)

### 🔥 Performance

- **dialect:** Share MariaDB's keyed group lookup across a map's outer rows, and read unindexed groups by primary key ([#31](https://github.com/AntelopeJS/mysql/pull/31))
- **filter:** Test a JSON read's JSON_VALUE text before its typed comparison ([#11](https://github.com/AntelopeJS/mysql/pull/11))

### 🩹 Fixes

- **query:** Keep a relation's order when a later stage wraps it in a derived table ([#16](https://github.com/AntelopeJS/mysql/pull/16))
- **dialect:** Keep a stored "null" string through eq(null) and array add on MariaDB ([#26](https://github.com/AntelopeJS/mysql/pull/26))
- **indexes:** Refuse the writes a unique index the server refused would check ([#25](https://github.com/AntelopeJS/mysql/pull/25))
- **connection:** Name the engine in the pool, startup, slow-acquire and not-connected messages ([#27](https://github.com/AntelopeJS/mysql/pull/27))
- **dialect:** Answer MariaDB's nested groups, unions, joins and stages after a group or computed slice that read their outer row ([#9](https://github.com/AntelopeJS/mysql/pull/9))
- **lookup:** Collect a looked-up list in the order its query asks for ([#28](https://github.com/AntelopeJS/mysql/pull/28))
- **indexes:** Refuse the writes a unique index a lock holds off would check, and build it once the lock is gone ([#29](https://github.com/AntelopeJS/mysql/pull/29))

### ✅ Tests

- Count and take nth of a nested join whose condition reads its outer row on MariaDB ([#12](https://github.com/AntelopeJS/mysql/pull/12))
- **decorators:** Serve each run's api on its own port instead of locking 5010 ([#30](https://github.com/AntelopeJS/mysql/pull/30))

### ❤️ Contributors

- Antony Rizzitelli ([@Upd4ting](http://github.com/Upd4ting))

## v0.1.0


### 🚀 Enhancements

- Add the MySQL backend ([#1](https://github.com/AntelopeJS/mysql/pull/1))
- **dialect:** Serve MariaDB 11.8 and 12.3 beside MySQL ([#2](https://github.com/AntelopeJS/mysql/pull/2))

### 🔥 Performance

- **dialect:** Compute an unindexed join key once per row on MariaDB ([#10](https://github.com/AntelopeJS/mysql/pull/10))

### 🩹 Fixes

- **indexes:** Start a unique-index build the server stops again on the pool ([#23](https://github.com/AntelopeJS/mysql/pull/23))
- **dialect:** Answer MariaDB's nested queries that read their outer row without a derived table ([#4](https://github.com/AntelopeJS/mysql/pull/4))
- **schema:** Register again a schema whose convergence started on a pool since ended ([#20](https://github.com/AntelopeJS/mysql/pull/20))
- **feeds:** Remove the change-feed and nested-write edge limits ([#6](https://github.com/AntelopeJS/mysql/pull/6))
- **dialect:** Escape control characters in JSON path members ([#17](https://github.com/AntelopeJS/mysql/pull/17))
- **dialect:** Keep an absent field apart from a JSON null in a group's distinct() ([#18](https://github.com/AntelopeJS/mysql/pull/18))
- **json:** Read a MariaDB member whose key a JSON writer escapes ([#19](https://github.com/AntelopeJS/mysql/pull/19))
- **schema:** Build the unique indexes on the next pool after a reconnect stops the index phase ([#22](https://github.com/AntelopeJS/mysql/pull/22))
- **dialect:** Keep a stored "null" string through default() on MariaDB ([#21](https://github.com/AntelopeJS/mysql/pull/21))
- **rows:** Number a sliced order in that order before a computed nth ([#7](https://github.com/AntelopeJS/mysql/pull/7))
- **connection:** Name the detected engine in the connect and disconnect log lines ([#13](https://github.com/AntelopeJS/mysql/pull/13))
- **dialect:** Keep an absent field apart from a JSON null in MariaDB's nested distinct() ([#14](https://github.com/AntelopeJS/mysql/pull/14))

### 🏡 Chore

- Prepare the repository for its public release ([#5](https://github.com/AntelopeJS/mysql/pull/5))

### ✅ Tests

- **feeds:** Verify change-feed delivery under every interleaving of writers, sequencer and reaper ([#3](https://github.com/AntelopeJS/mysql/pull/3))
- **cursors:** Seed past the socket buffers and wait on the server's lock state ([#15](https://github.com/AntelopeJS/mysql/pull/15))
- **verify:** Run every journey on MariaDB 11.8 beside MySQL 8.4 ([#8](https://github.com/AntelopeJS/mysql/pull/8))
- **feeds:** Run the row-order race on the server once the sequencer pass scans ([#24](https://github.com/AntelopeJS/mysql/pull/24))

### ❤️ Contributors

- Antony Rizzitelli ([@Upd4ting](http://github.com/Upd4ting))

