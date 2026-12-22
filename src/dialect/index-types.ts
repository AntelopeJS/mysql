import type { KeyPart } from "../implementations/database/paths";
import type { SqlType } from "../implementations/database/types";

/** The index over the elements of one field, which a `multi` declaration of that field alone asks for. */
interface ElementIndexSyntax {
  /** Whether the engine has one; where it has none, the declaration is reported and left unbuilt. */
  readonly supported: boolean;
  /** The kind of index, as its signature names it. */
  readonly method: string;
  /** Whether it can key the elements of a field declared as `type`; any other field is keyed whole. */
  keys(type: SqlType): boolean;
  /** Whether it leads with `_instance`. One that does not serves reads across instances too. */
  readonly scoped: boolean;
}

/** What an engine can key an index on, and how the module signs the index it built. */
export interface IndexSyntax {
  /** The most columns one index may key on, `_instance` included. */
  readonly maxColumns: number;
  readonly elements: ElementIndexSyntax;
  /** Whether writes a unique index would check are refused while the server refuses to build it. */
  readonly guardsWrites: boolean;
  /**
   * A key part in an index's signature. It is stored with the index, and an index whose signature
   * differs is built again, so a part keeps the text it was first signed with.
   */
  readonly signed: (part: KeyPart) => string;
}
