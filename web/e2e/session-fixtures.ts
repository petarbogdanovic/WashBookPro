import { test as base } from "@playwright/test";
import { ROLES } from "./roles";

// Each user has ONE refresh token and it rotates on every use. A test that
// refreshes must therefore write the new tokens back to the state file, or the
// next test starts with a dead token. For the same reason, tests sharing a role
// must never run in parallel.
export const test = base.extend({
  storageState: ROLES.worker.state,
  context: async ({ context }, run) => {
    let rotated = false;
    context.on("response", (response) => {
      if (
        response.url().endsWith("/auth/refresh") &&
        response.request().method() === "POST" &&
        response.ok() &&
        // A faked response rotates nothing; saving then would store fake tokens.
        !response.headers()["x-faked"]
      ) {
        rotated = true;
      }
    });
    await run(context);
    if (rotated) await context.storageState({ path: ROLES.worker.state });
  },
});

export { expect } from "@playwright/test";
