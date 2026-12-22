/** Where a table lives: its name, and the namespace that holds it where the engine gives each schema id one. */
export interface TableName {
  readonly namespace?: string;
  readonly table: string;
}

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
  table(prefix: string, schemaId: string, tableId: string): TableName;
  /** The physical name of a declared index. */
  index(tableId: string, indexId: string): string;
  /** The physical name of the unprefixed twin a `crossInstance` index also gets. */
  twin(tableId: string, indexId: string): string;
  /**
   * Where an index's replacement is built before it takes the index's name, on an engine that keeps
   * the index of a drifted definition serving meanwhile. Such an engine names its indexes among its
   * tables, so every one of these names is distinct within a schema.
   */
  readonly replacement?: (index: string) => string;
}
