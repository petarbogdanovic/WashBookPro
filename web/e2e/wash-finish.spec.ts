import type { APIRequestContext, Locator, Page } from "@playwright/test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { breadcrumbOptions } from "../lib/sentry-options";
import { expect, test } from "./session-fixtures";
import { SLUG } from "./roles";

// Serial: all tests share the worker's rotating refresh token.
test.describe.configure({ mode: "serial" });

const TERMINAL = `/terminal/${SLUG}`;
const API = "http://localhost:8080";
const CORS = { "access-control-allow-origin": "http://localhost:3000" };
const SCREENS = "test-results/screens";
const STORE = `washbook_terminal_pending:${SLUG}`;
// Tuesday, 11:00 in Belgrade.
const NOW = "2026-12-22T11:00:00+01:00";
const TODAY = "2026-12-22";
const YESTERDAY = "2026-12-21";
const PIN = "7391";
const LOST = "Nema veze sa serverom. Podaci su sačuvani.";
const SIZES = [
  { width: 1280, height: 800 },
  { width: 800, height: 1280 },
];

test.use({ viewport: SIZES[0] });

const marko = { id: "w1", name: "Marko Petrović" };
const jovana = { id: "w2", name: "Jovana" };
const service = { id: "s2", name: "Kompletno pranje", durationMinutes: 45, priceRsd: 1500 };
const bay = { id: "b1", name: "Boks 1" };

type Json = Record<string, unknown>;
type Step = "offline" | "lost" | 401 | 409;

function reservation(id: string, name: string, hour: string, status = 1) {
  return {
    id,
    status,
    startsAt: `${TODAY}T${hour}:00:00+01:00`,
    endsAt: `${TODAY}T${hour}:45:00+01:00`,
    createdBy: 0,
    bay,
    service,
    customer: { id, name, phone: "+381601234567", email: "ana@example.com" },
    plateNumber: "NS456CD",
  };
}

function wash(id: string, status: number, plateNumber: string, day = TODAY, extra: Json = {}) {
  return {
    id,
    reservationId: null as string | null,
    plateNumber,
    status,
    startedAt: `${day}T10:15:00+01:00`,
    completedAt: status === 1 ? `${day}T10:50:00+01:00` : (null as string | null),
    listPriceRsd: 1500,
    priceRsd: status === 1 ? 1500 : (null as number | null),
    priceReason: null as string | null,
    paymentMethod: status === 1 ? 1 : (null as number | null),
    voidedAt: null,
    voidReason: null as string | null,
    bay,
    service: { id: service.id, name: service.name },
    startedBy: marko,
    completedBy: status === 1 ? marko : (null as typeof marko | null),
    ...extra,
  };
}

// A stateful fake of the API.
async function mockApi(page: Page) {
  const api = {
    reservations: [] as ReturnType<typeof reservation>[],
    washes: [] as ReturnType<typeof wash>[],
    sessions: [] as Json[],
    writes: [] as { method: string; path: string; body: Json; authorization: string }[],
    noShows: [] as string[],
    // What happens to the next writes, in order.
    plan: [] as Step[],
    noShowError: null as string | null,
    // The day lists do not answer.
    down: false,
  };
  const json = (body: unknown, status = 200) => ({ status, json: body as object, headers: CORS });

  await page.route("**/reservations?date=*", (route) =>
    api.down ? route.abort("internetdisconnected") : route.fulfill(json(api.reservations)),
  );
  await page.route("**/services?tenantSlug=*", (route) => route.fulfill(json([service])));
  await page.route("**/bays/public?tenantSlug=*", (route) => route.fulfill(json([bay])));
  await page.route("**/terminal/workers", (route) => route.fulfill(json([marko, jovana])));
  await page.route("**/reservations/*/no-show", (route) => {
    if (route.request().method() === "OPTIONS") return route.fallback();
    const id = new URL(route.request().url()).pathname.split("/")[2];
    api.noShows.push(id);
    if (api.noShowError) return route.fulfill(json({ error: api.noShowError }, 409));
    api.reservations.find((r) => r.id === id)!.status = 5;
    return route.fulfill({ status: 204, headers: CORS });
  });
  await page.route("**/terminal/session", (route) => {
    if (route.request().method() === "OPTIONS") return route.fallback();
    const body = route.request().postDataJSON();
    api.sessions.push(body);
    if (body.pin === "0000") return route.fulfill(json({ error: "Pogrešan PIN.", attemptsLeft: 4 }, 403));
    if (body.pin === "9999") return route.fulfill(json({ error: "Zaključano.", retryAfterSeconds: 90 }, 429));
    const worker = [marko, jovana].find((w) => w.id === body.workerId)!;
    const token = `terminal-token-${api.sessions.length}`;
    return route.fulfill(json({ token, expiresAt: `${TODAY}T11:10:00+01:00`, worker }));
  });
  await page.route(/:8080\/washes(\/[^?]*)?(\?.*)?$/, (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    if (method === "OPTIONS") return route.fallback();
    if (method === "GET") {
      if (api.down) return route.abort("internetdisconnected");
      const date = url.searchParams.get("date")!;
      return route.fulfill(
        json(
          api.washes.filter(
            (w) =>
              w.startedAt.startsWith(date) ||
              w.completedAt?.startsWith(date) ||
              (date === TODAY && w.status === 0),
          ),
        ),
      );
    }

    const body = request.postDataJSON();
    api.writes.push({ method, path: url.pathname, body, authorization: request.headers()["authorization"] });
    const step = api.plan.shift();
    if (step === "offline") return route.abort("internetdisconnected");
    if (step === 401) return route.fulfill(json({ error: "Unauthorized" }, 401));
    if (step === 409) return route.fulfill(json({ error: "Pranje je već naplaćeno sa drugim podacima." }, 409));

    const worker = [marko, jovana].find((w) => w.id === api.sessions.at(-1)!.workerId)!;
    const id = url.pathname.split("/")[2];
    let result = api.washes.find((w) => w.id === (id ?? body.id));
    if (!id) {
      if (!result) {
        result = wash(body.id, 0, body.plateNumber, TODAY, { reservationId: body.reservationId, startedBy: worker });
        api.washes.push(result);
      }
    } else if (method === "PATCH") {
      Object.assign(result!, { priceRsd: body.priceRsd, paymentMethod: body.paymentMethod });
    } else if (result!.status === 0) {
      Object.assign(result!, {
        status: 1,
        completedAt: `${TODAY}T11:00:00+01:00`,
        completedBy: worker,
        priceRsd: body.priceRsd,
        paymentMethod: body.paymentMethod,
        priceReason: body.priceReason,
      });
    }
    if (step === "lost") return route.abort("connectionreset");
    return route.fulfill(json(result));
  });
  return api;
}

async function open(page: Page) {
  await page.clock.install({ time: new Date(NOW) });
  await page.goto(TERMINAL);
  await expect(page.getByTestId("day-content")).toBeVisible();
}

async function reload(page: Page) {
  await page.reload();
  await expect(page.getByTestId("day-content")).toBeVisible();
}

const panel = (page: Page) => page.getByRole("dialog");
const column = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const card = (page: Page, plate: string) => page.getByRole("article").filter({ hasText: plate });
const finishButton = (page: Page, plate: string) =>
  card(page, plate).getByRole("button", { name: "Gotovo i naplaćeno" });
const correctButton = (page: Page, plate: string) => card(page, plate).getByRole("button", { name: "Ispravi" });
const method = (page: Page, name: "Keš" | "Kartica") => panel(page).getByRole("button", { name, exact: true });
const circle = (page: Page, name: string) => panel(page).getByRole("button", { name });
const circles = (page: Page) => page.getByRole("group", { name: "Radnici" }).getByRole("button");
const dots = (page: Page, count: number) => page.getByRole("img", { name: `Uneto cifara: ${count}` });
const reasonField = (page: Page) => page.getByLabel(/^Razlog/);
const priceButton = (page: Page) => panel(page).getByRole("button", { name: /Promeni cenu/ });
const priceKeys = (page: Page) => page.getByRole("group", { name: "Tastatura za cenu" });
const priceKey = (page: Page, name: string) => priceKeys(page).getByRole("button", { name, exact: true });
const bar = (page: Page) => page.getByRole("region", { name: "Nije poslato" });
const pendingItem = (page: Page, plate: string, kind: string) =>
  bar(page).getByRole("button", { name: new RegExp(`^${plate}\\s*${kind}$`) });
// What the server has instead of an entry.
const checks = (page: Page) => page.getByRole("region", { name: /^Proverite/ });
const closeCheck = async (page: Page) => {
  await checks(page).getByRole("button", { name: "Provereno, zatvori" }).click();
  const confirm = page.getByRole("dialog", { name: "Zatvoriti upozorenje?" });
  await expect(confirm).toContainText("Vaš unos se briše");
  await confirm.getByRole("button", { name: "Da, zatvori" }).click();
  await expect(checks(page)).toHaveCount(0);
};
const notice = (page: Page, title: string) => page.getByRole("status").filter({ hasText: title });

async function enterPin(page: Page, pin: string) {
  for (const digit of pin) await panel(page).getByRole("button", { name: digit, exact: true }).click();
}

async function typePrice(page: Page, price: string) {
  for (const digit of price) await priceKey(page, digit === "," ? "Zarez" : digit).click();
  await priceKey(page, "Gotovo").click();
}

async function setPrice(page: Page, price: string) {
  await priceButton(page).click();
  await typePrice(page, price);
}

async function pay(page: Page, name: "Keš" | "Kartica", worker = "Jovana", pin = PIN) {
  await method(page, name).click();
  await circle(page, worker).click();
  await enterPin(page, pin);
}

async function closePanel(page: Page) {
  await panel(page).getByRole("button", { name: "Zatvori" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

// A start of a car without a reservation.
async function start(page: Page, plate: string) {
  await page.getByRole("button", { name: "+ Novo pranje" }).click();
  await page.getByLabel("Tablica").fill(plate);
  await panel(page).getByRole("button", { name: /Kompletno pranje/ }).click();
  await circle(page, "Jovana").click();
  await enterPin(page, PIN);
}

const stored = (page: Page) =>
  page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? '{"items":[]}').items as Json[], STORE);

test.describe("real API", () => {
  const plate = `E3F${Date.now().toString(36).toUpperCase().slice(-6)}`;
  let accountToken = "";
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

  async function mine(request: APIRequestContext) {
    const date = new Date().toLocaleDateString("en-CA", { timeZone: "Europe/Belgrade" });
    const response = await request.get(`${API}/washes?date=${date}`, { headers: auth(accountToken) });
    expect(response.ok()).toBeTruthy();
    const washes = (await response.json()) as ReturnType<typeof wash>[];
    return washes.filter((w) => w.plateNumber === plate);
  }

  // Also after a failure: no wash of this test may stay "in progress".
  test.afterEach(async ({ request }) => {
    if (!accountToken) return;
    for (const w of (await mine(request)).filter((w) => w.status === 0)) {
      const workers = await (await request.get(`${API}/terminal/workers`, { headers: auth(accountToken) })).json();
      const workerId = workers.find((worker: { name: string }) => worker.name === "Marko").id;
      const session = await request.post(`${API}/terminal/session`, {
        headers: auth(accountToken),
        data: { workerId, pin: "1111" },
      });
      const { token } = await session.json();
      const done = await request.post(`${API}/washes/${w.id}/complete`, {
        headers: auth(token),
        data: { paymentMethod: 0, priceRsd: w.listPriceRsd },
      });
      expect(done.status()).toBe(200);
    }
  });

  test("one worker starts, another charges with a lower price and corrects to card", async ({ page, request }) => {
    await page.goto(TERMINAL);
    await expect(page.getByTestId("day-content")).toBeVisible();
    accountToken = (await page.evaluate(() => localStorage.getItem("washbook_access_token")))!;

    await page.getByRole("button", { name: "+ Novo pranje" }).click();
    await page.getByLabel("Tablica").fill(plate);
    await page.getByRole("group", { name: "Usluga" }).getByRole("button").first().click();
    await page.getByRole("group", { name: "Boks" }).getByRole("button").first().click();
    await circle(page, "Marko").click();
    await enterPin(page, "1111");
    await expect(notice(page, "Pranje je počelo")).toContainText(plate);

    const [started] = await mine(request);
    const price = started.listPriceRsd - 100;
    const shown = `${price.toLocaleString("sr-Latn-RS")} RSD`;
    const done = column(page, "Završeno").getByRole("article").filter({ hasText: plate });

    await finishButton(page, plate).click();
    await method(page, "Keš").click();
    await setPrice(page, String(price));
    await reasonField(page).fill("Stalni klijent");
    await circle(page, "Jovana").click();
    await enterPin(page, "2222");
    await expect(notice(page, "Naplaćeno")).toContainText(`${shown} · Keš`);
    await expect(notice(page, "Naplaćeno")).toContainText("Jovana");
    await expect(done).toContainText(`${shown} · Keš`);

    await correctButton(page, plate).click();
    await method(page, "Kartica").click();
    await reasonField(page).fill("Platio karticom");
    await circle(page, "Jovana").click();
    await enterPin(page, "2222");
    await expect(notice(page, "Ispravljeno")).toContainText(`${shown} · Kartica`);
    await expect(done).toContainText(`${shown} · Kartica`);

    const saved = await mine(request);
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      status: 1,
      priceRsd: price,
      paymentMethod: 1,
      priceReason: "Stalni klijent",
      startedBy: { name: "Marko" },
      completedBy: { name: "Jovana" },
    });
    await expect(bar(page)).toHaveCount(0);
  });
});

test("nothing is preselected and there is no PIN before a method is chosen", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("a", 0, "BG111AA")];
  await open(page);
  await finishButton(page, "BG111AA").click();

  await expect(panel(page)).toContainText("BG111AA");
  await expect(panel(page)).toContainText("Kompletno pranje · Boks 1");
  await expect(panel(page)).toContainText("Početak: Marko Petrović, 10:15");
  await expect(panel(page)).toContainText("Pogrešno pokrenuto pranje stornira vlasnik.");
  await expect(priceButton(page)).toContainText("1.500 RSD");
  await expect(method(page, "Keš")).toHaveAttribute("aria-pressed", "false");
  await expect(method(page, "Kartica")).toHaveAttribute("aria-pressed", "false");
  await expect(reasonField(page)).toHaveCount(0);

  await circle(page, "Jovana").click();
  await expect(panel(page).getByRole("alert")).toHaveText("Izaberite način plaćanja.");
  await expect(dots(page, 0)).toBeHidden();

  await method(page, "Keš").click();
  await circle(page, "Jovana").click();
  await expect(panel(page)).toContainText("Unesite PIN za naplatu");
  await enterPin(page, PIN);

  await expect(notice(page, "Naplaćeno")).toContainText("BG111AA");
  await expect(notice(page, "Naplaćeno")).toContainText("1.500 RSD · Keš");
  await expect(notice(page, "Naplaćeno")).toContainText("Jovana");
  await expect(column(page, "Završeno")).toContainText("1.500 RSD · Keš");
  expect(api.writes[0].body).toEqual({ paymentMethod: 0, priceRsd: 1500, priceReason: null });
  expect(api.writes[0].authorization).toBe("Bearer terminal-token-1");
});

test("a lower price needs a reason at once, a higher one does not", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("a", 0, "BG111AA")];
  await open(page);
  await finishButton(page, "BG111AA").click();
  await method(page, "Kartica").click();

  await setPrice(page, "1600");
  await expect(reasonField(page)).toHaveCount(0);
  await setPrice(page, "1200");
  await expect(reasonField(page)).toBeInViewport({ ratio: 1 });
  await circle(page, "Jovana").click();
  await expect(panel(page).getByRole("alert")).toHaveText("Unesite razlog niže cene.");
  await expect(dots(page, 0)).toBeHidden();
  expect(api.sessions).toHaveLength(0);

  await reasonField(page).fill("  Stalni klijent ");
  await circle(page, "Jovana").click();
  await enterPin(page, PIN);
  await expect(notice(page, "Naplaćeno")).toBeVisible();
  expect(api.writes[0].body).toEqual({ paymentMethod: 1, priceRsd: 1200, priceReason: "Stalni klijent" });
});

test("the price keypad keeps the price within the limits", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("a", 0, "BG111AA")];
  await open(page);
  await finishButton(page, "BG111AA").click();
  const display = page.getByTestId("price-display");
  const type = async (keys: string[]) => {
    for (const key of keys) await priceKey(page, key).click();
  };

  await priceButton(page).click();
  // Only one keypad at a time: no worker circles beside it.
  await expect(circles(page)).toHaveCount(0);
  await expect(display).toHaveText("1.500 RSD");
  // The first digit replaces the price.
  await type(["1", "0", "0", "0", "0", "0", "0"]);
  await expect(display).toHaveText("1.000.000 RSD");
  await type(["1"]);
  await expect(display).toHaveText("1.000.000 RSD");
  await type(Array(7).fill("Obriši cifru cene"));
  await expect(display).toHaveText("0 RSD");
  await type(["0", "0", "5", "Zarez", "2", "5", "9", "Zarez"]);
  await expect(display).toHaveText("5,25 RSD");
  await type(Array(4).fill("Obriši cifru cene"));
  // Grouped while typing, with the decimals kept.
  await type(["1", "2", "5", "0", "Zarez", "5"]);
  await expect(display).toHaveText("1.250,5 RSD");
  await type(["Gotovo"]);
  await expect(priceButton(page)).toContainText("1.250,5 RSD");
  await priceButton(page).click();
  await type(Array(6).fill("Obriši cifru cene"));
  await type(["Gotovo"]);
  await method(page, "Keš").click();
  await circle(page, "Jovana").click();
  await expect(panel(page).getByRole("alert")).toHaveText("Unesite cenu.");

  await setPrice(page, "99,5");
  await reasonField(page).fill("Popust");
  await circle(page, "Jovana").click();
  await enterPin(page, PIN);
  await expect(notice(page, "Naplaćeno")).toBeVisible();
  expect(api.writes[0].body.priceRsd).toBe(99.5);
});

test("a wrong PIN, a lock and an expired token never use the account token", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("a", 0, "BG111AA")];
  api.plan = [401];
  let refreshes = 0;
  page.on("request", (r) => {
    if (r.url().endsWith("/auth/refresh")) refreshes++;
  });
  await open(page);
  await finishButton(page, "BG111AA").click();
  await pay(page, "Keš", "Jovana", "0000");
  await expect(panel(page).getByRole("alert")).toHaveText("Pogrešan PIN. Preostalo pokušaja: 4.");
  await expect(dots(page, 0)).toBeVisible();
  expect(api.writes).toHaveLength(0);

  await enterPin(page, "9999");
  await expect(page.getByTestId("lock-countdown")).toBeVisible();
  await expect(panel(page).getByRole("button", { name: "1", exact: true })).toBeDisabled();
  await panel(page).getByRole("button", { name: "Radnici", exact: true }).click();
  await circle(page, "Marko").click();

  await enterPin(page, PIN);
  await expect(panel(page).getByRole("alert")).toHaveText("Prijava je istekla. Unesite PIN ponovo.");
  expect(api.writes).toHaveLength(1);
  await enterPin(page, PIN);
  await expect(notice(page, "Naplaćeno")).toBeVisible();
  expect(api.writes.map((w) => w.authorization)).toEqual(["Bearer terminal-token-3", "Bearer terminal-token-4"]);
  expect(refreshes).toBe(0);
});

test("a correction starts from the charged values and shows old and new", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("b", 1, "BG222BB")];
  await open(page);
  await correctButton(page, "BG222BB").click();

  await expect(method(page, "Kartica")).toHaveAttribute("aria-pressed", "true");
  await circle(page, "Jovana").click();
  await expect(panel(page).getByRole("alert")).toHaveText("Ništa nije promenjeno.");
  await method(page, "Keš").click();
  // The reason is required also when the price does not change.
  await circle(page, "Jovana").click();
  await expect(panel(page).getByRole("alert")).toHaveText("Unesite razlog izmene.");
  await setPrice(page, "1700");
  await reasonField(page).fill("Pogrešno uneto");
  await expect(page.getByTestId("old-values")).toHaveText("1.500 RSD · Kartica");
  await expect(page.getByTestId("new-values")).toHaveText("1.700 RSD · Keš");
  await circle(page, "Jovana").click();
  await expect(panel(page)).toContainText("Unesite PIN za ispravku");
  await enterPin(page, PIN);

  await expect(notice(page, "Ispravljeno")).toContainText("1.700 RSD · Keš");
  await expect(card(page, "BG222BB")).toContainText("1.700 RSD · Keš");
  expect(api.writes[0]).toMatchObject({
    method: "PATCH",
    path: "/washes/b",
    body: { paymentMethod: 0, priceRsd: 1700, reason: "Pogrešno uneto" },
  });
});

test("an unsent start survives a reload and is sent once, with the same id", async ({ page }) => {
  const api = await mockApi(page);
  api.plan = ["offline"];
  await open(page);
  await start(page, "BG123AB");
  await expect(panel(page).getByRole("alert")).toHaveText(LOST);
  await reload(page);

  await pendingItem(page, "BG123AB", "Početak").click();
  await expect(page.getByLabel("Tablica")).toHaveValue("BG123AB");
  await expect(panel(page).getByRole("button", { name: /Kompletno pranje/ })).toHaveAttribute("aria-pressed", "true");
  await circle(page, "Jovana").click();
  await enterPin(page, PIN);

  await expect(notice(page, "Pranje je počelo")).toContainText("BG123AB");
  await expect(bar(page)).toHaveCount(0);
  expect(api.writes[1].body).toEqual(api.writes[0].body);
  expect(api.washes).toHaveLength(1);
});

test("an unsent finish and correction survive a reload", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("a", 0, "BG111AA"), wash("b", 1, "BG222BB")];
  api.plan = ["offline", "offline"];
  await open(page);

  await finishButton(page, "BG111AA").click();
  await method(page, "Keš").click();
  await setPrice(page, "1000");
  await reasonField(page).fill("Popust");
  await circle(page, "Jovana").click();
  await enterPin(page, PIN);
  await expect(panel(page).getByRole("alert")).toHaveText(LOST);
  await closePanel(page);

  await correctButton(page, "BG222BB").click();
  await reasonField(page).fill("Keš, ne kartica");
  await pay(page, "Keš");
  await expect(panel(page).getByRole("alert")).toHaveText(LOST);
  await reload(page);

  // Two items are listed, and neither was sent on its own.
  await expect(bar(page).getByRole("listitem")).toHaveCount(2);
  expect(api.writes).toHaveLength(2);

  await pendingItem(page, "BG111AA", "Naplata").click();
  await expect(method(page, "Keš")).toHaveAttribute("aria-pressed", "true");
  await expect(priceButton(page)).toContainText("1.000 RSD");
  await expect(reasonField(page)).toHaveValue("Popust");
  await circle(page, "Jovana").click();
  await enterPin(page, PIN);
  await expect(notice(page, "Naplaćeno")).toContainText("BG111AA");
  await expect(bar(page).getByRole("listitem")).toHaveCount(1);

  // Also from the card, not only from the bar.
  await correctButton(page, "BG222BB").click();
  await expect(reasonField(page)).toHaveValue("Keš, ne kartica");
  await circle(page, "Jovana").click();
  await enterPin(page, PIN);
  await expect(notice(page, "Ispravljeno")).toContainText("BG222BB");
  await expect(bar(page)).toHaveCount(0);
  expect(api.writes[2]).toMatchObject({ path: "/washes/a/complete", body: api.writes[0].body });
  expect(api.writes[3]).toMatchObject({ path: "/washes/b", body: api.writes[1].body });
});

test("a lost answer for a start or a finish is resolved without a second send", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("a", 0, "BG111AA")];
  api.plan = ["lost", "lost"];
  await open(page);

  await start(page, "BG123AB");
  await expect(panel(page).getByRole("alert")).toHaveText(LOST);
  await reload(page);
  await expect(notice(page, "BG123AB: Pranje je već zapisano.")).toBeVisible();
  await expect(bar(page)).toHaveCount(0);

  await finishButton(page, "BG111AA").click();
  await pay(page, "Keš");
  await expect(panel(page).getByRole("alert")).toHaveText(LOST);
  await closePanel(page);
  await expect(notice(page, "BG111AA: Naplata je već zapisana.")).toBeVisible();
  await expect(bar(page)).toHaveCount(0);

  expect(api.writes).toHaveLength(2);
  expect(api.washes).toHaveLength(2);
  expect(await stored(page)).toEqual([]);
});

function unsent(washId: string, kind: string, plate: string, days: string[]) {
  return {
    kind,
    washId,
    reservationId: null,
    plate,
    serviceId: service.id,
    serviceName: service.name,
    bayId: bay.id,
    bayName: bay.name,
    paymentMethod: kind === "start" ? null : 0,
    price: kind === "start" ? "" : "1500",
    reason: "",
    listPriceRsd: kind === "start" ? null : 1500,
    startedAt: null,
    oldPriceRsd: null,
    oldPaymentMethod: null,
    savedAt: `${days[0]}T09:00:00.000Z`,
    days,
  };
}

const seed = (page: Page, raw: string) =>
  page.evaluate(([key, value]) => localStorage.setItem(key, value), [STORE, raw]);

test("ids saved on another day are checked on that day", async ({ page }) => {
  const api = await mockApi(page);
  // Neither is in today's list; the finish was charged differently meanwhile.
  api.washes = [wash("y1", 1, "BG111AA", YESTERDAY, { paymentMethod: 0 }), wash("y2", 1, "BG222BB", YESTERDAY)];
  await open(page);
  const items = [unsent("y1", "start", "BG111AA", [YESTERDAY]), unsent("y2", "finish", "BG222BB", [YESTERDAY])];
  await seed(page, JSON.stringify({ v: 1, items }));
  await reload(page);

  await expect(notice(page, "BG111AA: Pranje je već zapisano.")).toBeVisible();
  // Charged differently: kept until the worker closes it, also after a reload.
  const conflict = checks(page).getByRole("listitem").filter({ hasText: "BG222BB" });
  for (let i = 0; i < 2; i++) {
    await expect(page.getByRole("region", { name: "Proverite naplatu" })).toBeVisible();
    await expect(conflict).toContainText("važi ono što je već upisano, vaš unos nije primenjen");
    await expect(conflict).toContainText("Važi1.500 RSD · Kartica");
    await expect(conflict).toContainText("Vaš unos (ne važi)1.500 RSD · Keš");
    await expect(conflict).toContainText("„Ispravi“");
    await expect(bar(page)).toHaveCount(0);
    await reload(page);
  }
  // Closing asks first, like any removal.
  await conflict.getByRole("button", { name: "Provereno, zatvori" }).click();
  await page.getByRole("button", { name: "Ne, zadrži" }).click();
  await expect(conflict).toBeVisible();
  await closeCheck(page);
  expect(api.writes).toHaveLength(0);
});

test("removing an unsent item asks first and says what may be lost", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("a", 0, "BG111AA")];
  api.plan = ["offline"];
  await open(page);
  await finishButton(page, "BG111AA").click();
  await pay(page, "Keš");
  await expect(panel(page).getByRole("alert")).toHaveText(LOST);
  await closePanel(page);

  const remove = bar(page).getByRole("button", { name: "Ukloni neposlato: BG111AA, Naplata" });
  const confirm = page.getByRole("dialog", { name: "Ukloniti neposlato?" });
  await remove.click();
  await expect(confirm).toContainText("Ako server nije primio naplatu, ona nije zapisana.");
  await confirm.getByRole("button", { name: "Ne, zadrži" }).click();
  await expect(bar(page).getByRole("listitem")).toHaveCount(1);
  await remove.click();
  await confirm.getByRole("button", { name: "Da, ukloni" }).click();
  await expect(bar(page)).toHaveCount(0);
  expect(await stored(page)).toEqual([]);
});

test("the tablet stores no PIN, token or customer data", async ({ page }) => {
  const api = await mockApi(page);
  api.reservations = [reservation("r1", "Ana Anić", "09")];
  api.washes = [wash("a", 0, "BG111AA")];
  api.plan = ["offline", "offline"];
  await open(page);

  await column(page, "Zakazano").getByRole("button", { name: /Počni/ }).click();
  await circle(page, "Jovana").click();
  await enterPin(page, PIN);
  await expect(panel(page).getByRole("alert")).toHaveText(LOST);
  await panel(page).getByRole("button", { name: "Zatvori" }).click();
  await page.getByRole("dialog", { name: "Zatvoriti unos?" }).getByRole("button", { name: "Zatvori" }).click();
  await finishButton(page, "BG111AA").click();
  await pay(page, "Keš");
  await expect(panel(page).getByRole("alert")).toHaveText(LOST);

  const everything = await page.evaluate(() => ({
    local: Object.entries(localStorage).filter(([key]) => !/washbook_(access|refresh)_token/.test(key)),
    session: { ...sessionStorage },
    accountTokens: [localStorage.getItem("washbook_access_token"), localStorage.getItem("washbook_refresh_token")],
    cookie: document.cookie,
    url: location.href,
  }));
  const text = JSON.stringify([everything.local, everything.session, everything.cookie, everything.url]);
  for (const secret of [PIN, "terminal-token", "Ana", "381601234567", "example.com", "Jovana"]) {
    expect(text).not.toContain(secret);
  }
  expect(JSON.stringify(everything.accountTokens)).not.toContain("terminal-token");

  const items = await stored(page);
  expect(items.map((i) => i.kind)).toEqual(["start", "finish"]);
  for (const item of items) {
    expect(Object.keys(item).sort()).toEqual(Object.keys(unsent("x", "start", "x", [TODAY])).sort());
  }

  // The reservation's card continues the unsent start instead of making a second one.
  await closePanel(page);
  await column(page, "Zakazano").getByRole("button", { name: /Počni/ }).click();
  await circle(page, "Jovana").click();
  await enterPin(page, PIN);
  await expect(notice(page, "Pranje je počelo")).toBeVisible();
  expect(api.writes[2].body).toEqual(api.writes[0].body);
});

test("corrupt or old stored data does not break the terminal", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const api = await mockApi(page);
  api.plan = ["offline"];
  await open(page);

  for (const raw of ["{not json", "null", "[1,2]", '{"v":0,"items":[{}]}', '{"v":1,"items":"x"}']) {
    await seed(page, raw);
    await reload(page);
    await expect(bar(page)).toHaveCount(0);
  }
  const good = unsent("z", "start", "BG999ZZ", [TODAY]);
  await seed(page, JSON.stringify({ v: 1, items: [null, 5, { kind: "start" }, { ...good, days: [1] }, good] }));
  await reload(page);
  await expect(bar(page).getByRole("listitem")).toHaveCount(1);

  await start(page, "BG123AB");
  await expect(panel(page).getByRole("alert")).toHaveText(LOST);
  expect((await stored(page)).map((i) => i.plate)).toEqual(["BG999ZZ", "BG123AB"]);
  expect(errors).toEqual([]);
});

test("a banner shows that there is no connection, until it is back", async ({ page, context }) => {
  const api = await mockApi(page);
  await open(page);
  const banner = page.getByRole("alert").filter({ hasText: "Nema veze sa serverom." });
  await expect(banner).toHaveCount(0);

  // The server does not answer.
  api.down = true;
  await page.clock.runFor(31_000);
  await expect(banner).toBeInViewport({ ratio: 1 });
  api.down = false;
  await page.clock.runFor(31_000);
  await expect(banner).toHaveCount(0);

  // The tablet itself is offline.
  await context.setOffline(true);
  await expect(banner).toBeVisible();
  await context.setOffline(false);
  await expect(banner).toHaveCount(0);
  expect(api.writes).toHaveLength(0);
});

test("Nije došao only after the start time, with a confirmation and no PIN", async ({ page }) => {
  const api = await mockApi(page);
  api.reservations = [reservation("r1", "Ana Anić", "09"), reservation("r2", "Boban Bobić", "14")];
  await open(page);
  const button = (name: string) => card(page, name).getByRole("button", { name: "Nije došao" });
  await expect(button("Ana Anić")).toBeVisible();
  await expect(button("Boban Bobić")).toHaveCount(0);
  await page.clock.fastForward("03:01:00");
  await expect(button("Boban Bobić")).toBeVisible();

  const dialog = page.getByRole("dialog", { name: "Klijent nije došao?" });
  await button("Ana Anić").click();
  await expect(dialog).toContainText("Ana Anić");
  await dialog.getByRole("button", { name: "Ne, zadrži" }).click();
  expect(api.noShows).toEqual([]);

  api.noShowError = "Termin još nije počeo.";
  await button("Ana Anić").click();
  await dialog.getByRole("button", { name: "Da, nije došao" }).click();
  const error = page.getByRole("alert").filter({ hasText: "Termin još nije počeo. (Ana Anić" });
  await expect(error).toBeInViewport({ ratio: 1 });

  api.noShowError = null;
  await button("Ana Anić").click();
  await dialog.getByRole("button", { name: "Da, nije došao" }).click();
  await expect(column(page, "Otkazano / nije došao")).toContainText("Ana Anić");
  expect(api.noShows).toEqual(["r1", "r1"]);
  expect(api.sessions).toHaveLength(0);

  // Not on another day.
  await page.getByRole("button", { name: "Sledeći dan" }).click();
  await expect(page.getByRole("button", { name: "Nije došao" })).toHaveCount(0);
});

test("past days have no correction, and nothing on the terminal voids", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("y", 1, "BG999YY", YESTERDAY), wash("a", 0, "BG111AA"), wash("b", 1, "BG222BB")];
  await open(page);
  const voids = page.getByRole("button", { name: /storn/i });

  await expect(correctButton(page, "BG222BB")).toBeVisible();
  await expect(voids).toHaveCount(0);
  await finishButton(page, "BG111AA").click();
  await expect(voids).toHaveCount(0);
  await closePanel(page);
  await correctButton(page, "BG222BB").click();
  await expect(voids).toHaveCount(0);
  await closePanel(page);

  await page.getByRole("button", { name: "Prethodni dan" }).click();
  await expect(card(page, "BG999YY")).toBeVisible();
  await expect(page.getByRole("button", { name: /Ispravi|Gotovo i naplaćeno|Nije došao/ })).toHaveCount(0);
  await expect(voids).toHaveCount(0);
});

test("a wash left from yesterday can be finished", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("a", 0, "BG444DD", YESTERDAY)];
  await open(page);
  await expect(card(page, "BG444DD")).toContainText("21. decembar 2026.");
  await finishButton(page, "BG444DD").click();
  await expect(panel(page)).toContainText("Početak: Marko Petrović, 10:15, 21. decembar 2026.");
  await pay(page, "Kartica");
  await expect(notice(page, "Naplaćeno")).toContainText("BG444DD");
});

test("an unsent start that the server has with other data is shown, not hidden", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("z", 0, "BG999ZZ")];
  await open(page);
  await seed(page, JSON.stringify({ v: 1, items: [unsent("z", "start", "bg 111-aa", [TODAY])] }));
  await reload(page);

  const conflict = page.getByRole("region", { name: "Proverite pranje" }).getByRole("listitem");
  await expect(conflict).toContainText("VažiBG999ZZ · Kompletno pranje · Boks 1");
  await expect(conflict).toContainText("Vaš unos (ne važi)BG111AA · Kompletno pranje · Boks 1");
  await page.clock.runFor(60_000);
  await reload(page);
  await closeCheck(page);
  expect(api.writes).toHaveLength(0);
});

for (const [status, message] of [
  [2, "Pranje je stornirano, unesite novo."],
  [1, "Pranje je već naplaćeno."],
] as const) {
  test(`a repeated start of a wash with status ${status} is not reported as started`, async ({ page }) => {
    const api = await mockApi(page);
    api.plan = ["lost"];
    await open(page);
    await start(page, "BG123AB");
    await expect(panel(page).getByRole("alert")).toHaveText(LOST);
    Object.assign(api.washes[0], { status, priceRsd: 1500, paymentMethod: 0, completedBy: marko });
    await panel(page).getByRole("button", { name: "Pokušaj ponovo" }).click();

    const warning = page.getByRole("alert").filter({ hasText: message });
    await expect(warning).toContainText("BG123AB");
    await expect(notice(page, "Pranje je počelo")).toHaveCount(0);
    await page.clock.runFor(60_000);
    await expect(warning).toBeVisible();
    await warning.getByRole("button", { name: "Zatvori poruku" }).click();
    await expect(warning).toHaveCount(0);
  });
}

test("a correction from a panel left open does not overwrite a newer one", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("b", 1, "BG222BB")];
  await open(page);
  await correctButton(page, "BG222BB").click();
  await method(page, "Keš").click();
  await reasonField(page).fill("Platio kešom");
  await circle(page, "Jovana").click();

  Object.assign(api.washes[0], { priceRsd: 900 });
  await page.clock.runFor(31_000);

  await expect(panel(page).getByRole("alert")).toContainText("Pranje je u međuvremenu promenjeno.");
  await expect(page.getByTestId("old-values")).toHaveText("900 RSD · Kartica");
  await expect(panel(page).getByRole("button", { name: "1", exact: true })).toHaveCount(0);
  await expect(circles(page)).toHaveCount(0);
  expect(api.writes).toHaveLength(0);

  // Opened again, it starts from the new values.
  await closePanel(page);
  await correctButton(page, "BG222BB").click();
  await expect(page.getByTestId("old-values")).toHaveText("900 RSD · Kartica");
  await expect(circles(page)).toHaveCount(2);
});

test("an unsent finish of a wash from yesterday that was voided is recognised", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("a", 0, "BG444DD", YESTERDAY)];
  api.plan = ["offline"];
  await open(page);
  await finishButton(page, "BG444DD").click();
  await pay(page, "Keš");
  await expect(panel(page).getByRole("alert")).toHaveText(LOST);
  expect((await stored(page))[0].days).toEqual([TODAY, YESTERDAY]);
  // Voided: today's list no longer has it.
  Object.assign(api.washes[0], { status: 2 });
  await closePanel(page);

  const conflict = checks(page).getByRole("listitem");
  for (let i = 0; i < 2; i++) {
    await expect(conflict).toContainText("VažiStornirano");
    await expect(conflict).toContainText("Vaš unos (ne važi)1.500 RSD · Keš");
    await expect(conflict).toContainText("Ako je novac uzet, javite vlasniku.");
    await reload(page);
  }
  await closeCheck(page);
});

test("without a connection a finish and a new wash can still be entered and are saved", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("a", 0, "BG111AA")];
  const lists = page.waitForResponse((r) => r.url().endsWith("/terminal/workers"));
  await open(page);
  await (await lists).finished();
  await page.route(/:8080\//, (route) => route.abort("internetdisconnected"));
  const notSent = "Nije poslato: nema veze sa serverom. Unesite PIN ponovo.";

  await finishButton(page, "BG111AA").click();
  await pay(page, "Keš");
  await expect(panel(page).getByRole("alert")).toHaveText(notSent);
  await closePanel(page);

  await start(page, "BG123AB");
  await expect(panel(page).getByRole("alert")).toHaveText(notSent);
  expect((await stored(page)).map((i) => [i.kind, i.plate])).toEqual([
    ["finish", "BG111AA"],
    ["start", "BG123AB"],
  ]);
  expect(api.writes).toHaveLength(0);
});

test("a completed wash shows who started and who charged it", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("b", 1, "BG222BB", TODAY, { completedBy: jovana })];
  await open(page);
  await expect(card(page, "BG222BB")).toContainText("Početak: Marko Petrović, 10:15");
  await expect(card(page, "BG222BB")).toContainText("Naplata: Jovana");
});

test("the confirmation takes the tap and closes", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("a", 0, "BG111AA")];
  await open(page);
  await finishButton(page, "BG111AA").click();
  await pay(page, "Keš");
  await notice(page, "Naplaćeno").getByRole("button").click();
  await expect(notice(page, "Naplaćeno")).toHaveCount(0);
});

test("an unsent start of a voided wash stays, and Počni then gets a new id", async ({ page }) => {
  const api = await mockApi(page);
  api.reservations = [reservation("r1", "Ana Anić", "09")];
  api.plan = ["lost"];
  await open(page);
  await column(page, "Zakazano").getByRole("button", { name: /Počni/ }).click();
  await circle(page, "Jovana").click();
  await enterPin(page, PIN);
  await expect(panel(page).getByRole("alert")).toHaveText(LOST);
  // The data match, but the owner voided it in the meantime.
  Object.assign(api.washes[0], { status: 2 });
  await reload(page);

  const conflict = page.getByRole("region", { name: "Proverite pranje" }).getByRole("listitem");
  for (let i = 0; i < 2; i++) {
    await expect(conflict).toContainText("VažiStornirano");
    await expect(conflict).toContainText("Ako se auto pere, unesite novo pranje.");
    await reload(page);
  }
  await expect(conflict).toBeVisible();

  await column(page, "Zakazano").getByRole("button", { name: /Počni/ }).click();
  await circle(page, "Jovana").click();
  await enterPin(page, PIN);
  await expect(notice(page, "Pranje je počelo")).toBeVisible();
  expect(api.writes[1].body.id).not.toBe(api.writes[0].body.id);
  // The old entry is still there to be checked.
  await expect(conflict).toBeVisible();
  await closeCheck(page);
});

test("a charge does not remove an unclosed warning about the start", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("z", 0, "BG999ZZ")];
  await open(page);
  await seed(page, JSON.stringify({ v: 1, items: [unsent("z", "start", "BG111AA", [TODAY])] }));
  await reload(page);
  await expect(checks(page)).toBeVisible();

  await finishButton(page, "BG999ZZ").click();
  await pay(page, "Keš");
  await expect(notice(page, "Naplaćeno")).toBeVisible();
  await expect(checks(page)).toContainText("BG111AA");
});

test("after a lost answer nothing claims that it was not sent", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("b", 1, "BG222BB")];
  api.plan = ["lost"];
  await open(page);
  await correctButton(page, "BG222BB").click();
  await reasonField(page).fill("Platio kešom");
  await pay(page, "Keš");
  await expect(panel(page).getByRole("alert")).toHaveText(LOST);
  const maybe = "Prethodno slanje je možda zapisano. Proverite karticu.";

  // The PIN cannot be checked now.
  await panel(page).getByRole("button", { name: "Drugi radnik" }).click();
  await page.route("**/terminal/session", (route) => route.abort("internetdisconnected"));
  await circle(page, "Jovana").click();
  await enterPin(page, PIN);
  await expect(panel(page).getByRole("alert")).toHaveText(maybe);

  // And someone else changed the wash meanwhile.
  Object.assign(api.washes[0], { priceRsd: 900 });
  await page.clock.runFor(31_000);
  await expect(panel(page).getByRole("alert")).toContainText(maybe);
  await expect(panel(page)).not.toContainText(/nije poslato/i);
});

test("a removal dialog for an item resolved meanwhile does not come back", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("b", 1, "BG222BB")];
  api.plan = ["offline", "offline"];
  await open(page);
  const correct = async () => {
    await correctButton(page, "BG222BB").click();
    await reasonField(page).fill("Platio kešom");
    await pay(page, "Keš");
    await expect(panel(page).getByRole("alert")).toHaveText(LOST);
  };
  await correct();
  await closePanel(page);

  const confirm = page.getByRole("dialog", { name: "Ukloniti neposlato?" });
  await bar(page).getByRole("button", { name: /^Ukloni neposlato/ }).click();
  await expect(confirm).toBeVisible();
  // The server turns out to have it, and then it is changed back.
  Object.assign(api.washes[0], { paymentMethod: 0 });
  await page.clock.runFor(31_000);
  await expect(confirm).toHaveCount(0);
  await expect(bar(page)).toHaveCount(0);
  Object.assign(api.washes[0], { paymentMethod: 1 });
  await page.clock.runFor(31_000);
  await expect(card(page, "BG222BB")).toContainText("Kartica");

  // The same wash and kind again: the old dialog must stay gone.
  await correct();
  await expect(confirm).toHaveCount(0);
  await closePanel(page);
  await expect(confirm).toHaveCount(0);
  await expect(bar(page).getByRole("listitem")).toHaveCount(1);
});

test("a reopened item does not claim that it was never sent", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("a", 0, "BG111AA")];
  api.plan = ["offline", "offline"];
  await open(page);
  await finishButton(page, "BG111AA").click();
  await pay(page, "Keš");
  await expect(panel(page).getByRole("alert")).toHaveText(LOST);
  await closePanel(page);
  await start(page, "BG123AB");
  await expect(panel(page).getByRole("alert")).toHaveText(LOST);
  await reload(page);
  await page.route("**/terminal/session", (route) => route.abort("internetdisconnected"));

  for (const [plate, kind] of [
    ["BG111AA", "Naplata"],
    ["BG123AB", "Početak"],
  ]) {
    await pendingItem(page, plate, kind).click();
    await circle(page, "Jovana").click();
    await enterPin(page, PIN);
    await expect(panel(page).getByRole("alert")).toHaveText("Nema veze sa serverom. Unesite PIN ponovo.");
    // No "may be saved" warning on closing either.
    await closePanel(page);
  }
});

test("a completed wash shows who corrected it", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [
    wash("a", 1, "BG111AA", TODAY, { lastCorrection: { at: "2026-12-22T17:20:00Z", by: jovana } }),
    wash("b", 1, "BG222BB", TODAY, { lastCorrection: { at: "2026-12-23T08:05:00Z", by: null } }),
    // The field is null, or missing from an older backend.
    wash("c", 1, "BG333CC", TODAY, { lastCorrection: null }),
    wash("d", 1, "BG444DD"),
  ];
  await open(page);

  await expect(card(page, "BG111AA")).toContainText("Naplata: Marko PetrovićIspravka: Jovana, 18:20");
  await expect(card(page, "BG222BB")).toContainText("Ispravka: vlasnik, 09:05, 23. decembar 2026.");
  await expect(card(page, "BG333CC")).not.toContainText("Ispravka");
  await expect(card(page, "BG444DD")).not.toContainText("Ispravka");
});

test("a reopened correction of a changed wash does not say nothing was sent", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("b", 1, "BG222BB")];
  api.plan = ["offline"];
  await open(page);
  await correctButton(page, "BG222BB").click();
  await reasonField(page).fill("Platio kešom");
  await pay(page, "Keš");
  await expect(panel(page).getByRole("alert")).toHaveText(LOST);
  await closePanel(page);
  await correctButton(page, "BG222BB").click();

  Object.assign(api.washes[0], { priceRsd: 900 });
  await page.clock.runFor(31_000);
  await expect(panel(page).getByRole("alert")).toContainText("Pranje je u međuvremenu promenjeno.");
  await expect(panel(page)).not.toContainText(/nije poslato/i);
});

test("a request limit shows the server's reason, not a locked worker", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("a", 0, "BG111AA")];
  const reason = "Previše zahteva. Sačekajte pa pokušajte ponovo.";
  await page.route("**/terminal/session", (route) =>
    route.request().method() === "OPTIONS"
      ? route.fallback()
      : route.fulfill({ status: 429, headers: CORS, json: { error: reason, retryAfterSeconds: 30 } }),
  );
  await open(page);
  await finishButton(page, "BG111AA").click();
  await pay(page, "Keš");

  await expect(panel(page).getByRole("alert")).toHaveText(reason);
  await expect(panel(page)).not.toContainText(/zaključan|pogrešnih/i);
  await expect(page.getByTestId("lock-countdown")).toHaveText(/^0:(30|29)$/);
  await page.clock.runFor(31_000);
  await expect(panel(page).getByRole("button", { name: "1", exact: true })).toBeEnabled();
});

// The real SDK in a blank page: the running app has no DSN, so it records nothing.
test("a click leaves no plate or name in a Sentry breadcrumb", async ({ page }) => {
  const modules = path.join(__dirname, "../node_modules/.pnpm");
  const installed = (name: string) =>
    path.join(modules, readdirSync(modules).find((d) => d.startsWith(`${name}@`))!, "node_modules");
  const sdk = path.join(installed("@sentry+browser"), "@sentry");
  const vitals = path.join(installed("@sentry+browser-utils"), "web-vitals/dist/web-vitals.js");
  const files = {
    "@sentry/browser-utils": "browser-utils/build/esm/index.js",
    "@sentry/core": "core/build/esm/index.js",
    "@sentry/core/browser": "core/build/esm/browser.js",
    "@sentry/conventions/attributes": "conventions/dist/attributes.mjs",
    "@sentry/conventions/op": "conventions/dist/op.mjs",
  };
  const imports = {
    ...Object.fromEntries(Object.entries(files).map(([name, file]) => [name, `/sdk/${file}`])),
    "web-vitals": "/web-vitals.js",
  };
  await page.route("http://sentry.test/**", (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === "/") {
      return route.fulfill({
        contentType: "text/html",
        body: `<script type="importmap">${JSON.stringify({ imports })}</script>
          <button aria-label="Ukloni neposlato: BG123AB" title="Ana Anić">X</button>`,
      });
    }
    if (pathname === "/web-vitals.js") {
      return route.fulfill({ contentType: "text/javascript", body: readFileSync(vitals) });
    }
    let file = path.join(sdk, pathname.slice("/sdk/".length));
    if (!existsSync(file)) file = `${file}.js`;
    return route.fulfill({ contentType: "text/javascript", body: readFileSync(file) });
  });

  const breadcrumbsAfterClick = async (options: { dom: boolean }) => {
    await page.goto("http://sentry.test/");
    await page.evaluate(async (options) => {
      // The package index also pulls in replay and feedback; only these are needed.
      const browser = "/sdk/browser/build/npm/esm/prod";
      const modules = [`${browser}/sdk.js`, `${browser}/integrations/breadcrumbs.js`, "@sentry/core"];
      const [{ init }, { breadcrumbsIntegration }, core] = await Promise.all(modules.map((m) => import(m)));
      const state = window as unknown as { sent: string; report: () => Promise<void> };
      init({
        dsn: "http://key@sentry.test/1",
        integrations: [breadcrumbsIntegration(options)],
        beforeSend: (event: { breadcrumbs?: unknown }) => {
          state.sent = JSON.stringify(event.breadcrumbs ?? []);
          return null;
        },
      });
      state.report = async () => {
        core.captureException(new Error("boom"));
        await core.flush(2000);
      };
    }, options);
    await page.getByRole("button").click();
    await page.evaluate(() => (window as unknown as { report: () => Promise<void> }).report());
    await expect.poll(() => page.evaluate(() => (window as unknown as { sent?: string }).sent)).toBeDefined();
    return page.evaluate(() => (window as unknown as { sent: string }).sent);
  };

  // The control: with click breadcrumbs on, the label would go along.
  expect(await breadcrumbsAfterClick({ dom: true })).toContain("BG123AB");
  const sent = await breadcrumbsAfterClick(breadcrumbOptions);
  expect(sent).not.toContain("BG123AB");
  expect(sent).not.toContain("Ana");
  // And the app starts Sentry with these options.
  expect(readFileSync(path.join(__dirname, "../instrumentation-client.ts"), "utf8")).toContain(
    "integrations: [Sentry.breadcrumbsIntegration(breadcrumbOptions)]",
  );
});

async function expectAtLeast(targets: Locator, size: number) {
  const count = await targets.count();
  expect(count).toBeGreaterThan(0);
  for (let i = 0; i < count; i++) {
    const box = (await targets.nth(i).boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(size);
    expect(box.height).toBeGreaterThanOrEqual(size);
  }
}

const noHorizontalScroll = async (page: Page) =>
  expect(
    await page.evaluate(() =>
      Math.max(
        document.documentElement.scrollWidth - document.documentElement.clientWidth,
        ...[...document.querySelectorAll('[role="dialog"]')].map((d) => d.scrollWidth - d.clientWidth),
      ),
    ),
  ).toBeLessThanOrEqual(0);

const settle = (page: Page) => page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));

const inView = async (...targets: Locator[]) => {
  for (const target of targets) await expect(target).toBeInViewport({ ratio: 1 });
};

for (const size of SIZES) {
  test(`touch targets and what must be visible at ${size.width}x${size.height}`, async ({ page }) => {
    await page.setViewportSize(size);
    const api = await mockApi(page);
    api.reservations = [reservation("r1", "Ana Anić", "09")];
    api.washes = [wash("a", 0, "BG111AA"), wash("b", 1, "BG222BB")];
    api.plan = ["offline"];
    await open(page);
    await noHorizontalScroll(page);
    await expectAtLeast(page.locator("header button:visible, main button:visible"), 56);
    await expectAtLeast(finishButton(page, "BG111AA"), 64);
    // No label spills out of its button.
    const spilled = await page
      .locator("main button:visible")
      .evaluateAll((buttons) => buttons.filter((b) => b.scrollWidth > b.clientWidth).map((b) => b.textContent));
    expect(spilled).toEqual([]);

    await finishButton(page, "BG111AA").click();
    await expect(circles(page)).toHaveCount(2);
    await settle(page);
    const all = panel(page).locator("button:visible, input:visible");
    const alert = panel(page).getByRole("alert");
    await noHorizontalScroll(page);
    await expectAtLeast(all, 64);
    await expectAtLeast(circles(page), 72);
    await inView(circles(page).first(), circles(page).last(), method(page, "Keš"));
    await circle(page, "Jovana").click();
    await inView(alert);

    await priceButton(page).click();
    await expectAtLeast(priceKeys(page).getByRole("button"), 72);
    await inView(priceKey(page, "1"), priceKey(page, "Gotovo"));
    await typePrice(page, "1000");
    await method(page, "Keš").click();
    await reasonField(page).fill("Popust");
    await circle(page, "Jovana").click();
    const keys = panel(page).getByRole("button", { name: /^(\d|Obriši cifru)$/ });
    await expectAtLeast(keys, 72);
    await inView(keys.first(), keys.last(), reasonField(page));
    await enterPin(page, "0000");
    await inView(alert, keys.last());
    await enterPin(page, PIN);
    const retry = panel(page).getByRole("button", { name: "Pokušaj ponovo" });
    await inView(retry, alert);
    await noHorizontalScroll(page);
    await closePanel(page);
    await noHorizontalScroll(page);
    await expectAtLeast(bar(page).getByRole("button"), 64);

    await correctButton(page, "BG222BB").click();
    await expect(circles(page)).toHaveCount(2);
    await settle(page);
    await noHorizontalScroll(page);
    await expectAtLeast(all, 64);
    await inView(circles(page).last());
  });
}

test("design review screenshots", async ({ page }) => {
  test.setTimeout(180_000);
  const api = await mockApi(page);
  const data = () => {
    api.reservations = [
      reservation("r1", "Ana Anić", "09"),
      reservation("r2", "Ceca Cecić", "14"),
      reservation("r3", "Dejan Dejić", "08", 5),
    ];
    api.washes = [
      wash("a", 0, "BG111AA"),
      wash("d", 0, "BG444DD", YESTERDAY),
      wash("b", 1, "BG222BB"),
      wash("c", 2, "BG333CC", TODAY, { voidReason: "Pogrešan unos" }),
    ];
    api.plan = [];
    api.down = false;
  };
  data();
  await open(page);

  for (const theme of ["light", "dark"]) {
    for (const size of SIZES) {
      await page.setViewportSize(size);
      const shot = async (view: string) => {
        await settle(page);
        await page.screenshot({
          path: `${SCREENS}/finish-${view}-${theme}-${size.width}x${size.height}.png`,
          fullPage: view === "day" || view === "corrected",
        });
      };
      data();
      await page.evaluate(
        ([t, key]) => {
          localStorage.setItem("washbook_terminal_theme", t);
          localStorage.removeItem(key);
        },
        [theme, STORE],
      );
      await reload(page);
      await expect(page.locator("html")).toHaveAttribute("data-terminal-theme", theme);
      await shot("day");

      Object.assign(api.washes[2], { lastCorrection: { at: `${TODAY}T17:20:00Z`, by: jovana } });
      await page.clock.runFor(31_000);
      await expect(card(page, "BG222BB")).toContainText("Ispravka: Jovana");
      await shot("corrected");

      await column(page, "Zakazano").getByRole("button", { name: "Nije došao" }).click();
      await expect(panel(page)).toContainText("Klijent nije došao?");
      await shot("no-show-confirm");
      await panel(page).getByRole("button", { name: "Ne, zadrži" }).click();

      await finishButton(page, "BG111AA").click();
      await expect(circles(page)).toHaveCount(2);
      await shot("panel");
      await method(page, "Keš").click();
      await priceButton(page).click();
      await shot("keypad");
      await typePrice(page, "1200");
      await reasonField(page).fill("Stalni klijent");
      await reasonField(page).blur();
      await shot("lower-price");
      await circle(page, "Jovana").click();
      await enterPin(page, "73");
      await shot("pin");
      await panel(page).getByRole("button", { name: "Radnici", exact: true }).click();
      await circle(page, "Jovana").click();
      await enterPin(page, PIN);
      await expect(notice(page, "Naplaćeno")).toBeVisible();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await shot("success");

      await correctButton(page, "BG222BB").click();
      await method(page, "Keš").click();
      await reasonField(page).fill("Platio kešom");
      await reasonField(page).blur();
      await expect(circles(page)).toHaveCount(2);
      await shot("correction");
      Object.assign(api.washes[2], { priceRsd: 900 });
      await page.clock.runFor(31_000);
      await expect(panel(page).getByRole("alert")).toContainText("Pranje je u međuvremenu promenjeno.");
      await shot("changed");
      await closePanel(page);

      api.plan = ["offline"];
      await finishButton(page, "BG444DD").click();
      await pay(page, "Kartica");
      await expect(panel(page).getByRole("alert")).toHaveText(LOST);
      await closePanel(page);
      await expect(bar(page)).toBeVisible();
      await shot("pending-bar");
      api.down = true;
      await page.clock.runFor(31_000);
      await expect(page.getByRole("alert").filter({ hasText: "Nema veze sa serverom." })).toBeVisible();
      await shot("offline");
      api.down = false;

      // The server charged it differently meanwhile.
      Object.assign(api.washes[1], {
        status: 1,
        completedAt: `${TODAY}T10:58:00+01:00`,
        completedBy: marko,
        priceRsd: 1500,
        paymentMethod: 0,
      });
      await page.clock.runFor(31_000);
      await expect(checks(page)).toContainText("Vaš unos (ne važi)");
      await shot("conflict");
      await checks(page).getByRole("button", { name: "Provereno, zatvori" }).click();
      await expect(page.getByRole("dialog", { name: "Zatvoriti upozorenje?" })).toBeVisible();
      await shot("conflict-close");
      await page.getByRole("button", { name: "Ne, zadrži" }).click();
      Object.assign(api.washes[1], { status: 2 });
      await page.clock.runFor(31_000);
      await expect(checks(page)).toContainText("Stornirano");
      await shot("voided");
    }
  }
});
