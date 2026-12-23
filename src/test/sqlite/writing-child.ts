import { construct, destroy } from "../../index";
import { COUNTED, Counters, Rows } from "./written-schema";

const [url, writer, writes] = process.argv.slice(2);

/** Inserts rows of its own and counts each in the one row every writer updates, two writes at a time. */
async function Main(): Promise<void> {
  await construct({ url });
  for (let n = 0; n < Number(writes); n += 1) {
    await Promise.all([
      Rows()
        .insert({ _id: `${writer}-${n}`, writer, n })
        .run(),
      Counters()
        .get(COUNTED)
        .update((row) => ({ n: row.key("n").add(1) }))
        .run(),
    ]);
  }
  await destroy();
}

Main().catch((err: unknown) => {
  process.stderr.write(String(err));
  process.exitCode = 1;
});
