import type { Probe } from "@antelopejs/interface-database-catalog";

import { FamilyOfUrl, KNOWN_SCHEMES } from "./dialect/families";

/**
 * Signs in to the server a URL names, as its engine's own probe does, and answers what the account
 * may do. Only the client library of that engine is loaded. A URL of no known engine is refused
 * before anything connects.
 */
export const probe: Probe = async (request) => {
  const family = FamilyOfUrl(request.url);
  return family
    ? family.probe(request)
    : {
        outcome: "refused",
        refusal: "other",
        message: `The URL must start with one of ${KNOWN_SCHEMES}.`,
      };
};
