import {
  BIG_EVENTS_ROWS,
  type ClientDatabase,
  READER_PASSWORD,
} from "./fixture";

/** An external schema id names a schema, so the client's tables live in one of this database. */
const CLIENT_DATABASE = "antelopejs_external";

const CLIENT_USER = "dms_client";

/** The roles the account's rights reach it through, one of them by way of the other. */
const TEAM_ROLE = "dms_team";
const READER_ROLE = "dms_reader";

/**
 * One `big_events` row in this many starts as a `refund`, and the sample a profile reads keeps
 * three of them: too many in the table for a value to be folded, and too few in the sample to be named.
 */
const BIG_EVENTS_REFUND_EVERY = 20_000;

/** The row numbers `1..n` as `s.g`, which every generated table derives its values from. */
function Series(n: number): string {
  return `(SELECT TOP (${n}) CAST(ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) AS bigint) AS g FROM sys.all_columns AS a CROSS JOIN sys.all_columns AS b) AS s`;
}

function Uuid(kind: string, row = "s.g"): string {
  return `CAST(HASHBYTES('MD5', CONCAT('${kind}', ${row})) AS uniqueidentifier)`;
}

/** Text compared without case, as the server's own default collation does. */
const ANY_CASE = "COLLATE Latin1_General_CI_AS";

const STATUS =
  "nvarchar(10) NOT NULL DEFAULT 'lead' CHECK (status IN ('lead', 'active', 'churned'))";

const COMMENT = (text: string, table: string, column?: string) =>
  `EXEC sys.sp_addextendedproperty @name = N'MS_Description', @value = N'${text}', @level0type = N'SCHEMA', @level0name = N'sales', @level1type = N'TABLE', @level1name = N'${table}'${
    column ? `, @level2type = N'COLUMN', @level2name = N'${column}'` : ""
  }`;

const STATEMENTS: readonly string[] = [
  "CREATE SCHEMA sales",
  `CREATE TABLE sales.accounts (
    id bigint IDENTITY PRIMARY KEY,
    name nvarchar(200) NOT NULL,
    email nvarchar(200) ${ANY_CASE},
    status ${STATUS},
    revenue decimal(12,2),
    score int,
    rating real,
    created_at datetimeoffset(6) NOT NULL DEFAULT SYSDATETIMEOFFSET(),
    signed_on date,
    last_seen datetime2(3),
    external_ref uniqueidentifier CONSTRAINT accounts_external_ref UNIQUE,
    tags nvarchar(max) CHECK (ISJSON(tags) = 1),
    meta nvarchar(max) CHECK (ISJSON(meta) = 1),
    active bit,
    big_counter bigint,
    name_upper AS UPPER(name) PERSISTED
  )`,
  "CREATE INDEX accounts_score ON sales.accounts (score)",
  "CREATE INDEX accounts_revenue ON sales.accounts (revenue)",
  "CREATE INDEX accounts_created ON sales.accounts (created_at)",
  "CREATE INDEX accounts_signed ON sales.accounts (signed_on)",
  "CREATE INDEX accounts_last_seen ON sales.accounts (last_seen)",
  "CREATE INDEX accounts_status ON sales.accounts (status)",
  "CREATE INDEX accounts_name ON sales.accounts (name)",
  "CREATE INDEX accounts_email ON sales.accounts (email)",
  `CREATE TABLE sales.contacts (
    contact_id uniqueidentifier PRIMARY KEY,
    account_id bigint CONSTRAINT contacts_account_id_fkey REFERENCES sales.accounts (id),
    first_name nvarchar(200) NOT NULL,
    created_at datetime2(3) NOT NULL
  )`,
  "CREATE INDEX contacts_account ON sales.contacts (account_id)",
  "CREATE INDEX contacts_created ON sales.contacts (created_at)",
  `CREATE TABLE sales.order_lines (
    order_id int NOT NULL, line_no int NOT NULL, sku nvarchar(20), qty int,
    PRIMARY KEY (order_id, line_no)
  )`,
  "CREATE TABLE sales.events (event_ref uniqueidentifier NOT NULL, at datetimeoffset(6) NOT NULL, msg nvarchar(20))",
  "CREATE UNIQUE INDEX events_ref ON sales.events (event_ref)",
  "CREATE UNIQUE INDEX events_at_msg ON sales.events (at, msg)",
  "CREATE TABLE sales.raw_log (at datetimeoffset(6), msg nvarchar(20))",
  "CREATE TABLE sales.countries (code char(2) PRIMARY KEY, name nvarchar(50))",
  "CREATE TABLE sales.flags (id int PRIMARY KEY, ref uniqueidentifier, n int)",
  `INSERT INTO sales.flags VALUES (1, ${Uuid("flag", "1")}, 5), (2, NULL, NULL)`,
  "CREATE PARTITION FUNCTION tag_ranges (int) AS RANGE LEFT FOR VALUES (500)",
  "CREATE PARTITION SCHEME tag_places AS PARTITION tag_ranges ALL TO ([PRIMARY])",
  "CREATE TABLE sales.tags (id int PRIMARY KEY, label nvarchar(20)) ON tag_places (id)",
  `INSERT INTO sales.accounts (name, email, status, revenue, score, rating, created_at, signed_on,
      last_seen, external_ref, tags, meta, active, big_counter)
    SELECT CONCAT('Acct ', s.g), CONCAT('User', s.g, '@Example.com'),
      CASE s.g % 3 WHEN 0 THEN 'lead' WHEN 1 THEN 'active' ELSE 'churned' END,
      s.g * 13.37, s.g % 100, (s.g % 50) / 10.0,
      DATEADD(hour, s.g, CAST('2026-01-01T00:00:00+00:00' AS datetimeoffset(6))),
      DATEADD(day, s.g % 300, CAST('2026-01-01' AS date)),
      DATEADD(minute, s.g, CAST('2026-01-01' AS datetime2(3))),
      ${Uuid("account")}, CONCAT('["t', s.g % 5, '"]'), CONCAT('{"k": ', s.g, '}'),
      CASE s.g % 2 WHEN 0 THEN 1 ELSE 0 END, 9007199254740993 + s.g
    FROM ${Series(20_000)} ORDER BY s.g`,
  `INSERT INTO sales.contacts (contact_id, account_id, first_name, created_at)
    SELECT ${Uuid("contact")}, 1 + (s.g % 20000), CONCAT('First', s.g),
      DATEADD(minute, s.g, CAST('2026-03-01T23:30:00' AS datetime2(3)))
    FROM ${Series(20_000)}`,
  `INSERT INTO sales.order_lines SELECT s.g / 10, s.g % 10, CONCAT('sku', s.g), s.g % 7 FROM ${Series(5000)}`,
  `INSERT INTO sales.events
    SELECT ${Uuid("event")}, DATEADD(minute, s.g, CAST('2026-01-01T00:00:00+00:00' AS datetimeoffset(6))), CONCAT('m', s.g)
    FROM ${Series(5000)}`,
  `INSERT INTO sales.raw_log
    SELECT DATEADD(second, s.g, CAST('2026-01-01T00:00:00+00:00' AS datetimeoffset(6))), CONCAT('r', s.g) FROM ${Series(5000)}`,
  "INSERT INTO sales.countries VALUES ('FR', 'France'), ('IT', 'Italy')",
  `INSERT INTO sales.tags SELECT s.g, CONCAT('tag', s.g) FROM ${Series(1000)}`,
  `CREATE VIEW sales.big_accounts AS
    SELECT a.id, a.name AS account_name, a.revenue FROM sales.accounts AS a WHERE a.revenue > 1000`,
  `CREATE VIEW sales.daily_signups AS
    SELECT signed_on AS day, COUNT(*) AS n FROM sales.accounts GROUP BY signed_on`,
  `CREATE TABLE sales.w_accounts (
    id bigint IDENTITY PRIMARY KEY,
    code nvarchar(5) NOT NULL CONSTRAINT w_accounts_code_key UNIQUE,
    email nvarchar(200) ${ANY_CASE},
    status ${STATUS},
    revenue decimal(12,2) CONSTRAINT w_accounts_revenue_check CHECK (revenue >= 0),
    big bigint,
    rating real,
    seen datetime2(6),
    at datetimeoffset(6) NOT NULL DEFAULT SYSDATETIMEOFFSET(),
    raw nvarchar(max) CHECK (ISJSON(raw) = 1 OR ISJSON(N'[' + raw + N']') = 1),
    tags nvarchar(max) CHECK (ISJSON(tags) = 1),
    upper_code AS UPPER(code) PERSISTED
  )`,
  `CREATE TABLE sales.w_items (
    sku uniqueidentifier PRIMARY KEY DEFAULT NEWID(),
    account_id bigint CONSTRAINT w_items_account_id_fkey REFERENCES sales.w_accounts (id),
    qty int NOT NULL
  )`,
  "CREATE TABLE sales.w_serial (id int IDENTITY PRIMARY KEY, label nvarchar(50))",
  "CREATE TABLE sales.w_events (at datetime2(6) PRIMARY KEY, msg nvarchar(50))",
  "CREATE TABLE sales.w_big (id bigint PRIMARY KEY, label nvarchar(50))",
  "CREATE SEQUENCE sales.w_numbers AS int START WITH 1",
  `CREATE TABLE sales.w_defaults (
    id int PRIMARY KEY,
    label nvarchar(20),
    word nvarchar(20) NOT NULL DEFAULT N'it''s',
    memo nvarchar(max) DEFAULT concat(N'it''s ', nchar(92), N' x'),
    doc nvarchar(max) DEFAULT N'{"k": 1}',
    amount decimal(12,2) DEFAULT 1.005,
    day date DEFAULT getdate(),
    num int DEFAULT (NEXT VALUE FOR sales.w_numbers)
  )`,
  "ALTER TABLE sales.w_defaults ADD CHECK (ISJSON(doc) = 1)",
  `CREATE TABLE sales.w_lines (
    order_id int NOT NULL, line_no int NOT NULL, qty int, PRIMARY KEY (order_id, line_no)
  )`,
  "CREATE TABLE sales.w_pairs (a nvarchar(20) NOT NULL, b int NOT NULL, v int, PRIMARY KEY (a, b))",
  COMMENT("Customer accounts", "accounts"),
  COMMENT("Display name", "accounts", "name"),
  "CREATE TABLE sales.people (id int PRIMARY KEY, name nvarchar(50), ssn nvarchar(9))",
  `INSERT INTO sales.people SELECT s.g, CONCAT('Person ', s.g), RIGHT(CONCAT('000000000', s.g), 9) FROM ${Series(100)}`,
  "CREATE TABLE sales.attachments (id int PRIMARY KEY, note nvarchar(max), body varbinary(max))",
  `INSERT INTO sales.attachments VALUES
    (1, REPLICATE('n', 300), 0x00010203), (2, 'short', NULL), (3, NULL, 0xff)`,
  `CREATE TABLE sales.invoices (
    id int PRIMARY KEY, kind nvarchar(20) NOT NULL, account_ref bigint, broken_ref bigint, issued_on date
  )`,
  `INSERT INTO sales.invoices
    SELECT s.g, CASE WHEN s.g <= 2 THEN 'disputed' WHEN s.g % 3 = 0 THEN 'paid' WHEN s.g % 3 = 1 THEN 'open' ELSE 'void' END,
      1 + (s.g % 20000), CASE WHEN s.g % 4 = 0 THEN 900000 + s.g ELSE 1 + s.g END,
      DATEADD(day, s.g % 400, CAST('2025-01-01' AS date))
    FROM ${Series(1000)}`,
  "CREATE TABLE sales.tallies (id int PRIMARY KEY, label nvarchar(20) NOT NULL)",
  `INSERT INTO sales.tallies
    SELECT s.g, CASE WHEN s.g <= 4 THEN 'four' WHEN s.g <= 9 THEN 'five' ELSE 'many' END FROM ${Series(29)}`,
  "CREATE TABLE sales.grades (id int PRIMARY KEY, level int NOT NULL)",
  `INSERT INTO sales.grades
    SELECT s.g, CASE WHEN s.g <= 4 THEN 7001 WHEN s.g <= 9 THEN 7002 WHEN s.g <= 14 THEN 7008 ELSE 7009 END FROM ${Series(18)}`,
  "CREATE TABLE sales.snowflakes (id int PRIMARY KEY, ref bigint NOT NULL)",
  `INSERT INTO sales.snowflakes SELECT s.g, 1500000000000000000 + s.g FROM ${Series(5)}`,
  `CREATE TABLE sales.roundings (
    id int PRIMARY KEY, big bigint, amount decimal(38,20), ratio float, at datetime2(6),
    INDEX roundings_big (big), INDEX roundings_amount (amount), INDEX roundings_ratio (ratio), INDEX roundings_at (at)
  )`,
  `INSERT INTO sales.roundings VALUES
    (1, 42, 0.3333333333333333, 0.1, '2026-01-01T00:00:01.123'),
    (2, 9007199254740993, 1234567890123.4567890123, 16777217, '2026-01-01T00:00:02.123456')`,
  `INSERT INTO sales.roundings
    SELECT 100 + s.g, 100 + s.g, 100 + s.g, 100 + s.g, DATEADD(hour, s.g, CAST('2020-01-01T00:00:00' AS datetime2(6))) FROM ${Series(2000)}`,
  "CREATE TABLE sales.big_events (id bigint IDENTITY PRIMARY KEY, kind nvarchar(20) NOT NULL, at datetimeoffset(6) NOT NULL)",
  `INSERT INTO sales.big_events WITH (TABLOCK) (kind, at)
    SELECT CASE WHEN s.g % ${BIG_EVENTS_REFUND_EVERY} = 0 THEN 'refund' WHEN s.g % 3 = 0 THEN 'click' WHEN s.g % 3 = 1 THEN 'view' ELSE 'buy' END,
      DATEADD(second, s.g, CAST('2025-01-01T00:00:00+00:00' AS datetimeoffset(6)))
    FROM ${Series(BIG_EVENTS_ROWS)}`,
  `UPDATE sales.big_events SET kind = 'view' WHERE id IN (SELECT id FROM (
    SELECT id, ROW_NUMBER() OVER (ORDER BY id) AS place FROM sales.big_events TABLESAMPLE SYSTEM (9.091 PERCENT) REPEATABLE (42) WHERE kind = 'refund'
  ) AS sampled WHERE place > 3)`,
];

/** The tables the external suite writes; every other relation stays readable only. */
const WRITABLE_TABLES: readonly string[] = [
  "w_accounts",
  "w_items",
  "w_serial",
  "w_lines",
  "w_events",
  "w_big",
  "w_defaults",
  "w_pairs",
];

/** The account, whose rights to read reach it through a role of a role. */
const GRANTS: readonly string[] = [
  `CREATE USER ${CLIENT_USER} FOR LOGIN ${CLIENT_USER}`,
  `CREATE ROLE ${READER_ROLE}`,
  `CREATE ROLE ${TEAM_ROLE}`,
  `ALTER ROLE ${READER_ROLE} ADD MEMBER ${TEAM_ROLE}`,
  `ALTER ROLE ${TEAM_ROLE} ADD MEMBER ${CLIENT_USER}`,
  `GRANT SELECT, VIEW DEFINITION ON SCHEMA::sales TO ${READER_ROLE}`,
  `DENY SELECT ON sales.people (ssn) TO ${READER_ROLE}`,
  `GRANT SHOWPLAN TO ${CLIENT_USER}`,
  `GRANT UPDATE ON sales.w_numbers TO ${CLIENT_USER}`,
  ...WRITABLE_TABLES.map(
    (table) =>
      `GRANT INSERT, UPDATE, DELETE ON sales.${table} TO ${CLIENT_USER}`,
  ),
];

/** The client's database on a SQL Server, whose logins outlive it. */
export const SQLSERVER_CLIENT: ClientDatabase = {
  database: CLIENT_DATABASE,
  user: CLIENT_USER,
  create: [
    `IF DB_ID('${CLIENT_DATABASE}') IS NOT NULL BEGIN ALTER DATABASE ${CLIENT_DATABASE} SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE ${CLIENT_DATABASE} END`,
    `CREATE DATABASE ${CLIENT_DATABASE}`,
    `IF SUSER_ID('${CLIENT_USER}') IS NULL CREATE LOGIN ${CLIENT_USER} WITH PASSWORD = '${READER_PASSWORD}', CHECK_POLICY = OFF`,
  ],
  fill: [...STATEMENTS, ...GRANTS],
};
