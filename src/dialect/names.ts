/** How an engine names what the module creates, within its own limit on a name's length. */
export interface NamingSyntax {
  /**
   * An arbitrary name, fitted to the engine's limit. One that fits is returned verbatim, so the
   * physical layout stays readable; a longer one is cut and ends in a digest of the whole name,
   * which keeps the mapping deterministic and injective in practice.
   */
  fit(name: string): string;
  /** A name as the engine compares it: two names that fold alike are one name. */
  fold(name: string): string;
  /** The physical table of a schema's table. */
  table(prefix: string, schemaId: string, tableId: string): string;
  /** The physical name of a declared index. */
  index(indexId: string): string;
  /** The physical name of the unprefixed twin a `crossInstance` index also gets. */
  twin(indexId: string): string;
  /**
   * The name of a generated key column: the readable words of what it reads and a digest of its
   * whole definition, so two definitions never share a name and one always gets the same one.
   */
  keyColumn(words: readonly string[], definition: string): string;
}
