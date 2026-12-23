import type { Locator, Page, Route } from "@playwright/test";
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
const TAKEN = "Taj termin je zauzet, izaberite drugi.";
const SIZES = [
  { width: 1280, height: 800 },
  { width: 800, height: 1280 },
];

test.use({ viewport: SIZES[0] });

const services = [
  { id: "s1", name: "Spoljašnje pranje", durationMinutes: 30, priceRsd: 800 },
  { id: "s2", name: "Kompletno pranje", durationMinutes: 45, priceRsd: 1500 },
];
const bays = [
  { id: "b1", name: "Boks 1" },
  { id: "b2", name: "Boks 2" },
];

const slot = (date: string, time: string, bay = bays[0]) => ({
  startsAt: `${date}T${time}:00+01:00`,
  endsAt: `${date}T${time}:00+01:00`,
  bayId: bay.id,
  bayName: bay.name,
});

const json = (body: unknown, status = 200) => ({ status, json: body as object, headers: CORS });

// A sent booking as the day's list returns it.
const saved = (body: Record<string, unknown>) => ({
  id: "saved",
  status: 1,
  startsAt: body.startsAt,
  endsAt: body.startsAt,
  createdBy: 1,
  bay: bays.find((b) => b.id === body.bayId),
  service: services[0],
  customer: { id: "c", name: body.customerName, phone: body.customerPhone },
});

async function mockApi(page: Page) {
  const api = {
    // The free times of a request; "fail" answers 500.
    slots: (date: string, serviceId: string): ReturnType<typeof slot>[] | "fail" => [
      slot(date, serviceId === "s1" ? "12:00" : "13:00"),
      slot(date, "15:30", bays[1]),
    ],
    asked: [] as string[],
    walkIns: [] as Record<string, unknown>[],
    // "offline" answers nothing; "lost" saves the booking and answers nothing.
    walkInStatus: 201 as number | "offline" | "lost",
    // The day's reservations; "fail" answers 500.
    reservations: [] as object[] | "fail",
    dayLoads: 0,
    hold: null as Promise<void> | null,
  };

  await page.route("**/reservations?date=*", (route) => {
    api.dayLoads++;
    return route.fulfill(
      api.reservations === "fail" ? { status: 500, headers: CORS } : json(api.reservations),
    );
  });
  await page.route("**/washes?date=*", (route) => route.fulfill(json([])));
  await page.route("**/services?tenantSlug=*", (route) => route.fulfill(json(services)));
  await page.route("**/bays/public?tenantSlug=*", (route) => route.fulfill(json(bays)));
  await page.route("**/terminal/workers", (route) => route.fulfill(json([])));
  await page.route("**/availability?*", (route) => {
    const query = new URL(route.request().url()).searchParams;
    expect(query.get("tenantSlug")).toBe(SLUG);
    const [date, serviceId] = [query.get("date")!, query.get("serviceId")!];
    api.asked.push(`${date} ${serviceId}`);
    const answer = api.slots(date, serviceId);
    return route.fulfill(answer === "fail" ? { status: 500, headers: CORS } : json(answer));
  });
  await page.route("**/reservations/walk-in", async (route: Route) => {
    if (route.request().method() === "OPTIONS") return route.fallback();
    api.walkIns.push(route.request().postDataJSON());
    await api.hold;
    const status = api.walkInStatus;
    if (status === "lost") {
      api.reservations = [saved(api.walkIns.at(-1)!)];
      return route.abort("connectionreset");
    }
    if (status === "offline") return route.abort("internetdisconnected");
    if (status === 201) return route.fulfill(json({ id: "new", status: 1 }, 201));
    // The shapes the server really answers with, all in English.
    return route.fulfill(
      json(status === 400 ? { title: "One or more validation errors occurred." } : "The selected time slot is no longer available", status),
    );
  });
  return api;
}

const form = (page: Page) => page.locator("div.fixed").filter({ has: page.getByRole("heading", { name: "Zakaži termin" }) });
const heading = (page: Page) => page.getByRole("heading", { name: "Zakaži termin" });
const times = (page: Page) => form(page).getByTestId("free-slots").getByRole("button");
const time = (page: Page, name: string) => form(page).getByTestId("free-slots").getByRole("button", { name });
const submit = (page: Page) => form(page).getByRole("button", { name: "Kreiraj rezervaciju" });
const problem = (page: Page) => form(page).getByRole("alert");
const service = (page: Page) => form(page).getByLabel("Usluga");
const day = (page: Page) => form(page).getByLabel("Datum");
const otherTime = (page: Page) => form(page).getByRole("button", { name: "Drugo vreme" });
const chosenTime = (page: Page) => form(page).getByTestId("chosen-time");
const hour = (page: Page) => form(page).getByLabel("Sat");
const minute = (page: Page) => form(page).getByLabel("Minuti");
async function setTime(page: Page, value: string) {
  const [h, m] = value.split(":");
  await hour(page).selectOption(h);
  await minute(page).selectOption(m);
}
const bayButton = (page: Page, name: string) => form(page).getByRole("group", { name: "Boks" }).getByRole("button", { name });

async function openForm(page: Page) {
  await page.getByRole("button", { name: "Zakaži termin" }).click();
  await expect(heading(page)).toBeVisible();
}

async function open(page: Page) {
  await page.clock.install({ time: new Date(NOW) });
  await page.goto(TERMINAL);
  await expect(page.getByTestId("day-content")).toBeVisible();
  await openForm(page);
}

async function fillCustomer(page: Page) {
  await form(page).getByLabel("Ime i prezime").fill("Petar Perić");
  await form(page).getByLabel("Telefon").fill("+381601112223");
}

test("only the free times are offered, none chosen, and the bay comes with the time", async ({ page }) => {
  const api = await mockApi(page);
  await open(page);

  await expect(times(page)).toHaveText(["12:00 Boks 1", "15:30 Boks 2"]);
  await expect(form(page).locator('[aria-pressed="true"]')).toHaveCount(0);
  expect(api.asked).toContain(`${TODAY} s1`);
  // Service, date, time, then the customer.
  const order = [service(page), day(page), times(page).first(), form(page).getByLabel("Ime i prezime"), form(page).getByLabel("Telefon"), form(page).getByLabel("Email"), form(page).getByLabel("Napomena")];
  const tops = [];
  for (const field of order) tops.push((await field.boundingBox())!.y);
  expect(tops).toEqual([...tops].sort((a, b) => a - b));

  await time(page, "15:30 Boks 2").click();
  await expect(time(page, "15:30 Boks 2")).toHaveAttribute("aria-pressed", "true");
  await fillCustomer(page);
  await submit(page).click();

  await expect(heading(page)).toBeHidden();
  expect(api.walkIns).toEqual([
    {
      customerName: "Petar Perić",
      customerPhone: "+381601112223",
      serviceId: "s1",
      bayId: "b2",
      startsAt: "2026-12-22T14:30:00.000Z",
    },
  ]);
});

test("a new service or day reloads the times and forgets the chosen one", async ({ page }) => {
  const api = await mockApi(page);
  await open(page);

  await time(page, "12:00 Boks 1").click();
  await service(page).selectOption("s2");
  await expect(times(page)).toHaveText(["13:00 Boks 1", "15:30 Boks 2"]);
  await expect(form(page).locator('[aria-pressed="true"]')).toHaveCount(0);

  await time(page, "15:30 Boks 2").click();
  await day(page).click();
  const calendar = page.getByRole("dialog");
  await expect(calendar.getByRole("button", { name: /ponedeljak, 21\. decembar 2026/ })).toBeDisabled();
  await expect(calendar.getByRole("button", { name: /utorak, 22\. decembar 2026/ })).toBeEnabled();
  await calendar.getByRole("button", { name: /četvrtak, 24\. decembar 2026/ }).click();
  await expect(day(page)).toHaveText("četvrtak, 24. decembar 2026.");
  await expect(times(page)).toHaveCount(2);
  await expect(form(page).locator('[aria-pressed="true"]')).toHaveCount(0);
  expect(api.asked.at(-1)).toBe("2026-12-24 s2");
});

test("loading, a full day and an error each look different", async ({ page }) => {
  const api = await mockApi(page);
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/availability?*", async (route) => {
    await held;
    await route.fallback();
  });
  const empty = form(page).getByText("Nema slobodnih termina za ovaj dan.");
  const failed = form(page).getByText("Greška pri učitavanju termina.");
  const loading = form(page).getByText("Učitavanje termina...");

  await open(page);
  await expect(loading).toBeVisible();
  await expect(empty).toBeHidden();

  api.slots = () => "fail";
  release();
  await expect(failed).toBeVisible();
  await expect(empty).toBeHidden();
  await expect(loading).toBeHidden();

  api.slots = () => [];
  await form(page).getByRole("button", { name: "Pokušaj ponovo" }).click();
  await expect(empty).toHaveText("Nema slobodnih termina za ovaj dan. Izaberite drugi datum ili „Drugo vreme“.");
  await expect(failed).toBeHidden();
  await expect(otherTime(page)).toBeVisible();
});

test("a late answer for an earlier choice is ignored", async ({ page }) => {
  await mockApi(page);
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/availability?*serviceId=s1", async (route) => {
    await held;
    await route.fallback();
  });
  await open(page);
  await expect(form(page).getByText("Učitavanje termina...")).toBeVisible();

  await service(page).selectOption("s2");
  await expect(times(page).first()).toHaveText("13:00 Boks 1");
  const late = page.waitForResponse((r) => r.url().includes("serviceId=s1") && r.request().method() === "GET");
  release();
  await (await late).finished();
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

  await expect(times(page).first()).toHaveText("13:00 Boks 1");
});

test("another time takes its own bay, in 5-minute steps and not in the past", async ({ page }) => {
  const api = await mockApi(page);
  await open(page);
  await fillCustomer(page);

  await time(page, "12:00 Boks 1").click();
  await otherTime(page).click();
  await expect(form(page).getByTestId("free-slots")).toBeHidden();
  await expect(form(page).locator('input[type="time"]')).toHaveCount(0);
  await expect(hour(page).locator("option:not([disabled])")).toHaveCount(24);
  await expect(minute(page).locator("option:not([disabled])")).toHaveText(
    ["00", "05", "10", "15", "20", "25", "30", "35", "40", "45", "50", "55"],
  );
  await expect(hour(page)).toHaveValue("");
  await expect(minute(page)).toHaveValue("");
  await expect(chosenTime(page)).toHaveText("Izaberite vreme");

  await submit(page).click();
  await expect(problem(page)).toHaveText("Izaberite vreme.");
  await hour(page).selectOption("11");
  await submit(page).click();
  await expect(problem(page)).toHaveText("Izaberite vreme.");
  await minute(page).selectOption("15");
  await submit(page).click();
  await expect(problem(page)).toHaveText("Izaberite boks.");
  await bayButton(page, "Boks 2").click();
  await expect(chosenTime(page)).toHaveText("utorak, 22. decembar 2026. · 11:15 · Boks 2");
  await setTime(page, "10:55");
  await submit(page).click();
  await expect(problem(page)).toHaveText("To vreme je već prošlo.");
  expect(api.walkIns).toHaveLength(0);

  // In 15 minutes: earlier than the offered list starts.
  await setTime(page, "11:15");
  await submit(page).click();
  await expect(heading(page)).toBeHidden();
  expect(api.walkIns).toHaveLength(1);
  expect(api.walkIns[0]).toMatchObject({ bayId: "b2", startsAt: "2026-12-22T10:15:00.000Z" });
});

test("a taken time keeps what was typed and reloads the free times", async ({ page }) => {
  const api = await mockApi(page);
  api.walkInStatus = 409;
  await open(page);
  await service(page).selectOption("s2");
  await time(page, "13:00 Boks 1").click();
  await fillCustomer(page);
  await form(page).getByLabel("Email").fill("petar@example.com");
  await form(page).getByLabel("Napomena").fill("Crni golf");

  api.slots = (date) => [slot(date, "16:00")];
  const before = api.asked.length;
  await submit(page).click();

  await expect(problem(page)).toHaveText(TAKEN);
  await expect(times(page)).toHaveText(["16:00 Boks 1"]);
  await expect(form(page).locator('[aria-pressed="true"]')).toHaveCount(0);
  expect(api.asked.length).toBe(before + 1);
  await expect(service(page)).toHaveValue("s2");
  await expect(form(page).getByLabel("Ime i prezime")).toHaveValue("Petar Perić");
  await expect(form(page).getByLabel("Telefon")).toHaveValue("+381601112223");
  await expect(form(page).getByLabel("Email")).toHaveValue("petar@example.com");
  await expect(form(page).getByLabel("Napomena")).toHaveValue("Crni golf");

  // The same for another time.
  await otherTime(page).click();
  await setTime(page, "14:00");
  await bayButton(page, "Boks 1").click();
  await submit(page).click();
  await expect(problem(page)).toHaveText(TAKEN);
  await expect(hour(page)).toHaveValue("");
  await expect(minute(page)).toHaveValue("");
});

test("no answer of the server reaches the worker in English", async ({ page }) => {
  const api = await mockApi(page);
  await open(page);
  await time(page, "12:00 Boks 1").click();
  await fillCustomer(page);

  const answers = [
    [400, "Proverite unete podatke."],
    [403, "Prijava je istekla. Prijavite se ponovo."],
    [404, "Usluga ili boks više nisu dostupni. Zatvorite formu i otvorite je ponovo."],
    [500, "Rezervacija nije sačuvana. Pokušajte ponovo."],
    ["offline", "Nema veze sa serverom. Proverite da li je termin upisan, pa pokušajte ponovo."],
  ] as const;
  for (const [status, message] of answers) {
    api.walkInStatus = status;
    await submit(page).click();
    await expect(problem(page)).toHaveText(message);
    await expect(submit(page)).toBeEnabled();
  }
  await expect(time(page, "12:00 Boks 1")).toHaveAttribute("aria-pressed", "true");
});

test("missing fields are named and a double tap books once", async ({ page }) => {
  const api = await mockApi(page);
  let release!: () => void;
  api.hold = new Promise<void>((resolve) => (release = resolve));
  await open(page);
  await expect(times(page)).toHaveCount(2);

  await submit(page).click();
  await expect(problem(page)).toHaveText("Izaberite vreme.");
  await time(page, "12:00 Boks 1").click();
  await submit(page).click();
  await expect(problem(page)).toHaveText("Unesite ime i prezime.");
  await form(page).getByLabel("Ime i prezime").fill("Petar Perić");
  await form(page).getByLabel("Telefon").fill("   ");
  await submit(page).click();
  await expect(problem(page)).toHaveText("Unesite telefon.");
  await form(page).getByLabel("Telefon").fill("+381601112223");
  await form(page).getByLabel("Email").fill("petar@");
  await submit(page).click();
  await expect(problem(page)).toHaveText("Email adresa nije ispravna.");
  expect(api.walkIns).toHaveLength(0);

  await form(page).getByLabel("Email").fill("");
  await submit(page).dblclick();
  await expect(form(page).getByRole("button", { name: "Kreiranje..." })).toBeDisabled();
  await expect(form(page).getByRole("button", { name: "Otkaži" })).toBeDisabled();
  await expect(form(page).getByRole("button", { name: "Zatvori" })).toBeDisabled();
  release();
  await expect(heading(page)).toBeHidden();
  expect(api.walkIns).toHaveLength(1);
});

const LOST = "Nema veze sa serverom. Proverite da li je termin upisan, pa pokušajte ponovo.";
const NOT_CHECKED = "Nema veze sa serverom. Pokušajte ponovo.";

async function sendUnanswered(page: Page, api: Awaited<ReturnType<typeof mockApi>>, status: "lost" | "offline") {
  api.walkInStatus = status;
  await time(page, "12:00 Boks 1").click();
  await fillCustomer(page);
  await submit(page).click();
  await expect(problem(page)).toHaveText(LOST);
}

test("a booking saved without an answer is not sent twice", async ({ page }) => {
  const api = await mockApi(page);
  await open(page);
  await sendUnanswered(page, api, "lost");

  await submit(page).click();

  await expect(heading(page)).toBeHidden();
  await expect(page.getByText(TAKEN)).toHaveCount(0);
  expect(api.walkIns).toHaveLength(1);
});

const changes: [string, (page: Page) => Promise<unknown>][] = [
  ["time and bay", (page) => time(page, "15:30 Boks 2").click()],
  ["name", (page) => form(page).getByLabel("Ime i prezime").fill("Mika Mikić")],
  ["email", (page) => form(page).getByLabel("Email").fill("petar@example.com")],
  ["note", (page) => form(page).getByLabel("Napomena").fill("Crni golf")],
  [
    "service",
    async (page) => {
      await service(page).selectOption("s2");
      await time(page, "13:00 Boks 1").click();
    },
  ],
];

for (const [what, change] of changes) {
  test(`an earlier booking that was saved is named after a change of ${what}`, async ({ page }) => {
    const api = await mockApi(page);
    await open(page);
    await sendUnanswered(page, api, "lost");

    await change(page);
    await submit(page).click();

    await expect(problem(page).locator("p")).toHaveText([
      "Ranija rezervacija je već upisana:",
      "Petar Perić · Spoljašnje pranje · utorak, 22. decembar 2026. · 12:00 · Boks 1",
      "Izmene iz forme nisu sačuvane. Proverite je u listi termina.",
    ]);
    await expect(form(page).getByRole("button")).toHaveText(["U redu"]);
    expect(api.walkIns).toHaveLength(1);
    if (what === "time and bay") {
      await page.screenshot({ path: `${SCREENS}/phone-booking-already-saved-light-1280x800.png` });
    }

    const before = api.dayLoads;
    await form(page).getByRole("button", { name: "U redu" }).click();
    await expect(heading(page)).toBeHidden();
    await expect.poll(() => api.dayLoads).toBeGreaterThan(before);
    await expect(page.getByRole("article")).toHaveCount(1);
    expect(api.walkIns).toHaveLength(1);
  });
}

test("nothing is sent while the earlier attempt cannot be checked", async ({ page }) => {
  const api = await mockApi(page);
  await open(page);
  await sendUnanswered(page, api, "offline");

  api.reservations = "fail";
  await submit(page).click();
  await expect(problem(page)).toHaveText(NOT_CHECKED);
  expect(api.walkIns).toHaveLength(1);

  // It never arrived, so it is sent again.
  api.reservations = [];
  api.walkInStatus = 201;
  await submit(page).click();
  await expect(heading(page)).toBeHidden();
  expect(api.walkIns).toHaveLength(2);
});

test("a taken time after an unanswered attempt is the worker's own booking", async ({ page }) => {
  const api = await mockApi(page);
  await open(page);
  await sendUnanswered(page, api, "offline");

  // It lands between the check and the second send.
  await page.route("**/reservations/walk-in", (route) => {
    if (route.request().method() === "OPTIONS") return route.fallback();
    api.reservations = [saved(api.walkIns[0])];
    api.walkInStatus = 409;
    return route.fallback();
  });
  await submit(page).click();

  await expect(heading(page)).toBeHidden();
  await expect(page.getByText(TAKEN)).toHaveCount(0);
});

test("closing the form reloads the day", async ({ page }) => {
  const api = await mockApi(page);
  await open(page);
  await sendUnanswered(page, api, "lost");
  const before = api.dayLoads;

  await form(page).getByRole("button", { name: "Otkaži" }).click();

  await expect.poll(() => api.dayLoads).toBeGreaterThan(before);
  await expect(page.getByRole("article")).toHaveCount(1);
});

test("the chosen time stays in sight while the customer is typed in", async ({ page }) => {
  await mockApi(page);
  await open(page);
  await expect(chosenTime(page)).toHaveText("Izaberite vreme");

  await time(page, "15:30 Boks 2").click();
  await form(page).getByLabel("Napomena").fill("Crni golf");

  await expect(chosenTime(page)).toHaveText("utorak, 22. decembar 2026. · 15:30 · Boks 2");
  await expect(chosenTime(page)).toBeInViewport({ ratio: 1 });
});

test("a form left open over midnight moves to the new day", async ({ page }) => {
  const api = await mockApi(page);
  await page.clock.install({ time: new Date("2026-12-22T23:59:00+01:00") });
  await page.goto(TERMINAL);
  await expect(page.getByTestId("day-content")).toBeVisible();
  await openForm(page);
  await time(page, "12:00 Boks 1").click();

  await page.clock.runFor(70_000);

  await expect(day(page)).toHaveText("sreda, 23. decembar 2026.");
  await expect(chosenTime(page)).toHaveText("Izaberite vreme");
  await expect(form(page).locator('[aria-pressed="true"]')).toHaveCount(0);
  await expect.poll(() => api.asked.at(-1)).toBe("2026-12-23 s1");
});

async function expectFingerSized(targets: Locator) {
  const count = await targets.count();
  expect(count).toBeGreaterThan(0);
  for (let i = 0; i < count; i++) {
    const box = (await targets.nth(i).boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(56);
    expect(box.height).toBeGreaterThanOrEqual(56);
  }
}

test("screenshots and touch targets", async ({ page }) => {
  test.setTimeout(180_000);
  const api = await mockApi(page);
  const day1 = ["09:00", "09:45", "10:30", "11:45", "12:30", "13:15", "14:00", "14:45", "15:30", "16:15", "17:00"];
  const full = (date: string) => day1.map((t, i) => slot(date, t, bays[i % 2]));
  await page.clock.install({ time: new Date(NOW) });
  await page.goto(TERMINAL);

  for (const theme of ["light", "dark"]) {
    for (const size of SIZES) {
      await page.setViewportSize(size);
      const shot = async (name: string) => {
        await page.evaluate(() => Promise.allSettled(document.getAnimations().map((a) => a.finished)));
        await page.screenshot({ path: `${SCREENS}/phone-booking-${name}-${theme}-${size.width}x${size.height}.png` });
      };
      api.slots = full;
      api.walkInStatus = 409;
      await page.evaluate((t) => localStorage.setItem("washbook_terminal_theme", t), theme);
      await page.goto(TERMINAL);
      await expect(page.getByTestId("day-content")).toBeVisible();
      await openForm(page);
      await expect(times(page)).toHaveCount(day1.length);
      await expectFingerSized(form(page).locator("button:visible, select, input:visible"));
      await time(page, "12:30 Boks 1").click();
      await shot("times");

      await day(page).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await shot("calendar");
      await page.keyboard.press("Escape");

      await fillCustomer(page);
      await submit(page).click();
      await expect(problem(page)).toHaveText(TAKEN);
      await expect(times(page)).toHaveCount(day1.length);
      await form(page).getByLabel("Usluga").scrollIntoViewIfNeeded();
      await shot("taken");

      await otherTime(page).click();
      await setTime(page, "11:15");
      await bayButton(page, "Boks 1").click();
      await expectFingerSized(form(page).locator("button:visible, select, input:visible"));
      await shot("other-time");

      await form(page).getByRole("button", { name: "Slobodni termini" }).click();
      api.slots = () => [];
      await service(page).selectOption("s2");
      await expect(form(page).getByText("Nema slobodnih termina za ovaj dan.")).toBeVisible();
      await shot("no-times");

      api.slots = () => "fail";
      await service(page).selectOption("s1");
      await expect(form(page).getByText("Greška pri učitavanju termina.")).toBeVisible();
      await shot("load-error");
    }
  }
});

test("real API: a booked time is not offered again", async ({ page, request }) => {
  await page.goto(TERMINAL);
  await expect(page.getByTestId("day-content")).toBeVisible();
  const token = (await page.evaluate(() => localStorage.getItem("washbook_access_token")))!;

  // A day well ahead, away from anything booked by hand.
  const toFarDay = async () => {
    await day(page).click();
    const calendar = page.getByRole("dialog");
    await calendar.getByRole("button", { name: "Sledeći mesec" }).click();
    await calendar.getByRole("button", { name: "Sledeći mesec" }).click();
    await calendar.getByRole("button", { name: /, 17\. / }).click();
    await expect(calendar).toBeHidden();
  };
  let id: string | undefined;
  try {
    await openForm(page);
    await toFarDay();
    const first = times(page).first();
    await expect(first).toBeVisible();
    const taken = (await first.textContent())!;
    await first.click();
    await form(page).getByLabel("Ime i prezime").fill("E2E Telefon");
    await form(page).getByLabel("Telefon").fill("+381600000999");

    const created = page.waitForResponse((r) => r.url().endsWith("/reservations/walk-in") && r.request().method() === "POST");
    await submit(page).click();
    const response = await created;
    expect(response.status()).toBe(201);
    id = (await response.json()).id;
    await expect(heading(page)).toBeHidden();

    await openForm(page);
    await toFarDay();
    await expect(form(page).getByTestId("free-slots").or(form(page).getByText("Nema slobodnih termina za ovaj dan."))).toBeVisible();
    await expect(time(page, taken)).toHaveCount(0);
  } finally {
    if (id) {
      const cancelled = await request.delete(`${API}/reservations/${id}`, { headers: { Authorization: `Bearer ${token}` } });
      expect(cancelled.status()).toBe(204);
    }
  }
});
