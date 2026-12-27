/**
 * The longest delay of a Node.js timer; a longer one fires at once. It is also the largest
 * `statement_timeout` PostgreSQL takes.
 */
export const LONGEST_TIMER_MS = 2_147_483_647;
