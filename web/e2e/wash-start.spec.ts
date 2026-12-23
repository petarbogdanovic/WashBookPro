import type { APIRequestContext, Locator, Page } from "@playwright/test";
import { expect, test } from "./session-fixtures";
import { SLUG } from "./roles";

// Serial: all tests share the worker's rotating refresh token.
test.describe.configure({ mode: "serial" });

const TERMINAL = `/terminal/${SLUG}`;
const API = "http://localhost:8080";
const CORS = { "access-control-allow-origin": "http://localhost:3000" };
const SCREENS = "test-results/screens";
// Tuesday, 11:00 in Belgrade.
const NOW = "2026-12-22T11:00:00+01:00";
const TODAY = "2026-12-22";
const PIN = "7391";
const LOST = "Nema veze sa serverom. Podaci su sačuvani.";
const SIZES = [
  { width: 1280, height: 800 },
  { width: 800, height: 1280 },
];

test.use({ viewport: SIZES[0] });

const marko = { id: "w1", name: "Marko Petrović" };
const jovana = { id: "w2", name: "Jovana" };
const services = [
  { id: "s1", name: "Spoljašnje pranje", durationMinutes: 30, priceRsd: 800 },
  { id: "s2", name: "Kompletno pranje", durationMinutes: 45, priceRsd: 1500 },
  { id: "s3", name: "Dubinsko pranje sedišta", durationMinutes: 90, priceRsd: 3500 },
  { id: "s4", name: "Kombi — obično pranje", durationMinutes: 60, priceRsd: 1800 },
  { id: "s5", name: "Pranje motora", durationMinutes: 30, priceRsd: 1200 },
  { id: "s6", name: "Poliranje", durationMinutes: 120, priceRsd: 6000 },
];
const bay = { id: "b1", name: "Boks 1" };

type Json = Record<string, unknown>;

function reservation(id: string, status: number, name: string, plateNumber: string | null = null) {
  return {
    id,
    status,
    startsAt: `${TODAY}T09:00:00+01:00`,
    endsAt: `${TODAY}T09:45:00+01:00`,
    createdBy: 0,
    bay,
    service: services[1],
    customer: { id, name, phone: "+381601234567" },
    plateNumber,
  };
}

function wash(id: string, status: number, plateNumber: string, extra: Json = {}) {
  return {
    id,
    reservationId: null,
    plateNumber,
    status,
    startedAt: `${TODAY}T10:15:00+01:00`,
    completedAt: status === 1 ? `${TODAY}T10:50:00+01:00` : null,
    listPriceRsd: 1500,
    priceRsd: status === 1 ? 1500 : null,
    priceReason: null,
    paymentMethod: status === 1 ? 1 : null,
    voidedAt: status === 2 ? `${TODAY}T10:55:00+01:00` : null,
    voidReason: status === 2 ? "Pogrešan unos" : null,
    bay,
    service: { id: "s2", name: "Kompletno pranje" },
    startedBy: marko,
    completedBy: status === 1 ? marko : null,
    ...extra,
  };
}

// A stateful fake of the API.
async function mockApi(page: Page) {
  const api = {
    workers: [marko, jovana],
    reservations: [] as ReturnType<typeof reservation>[],
    washes: [] as ReturnType<typeof wash>[],
    sessions: [] as Json[],
    starts: [] as { body: Json; authorization: string }[],
    walkIns: [] as Json[],
    // What happens to the next POST /washes calls, in order.
    startPlan: [] as ("offline" | "lost" | 401 | 409)[],
  };
  const json = (body: unknown, status = 200) => ({ status, json: body as object, headers: CORS });

  await page.route("**/reservations?date=*", (route) => route.fulfill(json(api.reservations)));
  await page.route("**/services?tenantSlug=*", (route) => route.fulfill(json(services)));
  await page.route("**/bays/public?tenantSlug=*", (route) => route.fulfill(json([bay])));
  await page.route("**/terminal/workers", (route) => route.fulfill(json(api.workers)));
  await page.route("**/availability?*", (route) =>
    route.fulfill(
      json([{ startsAt: "2026-12-23T08:00:00Z", endsAt: "2026-12-23T08:30:00Z", bayId: bay.id, bayName: bay.name }]),
    ),
  );
  await page.route("**/reservations/walk-in", (route) => {
    if (route.request().method() === "OPTIONS") return route.fallback();
    api.walkIns.push(route.request().postDataJSON());
    return route.fulfill(json({ id: "new", status: 1 }, 201));
  });
  await page.route("**/terminal/session", (route) => {
    if (route.request().method() === "OPTIONS") return route.fallback();
    const body = route.request().postDataJSON();
    api.sessions.push(body);
    if (body.pin === "0000") return route.fulfill(json({ error: "Pogrešan PIN.", attemptsLeft: 4 }, 403));
    if (body.pin === "9999") return route.fulfill(json({ error: "Zaključano.", retryAfterSeconds: 90 }, 429));
    const worker = api.workers.find((w) => w.id === body.workerId)!;
    const token = `terminal-token-${api.sessions.length}`;
    return route.fulfill(json({ token, expiresAt: `${TODAY}T11:10:00+01:00`, worker }));
  });
  await page.route(/:8080\/washes(\?|$)/, (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fallback();
    if (request.method() === "GET") return route.fulfill(json(api.washes));

    const body = request.postDataJSON();
    const authorization = request.headers()["authorization"];
    api.starts.push({ body, authorization });
    const step = api.startPlan.shift();
    if (step === "offline") return route.abort("internetdisconnected");
    if (step === 401) return route.fulfill(json({ error: "Unauthorized" }, 401));
    if (step === 409) return route.fulfill(json({ error: "Pranje sa ovim ID-jem već postoji." }, 409));

    const existing = api.washes.find((w) => w.id === body.id);
    if (existing) return route.fulfill(json(existing));
    const worker = api.workers.find((w) => w.id === api.sessions.at(-1)!.workerId)!;
    const created = wash(body.id, 0, String(body.plateNumber).replace(/[\s-]/g, ""), {
      reservationId: body.reservationId,
      startedBy: worker,
    });
    api.washes.push(created);
    if (step === "lost") return route.abort("connectionreset");
    return route.fulfill(json(created, 201));
  });
  return api;
}

async function open(page: Page) {
  await page.clock.install({ time: new Date(NOW) });
  await page.goto(TERMINAL);
  await expect(page.getByTestId("day-content")).toBeVisible();
}

const entry = (page: Page) => page.getByRole("dialog");
const plateField = (page: Page) => page.getByLabel("Tablica");
const circle = (page: Page, name: string) => entry(page).getByRole("button", { name });
const circles = (page: Page) => page.getByRole("group", { name: "Radnici" }).getByRole("button");
const keypadKey = (page: Page, digit: string) => entry(page).getByRole("button", { name: digit, exact: true });
const dots = (page: Page, count: number) => page.getByRole("img", { name: `Uneto cifara: ${count}` });
const tile = (page: Page, group: "Usluga" | "Boks", name: string) =>
  page.getByRole("group", { name: group }).getByRole("button", { name });
const success = (page: Page) => page.getByRole("status").filter({ hasText: "Pranje je počelo" });
const column = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const retry = (page: Page) => entry(page).getByRole("button", { name: "Pokušaj ponovo" });
const startButton = (page: Page) => page.getByRole("button", { name: /Počni/ });

async function enterPin(page: Page, pin: string) {
  for (const digit of pin) await keypadKey(page, digit).click();
}

async function fillEntry(page: Page, plate: string) {
  await page.getByRole("button", { name: "+ Novo pranje" }).click();
  await plateField(page).fill(plate);
  await tile(page, "Usluga", "Kompletno pranje").click();
}

test.describe("real API", () => {
  const plates: string[] = [];
  let accountToken = "";

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const washesToday = async (request: APIRequestContext) => {
    const date = new Date().toLocaleDateString("en-CA", { timeZone: "Europe/Belgrade" });
    const response = await request.get(`${API}/washes?date=${date}`, { headers: auth(accountToken) });
    expect(response.ok()).toBeTruthy();
    return (await response.json()) as { id: string; plateNumber: string; status: number; listPriceRsd: number; startedBy: { name: string } }[];
  };

  // Also after a failure: no wash of this test may stay "in progress".
  test.afterEach(async ({ request }) => {
    if (plates.length === 0) return;
    const created = (await washesToday(request)).filter((w) => plates.includes(w.plateNumber) && w.status === 0);
    if (created.length === 0) return;
    const workers = await (await request.get(`${API}/terminal/workers`, { headers: auth(accountToken) })).json();
    const workerId = workers.find((w: { name: string }) => w.name === "Marko").id;
    const session = await request.post(`${API}/terminal/session`, {
      headers: auth(accountToken),
      data: { workerId, pin: "1111" },
    });
    const { token } = await session.json();
    for (const w of created) {
      const done = await request.post(`${API}/washes/${w.id}/complete`, {
        headers: auth(token),
        data: { paymentMethod: 0, priceRsd: w.listPriceRsd },
      });
      expect(done.status()).toBe(200);
    }
  });

  test("two workers on one tablet each start a wash under their own name", async ({ page, request }) => {
    await page.goto(TERMINAL);
    await expect(page.getByTestId("day-content")).toBeVisible();
    accountToken = (await page.evaluate(() => localStorage.getItem("washbook_access_token")))!;

    const stamp = Date.now().toString(36).toUpperCase().slice(-6);
    const starts = [
      { name: "Marko", pin: "1111", plate: `E2M${stamp}` },
      { name: "Jovana", pin: "2222", plate: `E2J${stamp}` },
    ];
    for (const { name, pin, plate } of starts) {
      plates.push(plate);
      await page.getByRole("button", { name: "+ Novo pranje" }).click();
      await plateField(page).fill(plate.toLowerCase());
      await page.getByRole("group", { name: "Usluga" }).getByRole("button").first().click();
      const bays = page.getByRole("group", { name: "Boks" }).getByRole("button");
      await bays.first().click();
      await circle(page, name).click();
      await enterPin(page, pin);
      await expect(success(page)).toContainText(plate);
      await expect(success(page)).toContainText(name);
      await expect(entry(page)).toBeHidden();
      const card = column(page, "U toku").getByRole("article").filter({ hasText: plate });
      await expect(card).toContainText(`Radnik: ${name}`);
    }

    const saved = await washesToday(request);
    for (const { name, plate } of starts) {
      const mine = saved.filter((w) => w.plateNumber === plate);
      expect(mine).toHaveLength(1);
      expect(mine[0].startedBy.name).toBe(name);
      expect(mine[0].status).toBe(0);
    }
  });
});

test("only active workers have a circle, with name and initials", async ({ page }) => {
  await mockApi(page);
  const paths: string[] = [];
  page.on("request", (r) => paths.push(new URL(r.url()).pathname));
  await open(page);
  await page.getByRole("button", { name: "+ Novo pranje" }).click();

  await expect(circles(page)).toHaveText(["MPMarko Petrović", "JJovana"]);
  // The owner's list, which has disabled workers too, is never used.
  expect(paths).not.toContain("/workers");
});

test("without workers the entry says where to add them", async ({ page }) => {
  const api = await mockApi(page);
  api.workers = [];
  await open(page);
  await page.getByRole("button", { name: "+ Novo pranje" }).click();

  await expect(entry(page)).toContainText("Vlasnik ih dodaje na stranici „Radnici“.");
});

test("a load error in the entry is shown and can be retried", async ({ page }) => {
  await mockApi(page);
  let fail = true;
  await page.route("**/terminal/workers", (route) =>
    fail ? route.fulfill({ status: 500, headers: CORS }) : route.fallback(),
  );
  await open(page);
  await page.getByRole("button", { name: "+ Novo pranje" }).click();

  await expect(entry(page).getByText("Greška pri učitavanju podataka.")).toBeVisible();
  fail = false;
  await retry(page).click();
  await expect(circles(page)).toHaveCount(2);
});

test("the plate is upper case, Latin only, and the data is required", async ({ page }) => {
  const api = await mockApi(page);
  await open(page);
  await page.getByRole("button", { name: "+ Novo pranje" }).click();

  await expect(plateField(page)).toBeFocused();
  await expect(plateField(page)).toHaveAttribute("autocapitalize", "characters");
  await expect(plateField(page)).toHaveAttribute("autocorrect", "off");
  // The only bay is preselected.
  await expect(tile(page, "Boks", "Boks 1")).toHaveAttribute("aria-pressed", "true");

  await circle(page, "Jovana").click();
  await expect(entry(page).getByRole("alert")).toHaveText("Unesite tablicu.");

  await plateField(page).pressSequentially("bg 1");
  await plateField(page).press("Home");
  await plateField(page).pressSequentially("š");
  await plateField(page).pressSequentially("a");
  // Upper case while typing, without the cursor jumping to the end.
  await expect(plateField(page)).toHaveValue("ŠABG 1");

  await plateField(page).fill("БГ123");
  await expect(entry(page).getByText("Unesite tablicu latinicom.")).toBeVisible();

  await plateField(page).fill("bg 123-ab");
  await circle(page, "Jovana").click();
  await expect(entry(page).getByRole("alert")).toHaveText("Izaberite uslugu.");
  await expect(dots(page, 0)).toBeHidden();
  expect(api.sessions).toHaveLength(0);
});

test("a wrong PIN shows the attempts left and clears the dots", async ({ page }) => {
  const api = await mockApi(page);
  await open(page);
  await fillEntry(page, "BG123AB");
  await circle(page, "Jovana").click();

  await enterPin(page, "00");
  await expect(dots(page, 2)).toBeVisible();
  await entry(page).getByRole("button", { name: "Obriši cifru" }).click();
  await expect(dots(page, 1)).toBeVisible();
  await enterPin(page, "000");

  await expect(entry(page).getByRole("alert")).toHaveText("Pogrešan PIN. Preostalo pokušaja: 4.");
  await expect(dots(page, 0)).toBeVisible();
  expect(api.sessions).toEqual([{ workerId: "w2", pin: "0000" }]);
  expect(api.starts).toHaveLength(0);

  await entry(page).getByRole("button", { name: "Radnici", exact: true }).click();
  await expect(circles(page)).toHaveCount(2);
  await expect(plateField(page)).toHaveValue("BG123AB");
});

test("a locked worker sees a countdown", async ({ page }) => {
  await mockApi(page);
  await open(page);
  await fillEntry(page, "BG123AB");
  await circle(page, "Jovana").click();
  await enterPin(page, "9999");

  const countdown = page.getByTestId("lock-countdown");
  await expect(countdown).toHaveText(/^1:(30|29)$/);
  await expect(keypadKey(page, "1")).toBeDisabled();

  // Only this worker is locked, and going back keeps the lock.
  await entry(page).getByRole("button", { name: "Radnici", exact: true }).click();
  await circle(page, "Marko").click();
  await expect(keypadKey(page, "1")).toBeEnabled();
  await entry(page).getByRole("button", { name: "Radnici", exact: true }).click();
  await circle(page, "Jovana").click();
  await expect(keypadKey(page, "1")).toBeDisabled();

  await page.clock.runFor(30_000);
  await expect(countdown).toHaveText(/^(1:00|0:5\d)$/);
  await page.clock.runFor(61_000);
  await expect(countdown).toBeHidden();
  await expect(keypadKey(page, "1")).toBeEnabled();
});

test("an hour of lock stays readable, also after sleep and reload", async ({ page }) => {
  await mockApi(page);
  let left = 3600;
  await page.route("**/terminal/session", (route) =>
    route.request().method() === "OPTIONS"
      ? route.fallback()
      : route.fulfill({
          status: 429,
          headers: CORS,
          json: {
            error: "Previše pogrešnih pokušaja. Sačekajte pa pokušajte ponovo.",
            retryAfterSeconds: left,
            locked: true,
          },
        }),
  );
  await open(page);
  const lockOut = async () => {
    await fillEntry(page, "BG123AB");
    await circle(page, "Jovana").click();
    await enterPin(page, PIN);
  };
  const countdown = page.getByTestId("lock-countdown");

  // In both themes and orientations the keypad stays where it was and on screen.
  for (const theme of ["light", "dark"]) {
    for (const size of SIZES) {
      await page.setViewportSize(size);
      await page.evaluate((t) => localStorage.setItem("washbook_terminal_theme", t), theme);
      await page.goto(TERMINAL);
      await expect(page.locator("html")).toHaveAttribute("data-terminal-theme", theme);
      await fillEntry(page, "BG123AB");
      await circle(page, "Jovana").click();
      await settle(page);
      const before = (await keypadKey(page, "1").boundingBox())!.y;
      await enterPin(page, PIN);
      await expect(countdown).toHaveText("još 60 min");
      await settle(page);
      expect(Math.abs((await keypadKey(page, "1").boundingBox())!.y - before)).toBeLessThanOrEqual(1);
      for (const last of [keypadKey(page, "0"), entry(page).getByRole("button", { name: "Obriši cifru" })]) {
        await expect(last).toBeInViewport({ ratio: 1 });
      }
      await page.screenshot({ path: `${SCREENS}/wash-pin-locked-${theme}-${size.width}x${size.height}.png` });
    }
  }
  await page.evaluate(() => localStorage.removeItem("washbook_terminal_theme"));
  await page.setViewportSize(SIZES[0]);
  await page.goto(TERMINAL);
  await lockOut();

  await expect(countdown).toHaveText("još 60 min");
  await expect(entry(page).getByRole("alert")).toHaveText(
    "Previše pogrešnih pokušaja. Sačekajte ili zatražite novi PIN od vlasnika.",
  );

  // A sleeping tablet: the time jumps, the timers fire only once and the idle
  // worker is signed out. Picked again, the circle still has the real time left.
  await page.clock.fastForward("35:00");
  await circle(page, "Jovana").click();
  await expect(countdown).toHaveText("još 25 min");
  await page.clock.fastForward("24:30");
  await circle(page, "Jovana").click();
  await expect(countdown).toHaveText(/^0:(30|2\d)$/);

  // After a reload the server says again how long is left.
  left = 900;
  await page.reload();
  await expect(page.getByTestId("day-content")).toBeVisible();
  await lockOut();
  await expect(countdown).toHaveText("još 15 min");

  // With a new PIN there is no need to wait.
  const newPin = entry(page).getByRole("button", { name: "Imam novi PIN" });
  expect((await newPin.boundingBox())!.height).toBeGreaterThanOrEqual(56);
  await newPin.click();
  await expect(countdown).toBeHidden();
  await expect(keypadKey(page, "1")).toBeEnabled();
});

// The text alone must not decide: only the `locked` field does.
test("a request limit does not offer a new PIN", async ({ page }) => {
  await mockApi(page);
  await page.route("**/terminal/session", (route) =>
    route.request().method() === "OPTIONS"
      ? route.fallback()
      : route.fulfill({
          status: 429,
          headers: CORS,
          json: { error: "Previše pokušaja. Pokušajte ponovo za nekoliko minuta.", retryAfterSeconds: 30 },
        }),
  );
  await open(page);
  await fillEntry(page, "BG123AB");
  await circle(page, "Jovana").click();
  await enterPin(page, PIN);

  await expect(page.getByTestId("lock-countdown")).toBeVisible();
  await expect(entry(page).getByRole("button", { name: "Imam novi PIN" })).toHaveCount(0);
});

test("a 429 without the locked field does not offer a new PIN, whatever it says", async ({ page }) => {
  await mockApi(page);
  await open(page);
  await fillEntry(page, "BG123AB");
  await circle(page, "Jovana").click();
  // The shared fake answers "Zaključano." without `locked`.
  await enterPin(page, "9999");

  await expect(page.getByTestId("lock-countdown")).toBeVisible();
  await expect(entry(page).getByRole("button", { name: "Imam novi PIN" })).toHaveCount(0);
  await expect(entry(page)).not.toContainText("zatražite novi PIN");
});

test("a start from a reservation is filled in, and the service is only shown", async ({ page }) => {
  const api = await mockApi(page);
  api.reservations = [reservation("r1", 1, "Ana Anić", "NS456CD")];
  await open(page);
  await startButton(page).click();

  await expect(entry(page)).toContainText("Ana Anić");
  await expect(plateField(page)).toHaveValue("NS456CD");
  await expect(plateField(page)).not.toBeFocused();
  await expect(page.getByTestId("reserved-service")).toHaveText("Kompletno pranje1.500 RSD");
  await expect(page.getByRole("group", { name: "Usluga" }).getByRole("button")).toHaveCount(0);
  await expect(tile(page, "Boks", "Boks 1")).toHaveAttribute("aria-pressed", "true");
  await circle(page, "Jovana").click();
  await enterPin(page, PIN);

  await expect(success(page)).toContainText("NS456CD");
  expect(api.starts[0].body).toMatchObject({ reservationId: "r1", serviceId: "s2", bayId: "b1", plateNumber: "NS456CD" });
});

test("a reservation without a plate asks for it", async ({ page }) => {
  const api = await mockApi(page);
  api.reservations = [reservation("r1", 1, "Ana Anić")];
  await open(page);
  await startButton(page).click();

  await expect(plateField(page)).toHaveValue("");
  await expect(plateField(page)).toBeFocused();
  await plateField(page).fill("NI789EF");
  await circle(page, "Jovana").click();
  await enterPin(page, PIN);

  await expect(success(page)).toBeVisible();
  expect(api.starts[0].body).toMatchObject({ reservationId: "r1", plateNumber: "NI789EF" });
});

test("a Cyrillic plate from a reservation must be corrected", async ({ page }) => {
  const api = await mockApi(page);
  api.reservations = [reservation("r1", 1, "Ana Anić", "НС123")];
  await open(page);
  await startButton(page).click();

  await expect(plateField(page)).toHaveValue("НС123");
  await expect(entry(page).getByText("Unesite tablicu latinicom.")).toBeVisible();
  await circle(page, "Jovana").click();
  await expect(dots(page, 0)).toBeHidden();

  await plateField(page).fill("ns123");
  await circle(page, "Jovana").click();
  await enterPin(page, PIN);
  await expect(success(page)).toContainText("NS123");
  expect(api.starts).toHaveLength(1);
});

test("after a network error the retry sends the same id without a new PIN", async ({ page }) => {
  const api = await mockApi(page);
  api.startPlan = ["offline"];
  await open(page);
  await fillEntry(page, "BG123AB");
  await circle(page, "Jovana").click();
  await enterPin(page, PIN);

  await expect(entry(page).getByRole("alert")).toHaveText(LOST);
  await expect(plateField(page)).toHaveValue("BG123AB");
  await retry(page).click();

  await expect(success(page)).toContainText("BG123AB");
  expect(api.sessions).toHaveLength(1);
  expect(api.starts).toHaveLength(2);
  expect(api.starts[1]).toEqual(api.starts[0]);
});

test("a change after a network error drops the token and keeps the id", async ({ page }) => {
  const api = await mockApi(page);
  api.startPlan = ["offline", 409];
  await open(page);
  await fillEntry(page, "BG123AB");
  await circle(page, "Jovana").click();
  await enterPin(page, PIN);
  await expect(retry(page)).toBeVisible();

  await plateField(page).fill("BG999XX");
  await expect(retry(page)).toBeHidden();
  await enterPin(page, PIN);

  await expect(entry(page)).toContainText("Pranje sa ovim ID-jem već postoji.");
  await expect(entry(page)).toContainText("Prethodno slanje je možda već zapisano.");
  expect(api.sessions).toHaveLength(2);
  expect(api.starts[1].body.id).toBe(api.starts[0].body.id);
  expect(api.starts[1].authorization).not.toBe(api.starts[0].authorization);
  await entry(page).getByRole("button", { name: "Zatvori i proveri" }).click();
  await expect(entry(page)).toBeHidden();
});

test("a repeat by another worker says whose wash it is, until closed", async ({ page }) => {
  const api = await mockApi(page);
  api.startPlan = ["lost"];
  await open(page);
  await fillEntry(page, "BG123AB");
  await circle(page, marko.name).click();
  await enterPin(page, PIN);
  await entry(page).getByRole("button", { name: "Drugi radnik" }).click();
  await circle(page, "Jovana").click();
  await enterPin(page, PIN);

  const message = page.getByRole("alert").filter({ hasText: `Ovo pranje je već zapisano na ime ${marko.name}.` });
  await expect(message).toContainText("BG123AB");
  await expect(success(page)).toHaveCount(0);
  await expect(column(page, "U toku").getByRole("article")).toHaveCount(1);
  expect(api.starts[1].body.id).toBe(api.starts[0].body.id);
  await page.clock.runFor(60_000);
  await expect(message).toBeVisible();
  await message.getByRole("button", { name: "Zatvori poruku" }).click();
  await expect(message).toBeHidden();
});

test("closing an entry with an unknown outcome asks first", async ({ page }) => {
  const api = await mockApi(page);
  api.startPlan = ["offline"];
  await open(page);
  await fillEntry(page, "BG123AB");
  await circle(page, "Jovana").click();
  await enterPin(page, PIN);
  await expect(retry(page)).toBeVisible();

  const confirm = page.getByRole("dialog", { name: "Zatvoriti unos?" });
  await entry(page).getByRole("button", { name: "Zatvori" }).click();
  await expect(confirm).toContainText("Pranje je možda već zapisano. Proverite kolonu U toku.");
  await confirm.getByRole("button", { name: "Nazad na unos" }).click();
  await expect(confirm).toBeHidden();
  await expect(plateField(page)).toHaveValue("BG123AB");
  await expect(retry(page)).toBeVisible();

  await page.keyboard.press("Escape");
  await confirm.getByRole("button", { name: "Zatvori" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("closing an entry that was never sent does not ask", async ({ page }) => {
  await mockApi(page);
  await open(page);
  await fillEntry(page, "BG123AB");
  await entry(page).getByRole("button", { name: "Zatvori" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("a hanging token refresh does not hang the entry, and is not aborted", async ({ page }) => {
  await mockApi(page);
  await page.route("**/terminal/session", (route) =>
    route.request().method() === "OPTIONS" ? route.fallback() : route.fulfill({ status: 401, headers: CORS }),
  );
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/auth/refresh", async (route) => {
    await held;
    await route.fulfill({
      headers: { ...CORS, "x-faked": "1" },
      json: { accessToken: "late-access", refreshToken: "late-refresh" },
    });
  });
  await open(page);
  await fillEntry(page, "BG123AB");
  await circle(page, "Jovana").click();
  await enterPin(page, PIN);

  // The limit is 10 real seconds.
  await expect(entry(page).getByRole("alert")).toHaveText("Nije poslato: nema veze sa serverom. Unesite PIN ponovo.", {
    timeout: 15_000,
  });
  await expect(keypadKey(page, "1")).toBeEnabled();
  release();
  // The late answer still stores the rotated token.
  await expect.poll(() => page.evaluate(() => localStorage.getItem("washbook_refresh_token"))).toBe("late-refresh");
});

test("a lost answer and a repeat show one wash", async ({ page }) => {
  const api = await mockApi(page);
  api.startPlan = ["lost"];
  await open(page);
  await fillEntry(page, "BG123AB");
  await circle(page, "Jovana").click();
  await enterPin(page, PIN);
  await retry(page).click();

  await expect(success(page)).toBeVisible();
  await expect(column(page, "U toku").getByRole("article")).toHaveCount(1);
  expect(api.starts[1].body.id).toBe(api.starts[0].body.id);
});

test("every new entry has its own id, also without crypto.randomUUID", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(crypto, "randomUUID", { value: undefined }));
  const api = await mockApi(page);
  await open(page);
  for (const plate of ["BG111AA", "BG222BB"]) {
    await fillEntry(page, plate);
    await circle(page, "Jovana").click();
    await enterPin(page, PIN);
    await expect(success(page)).toContainText(plate);
  }
  const ids = api.starts.map((s) => String(s.body.id));
  for (const id of ids) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(ids[0]).not.toBe(ids[1]);
});

test("a 401 on the terminal token asks for the PIN, never using the account token", async ({ page }) => {
  const api = await mockApi(page);
  api.startPlan = [401];
  let refreshes = 0;
  page.on("request", (r) => {
    if (r.url().endsWith("/auth/refresh")) refreshes++;
  });
  await open(page);
  await fillEntry(page, "BG123AB");
  await circle(page, "Jovana").click();
  await enterPin(page, PIN);

  await expect(entry(page).getByRole("alert")).toHaveText("Prijava je istekla. Unesite PIN ponovo.");
  await expect(dots(page, 0)).toBeVisible();
  expect(api.starts).toHaveLength(1);

  await enterPin(page, PIN);
  await expect(success(page)).toBeVisible();
  expect(api.starts.map((s) => s.authorization)).toEqual(["Bearer terminal-token-1", "Bearer terminal-token-2"]);
  expect(refreshes).toBe(0);
});

test("two idle minutes sign the worker out and keep the data", async ({ page }) => {
  const api = await mockApi(page);
  api.startPlan = ["offline"];
  await open(page);
  await fillEntry(page, "BG123AB");

  // A half typed PIN is dropped.
  await circle(page, "Jovana").click();
  await enterPin(page, "73");
  await page.clock.runFor(121_000);
  await expect(circles(page)).toHaveCount(2);
  await expect(entry(page).getByRole("alert")).toContainText("zbog mirovanja");
  await circle(page, "Jovana").click();
  await expect(dots(page, 0)).toBeVisible();

  // And so is the token that waits for a retry.
  await enterPin(page, PIN);
  await expect(retry(page)).toBeVisible();
  await page.clock.runFor(100_000);
  await expect(retry(page)).toBeVisible();
  await page.clock.runFor(21_000);
  await expect(retry(page)).toBeHidden();
  await expect(circles(page)).toHaveCount(2);
  await expect(plateField(page)).toHaveValue("BG123AB");
  await expect(tile(page, "Usluga", "Kompletno pranje")).toHaveAttribute("aria-pressed", "true");
  await expect(tile(page, "Boks", "Boks 1")).toHaveAttribute("aria-pressed", "true");

  await circle(page, "Jovana").click();
  await enterPin(page, PIN);
  await expect(success(page)).toBeVisible();
  expect(api.sessions).toHaveLength(2);
  expect(api.starts[1].body.id).toBe(api.starts[0].body.id);
});

test("neither the token nor the PIN is ever stored", async ({ page, context }) => {
  const api = await mockApi(page);
  api.startPlan = ["offline"];
  await open(page);
  await fillEntry(page, "BG123AB");
  await circle(page, "Jovana").click();
  await enterPin(page, PIN);
  await expect(retry(page)).toBeVisible();

  const stored = async () =>
    JSON.stringify([
      await page.evaluate(() => [{ ...localStorage }, { ...sessionStorage }, document.cookie, location.href]),
      await context.cookies(),
    ]);
  expect(await stored()).not.toContain("terminal-token");
  expect(await stored()).not.toContain(PIN);
  await retry(page).click();
  await expect(success(page)).toBeVisible();
  expect(await stored()).not.toContain("terminal-token");
});

test("washes and reservations: each car shown once, in the right column", async ({ page }) => {
  const api = await mockApi(page);
  api.reservations = [
    reservation("r1", 2, "Ana Anić"),
    reservation("r2", 3, "Boban Bobić"),
    reservation("r3", 1, "Ceca Cecić"),
    reservation("r4", 2, "Stara Uradi"),
    reservation("r5", 3, "Stari Gotov"),
  ];
  api.washes = [
    wash("a", 0, "BG111AA", { reservationId: "r1" }),
    wash("b", 1, "BG222BB", { reservationId: "r2" }),
    wash("c", 2, "BG333CC", { reservationId: "r3" }),
    wash("d", 0, "BG444DD", { startedAt: "2026-12-21T17:30:00+01:00" }),
  ];
  await open(page);

  const running = column(page, "U toku").getByRole("article");
  await expect(running).toHaveCount(3);
  await expect(running.filter({ hasText: "BG111AA" })).toContainText("Ana Anić");
  await expect(running.filter({ hasText: "BG111AA" })).toContainText("Početak 10:15");
  await expect(running.filter({ hasText: "BG111AA" })).toContainText("Radnik: Marko Petrović");
  await expect(running.filter({ hasText: "BG444DD" })).toContainText("Početak 17:30, 21. decembar 2026.");
  await expect(running.filter({ hasText: "Stara Uradi" })).toHaveCount(1);
  // A wash in progress can only be finished; a reservation in progress has no action.
  await expect(running.getByRole("button")).toHaveText(Array(2).fill(["Gotovo i naplaćeno", "+ Dodaj uslugu"]).flat());
  await expect(running.filter({ hasText: "Stara Uradi" }).getByRole("button")).toHaveCount(0);

  const done = column(page, "Završeno").getByRole("article");
  await expect(done).toHaveCount(2);
  await expect(done.filter({ hasText: "BG222BB" })).toContainText("1.500 RSD · Kartica");
  await expect(done.filter({ hasText: "BG222BB" })).toContainText("Boban Bobić");
  await expect(done.filter({ hasText: "Stari Gotov" })).toHaveCount(1);

  const muted = column(page, "Otkazano / nije došao").getByRole("article");
  await expect(muted).toHaveCount(1);
  await expect(muted).toContainText("Stornirano");
  await expect(column(page, "Zakazano").getByRole("article")).toContainText("Ceca Cecić");
  for (const name of ["Ana Anić", "Boban Bobić"]) await expect(page.getByText(name)).toHaveCount(1);
});

test("a failed wash list is an error, not an empty day", async ({ page }) => {
  await mockApi(page);
  await page.route("**/washes?date=*", (route) => route.fulfill({ status: 500, headers: CORS }));
  await page.clock.install({ time: new Date(NOW) });
  await page.goto(TERMINAL);

  await expect(page.getByText("Greška pri učitavanju rezervacija.")).toBeVisible();
  await expect(page.getByText("Nema rezervacija za ovaj dan")).toBeHidden();
});

test("a phone reservation needs no email and takes the viewed day", async ({ page }) => {
  const api = await mockApi(page);
  await open(page);
  await page.getByRole("button", { name: "Sledeći dan" }).click();
  await page.getByRole("button", { name: "Zakaži termin" }).click();
  const dialog = page.locator("div.fixed").filter({ hasText: "Zakaži termin" });
  await dialog.locator('[name="customerName"]').fill("Petar Perić");
  await dialog.locator('[name="customerPhone"]').fill("+381601112223");
  await expect(dialog.getByLabel("Datum")).toHaveText("sreda, 23. decembar 2026.");
  await dialog.getByRole("button", { name: "09:00 Boks 1" }).click();
  await dialog.getByRole("button", { name: "Kreiraj rezervaciju" }).click();

  await expect(page.getByRole("heading", { name: "Zakaži termin" })).toBeHidden();
  expect(api.walkIns).toHaveLength(1);
  expect(api.walkIns[0]).not.toHaveProperty("customerEmail");
  await expect(page.getByText(/walk-?in/i)).toHaveCount(0);
});

for (const size of SIZES) {
  test(`the phone reservation buttons are always visible at ${size.width}x${size.height}`, async ({ page }) => {
    await page.setViewportSize(size);
    await mockApi(page);
    await open(page);
    await page.getByRole("button", { name: "Zakaži termin" }).click();
    const submit = page.getByRole("button", { name: "Kreiraj rezervaciju" });
    await expect(page.getByRole("heading", { name: "Zakaži termin" })).toBeInViewport({ ratio: 1 });
    await expect(submit).toBeInViewport({ ratio: 1 });
    // And the message of a submit from the bottom of the form.
    await expect(page.getByTestId("free-slots")).toBeVisible();
    await page.getByText("Napomena").scrollIntoViewIfNeeded();
    await submit.click();
    await expect(page.getByText("Izaberite vreme.")).toBeInViewport({ ratio: 1 });
    await expect(submit).toBeInViewport({ ratio: 1 });
  });
}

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

const settle = (page: Page) =>
  page.evaluate(() => Promise.allSettled(document.getAnimations().map((a) => a.finished)));

for (const size of SIZES) {
  const label = `${size.width}x${size.height}`;

  test(`touch targets and no horizontal scroll at ${label}`, async ({ page }) => {
    await page.setViewportSize(size);
    await mockApi(page);
    await open(page);
    await page.getByRole("button", { name: "+ Novo pranje" }).click();
    await expect(circles(page)).toHaveCount(2);
    await settle(page);

    await noHorizontalScroll(page);
    await expectAtLeast(entry(page).locator("button:visible, input:visible"), 64);
    await expectAtLeast(circles(page), 72);
    await fillPlateAndService(page);
    await circle(page, "Jovana").click();
    await noHorizontalScroll(page);
    await expectAtLeast(entry(page).getByRole("button", { name: /^(\d|Obriši cifru)$/ }), 72);
    await expectAtLeast(entry(page).locator("button:visible, input:visible"), 64);

    // Everything on one screen on the tablet held sideways or upright.
    if (size.width === 1280) {
      expect(await entry(page).evaluate((d) => d.scrollHeight - d.clientHeight)).toBeLessThanOrEqual(0);
    }
  });
}

async function fillPlateAndService(page: Page) {
  await plateField(page).fill("BG123AB");
  await tile(page, "Usluga", "Kompletno pranje").click();
}

test("design review screenshots", async ({ page }) => {
  test.setTimeout(180_000);
  const api = await mockApi(page);
  const data = () => {
    api.reservations = [reservation("r1", 1, "Ana Anić", "NS456CD"), reservation("r2", 3, "Boban Bobić")];
    api.washes = [
      wash("a", 0, "BG111AA"),
      wash("b", 1, "BG222BB", { reservationId: "r2" }),
      wash("c", 2, "BG333CC"),
    ];
  };
  data();
  await open(page);

  for (const theme of ["light", "dark"]) {
    for (const size of SIZES) {
      await page.setViewportSize(size);
      const shot = async (view: string) => {
        await settle(page);
        await page.screenshot({
          path: `${SCREENS}/wash-${view}-${theme}-${size.width}x${size.height}.png`,
          fullPage: view === "day",
        });
      };
      data();
      await page.evaluate((t) => localStorage.setItem("washbook_terminal_theme", t), theme);
      await page.goto(TERMINAL);
      await expect(page.locator("html")).toHaveAttribute("data-terminal-theme", theme);
      await expect(column(page, "U toku").getByRole("article")).toHaveCount(1);
      await shot("day");

      await page.getByRole("button", { name: "+ Novo pranje" }).click();
      await expect(circles(page)).toHaveCount(2);
      await shot("entry");
      await fillPlateAndService(page);
      await plateField(page).blur();
      await shot("circles");
      await circle(page, "Jovana").click();
      await enterPin(page, "73");
      await shot("pin");
      await entry(page).getByRole("button", { name: "Radnici", exact: true }).click();
      await circle(page, "Jovana").click();
      await enterPin(page, "0000");
      await expect(entry(page).getByRole("alert")).toContainText("Preostalo pokušaja");
      await expect(dots(page, 0)).toBeVisible();
      await shot("pin-error");
      await enterPin(page, "9999");
      await expect(page.getByTestId("lock-countdown")).toBeVisible();
      await shot("locked");
      await entry(page).getByRole("button", { name: "Radnici", exact: true }).click();
      await circle(page, "Marko").click();
      await enterPin(page, PIN);
      await expect(success(page)).toBeVisible();
      await expect(entry(page)).toBeHidden();
      await shot("success");

      api.startPlan = ["lost"];
      await fillEntry(page, "BG123AB");
      await circle(page, marko.name).click();
      await enterPin(page, PIN);
      await expect(retry(page)).toBeVisible();
      await entry(page).getByRole("button", { name: "Zatvori" }).click();
      await expect(page.getByRole("dialog", { name: "Zatvoriti unos?" })).toBeVisible();
      await shot("close-confirm");
      await page.getByRole("button", { name: "Nazad na unos" }).click();
      await entry(page).getByRole("button", { name: "Drugi radnik" }).click();
      await circle(page, "Jovana").click();
      await enterPin(page, PIN);
      await expect(page.getByRole("alert").filter({ hasText: "već zapisano na ime" })).toBeVisible();
      await shot("other-worker");
    }
  }
});
