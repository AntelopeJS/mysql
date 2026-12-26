import { DatabaseSync } from "node:sqlite";

import { BIG_EVENTS_ROWS } from "./fixture";

/**
 * One `big_events` row in this many is a `refund`: too many in the table for a value to be folded,
 * and too few in its sample to be named.
 */
const BIG_EVENTS_REFUND_EVERY = 20_000;

/** The row numbers `1..n`, which every generated table derives its values from. */
function Series(n: number): string {
  return `WITH RECURSIVE seq (g) AS (SELECT 1 UNION ALL SELECT g + 1 FROM seq WHERE g < ${n})`;
}

/** A UUID-shaped text of a row number, scattered as a random one is, and apart from another table's. */
function Uuid(table: number, row = "g"): string {
  return `printf('%08x-%04x-4000-8000-%012x', (${row} * 2654435761) & 4294967295, ${table}, ${row})`;
}

const ACCOUNT_UUID = 1;
const CONTACT_UUID = 2;
const EVENT_UUID = 3;
const FLAG_UUID = 4;

const STATUS = `TEXT NOT NULL DEFAULT "lead" CHECK (status IN ('lead', 'active', 'churned'))`;

const STATEMENTS: readonly string[] = [
  `CREATE TABLE accounts (
    id INTEGER PRIMARY KEY,
    name VARCHAR(200) NOT NULL,
    email VARCHAR(200) COLLATE NOCASE,
    status ${STATUS},
    revenue DECIMAL(12,2),
    score INT,
    rating FLOAT,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    signed_on DATE,
    last_seen DATETIME,
    external_ref CHAR(36) UNIQUE,
    tags JSON,
    meta JSON,
    active BOOLEAN,
    big_counter BIGINT,
    name_upper VARCHAR(200) GENERATED ALWAYS AS (upper(name)) STORED
  )`,
  "CREATE INDEX accounts_score ON accounts (score)",
  "CREATE INDEX accounts_revenue ON accounts (revenue)",
  "CREATE INDEX accounts_created ON accounts (created_at)",
  "CREATE INDEX accounts_signed ON accounts (signed_on)",
  "CREATE INDEX accounts_last_seen ON accounts (last_seen)",
  "CREATE INDEX accounts_status ON accounts (status)",
  "CREATE INDEX accounts_name ON accounts (name)",
  "CREATE INDEX accounts_email ON accounts (email)",
  `CREATE TABLE contacts (
    contact_id CHAR(36) PRIMARY KEY NOT NULL,
    account_id BIGINT REFERENCES accounts (id),
    first_name TEXT NOT NULL,
    created_at DATETIME NOT NULL
  )`,
  "CREATE INDEX contacts_account ON contacts (account_id)",
  "CREATE INDEX contacts_created ON contacts (created_at)",
  `CREATE TABLE order_lines (
    order_id INT NOT NULL, line_no INT NOT NULL, sku TEXT, qty INT,
    PRIMARY KEY (order_id, line_no)
  )`,
  "CREATE TABLE events (event_ref CHAR(36) NOT NULL, at DATETIME NOT NULL, msg TEXT)",
  "CREATE UNIQUE INDEX events_ref ON events (event_ref)",
  "CREATE UNIQUE INDEX events_at_msg ON events (at, msg)",
  "CREATE TABLE raw_log (at DATETIME, msg TEXT)",
  "CREATE TABLE countries (code CHAR(2) PRIMARY KEY, name TEXT)",
  "CREATE TABLE flags (id INTEGER PRIMARY KEY, ref CHAR(36), n INT)",
  `INSERT INTO flags VALUES (1, ${Uuid(FLAG_UUID, "1")}, 5), (2, NULL, NULL)`,
  "CREATE TABLE tags (id INTEGER PRIMARY KEY, label TEXT)",
  `INSERT INTO accounts (name, email, status, revenue, score, rating, created_at, signed_on,
      last_seen, external_ref, tags, meta, active, big_counter)
    ${Series(20000)}
    SELECT 'Acct ' || g, 'User' || g || '@Example.com',
      CASE g % 3 WHEN 0 THEN 'lead' WHEN 1 THEN 'active' ELSE 'churned' END,
      round(g * 13.37, 2), g % 100, (g % 50) / 10.0, datetime('2026-01-01', g || ' hours'),
      date('2026-01-01', (g % 300) || ' days'), datetime('2026-01-01', g || ' minutes'),
      ${Uuid(ACCOUNT_UUID)}, json_array('t' || (g % 5)), json_object('k', g), g % 2 = 0,
      9007199254740993 + g
    FROM seq`,
  `INSERT INTO contacts (contact_id, account_id, first_name, created_at)
    ${Series(20000)}
    SELECT ${Uuid(CONTACT_UUID)}, 1 + (g % 20000), 'First' || g,
      datetime('2026-03-01 23:30:00', g || ' minutes')
    FROM seq`,
  `INSERT INTO order_lines ${Series(5000)} SELECT g / 10, g % 10, 'sku' || g, g % 7 FROM seq`,
  `INSERT INTO events ${Series(5000)}
    SELECT ${Uuid(EVENT_UUID)}, datetime('2026-01-01', g || ' minutes'), 'm' || g FROM seq`,
  `INSERT INTO raw_log ${Series(5000)}
    SELECT datetime('2026-01-01', g || ' seconds'), 'r' || g FROM seq`,
  "INSERT INTO countries VALUES ('FR', 'France'), ('IT', 'Italy')",
  `INSERT INTO tags ${Series(1000)} SELECT g, 'tag' || g FROM seq`,
  `CREATE VIEW big_accounts AS
    SELECT a.id, a.name AS account_name, a.revenue FROM accounts a WHERE a.revenue > 1000`,
  `CREATE VIEW daily_signups AS
    SELECT signed_on AS day, count(*) AS n FROM accounts GROUP BY signed_on`,
  "CREATE TABLE attachments (id INTEGER PRIMARY KEY, note TEXT, body BLOB)",
  `INSERT INTO attachments VALUES
    (1, printf('%.300c', 'n'), x'00010203'),
    (2, 'short', NULL),
    (3, NULL, x'ff')`,
  `CREATE TABLE invoices (
    id INTEGER PRIMARY KEY, kind TEXT NOT NULL, account_ref BIGINT, broken_ref BIGINT, issued_on DATE
  )`,
  `INSERT INTO invoices ${Series(1000)}
    SELECT g, CASE WHEN g <= 2 THEN 'disputed' WHEN g % 3 = 0 THEN 'paid' WHEN g % 3 = 1 THEN 'open' ELSE 'void' END,
      1 + (g % 20000), CASE WHEN g % 4 = 0 THEN 900000 + g ELSE 1 + g END,
      date('2025-01-01', (g % 400) || ' days')
    FROM seq`,
  "CREATE TABLE tallies (id INTEGER PRIMARY KEY, label TEXT NOT NULL)",
  `INSERT INTO tallies ${Series(29)}
    SELECT g, CASE WHEN g <= 4 THEN 'four' WHEN g <= 9 THEN 'five' ELSE 'many' END FROM seq`,
  "CREATE TABLE grades (id INTEGER PRIMARY KEY, level INT NOT NULL)",
  `INSERT INTO grades ${Series(18)}
    SELECT g, CASE WHEN g <= 4 THEN 7001 WHEN g <= 9 THEN 7002 WHEN g <= 14 THEN 7008 ELSE 7009 END FROM seq`,
  "CREATE TABLE snowflakes (id INTEGER PRIMARY KEY, ref BIGINT NOT NULL)",
  `INSERT INTO snowflakes ${Series(5)} SELECT g, 1500000000000000000 + g FROM seq`,
  "CREATE TABLE big_events (id INTEGER PRIMARY KEY, kind TEXT NOT NULL, at DATETIME NOT NULL)",
  `INSERT INTO big_events (kind, at) ${Series(BIG_EVENTS_ROWS)}
    SELECT CASE WHEN g % ${BIG_EVENTS_REFUND_EVERY} = 0 THEN 'refund' WHEN g % 3 = 0 THEN 'click' WHEN g % 3 = 1 THEN 'view' ELSE 'buy' END,
      datetime('2025-01-01', g || ' seconds')
    FROM seq`,
  `CREATE TABLE w_accounts (
    id INTEGER PRIMARY KEY,
    code VARCHAR(5) NOT NULL UNIQUE,
    email VARCHAR(200),
    status ${STATUS},
    revenue DECIMAL(12,2),
    big BIGINT,
    rating FLOAT,
    seen DATETIME,
    at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    raw JSON,
    tags JSON,
    upper_code VARCHAR(5) GENERATED ALWAYS AS (upper(code)) STORED,
    CONSTRAINT w_accounts_revenue_check CHECK (revenue >= 0)
  )`,
  `CREATE TABLE w_items (
    sku CHAR(36) PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(16)))),
    account_id BIGINT REFERENCES w_accounts (id),
    qty INT NOT NULL
  )`,
  "CREATE TABLE w_serial (id INTEGER PRIMARY KEY, label TEXT)",
  "CREATE TABLE w_events (at DATETIME PRIMARY KEY NOT NULL, msg TEXT)",
  "CREATE TABLE w_big (id BIGINT PRIMARY KEY NOT NULL, label TEXT)",
  `CREATE TABLE w_defaults (
    id INTEGER PRIMARY KEY,
    label VARCHAR(20),
    word VARCHAR(20) NOT NULL DEFAULT 'it''s',
    memo TEXT DEFAULT ('it''s ' || char(92) || ' x'),
    doc JSON DEFAULT '{"k": 1}',
    amount DECIMAL(12,2) DEFAULT 1.005,
    day DATE DEFAULT CURRENT_DATE,
    num INTEGER DEFAULT (abs(random() % 1000000000))
  )`,
  `CREATE TABLE w_lines (
    order_id INT NOT NULL, line_no INT NOT NULL, qty INT, PRIMARY KEY (order_id, line_no)
  ) STRICT`,
  "CREATE TABLE w_pairs (a VARCHAR(20) NOT NULL, b INT NOT NULL, v INT, PRIMARY KEY (a, b))",
  `CREATE TABLE roundings (
    id INTEGER PRIMARY KEY, big BIGINT, amount DECIMAL(40,20), ratio FLOAT, at DATETIME
  )`,
  "CREATE INDEX roundings_big ON roundings (big)",
  "CREATE INDEX roundings_amount ON roundings (amount)",
  "CREATE INDEX roundings_ratio ON roundings (ratio)",
  "CREATE INDEX roundings_at ON roundings (at)",
  `INSERT INTO roundings VALUES
    (1, 42, 0.3333333333333333, 0.1, '2026-01-01 00:00:01.123'),
    (2, 9007199254740993, 9007199254740993, 16777217, '2026-01-01 00:00:02.123456'),
    (3, '12abc', '12abc', '12abc', NULL)`,
  "ANALYZE",
];

/**
 * Fills a file as the client's own program would, before the module opens it. The file is named
 * `sales.db`, since its name is the external schema id.
 */
export function FillSqliteClient(file: string): void {
  const owner = new DatabaseSync(file);
  try {
    for (const statement of STATEMENTS) {
      owner.exec(statement);
    }
  } finally {
    owner.close();
  }
}
