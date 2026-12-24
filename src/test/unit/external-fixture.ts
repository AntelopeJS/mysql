import type { CatalogColumn } from "../../dialect/external";

/** A catalog column of the given type, NOT NULL and with nothing else set, as a spec states it. */
export function Column(
  name: string,
  native: string,
  extra: Partial<CatalogColumn> = {},
): CatalogColumn {
  const dataType = native.replace(/[ (].*$/, "");
  return {
    name,
    native,
    dataType,
    typeSchema: null,
    compared: native,
    element: null,
    notNull: true,
    hasDefault: false,
    defaultExpression: null,
    generated: false,
    identity: null,
    comment: null,
    enumLabels: null,
    charset: null,
    collation: null,
    ...extra,
  };
}
