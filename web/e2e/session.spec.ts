import type { BrowserContext, Page } from "@playwright/test";
import { expect, test } from "./session-fixtures";
import { SLUG } from "./roles";

// Serial: all tests share the worker's rotating refresh token.
test.describe.configure({ mode: "serial" });

const TERMINAL = `/terminal/${SLUG}`;
const BAD_TOKEN = "invalid-access-token";
const CORS = { "access-control-allow-origin": "http://localhost:3000" };
const DAY = 24 * 60 * 60;

// For the tests that fake the reservation list: the washes load with it and the
// workers right after, and a real request with a broken token would refresh on its own.
const fakeWashes = async (page: Page) => {
  await page.route("**/washes?date=*", (route) => route.fulfill({ json: [], headers: CORS }));
  await page.route("**/terminal/workers", (route) => route.fulfill({ json: [], headers: CORS }));
};

async function setBadAccessToken(page: Page) {
  await page.evaluate((t) => localStorage.setItem("washbook_access_token", t), BAD_TOKEN);
}

async function breakAccessToken(page: Page) {
  await page.goto("/login"); // a same-origin page without API calls
  await setBadAccessToken(page);
}

function countRefreshes(context: BrowserContext) {
  const counter = { count: 0 };
  context.on("request", (r) => {
    if (r.url().endsWith("/auth/refresh") && r.method() === "POST") counter.count++;
  });
  return counter;
}

const tokens = (page: Page) =>
  page.evaluate(() => ({
    access: localStorage.getItem("washbook_access_token"),
    refresh: localStorage.getItem("washbook_refresh_token"),
  }));

async function expectDayLoaded(page: Page) {
  await expect(page.getByTestId("day-content")).toBeVisible();
  await expect(page.getByText("Učitavanje...")).toBeHidden();
  await expect(page.getByText(/Greška/)).toHaveCount(0);
  await expect(page).toHaveURL(TERMINAL);
}

test("invalid access token is renewed with one refresh", async ({ page, context }) => {
  await breakAccessToken(page);
  const refreshes = countRefreshes(context);

  await page.goto(TERMINAL);

  await expectDayLoaded(page);
  expect(refreshes.count).toBe(1);
  expect((await tokens(page)).access).not.toBe(BAD_TOKEN);
});

// Plain http has no Web Locks.
const disableLocks = (page: Page) =>
  page.addInitScript(() => Object.defineProperty(navigator, "locks", { value: undefined }));

for (const locks of [true, false]) {
  const variant = locks ? "with Web Locks" : "without Web Locks";

  test(`concurrent 401s share one refresh ${variant}`, async ({ page, context }) => {
    if (!locks) await disableLocks(page);
    const reservations = ["a", "b", "c"].map((id) => ({
      id,
      startsAt: new Date().toISOString(),
      endsAt: new Date().toISOString(),
      status: 1,
      createdBy: 1,
      bay: { id: "bay", name: "Boks 1" },
      service: { id: "service", name: "Pranje", durationMinutes: 30, priceRsd: 1000 },
      customer: { id, name: `Kupac ${id}`, phone: "+381600000000" },
    }));
    // Reservations are faked to get three buttons; only /auth/refresh is real.
    await page.route("**/reservations?date=*", (route) =>
      route.fulfill({ json: reservations, headers: CORS }),
    );
    await fakeWashes(page);
    let rejected = 0;
    let accepted = 0;
    await page.route("**/reservations/*", (route) => {
      if (route.request().method() === "OPTIONS") return route.fallback();
      const bad = route.request().headers()["authorization"] === `Bearer ${BAD_TOKEN}`;
      if (bad) rejected++;
      else accepted++;
      return route.fulfill({ status: bad ? 401 : 204, headers: CORS });
    });
    // Hold the refresh until all three requests have been rejected.
    await page.route("**/auth/refresh", async (route) => {
      await expect.poll(() => rejected).toBe(3);
      await route.continue();
    });

    await page.goto(TERMINAL);
    expect(await page.evaluate(() => !!navigator.locks)).toBe(locks);
    const cancel = page.getByRole("button", { name: /Otkaži/ });
    await expect(cancel).toHaveCount(3);
    await setBadAccessToken(page);
    const refreshes = countRefreshes(context);

    for (const button of await cancel.elementHandles()) {
      await button.click();
      await page.getByRole("button", { name: "Da, otkaži" }).click();
    }

    await expect.poll(() => accepted).toBe(3);
    expect(rejected).toBe(3);
    expect(refreshes.count).toBe(1);
    await expectDayLoaded(page);
  });
}

test("two tabs opened together refresh once", async ({ page, context }) => {
  await breakAccessToken(page);
  const second = await context.newPage();
  const refreshes = countRefreshes(context);

  await Promise.all([page.goto(TERMINAL), second.goto(TERMINAL)]);

  await expectDayLoaded(page);
  await expectDayLoaded(second);
  expect(refreshes.count).toBe(1);
});

for (const locks of [true, false]) {
  const variant = locks ? "with Web Locks" : "without Web Locks";

  test(`401 for a token another tab already rotated does not log out ${variant}`, async ({ page }) => {
    if (!locks) await disableLocks(page);
    await breakAccessToken(page);
    const otherTabStores = () =>
      page.evaluate(() => localStorage.setItem("washbook_refresh_token", "rotated-by-other-tab"));
    await page.route("**/auth/refresh", async (route) => {
      // Without locks the other tab may store its tokens only after our 401 arrives.
      if (locks) await otherTabStores();
      await route.fulfill({ status: 401, headers: CORS, json: { error: "stale" } });
      if (!locks) {
        await new Promise((resolve) => setTimeout(resolve, 150));
        await otherTabStores();
      }
    });
    // The retry still carries the bad access token, so the day is faked.
    await fakeWashes(page);
    let listCalls = 0;
    await page.route("**/reservations?date=*", (route) =>
      route.fulfill(++listCalls === 1 ? { status: 401, headers: CORS } : { json: [], headers: CORS }),
    );

    await page.goto(TERMINAL);

    await expectDayLoaded(page);
    expect(listCalls).toBe(2);
    expect((await tokens(page)).refresh).toBe("rotated-by-other-tab");
  });
}

// A successful refresh response that arrives after the stored tokens changed.
const lateSuccess = {
  headers: { ...CORS, "x-faked": "1" },
  json: { accessToken: "late-access", refreshToken: "late-refresh" },
};

test("late refresh response does not overwrite another sign-in", async ({ page }) => {
  await breakAccessToken(page);
  await page.route("**/auth/refresh", async (route) => {
    await page.evaluate(() => {
      localStorage.setItem("washbook_access_token", "new-user-access");
      localStorage.setItem("washbook_refresh_token", "new-user-refresh");
    });
    await route.fulfill(lateSuccess);
  });
  await fakeWashes(page);
  let listCalls = 0;
  await page.route("**/reservations?date=*", (route) =>
    route.fulfill(++listCalls === 1 ? { status: 401, headers: CORS } : { json: [], headers: CORS }),
  );

  await page.goto(TERMINAL);

  await expectDayLoaded(page);
  expect(listCalls).toBe(2);
  expect(await tokens(page)).toEqual({ access: "new-user-access", refresh: "new-user-refresh" });
});

test("late refresh response does not restore a cleared session", async ({ page, context }) => {
  await breakAccessToken(page);
  await page.route("**/auth/refresh", async (route) => {
    await page.evaluate(() => localStorage.clear());
    await context.clearCookies();
    await route.fulfill(lateSuccess);
  });

  await page.goto(TERMINAL);

  await expect(page).toHaveURL(/\/login/);
  expect(await tokens(page)).toEqual({ access: null, refresh: null });
  expect((await context.cookies()).find((c) => c.name === "washbook_authed")).toBeUndefined();
});

test("network failure during refresh keeps the session", async ({ page }) => {
  await breakAccessToken(page);
  const before = await tokens(page);
  await page.route("**/auth/refresh", (route) => route.abort("internetdisconnected"));

  await page.goto(TERMINAL);

  await expect(page.getByText("Greška pri učitavanju rezervacija.")).toBeVisible();
  await expect(page.getByText("Učitavanje...")).toBeHidden();
  await expect(page).toHaveURL(TERMINAL);
  expect(await tokens(page)).toEqual(before);
});

test("401 from refresh sends the user to login", async ({ page, context }) => {
  await breakAccessToken(page);
  await page.route("**/auth/refresh", (route) =>
    route.fulfill({ status: 401, headers: CORS, json: { error: "expired" } }),
  );

  await page.goto(TERMINAL);

  await expect(page).toHaveURL(/\/login/);
  expect(await tokens(page)).toEqual({ access: null, refresh: null });
  expect((await context.cookies()).find((c) => c.name === "washbook_authed")).toBeUndefined();
});

test("no tokens at all sends the user to login", async ({ page }) => {
  await page.goto("/login");
  await page.evaluate(() => localStorage.clear());

  await page.goto(TERMINAL);

  await expect(page).toHaveURL(/\/login/);
});

test("the root address leads a visitor without a session to the login", async ({ browser }) => {
  // Without this the context inherits the worker's storageState from the fixtures.
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();

  // Temporary: a browser would remember a permanent one.
  const answer = await page.request.get("/", { maxRedirects: 0 });
  expect(answer.status()).toBe(307);
  expect(answer.headers().location).toBe("/login");

  await page.goto("/");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("button", { name: "Prijavi se" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Nazad na početnu/ })).toHaveCount(0);
  await context.close();
});

test("session cookie lasts days and is renewed by a refresh", async ({ page, context }) => {
  const secondsLeft = async () => {
    const cookie = (await context.cookies()).find((c) => c.name === "washbook_authed");
    return cookie ? cookie.expires - Date.now() / 1000 : 0;
  };
  // Set by the login page during setup.
  expect(await secondsLeft()).toBeGreaterThan(DAY);

  await context.addCookies([
    {
      name: "washbook_authed",
      value: "1",
      domain: "localhost",
      path: "/",
      sameSite: "Strict",
      expires: Math.floor(Date.now() / 1000) + 3600,
    },
  ]);
  await breakAccessToken(page);
  await page.goto(TERMINAL);

  await expectDayLoaded(page);
  expect(await secondsLeft()).toBeGreaterThan(6 * DAY);
});

test("a hanging refresh gives up after 15 s and keeps the session", async ({ page }) => {
  await breakAccessToken(page);
  const before = await tokens(page);
  // Never answered.
  await page.route("**/auth/refresh", () => {});

  await page.goto(TERMINAL);

  await expect(page.getByText("Greška pri učitavanju rezervacija.")).toBeVisible({ timeout: 20_000 });
  await expect(page).toHaveURL(TERMINAL);
  expect(await tokens(page)).toEqual(before);
});

// The logout is always faked here: a real one would end the session of all tests.
const signOutButton = (page: Page) => page.getByRole("button", { name: "Odjavi se" });

async function expectSignedOut(page: Page, context: BrowserContext) {
  await expect(page).toHaveURL(/\/login/);
  expect(await tokens(page)).toEqual({ access: null, refresh: null });
  expect((await context.cookies()).find((c) => c.name === "washbook_authed")).toBeUndefined();
}

for (const answer of ["204", "404", "offline", "no answer"]) {
  test(`sign-out revokes the token and always works: ${answer}`, async ({ page, context }) => {
    const bodies: unknown[] = [];
    await page.route("**/auth/logout", (route) => {
      if (route.request().method() === "OPTIONS") return route.fallback();
      bodies.push(route.request().postDataJSON());
      if (answer === "offline") return route.abort("internetdisconnected");
      if (answer !== "no answer") return route.fulfill({ status: Number(answer), headers: CORS });
    });
    await page.goto(TERMINAL);
    await expectDayLoaded(page);
    const { refresh } = await tokens(page);

    const clicked = Date.now();
    await signOutButton(page).click();

    await expectSignedOut(page, context);
    expect(Date.now() - clicked).toBeLessThan(5_000);
    expect(bodies).toEqual([{ refreshToken: refresh }]);
  });
}

for (const locks of [true, false]) {
  for (const speed of ["quick", "hanging"]) {
    const variant = `${speed} refresh ${locks ? "with" : "without"} Web Locks`;

    test(`a running refresh stores nothing after sign-out: ${variant}`, async ({ page, context }) => {
      if (!locks) await disableLocks(page);
      await page.goto("/login");
      const { refresh } = await tokens(page);
      await setBadAccessToken(page);
      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      let asked = false;
      await page.route("**/auth/refresh", async (route) => {
        asked = true;
        await held;
        await route.fulfill(lateSuccess);
      });
      const bodies: unknown[] = [];
      await page.route("**/auth/logout", (route) => {
        if (route.request().method() === "OPTIONS") return route.fallback();
        bodies.push(route.request().postDataJSON());
        return route.fulfill({ status: 204, headers: CORS });
      });
      await fakeWashes(page);
      await page.route("**/reservations?date=*", (route) => route.fulfill({ status: 401, headers: CORS }));
      await page.goto(TERMINAL);
      await expect.poll(() => asked).toBe(true);

      await signOutButton(page).click();
      if (speed === "quick") {
        await page.waitForTimeout(300);
        release();
      }

      await expect.poll(() => bodies.length).toBe(1);
      // The new token if the refresh was in time, else the one that was there.
      expect(bodies[0]).toEqual({ refreshToken: speed === "quick" ? "late-refresh" : refresh });
      await expectSignedOut(page, context);
      release();
      await page.waitForTimeout(500);
      expect(await tokens(page)).toEqual({ access: null, refresh: null });
    });
  }
}
