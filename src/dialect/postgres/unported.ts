/** Refuses a part of the module the PostgreSQL engine does not serve yet, naming it. */
export function Unported(part: string): never {
  throw new Error(`The PostgreSQL engine does not support ${part} yet`);
}
