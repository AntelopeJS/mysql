/** What `work` was refused with, or `undefined` when it settled without failing. */
export async function Refusal<T>(
  work: PromiseLike<T>,
): Promise<Error | undefined> {
  try {
    await work;
    return undefined;
  } catch (error) {
    if (!(error instanceof Error)) {
      throw error;
    }
    return error;
  }
}
