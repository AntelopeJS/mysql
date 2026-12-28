import assert from "node:assert";
import { createRequire, registerHooks } from "node:module";
import { pathToFileURL } from "node:url";

import { MODULE_VARIABLE } from "./contention-schema";

const published = process.env[MODULE_VARIABLE];
assert(published);
const parentURL = pathToFileURL(require.resolve(published)).href;
const publishedRequire = createRequire(parentURL);

/** Whether a module other than the published one asks for an interface package. */
function IsForeign(specifier: string, asker: string | undefined): boolean {
  return specifier.startsWith("@antelopejs/interface-") && asker !== parentURL;
}

/**
 * Loads every interface from the copies the published module is built for, which can be on another
 * line than this package's.
 */
function UsePublishedInterfaces(): void {
  registerHooks({
    resolve: (specifier, context, nextResolve) =>
      IsForeign(specifier, context.parentURL)
        ? {
            url: pathToFileURL(publishedRequire.resolve(specifier)).href,
            shortCircuit: true,
          }
        : nextResolve(specifier, context),
  });
}

UsePublishedInterfaces();
