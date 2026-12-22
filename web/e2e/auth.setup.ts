import { expect, test as setup } from "@playwright/test";
import { ROLES } from "./roles";

// The backend allows 10 logins per 15 minutes per IP: log in once per role per
// run, here, and nowhere else.
for (const [name, role] of Object.entries(ROLES)) {
  setup(`log in as ${name}`, async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Email").fill(role.email);
    await page.getByLabel("Lozinka").fill(role.password);
    await page.getByRole("button", { name: "Prijavi se" }).click();
    await expect(page).toHaveURL(role.home);
    await page.context().storageState({ path: role.state });
  });
}
