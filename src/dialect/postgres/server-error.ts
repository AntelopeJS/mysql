import { IsString } from "../../implementations/database/guards";

const SQL_STATE = /^[0-9A-Z]{5}$/;

/** What the driver says of a connection that ended, on an error that carries no code. */
const CONNECTION_ENDED = /^Connection terminated|is not queryable$/;

/** Codes the server answers as it ends the session, beside every code of the connection class. */
const SESSION_ENDED: ReadonlySet<string> = new Set([
  "57P01",
  "57P02",
  "57P03",
  "57P05",
  "25P03",
]);
const CONNECTION_CLASS = "08";

/** An error the server answered on a session that is still usable. */
export interface ServerError {
  readonly state: string;
  readonly constraint?: string;
  readonly column?: string;
  readonly detail?: string;
  readonly schema?: string;
  readonly table?: string;
}

/** A text the driver or the socket set on the error itself. */
function Field(error: Error, name: string): string | undefined {
  const fields: ReadonlyMap<string, unknown> = new Map(Object.entries(error));
  const value = fields.get(name);
  return IsString(value) ? value : undefined;
}

/** The SQL state of an error the server sent, which names its severity where a socket's error does not. */
function StateOf(error: Error): string | undefined {
  const code = Field(error, "code");
  return code !== undefined &&
    SQL_STATE.test(code) &&
    Field(error, "severity") !== undefined
    ? code
    : undefined;
}

function EndsSession(state: string): boolean {
  return SESSION_ENDED.has(state) || state.startsWith(CONNECTION_CLASS);
}

/** What the server answered, or nothing for an error that ended the connection or never reached it. */
export function ServerErrorOf(error: Error): ServerError | undefined {
  const state = StateOf(error);
  return state === undefined || EndsSession(state)
    ? undefined
    : {
        state,
        constraint: Field(error, "constraint"),
        column: Field(error, "column"),
        detail: Field(error, "detail"),
        schema: Field(error, "schema"),
        table: Field(error, "table"),
      };
}

/** Whether the error says the connection ended: the server's word for it, the socket's or the driver's. */
export function IsDisconnect(error: Error): boolean {
  const state = StateOf(error);
  return state === undefined
    ? Field(error, "syscall") !== undefined ||
        Field(error, "code") !== undefined ||
        CONNECTION_ENDED.test(error.message)
    : EndsSession(state);
}
