export const SLUG = "dev-wash";

// Dev seed users (local only, see CLAUDE.md).
export const ROLES = {
  owner: {
    email: "owner@devwash.local",
    password: "Owner123!",
    state: "e2e/.auth/owner.json",
    home: /\/dashboard\/reservations/,
  },
  worker: {
    email: "worker@devwash.local",
    password: "Worker123!",
    state: "e2e/.auth/worker.json",
    home: /\/terminal\/dev-wash/,
  },
};
