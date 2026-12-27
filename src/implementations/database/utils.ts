import type { QueryStage } from "@antelopejs/interface-database/common";

import type { NamingSyntax } from "../../dialect/names";

export const ID_COLUMN = "_id";
export const INSTANCE_COLUMN = "_instance";
export const EXTRA_COLUMN = "_extra";

/** The change log's columns holding a row's image before and after a write, under one name on every engine. */
export const OLD_IMAGE_COLUMN = "old_row";
export const NEW_IMAGE_COLUMN = "new_row";

/** Columns the adapter owns; no declared field and no overflow key may land in one. */
export const RESERVED_COLUMNS: readonly string[] = [
  ID_COLUMN,
  INSTANCE_COLUMN,
  EXTRA_COLUMN,
];

/**
 * The longest `_id`, in characters. With {@link MAX_INSTANCE_ID_CHARS} it keeps the primary key
 * within InnoDB's 3072-byte key limit at four bytes per character: 2048 + 512 bytes.
 */
export const MAX_KEY_CHARS = 512;

/** The longest instance id, in characters; every index leads with it, so it is kept short. */
export const MAX_INSTANCE_ID_CHARS = 128;

/** Instance id stored for the unnamed (default) instance. */
export const DEFAULT_INSTANCE_ID = "";

/**
 * Refuses an instance id the engine would take for another. Its primary key holds one of the two
 * alone, so no comparison could keep their rows apart.
 */
export function AssertDistinctInstanceId(
  id: string,
  { ignoresEndSpaces }: Pick<NamingSyntax, "ignoresEndSpaces">,
): void {
  if (ignoresEndSpaces && id.endsWith(" ")) {
    throw new Error(
      `The instance id ${JSON.stringify(id)} ends in a space, which this engine ignores as it compares texts: pass an id that ends in another character`,
    );
  }
}

type RecordedOptions = Exclude<QueryStage["options"], undefined>;

type OptionName = RecordedOptions extends infer Options
  ? Options extends unknown
    ? keyof Options
    : never
  : never;

type OptionType<Name extends OptionName> = RecordedOptions extends infer Options
  ? Options extends unknown
    ? Name extends keyof Options
      ? Options[Name]
      : never
    : never
  : never;

/** Every option a stage records, each typed as the stages that record it declare it. */
type StageOptions = { readonly [Name in OptionName]?: OptionType<Name> };

/**
 * The options a stage records, read whatever its name, for readers that check each option they
 * read: `OptionsOf(stage)?.id` reads what `stage.options?.id` reads.
 */
export function OptionsOf(
  stage: QueryStage | undefined,
): StageOptions | undefined {
  return stage?.options;
}
