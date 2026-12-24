import type { Row } from "../driver";
import { IsNumber, IsString } from "../implementations/database/guards";

/** The first row of an answer about the log, which is missing only where the log's own state is. */
export function StateOf(rows: readonly Row[]): Row {
  const [first] = rows;
  if (!first) {
    throw new Error(
      "The change log's clock row is missing; the next schema registration creates it again",
    );
  }
  return first;
}

/** An unsigned integer the driver hands over as text. */
export function UnsignedOf(row: Row | undefined, column: string): bigint {
  const cell = row?.get(column);
  if (!IsString(cell) && !IsNumber(cell)) {
    throw new Error(
      `The change log answered no number in '${column}', which the statement always selects`,
    );
  }
  return BigInt(cell);
}

/** {@link UnsignedOf}, for a column that may be SQL NULL. */
export function OptionalUnsignedOf(
  row: Row,
  column: string,
): bigint | undefined {
  const cell = row.get(column);
  return cell === null || cell === undefined
    ? undefined
    : UnsignedOf(row, column);
}

export function TextOf(row: Row | undefined, column: string): string {
  const cell = row?.get(column);
  if (!IsString(cell)) {
    throw new Error(
      `The change log answered no text in '${column}', which the statement always selects`,
    );
  }
  return cell;
}
