import { AssertionError } from "chai";

/**
 * Runs `reproduce`, which states what the module should answer. It passes while `reproduce`
 * fails an assertion, and fails once `reproduce` passes, so the fix that makes the module answer
 * right also says to delete the expectation and the exclusion in `draw.ts` that goes round it.
 */
export async function ExpectedFailure(
  reproduce: () => Promise<void>,
): Promise<void> {
  try {
    await reproduce();
  } catch (error) {
    if (error instanceof AssertionError) {
      return;
    }
    throw error;
  }
  throw new Error(
    "the reproduction passes now: delete this expected failure, and let the draw pick the stage again",
  );
}
