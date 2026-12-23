import { Digested, FittedNamesOf } from "../fitted-names";
import type { NamingSyntax } from "../names";
import {
  MAX_INSTANCE_ID_CHARS,
  MAX_KEY_CHARS,
} from "../../implementations/database/utils";
import { MAX_IDENTIFIER_CHARS } from "./spelling";

const PRIMARY_KEY_NAME = "primary";

/** MySQL counts a name's characters, not its bytes. */
const { names, keyColumn } = FittedNamesOf(MAX_IDENTIFIER_CHARS);

export const KeyColumnName = keyColumn;

/**
 * Index names are per table in MySQL, so the index id is the name; an id that reads as `PRIMARY`,
 * which only the primary key may use, is suffixed.
 */
function IndexName(indexId: string): string {
  const name = names.fit(indexId);
  return names.fold(name) === PRIMARY_KEY_NAME ? Digested(name, indexId) : name;
}

/** The family's names. */
export const NAMES: NamingSyntax = {
  ...names,
  limits: { id: MAX_KEY_CHARS, instance: MAX_INSTANCE_ID_CHARS },
  index: (_table, _tableId, indexId) => IndexName(indexId),
};
