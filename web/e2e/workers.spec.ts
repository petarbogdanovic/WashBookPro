import { expect, test, type Locator, type Page, type Route } from "@playwright/test";
import { ROLES } from "./roles";

const CORS = { "access-control-allow-origin": "http://localhost:3000" };

test.describe("login", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("wrong password shows a message and keeps the email", async ({ page }) => {
    // Faked: real logins are rate limited.
    await page.route("**/auth/login", (route) => route.fulfill({ status: 401, headers: CORS }));
    let documents = 0;
    page.on("request", (r) => {
      if (r.resourceType() === "document") documents++;
    });

    await page.goto("/login");
    await page.getByLabel("Email").fill("owner@devwash.local");
    await page.getByLabel("Lozinka").fill("wrong-password");
    await page.getByRole("button", { name: "Prijavi se" }).click();

    await expect(page.getByText("Pogrešan email ili lozinka.")).toBeVisible();
    await expect(page.getByLabel("Email")).toHaveValue("owner@devwash.local");
    expect(documents).toBe(1);
  });
});

type Worker = { id: string; name: string; isActive: boolean; isLocked: boolean };
type Sent = { method: string; path: string; body: Record<string, unknown> };

// Not "**/workers*": that would also match the page /dashboard/workers.
const WORKERS_API = /:8080\/workers(\/|\?|$)/;
const SCREENS = "test-results/screens";
const SIZES = [
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
];
const EMPTY_TEXT = "Još nema radnika. Dodajte prvog da bi mogao da započne pranje na terminalu.";
const TAKEN = "Već postoji aktivan radnik sa tim imenom.";
const LOAD_ERROR = "Greška pri učitavanju radnika. Pokušajte ponovo.";

const marko: Worker = { id: "w1", name: "Marko", isActive: true, isLocked: false };
const jovan: Worker = { id: "w2", name: "Jovan", isActive: true, isLocked: true };
const stefan: Worker = { id: "w3", name: "Stefan", isActive: false, isLocked: false };

// Stateful fake of the contract: the running backend may not have /workers yet.
async function mockWorkers(page: Page, initial: Worker[] = [jovan, marko, stefan]) {
  const api = {
    workers: initial.map((w) => ({ ...w })),
    sent: [] as Sent[],
    failList: false,
    delay: 0,
  };
  const taken = (name: string, id?: string) =>
    api.workers.some((w) => w.isActive && w.id !== id && w.name.toLowerCase() === name.toLowerCase());
  const conflict = { status: 409, headers: CORS, json: { error: TAKEN } };

  await page.route(WORKERS_API, async (route) => {
    const request = route.request();
    const method = request.method();
    const path = new URL(request.url()).pathname;
    const [, , id, action] = path.split("/");
    if (method === "GET") {
      return api.failList
        ? route.fulfill({ status: 500, headers: CORS })
        : route.fulfill({ json: api.workers, headers: CORS });
    }
    const body = request.postDataJSON();
    api.sent.push({ method, path, body });
    if (api.delay) await new Promise((resolve) => setTimeout(resolve, api.delay));

    if (method === "POST") {
      if (taken(body.name)) return route.fulfill(conflict);
      const worker = { id: `new-${api.sent.length}`, name: body.name, isActive: true, isLocked: false };
      api.workers.push(worker);
      return route.fulfill({ status: 201, headers: CORS, json: worker });
    }
    const worker = api.workers.find((w) => w.id === id);
    if (!worker) return route.fulfill({ status: 404, headers: CORS });
    if (method === "PUT" && action === "pin") {
      worker.isLocked = false;
      return route.fulfill({ status: 204, headers: CORS });
    }
    const active = body.isActive ?? worker.isActive;
    if (active && taken(body.name ?? worker.name, id)) return route.fulfill(conflict);
    Object.assign(worker, body);
    return route.fulfill({ json: worker, headers: CORS });
  });
  return api;
}

test.describe("owner page", () => {
  test.use({ storageState: ROLES.owner.state });

  const open = (page: Page) => page.goto("/dashboard/workers");
  const row = (page: Page, name: string) => page.getByRole("listitem").filter({ hasText: name });
  const dialog = (page: Page) => page.getByRole("dialog");
  const button = (scope: Page | Locator, name: string) => scope.getByRole("button", { name, exact: true });
  const nameField = (page: Page) => page.getByLabel("Ime", { exact: true });
  const pinField = (page: Page) => page.getByLabel("PIN (4 cifre)");
  const repeatField = (page: Page) => page.getByLabel("Ponovite PIN");
  const save = (page: Page) => button(dialog(page), "Sačuvaj");

  async function fillPins(page: Page, pin: string, repeat = pin) {
    await pinField(page).fill(pin);
    await repeatField(page).fill(repeat);
  }

  async function openAdd(page: Page, name: string, pin: string) {
    await button(page, "Dodaj radnika").click();
    await nameField(page).fill(name);
    await fillPins(page, pin);
  }

  test("is reachable from the navigation and lists statuses", async ({ page }) => {
    await mockWorkers(page);
    await page.goto("/dashboard/bays");
    await page.getByRole("link", { name: "Radnici" }).click();

    await expect(page).toHaveURL(/\/dashboard\/workers/);
    await expect(row(page, "Marko")).toContainText("Aktivan");
    await expect(row(page, "Stefan")).toContainText("Isključen");
    await expect(row(page, "Jovan")).toContainText("Zaključan");
    await expect(row(page, "Jovan")).toContainText("Novi PIN ga odmah otključava");
    await expect(row(page, "Jovan")).toContainText("Svako sledeće zaključavanje traje duže (5 min, 15 min, 1 h).");
    await expect(row(page, "Jovan")).not.toContainText("5 minuta");
  });

  test("adds a worker, keeping the leading zero of the PIN", async ({ page }) => {
    const api = await mockWorkers(page);
    await open(page);
    await openAdd(page, "  Petar ", "0123");

    await expect(pinField(page)).toHaveAttribute("inputmode", "numeric");
    await expect(pinField(page)).toHaveAttribute("autocomplete", "one-time-code");
    await save(page).click();

    await expect(dialog(page)).toBeHidden();
    await expect(row(page, "Petar")).toContainText("Aktivan");
    expect(api.sent).toEqual([{ method: "POST", path: "/workers", body: { name: "Petar", pin: "0123" } }]);
    const stored = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
    expect(stored).not.toContain("0123");

    // The PIN is gone when the dialog is opened again.
    await button(page, "Dodaj radnika").click();
    await expect(pinField(page)).toHaveValue("");
  });

  test("blocks a short PIN, a mismatch and a missing name before sending", async ({ page }) => {
    const api = await mockWorkers(page);
    await open(page);
    await openAdd(page, "Petar", "12");
    await save(page).click();
    await expect(dialog(page).getByRole("alert")).toHaveText("PIN mora imati tačno 4 cifre.");

    await fillPins(page, "1234", "1235");
    await save(page).click();
    await expect(dialog(page).getByRole("alert")).toHaveText("PIN-ovi se ne poklapaju.");

    await fillPins(page, "1a2b");
    await expect(pinField(page)).toHaveValue("12");

    await nameField(page).fill("   ");
    await save(page).click();
    await expect(dialog(page).getByRole("alert")).toHaveText("Unesite ime radnika.");
    expect(api.sent).toHaveLength(0);
  });

  test("shows the server message and keeps the input", async ({ page }) => {
    await mockWorkers(page);
    await open(page);
    await openAdd(page, "marko", "1111");
    await save(page).click();

    await expect(dialog(page).getByRole("alert")).toHaveText(TAKEN);
    await expect(nameField(page)).toHaveValue("marko");
    await expect(pinField(page)).toHaveValue("1111");
    await expect(repeatField(page)).toHaveValue("1111");
    await expect(save(page)).toBeEnabled();
  });

  test("enabling a name an active worker has shows the server message", async ({ page }) => {
    await mockWorkers(page, [marko, { ...stefan, name: "MARKO" }]);
    await open(page);
    await button(row(page, "MARKO").filter({ hasText: "Isključen" }), "Uključi").click();

    await expect(page.getByRole("alert").filter({ hasText: TAKEN })).toBeVisible();
    await expect(page.getByRole("listitem").filter({ hasText: "Isključen" })).toHaveCount(1);
    await expect(button(page, "Uključi")).toBeEnabled();
  });

  test("a late enable response leaves an open dialog and its input alone", async ({ page }) => {
    const api = await mockWorkers(page);
    await open(page);
    await expect(row(page, "Stefan")).toBeVisible();
    api.delay = 1000;
    await button(row(page, "Stefan"), "Uključi").click();
    await openAdd(page, "Petar", "1234");

    // The page behind the modal is hidden from roles, so look it up by text.
    await expect(page.getByText("Radnik Stefan je uključen.")).toBeVisible();
    await expect(dialog(page)).toBeVisible();
    await expect(nameField(page)).toHaveValue("Petar");
    await expect(pinField(page)).toHaveValue("1234");
    await expect(repeatField(page)).toHaveValue("1234");
  });

  test("a late enable response does not undo a rename made meanwhile", async ({ page }) => {
    await mockWorkers(page);
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    // Answers the enable late and with the old name; other requests reach the mock.
    await page.route(WORKERS_API, async (route) => {
      if (route.request().postDataJSON()?.isActive !== true) return route.fallback();
      await held;
      await route.fulfill({ json: { ...stefan, isActive: true }, headers: CORS });
    });
    await open(page);
    await button(row(page, "Stefan"), "Uključi").click();
    await button(row(page, "Stefan"), "Preimenuj").click();
    await nameField(page).fill("Stevan");
    await save(page).click();
    await expect(row(page, "Stevan")).toBeVisible();
    release();

    await expect(row(page, "Stevan")).toContainText("Aktivan");
    await expect(row(page, "Stefan")).toHaveCount(0);
  });

  const failures = [
    ["a 404", (route: Route) => route.fulfill({ status: 404, headers: CORS }), "Radnik više ne postoji. Osvežite stranicu."],
    ["a network failure", (route: Route) => route.abort(), "Čuvanje nije uspelo. Pokušajte ponovo."],
  ] as const;
  for (const [name, fail, message] of failures) {
    test(`${name} while saving keeps the input`, async ({ page }) => {
      await mockWorkers(page);
      await page.route(WORKERS_API, (route) =>
        route.request().method() === "GET" ? route.fallback() : fail(route),
      );
      await open(page);
      await button(row(page, "Marko"), "Preimenuj").click();
      await nameField(page).fill("Marko P.");
      await save(page).click();

      await expect(dialog(page).getByRole("alert")).toHaveText(message);
      await expect(nameField(page)).toHaveValue("Marko P.");
      await expect(save(page)).toBeEnabled();
    });
  }

  test("renames a worker", async ({ page }) => {
    const api = await mockWorkers(page);
    await open(page);
    await button(row(page, "Marko"), "Preimenuj").click();
    await expect(nameField(page)).toHaveValue("Marko");
    await nameField(page).fill("Marko P.");
    await save(page).click();

    await expect(row(page, "Marko P.")).toBeVisible();
    expect(api.sent).toEqual([{ method: "PATCH", path: "/workers/w1", body: { name: "Marko P." } }]);
  });

  test("disables only after confirmation, then enables again", async ({ page }) => {
    const api = await mockWorkers(page);
    await open(page);
    await button(row(page, "Marko"), "Isključi").click();
    await expect(dialog(page)).toContainText("Ranija pranja ostaju zabeležena pod imenom Marko.");
    await button(dialog(page), "Otkaži").click();
    expect(api.sent).toHaveLength(0);

    await button(row(page, "Marko"), "Isključi").click();
    await button(dialog(page), "Isključi").click();
    await expect(row(page, "Marko")).toContainText("Isključen");

    await button(row(page, "Marko"), "Uključi").click();
    await expect(row(page, "Marko")).toContainText("Aktivan");
    expect(api.sent.map((s) => s.body)).toEqual([{ isActive: false }, { isActive: true }]);
    await expect(page.getByRole("button", { name: /Obriši/ })).toHaveCount(0);
  });

  test("a new PIN unlocks a locked worker", async ({ page }) => {
    const api = await mockWorkers(page);
    await open(page);
    await button(row(page, "Jovan"), "Novi PIN").click();
    await fillPins(page, "0007");
    await save(page).click();

    await expect(row(page, "Jovan")).toContainText("Aktivan");
    await expect(row(page, "Jovan")).not.toContainText("Zaključan");
    expect(api.sent).toEqual([{ method: "PUT", path: "/workers/w2/pin", body: { pin: "0007" } }]);
    expect(page.url()).not.toContain("0007");
  });

  test("a double click sends one request", async ({ page }) => {
    const api = await mockWorkers(page);
    api.delay = 500;
    await open(page);
    await openAdd(page, "Petar", "1234");
    await save(page).dblclick();

    await expect(dialog(page)).toBeHidden();
    expect(api.sent).toHaveLength(1);
  });

  test("a load error is not an empty list and can be retried", async ({ page }) => {
    const api = await mockWorkers(page);
    api.failList = true;
    await open(page);

    await expect(page.getByText(LOAD_ERROR)).toBeVisible();
    await expect(page.getByText(EMPTY_TEXT)).toHaveCount(0);
    await expect(button(page, "Dodaj radnika")).toHaveCount(0);

    api.failList = false;
    await button(page, "Pokušaj ponovo").click();
    await expect(row(page, "Marko")).toBeVisible();
    await expect(page.getByText(LOAD_ERROR)).toHaveCount(0);
  });

  test("shows the loading and the empty state", async ({ page }) => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(WORKERS_API, async (route) => {
      await held;
      await route.fulfill({ json: [], headers: CORS });
    });
    await open(page);

    await expect(page.getByText("Učitavanje radnika…")).toBeVisible();
    await expect(page.getByText(EMPTY_TEXT)).toHaveCount(0);
    release();
    await expect(page.getByText(EMPTY_TEXT)).toBeVisible();
  });

  for (const size of SIZES) {
    test(`layout and screenshots at ${size.width}x${size.height}`, async ({ page }) => {
      await page.setViewportSize(size);
      const api = await mockWorkers(page);
      const shot = async (view: string) => {
        // main and the dialog scroll on their own, so the document alone proves nothing.
        const overflow = await page.evaluate(() =>
          [document.documentElement, ...document.querySelectorAll('main, [role="dialog"]')].map(
            (el) => el.scrollWidth - el.clientWidth,
          ),
        );
        expect(overflow, view).toEqual(overflow.map(() => 0));
        expect(overflow.length, view).toBe(view.match(/dialog|confirm/) ? 3 : 2);
        await page.screenshot({
          path: `${SCREENS}/workers-${view}-${size.width}x${size.height}.png`,
          animations: "disabled",
        });
      };
      const expectTouchTargets = async (scope: Page | Locator) => {
        if (size.width > 390) return;
        for (const target of await scope.locator("button:visible, input:visible, nav a").all()) {
          const box = (await target.boundingBox())!;
          expect(Math.round(box.height)).toBeGreaterThanOrEqual(44);
          expect(Math.round(box.width)).toBeGreaterThanOrEqual(44);
        }
      };

      await open(page);
      await expect(row(page, "Marko")).toBeVisible();
      // The dev-only Next.js button is not part of the page.
      await expectTouchTargets(page.locator("aside, main"));
      await shot("list");

      for (const [view, scope, name] of [
        ["add-dialog", page, "Dodaj radnika"],
        ["pin-dialog", row(page, "Jovan"), "Novi PIN"],
        ["disable-confirm", row(page, "Marko"), "Isključi"],
      ] as const) {
        await button(scope, name).click();
        await expect(dialog(page)).toBeVisible();
        // Measured mid zoom-in, a 44 px target reads as 43.
        await dialog(page).evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
        await expectTouchTargets(dialog(page));
        await shot(view);
        await button(dialog(page), "Otkaži").click();
        await expect(dialog(page)).toBeHidden();
      }

      api.workers = [];
      await page.reload();
      await expect(page.getByText(EMPTY_TEXT)).toBeVisible();
      await shot("empty");

      api.failList = true;
      await page.reload();
      await expect(page.getByText(LOAD_ERROR)).toBeVisible();
      await shot("error");
    });
  }
});
