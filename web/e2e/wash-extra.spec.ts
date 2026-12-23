import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./session-fixtures";
import { SLUG } from "./roles";

// Serial: all tests share the worker's rotating refresh token.
test.describe.configure({ mode: "serial" });

const TERMINAL = `/terminal/${SLUG}`;
const CORS = { "access-control-allow-origin": "http://localhost:3000" };
const SCREENS = "test-results/screens";
const STORE = `washbook_terminal_pending:${SLUG}`;
// Tuesday, 11:00 in Belgrade.
const NOW = "2026-12-22T11:00:00+01:00";
const TODAY = "2026-12-22";
const PIN = "7391";
const LOST = "Nema veze sa serverom. Podaci su sačuvani.";
const NEXT = "Sledeća rezervacija na ovom boksu je u 11:00.";
const SIZES = [
  { width: 1280, height: 800 },
  { width: 800, height: 1280 },
];

test.use({ viewport: SIZES[0] });

const marko = { id: "w1", name: "Marko Petrović" };
const jovana = { id: "w2", name: "Jovana" };
const full = { id: "s2", name: "Kompletno pranje", durationMinutes: 30, priceRsd: 1500 };
const wax = { id: "s7", name: "Vosak", durationMinutes: 20, priceRsd: 500 };
const engine = { id: "s5", name: "Pranje motora", durationMinutes: 30, priceRsd: 1200 };
const services = [full, wax, engine];
const bay = { id: "b1", name: "Boks 1" };

type Json = Record<string, unknown>;
type Step = "offline" | "lost" | 409;
interface Extra {
  id: string;
  service: { id: string; name: string };
  priceRsd: number;
  addedBy: typeof marko;
  addedAt: string;
}

const extra = (id: string, service = wax, addedBy = jovana): Extra => ({
  id,
  service: { id: service.id, name: service.name },
  priceRsd: service.priceRsd,
  addedBy,
  addedAt: `${TODAY}T10:30:00+01:00`,
});

function reservation(id: string, hour: string, name = "Ana Anić") {
  return {
    id,
    status: 1,
    startsAt: `${TODAY}T${hour}:00:00+01:00`,
    endsAt: `${TODAY}T${hour}:30:00+01:00`,
    createdBy: 0,
    bay,
    service: full,
    customer: { id, name, phone: "+381601234567" },
    plateNumber: "NS456CD" as string | null,
  };
}

function wash(id: string, status: number, plateNumber: string, more: Json = {}) {
  return {
    id,
    reservationId: null as string | null,
    plateNumber,
    status,
    startedAt: `${TODAY}T10:15:00+01:00`,
    completedAt: status === 1 ? `${TODAY}T10:50:00+01:00` : (null as string | null),
    listPriceRsd: 1500,
    priceRsd: status === 1 ? 1500 : (null as number | null),
    priceReason: null as string | null,
    paymentMethod: status === 1 ? 1 : (null as number | null),
    voidedAt: null,
    voidReason: null,
    bay,
    service: { id: full.id, name: full.name },
    startedBy: marko,
    completedBy: status === 1 ? marko : (null as typeof marko | null),
    extras: [] as Extra[],
    ...more,
  };
}

// A stateful fake of the API.
async function mockApi(page: Page) {
  const api = {
    services: [...services],
    reservations: [] as ReturnType<typeof reservation>[],
    washes: [] as ReturnType<typeof wash>[],
    sessions: [] as Json[],
    writes: [] as { path: string; body: Json }[],
    // What happens to the next writes, in order.
    plan: [] as Step[],
  };
  const json = (body: unknown, status = 200) => ({ status, json: body as object, headers: CORS });

  await page.route("**/reservations?date=*", (route) => route.fulfill(json(api.reservations)));
  await page.route("**/services?tenantSlug=*", (route) => route.fulfill(json(api.services)));
  await page.route("**/bays/public?tenantSlug=*", (route) => route.fulfill(json([bay])));
  await page.route("**/terminal/workers", (route) => route.fulfill(json([marko, jovana])));
  await page.route("**/terminal/session", (route) => {
    if (route.request().method() === "OPTIONS") return route.fallback();
    const body = route.request().postDataJSON();
    api.sessions.push(body);
    const worker = [marko, jovana].find((w) => w.id === body.workerId)!;
    return route.fulfill(json({ token: `terminal-token-${api.sessions.length}`, expiresAt: NOW, worker }));
  });
  await page.route(/:8080\/washes(\/[^?]*)?(\?.*)?$/, (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (request.method() === "OPTIONS") return route.fallback();
    if (request.method() === "GET") return route.fulfill(json(api.washes));

    const body = request.postDataJSON();
    api.writes.push({ path: pathname, body });
    const step = api.plan.shift();
    if (step === "offline") return route.abort("internetdisconnected");
    if (step === 409) return route.fulfill(json({ error: "Pranje više nije u toku." }, 409));

    const worker = [marko, jovana].find((w) => w.id === api.sessions.at(-1)!.workerId)!;
    const [, , id, action] = pathname.split("/");
    let result = api.washes.find((w) => w.id === (id ?? body.id));
    const add = (x: { id: string; serviceId: string }) => {
      if (result!.extras.some((e) => e.id === x.id)) return;
      const service = api.services.find((s) => s.id === x.serviceId)!;
      result!.extras.push(extra(x.id, service, worker));
      result!.listPriceRsd += service.priceRsd;
    };
    if (!id) {
      result = wash(body.id, 0, body.plateNumber, { reservationId: body.reservationId, startedBy: worker });
      api.washes.push(result);
    } else if (action === "extras") {
      add(body);
    } else if (result!.status === 0) {
      for (const x of body.extras ?? []) add(x);
      Object.assign(result!, {
        status: 1,
        completedAt: `${TODAY}T11:00:00+01:00`,
        completedBy: worker,
        priceRsd: body.priceRsd,
        paymentMethod: body.paymentMethod,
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
const card = (page: Page, plate: string) => page.getByRole("article").filter({ hasText: plate });
const addButton = (page: Page, plate: string) => card(page, plate).getByRole("button", { name: "+ Dodaj uslugu" });
const finishButton = (page: Page, plate: string) =>
  card(page, plate).getByRole("button", { name: "Gotovo i naplaćeno" });
const inPanelAdd = (page: Page) => panel(page).getByRole("button", { name: "+ Dodaj uslugu" });
const priceList = (page: Page) => page.getByRole("group", { name: "Cenovnik" });
const service = (page: Page, name: string) => priceList(page).getByRole("button", { name: new RegExp(`^${name}`) });
const remove = (page: Page, name: string) => panel(page).getByRole("button", { name: `Ukloni uslugu: ${name}` });
const circle = (page: Page, name: string) => panel(page).getByRole("button", { name });
const priceButton = (page: Page) => panel(page).getByRole("button", { name: /Promeni cenu/ });
const bar = (page: Page) => page.getByRole("region", { name: "Nije poslato" });
const circles = (page: Page) => page.getByRole("group", { name: "Radnici" }).getByRole("button");
const dots = (page: Page, count: number) => page.getByRole("img", { name: `Uneto cifara: ${count}` });
const checks = (page: Page) => page.getByRole("region", { name: /^Proverite/ });
const notice = (page: Page, title: string) => page.getByRole("status").filter({ hasText: title });
const stored = (page: Page) =>
  page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? '{"items":[]}').items as Json[], STORE);

async function enterPin(page: Page, pin: string) {
  for (const digit of pin) await panel(page).getByRole("button", { name: digit, exact: true }).click();
}

async function sign(page: Page, worker = "Jovana") {
  await circle(page, worker).click();
  await enterPin(page, PIN);
}

async function addFromCard(page: Page, plate: string, name: string) {
  await addButton(page, plate).click();
  await service(page, name).click();
  await sign(page);
}

async function pickInCharge(page: Page, name: string) {
  await inPanelAdd(page).click();
  await service(page, name).click();
}

async function closePanel(page: Page) {
  await panel(page).getByRole("button", { name: "Zatvori" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
}

test("a start from a reservation only shows the service, also an inactive one", async ({ page }) => {
  const api = await mockApi(page);
  api.services = [wax];
  api.reservations = [{ ...reservation("r1", "12"), plateNumber: null }];
  await open(page);
  await page.getByRole("button", { name: /Počni/ }).click();

  await expect(page.getByTestId("reserved-service")).toHaveText("Kompletno pranje1.500 RSD");
  await expect(panel(page).getByRole("group", { name: "Usluga" }).getByRole("button")).toHaveCount(0);
  await page.getByLabel("Tablica").fill("NI789EF");
  await sign(page);
  await expect(notice(page, "Pranje je počelo")).toContainText("NI789EF");
  expect(api.writes[0].body).toMatchObject({ reservationId: "r1", serviceId: "s2" });
});

test("an unsent start from a reservation is reopened with its service", async ({ page }) => {
  const api = await mockApi(page);
  api.reservations = [reservation("r1", "12")];
  api.plan = ["offline"];
  await open(page);
  await page.getByRole("button", { name: /Počni/ }).click();
  await sign(page);
  await expect(panel(page).getByRole("alert")).toHaveText(LOST);
  await reload(page);

  await bar(page).getByRole("button", { name: /^NS456CD/ }).click();
  await expect(page.getByTestId("reserved-service")).toContainText("Kompletno pranje");
  await sign(page);
  await expect(notice(page, "Pranje je počelo")).toBeVisible();
  expect(api.writes[1].body).toEqual(api.writes[0].body);
});

test("a service is added from the card with a PIN each time", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("a", 0, "BG111AA")];
  await open(page);
  await addButton(page, "BG111AA").click();

  await expect(service(page, "Vosak")).toContainText("500 RSD");
  await circle(page, "Jovana").click();
  await expect(panel(page).getByRole("alert")).toHaveText("Izaberite uslugu.");
  await service(page, "Vosak").click();
  await expect(panel(page)).toContainText("Ukupno sa izabranom uslugom: 2.000 RSD");
  await sign(page);

  await expect(notice(page, "Usluga je dodata")).toContainText("+ Vosak 500 RSD");
  await expect(notice(page, "Usluga je dodata")).toContainText("Dodato: Jovana");
  await expect(card(page, "BG111AA")).toContainText("Kompletno pranje+ Vosak 500 RSDDodato: JovanaUkupno: 2.000 RSD");
  expect(api.writes[0].path).toBe("/washes/a/extras");
  expect(api.writes[0].body).toMatchObject({ serviceId: "s7" });
  expect(api.writes[0].body.id).toMatch(/^[0-9a-f-]{36}$/);

  await addButton(page, "BG111AA").click();
  await service(page, "Pranje motora").click();
  await circle(page, "Jovana").click();
  // No session is left over from the first one.
  await expect(panel(page)).toContainText("Unesite PIN za dodavanje usluge");
  await enterPin(page, PIN);
  await expect(card(page, "BG111AA")).toContainText("Ukupno: 3.200 RSD");
  expect(api.sessions).toHaveLength(2);
  expect(await stored(page)).toEqual([]);
});

test("the charge panel adds and removes services, with one PIN for all", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("a", 0, "BG111AA")];
  await open(page);
  await finishButton(page, "BG111AA").click();

  await pickInCharge(page, "Vosak");
  await expect(priceButton(page)).toContainText("2.000 RSD");
  await pickInCharge(page, "Pranje motora");
  await expect(priceButton(page)).toContainText("3.200 RSD");
  await inPanelAdd(page).click();
  await expect(service(page, "Vosak")).toBeDisabled();
  await panel(page).getByRole("button", { name: "Nazad" }).click();
  await remove(page, "Pranje motora").click();
  await expect(priceButton(page)).toContainText("2.000 RSD");
  await panel(page).getByRole("button", { name: "Keš", exact: true }).click();
  await sign(page);

  await expect(notice(page, "Naplaćeno")).toContainText("2.000 RSD · Keš");
  await expect(card(page, "BG111AA")).toContainText("+ Vosak 500 RSD");
  await expect(card(page, "BG111AA")).toContainText("2.000 RSD · Keš");
  expect(api.sessions).toHaveLength(1);
  expect(api.writes).toHaveLength(1);
  expect(api.writes[0].body).toMatchObject({ priceRsd: 2000, priceReason: null, extras: [{ serviceId: "s7" }] });
  expect((api.writes[0].body.extras as Json[])[0]).toHaveProperty("id");

  // The correction shows them too.
  await card(page, "BG111AA").getByRole("button", { name: "Ispravi" }).click();
  await expect(panel(page)).toContainText("+ Vosak 500 RSD");
  await expect(inPanelAdd(page)).toHaveCount(0);
});

test("a price typed by hand is not overwritten by an added service", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("a", 0, "BG111AA")];
  await open(page);
  await finishButton(page, "BG111AA").click();
  await priceButton(page).click();
  for (const digit of "1600") {
    await page.getByRole("group", { name: "Tastatura za cenu" }).getByRole("button", { name: digit, exact: true }).click();
  }
  await panel(page).getByRole("button", { name: "Gotovo", exact: true }).click();
  await pickInCharge(page, "Vosak");

  await expect(priceButton(page)).toContainText("1.600 RSD");
  await expect(panel(page)).toContainText("Cena je uneta ručno. Po cenovniku sada: 2.000 RSD.");
  await expect(panel(page)).toContainText("Niža od cenovnika (2.000 RSD).");
  await panel(page).getByRole("button", { name: "Uzmi 2.000 RSD" }).click();
  await expect(priceButton(page)).toContainText("2.000 RSD");
  await expect(panel(page)).not.toContainText("Cena je uneta ručno");
  await expect(page.getByLabel(/^Razlog/)).toHaveCount(0);
  expect(api.writes).toHaveLength(0);
});

test("a warning when the services run into the next reservation, without blocking", async ({ page }) => {
  const api = await mockApi(page);
  api.reservations = [reservation("r2", "11", "Boban Bobić")];
  api.washes = [wash("a", 0, "BG111AA", { startedAt: `${TODAY}T10:05:00+01:00` })];
  await open(page);
  await addButton(page, "BG111AA").click();
  // From 10:05, 30 and 20 minutes end at 10:55; 30 and 30 at 11:05.
  await service(page, "Vosak").click();
  await expect(panel(page)).not.toContainText(NEXT);
  await service(page, "Pranje motora").click();
  await expect(panel(page)).toContainText(NEXT);
  await sign(page);
  await expect(notice(page, "Usluga je dodata")).toBeVisible();

  await finishButton(page, "BG111AA").click();
  await expect(panel(page)).not.toContainText(NEXT);
  await pickInCharge(page, "Vosak");
  await expect(panel(page)).toContainText(NEXT);
});

test("no warning when a duration is not known", async ({ page }) => {
  const api = await mockApi(page);
  api.services = [wax, engine];
  api.reservations = [reservation("r2", "11", "Boban Bobić")];
  api.washes = [wash("a", 0, "BG111AA")];
  await open(page);
  await addButton(page, "BG111AA").click();
  await service(page, "Pranje motora").click();
  await expect(panel(page)).toContainText("Ukupno sa izabranom uslugom");
  await expect(panel(page)).not.toContainText("Sledeća rezervacija");
});

test("an unsent service survives a reload and is sent once, with the same id", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("a", 0, "BG111AA")];
  api.plan = ["offline", "offline"];
  await open(page);
  await addFromCard(page, "BG111AA", "Vosak");
  await expect(panel(page).getByRole("alert")).toHaveText(LOST);
  await closePanel(page);

  // A second service without a connection is kept beside the first.
  await addButton(page, "BG111AA").click();
  await expect(service(page, "Vosak")).toContainText("Nije poslato");
  await service(page, "Pranje motora").click();
  await sign(page);
  await expect(panel(page).getByRole("alert")).toHaveText(LOST);
  await reload(page);
  await expect(bar(page).getByRole("listitem")).toHaveCount(2);
  expect(api.writes).toHaveLength(2);

  await bar(page).getByRole("button", { name: /^BG111AA\s*Usluga: Vosak$/ }).click();
  await expect(service(page, "Vosak")).toHaveAttribute("aria-pressed", "true");
  await sign(page);
  await expect(notice(page, "Usluga je dodata")).toBeVisible();
  await expect(bar(page).getByRole("listitem")).toHaveCount(1);

  // Also from the card: the same service keeps its id.
  await addFromCard(page, "BG111AA", "Pranje motora");
  await expect(bar(page)).toHaveCount(0);
  expect(api.writes[2].body).toEqual(api.writes[0].body);
  expect(api.writes[3].body).toEqual(api.writes[1].body);
  expect(api.washes[0].extras).toHaveLength(2);
});

test("a lost answer is resolved without a second send", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("a", 0, "BG111AA")];
  api.plan = ["lost"];
  await open(page);
  await addFromCard(page, "BG111AA", "Vosak");
  await expect(panel(page).getByRole("alert")).toHaveText(LOST);
  await closePanel(page);
  await expect(notice(page, "BG111AA: Usluga je već dodata.")).toBeVisible();
  await expect(bar(page)).toHaveCount(0);
  expect(api.writes).toHaveLength(1);
});

test("a retry after a lost answer adds the service once", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("a", 0, "BG111AA")];
  api.plan = ["lost"];
  await open(page);
  await addFromCard(page, "BG111AA", "Vosak");
  await panel(page).getByRole("button", { name: "Pokušaj ponovo" }).click();
  await expect(notice(page, "Usluga je dodata")).toBeVisible();
  expect(api.writes[1].body).toEqual(api.writes[0].body);
  expect(api.washes[0].extras).toHaveLength(1);
});

test("a charge with services survives a reload, with the same ids", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("a", 0, "BG111AA")];
  api.plan = ["offline"];
  await open(page);
  await finishButton(page, "BG111AA").click();
  await pickInCharge(page, "Vosak");
  await panel(page).getByRole("button", { name: "Keš", exact: true }).click();
  await sign(page);
  await expect(panel(page).getByRole("alert")).toHaveText(LOST);
  await reload(page);

  await finishButton(page, "BG111AA").click();
  await expect(remove(page, "Vosak")).toBeVisible();
  await expect(priceButton(page)).toContainText("2.000 RSD");
  await expect(panel(page)).not.toContainText("Cena je uneta ručno");
  await sign(page);
  await expect(notice(page, "Naplaćeno")).toContainText("2.000 RSD");
  await expect(bar(page)).toHaveCount(0);
  expect(api.writes[1].body).toEqual(api.writes[0].body);
});

test("an unsent service goes with the charge, under its own id", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("a", 0, "BG111AA")];
  api.plan = ["offline"];
  await open(page);
  await addFromCard(page, "BG111AA", "Vosak");
  await closePanel(page);

  await finishButton(page, "BG111AA").click();
  await expect(priceButton(page)).toContainText("2.000 RSD");
  await panel(page).getByRole("button", { name: "Keš", exact: true }).click();
  await sign(page);
  await expect(notice(page, "Naplaćeno")).toContainText("2.000 RSD");
  await expect(bar(page)).toHaveCount(0);
  expect((api.writes[1].body.extras as Json[])[0].id).toBe(api.writes[0].body.id);
});

test("a wash charged without the unsent service is a clear warning", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("a", 0, "BG111AA")];
  api.plan = ["offline"];
  await open(page);
  await addFromCard(page, "BG111AA", "Vosak");
  await closePanel(page);
  Object.assign(api.washes[0], { status: 1, priceRsd: 1500, paymentMethod: 0, completedBy: marko });
  await reload(page);

  await expect(checks(page)).toContainText("Važi1.500 RSD · Keš");
  await expect(checks(page)).toContainText("Vaš unos (ne važi)+ Vosak 500 RSD");
  await expect(checks(page)).toContainText("Pranje je naplaćeno bez ove usluge.");
});

test("a wash that is no longer in progress answers with the server's reason", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("a", 0, "BG111AA")];
  api.plan = [409];
  await open(page);
  await addFromCard(page, "BG111AA", "Vosak");
  await expect(panel(page).getByRole("alert")).toHaveText("Pranje više nije u toku.");
});

test("a service added elsewhere stops a charge with the old total", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("a", 0, "BG111AA")];
  await open(page);
  await finishButton(page, "BG111AA").click();
  Object.assign(api.washes[0], { extras: [extra("elsewhere")], listPriceRsd: 2000 });
  await page.clock.runFor(31_000);
  await expect(panel(page).getByRole("alert")).toContainText("Pranje je u međuvremenu promenjeno.");
  await closePanel(page);
  await finishButton(page, "BG111AA").click();
  await expect(priceButton(page)).toContainText("2.000 RSD");
});

test("saved items without services still open", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("a", 0, "BG111AA")];
  await open(page);
  const old = {
    kind: "finish",
    washId: "a",
    reservationId: null,
    plate: "BG111AA",
    serviceId: "",
    serviceName: full.name,
    bayId: bay.id,
    bayName: bay.name,
    paymentMethod: 0,
    price: "1500",
    reason: "",
    listPriceRsd: 1500,
    startedAt: null,
    oldPriceRsd: null,
    oldPaymentMethod: null,
    savedAt: `${TODAY}T09:00:00.000Z`,
    days: [TODAY],
  };
  await page.evaluate(([key, value]) => localStorage.setItem(key, value), [
    STORE,
    JSON.stringify({ v: 1, items: [old, { ...old, kind: "extra" }] }),
  ]);
  await reload(page);
  // An "extra" item without its service is unreadable and ignored.
  await expect(bar(page).getByRole("listitem")).toHaveCount(1);
  await bar(page).getByRole("button", { name: /^BG111AA/ }).click();
  await expect(priceButton(page)).toContainText("1.500 RSD");
  await sign(page);
  await expect(notice(page, "Naplaćeno")).toBeVisible();
  expect(api.writes[0].body).toEqual({ paymentMethod: 0, priceRsd: 1500, priceReason: null });
});

test("a double tap adds one service", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("a", 0, "BG111AA"), wash("b", 0, "BG222BB")];
  await open(page);
  await addButton(page, "BG111AA").dblclick();
  await service(page, "Vosak").dblclick();
  await circle(page, "Jovana").click();
  await enterPin(page, PIN.slice(0, 3));
  await panel(page).getByRole("button", { name: PIN[3], exact: true }).dblclick();
  await expect(notice(page, "Usluga je dodata")).toBeVisible();
  expect(api.writes).toHaveLength(1);
  expect(api.washes[0].extras).toHaveLength(1);

  await finishButton(page, "BG222BB").click();
  await inPanelAdd(page).click();
  await service(page, "Vosak").dblclick();
  await expect(remove(page, "Vosak")).toHaveCount(1);
});

const reason = (page: Page) => page.getByLabel(/^Razlog/);
const cash = (page: Page) => panel(page).getByRole("button", { name: "Keš", exact: true });

test("a saved charge keeps its amount and its choice of services", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("a", 0, "BG111AA")];
  api.plan = ["offline", "offline"];
  await open(page);
  await addFromCard(page, "BG111AA", "Vosak");
  await closePanel(page);

  // The customer changed their mind: the service is removed, 1.500 is taken.
  await finishButton(page, "BG111AA").click();
  await remove(page, "Vosak").click();
  await cash(page).click();
  await sign(page);
  await expect(panel(page).getByRole("alert")).toHaveText(LOST);
  await reload(page);
  const before = (await stored(page)).find((i) => i.kind === "finish")!;

  await finishButton(page, "BG111AA").click();
  await expect(priceButton(page)).toContainText("1.500 RSD");
  await expect(remove(page, "Vosak")).toHaveCount(0);
  await inPanelAdd(page).click();
  await expect(service(page, "Vosak")).toBeEnabled();
  await panel(page).getByRole("button", { name: "Nazad" }).click();
  expect((await stored(page)).find((i) => i.kind === "finish")).toEqual(before);
  await sign(page);
  await expect(notice(page, "Naplaćeno")).toContainText("1.500 RSD");
  expect(api.writes[2].body).toEqual({ paymentMethod: 0, priceRsd: 1500, priceReason: null });
  // Not sent, so it is still there to be dealt with.
  await expect(checks(page)).toContainText("Pranje je naplaćeno bez ove usluge.");
});

test("a service added elsewhere does not change a saved amount", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("a", 0, "BG111AA")];
  api.plan = ["offline"];
  await open(page);
  await finishButton(page, "BG111AA").click();
  await cash(page).click();
  await sign(page);
  await expect(panel(page).getByRole("alert")).toHaveText(LOST);
  Object.assign(api.washes[0], { extras: [extra("elsewhere")], listPriceRsd: 2000 });
  await reload(page);
  const before = await stored(page);

  await finishButton(page, "BG111AA").click();
  await expect(priceButton(page)).toContainText("1.500 RSD");
  await expect(panel(page)).toContainText("Sačuvana cena: 1.500 RSD. Po cenovniku sada: 2.000 RSD.");
  await circle(page, "Jovana").click();
  await expect(panel(page).getByRole("alert")).toHaveText("Unesite razlog niže cene.");
  expect(await stored(page)).toEqual(before);

  await reason(page).fill("Uzeto pre dodavanja");
  expect((await stored(page))[0].price).toBe("1500");
  await sign(page);
  await expect(notice(page, "Naplaćeno")).toContainText("1.500 RSD");
  expect(api.writes[1].body).toEqual({ paymentMethod: 0, priceRsd: 1500, priceReason: "Uzeto pre dodavanja" });
});

test("an unsent service costs what the price list says now", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("a", 0, "BG111AA"), wash("b", 0, "BG222BB")];
  api.plan = ["offline", "offline", "offline"];
  await open(page);
  await addFromCard(page, "BG111AA", "Vosak");
  await closePanel(page);
  await addFromCard(page, "BG222BB", "Vosak");
  await closePanel(page);
  await finishButton(page, "BG222BB").click();
  await cash(page).click();
  await sign(page);
  await expect(panel(page).getByRole("alert")).toHaveText(LOST);
  api.services = [full, { ...wax, priceRsd: 600 }, engine];
  await reload(page);

  await addButton(page, "BG111AA").click();
  await service(page, "Vosak").click();
  await expect(panel(page)).toContainText("Ukupno sa izabranom uslugom: 2.100 RSD");
  await closePanel(page);
  await finishButton(page, "BG111AA").click();
  await expect(priceButton(page)).toContainText("2.100 RSD");
  await closePanel(page);

  // A saved amount stays, and the difference is shown.
  await finishButton(page, "BG222BB").click();
  await expect(priceButton(page)).toContainText("2.000 RSD");
  await expect(panel(page)).toContainText("Sačuvana cena: 2.000 RSD. Po cenovniku sada: 2.100 RSD.");
  expect((await stored(page)).find((i) => i.kind === "finish")!.price).toBe("2000");
  await reason(page).fill("Stara cena");
  await sign(page);
  await expect(notice(page, "Naplaćeno")).toContainText("2.000 RSD");
  expect(api.writes[3].body).toMatchObject({ priceRsd: 2000, priceReason: "Stara cena" });
});

test("a reason can be entered when only the server asks for it", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("a", 0, "BG111AA")];
  let refused = false;
  await page.route("**/washes/a/complete", (route) => {
    if (route.request().method() === "OPTIONS" || refused) return route.fallback();
    refused = true;
    return route.fulfill({ status: 400, headers: CORS, json: { error: "Unesite razlog niže cene." } });
  });
  await open(page);
  await finishButton(page, "BG111AA").click();
  await cash(page).click();
  await sign(page);
  await expect(panel(page).getByRole("alert")).toHaveText("Unesite razlog niže cene.");
  await reason(page).fill("Popust");
  await sign(page);
  await expect(notice(page, "Naplaćeno")).toBeVisible();
  expect(api.writes[0].body).toMatchObject({ priceRsd: 1500, priceReason: "Popust" });
});

test("the base service and services already on the wash cannot be picked", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("a", 0, "BG111AA", { extras: [extra("x1")], listPriceRsd: 2000 })];
  await open(page);
  const check = async () => {
    await expect(service(page, "Kompletno pranje")).toBeDisabled();
    await expect(service(page, "Kompletno pranje")).toContainText("Već na pranju");
    await expect(service(page, "Vosak")).toBeDisabled();
    await expect(service(page, "Vosak")).toContainText("Već dodato");
    await expect(service(page, "Pranje motora")).toBeEnabled();
  };
  await addButton(page, "BG111AA").click();
  await check();
  await closePanel(page);
  await finishButton(page, "BG111AA").click();
  await inPanelAdd(page).click();
  await check();
});

const TAKEN = "Ova usluga je već na pranju.";

test("an unsent service that was added elsewhere is a warning, not a retry", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("a", 0, "BG111AA")];
  api.plan = ["offline"];
  await open(page);
  await addFromCard(page, "BG111AA", "Vosak");
  await closePanel(page);
  await page.route("**/washes/a/extras", (route) =>
    route.request().method() === "OPTIONS"
      ? route.fallback()
      : route.fulfill({ status: 409, headers: CORS, json: { error: TAKEN } }),
  );
  await bar(page).getByRole("button", { name: /^BG111AA\s*Usluga: Vosak$/ }).click();
  Object.assign(api.washes[0], { extras: [extra("elsewhere")], listPriceRsd: 2000 });
  await sign(page);

  await expect(panel(page).getByRole("alert")).toHaveText(TAKEN);
  await expect(service(page, "Vosak")).toBeDisabled();
  await circle(page, "Jovana").click();
  await expect(dots(page, 0)).toBeHidden();
  await closePanel(page);
  await expect(checks(page)).toContainText(`Važi${TAKEN}`);
  await expect(bar(page)).toHaveCount(0);
});

test("a charge drops a service added elsewhere and shows the total before the PIN", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("a", 0, "BG111AA")];
  await open(page);
  await finishButton(page, "BG111AA").click();
  await pickInCharge(page, "Vosak");
  await cash(page).click();
  let refused = false;
  await page.route("**/washes/a/complete", (route) => {
    if (route.request().method() === "OPTIONS" || refused) return route.fallback();
    refused = true;
    Object.assign(api.washes[0], { extras: [extra("elsewhere")], listPriceRsd: 2000 });
    return route.fulfill({ status: 409, headers: CORS, json: { error: TAKEN } });
  });
  await sign(page);

  await expect(panel(page)).toContainText("Već na pranju, uklonjeno iz izbora: Vosak. Po cenovniku sada: 2.000 RSD.");
  await expect(remove(page, "Vosak")).toHaveCount(0);
  await expect(priceButton(page)).toContainText("2.000 RSD");
  await expect(circles(page)).toHaveCount(2);
  await sign(page);
  await expect(notice(page, "Naplaćeno")).toContainText("2.000 RSD");
  expect(api.writes[0].body).toEqual({ paymentMethod: 0, priceRsd: 2000, priceReason: null });
});

// The owner raises the price of the wax while the PIN is being entered.
async function raiseOnSend(page: Page, api: Awaited<ReturnType<typeof mockApi>>) {
  let refused = false;
  await page.route("**/washes/a/complete", (route) => {
    if (route.request().method() === "OPTIONS" || refused) return route.fallback();
    refused = true;
    api.services = [full, { ...wax, priceRsd: 600 }, engine];
    return route.fulfill({ status: 400, headers: CORS, json: { error: "Unesite razlog niže cene." } });
  });
}

test("a price list change at the PIN leaves the sent amount, with a reason for it", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("a", 0, "BG111AA")];
  await open(page);
  await finishButton(page, "BG111AA").click();
  await pickInCharge(page, "Vosak");
  await cash(page).click();
  await raiseOnSend(page, api);
  await sign(page);

  await expect(panel(page)).toContainText("cena je ostala 2.000 RSD. Po cenovniku sada: 2.100 RSD.");
  await expect(priceButton(page)).toContainText("2.000 RSD");
  await circle(page, "Jovana").click();
  await expect(panel(page).getByRole("alert")).toHaveText("Unesite razlog niže cene.");

  // Taking the new price asks for no reason.
  await panel(page).getByRole("button", { name: "Uzmi 2.100 RSD" }).click();
  await expect(reason(page)).toHaveCount(0);
  await sign(page);
  await expect(notice(page, "Naplaćeno")).toContainText("2.100 RSD");
  expect(api.writes[0].body).toMatchObject({ priceRsd: 2100, priceReason: null });
});

test("a price list refreshed while the panel is open does not change the shown price", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("a", 0, "BG111AA")];
  api.plan = ["offline"];
  await open(page);
  await addFromCard(page, "BG111AA", "Vosak");
  await closePanel(page);
  api.services = [full, { ...wax, priceRsd: 600 }, engine];

  // The panel opens with the lists it has, and loads them again.
  await finishButton(page, "BG111AA").click();
  await expect(panel(page)).toContainText("cena je ostala 2.000 RSD. Po cenovniku sada: 2.100 RSD.");
  await expect(priceButton(page)).toContainText("2.000 RSD");
  await cash(page).click();
  await reason(page).fill("Dogovorena cena");
  await sign(page);
  await expect(notice(page, "Naplaćeno")).toContainText("2.000 RSD");
  expect(api.writes[1].body).toMatchObject({ priceRsd: 2000, priceReason: "Dogovorena cena" });
});

for (const kind of ["charge", "add"] as const) {
  test(`a taken service of a wash that is not on screen blocks the ${kind}`, async ({ page }) => {
    const api = await mockApi(page);
    api.washes = [wash("a", 0, "BG111AA")];
    api.plan = ["offline", "offline"];
    await open(page);
    if (kind === "add") {
      await addFromCard(page, "BG111AA", "Vosak");
    } else {
      await finishButton(page, "BG111AA").click();
      await pickInCharge(page, "Vosak");
      await cash(page).click();
      await sign(page);
    }
    await expect(panel(page).getByRole("alert")).toHaveText(LOST);
    api.washes = [];
    await reload(page);
    await page.route(/washes\/a\/(extras|complete)$/, (route) =>
      route.request().method() === "OPTIONS"
        ? route.fallback()
        : route.fulfill({ status: 409, headers: CORS, json: { error: TAKEN } }),
    );
    await bar(page).getByRole("button", { name: kind === "add" ? /^BG111AA\s*Usluga/ : /^BG111AA\s*Naplata$/ }).click();
    await sign(page);

    const what = kind === "add" ? "pranje" : "naplatu";
    await expect(panel(page).getByRole("alert")).toHaveText(`${TAKEN} Zatvorite i otvorite ${what} iz današnjeg prikaza.`);
    await expect(circles(page)).toHaveCount(0);
    expect(api.sessions).toHaveLength(2);
  });
}

test("a service added after a charge was saved is named in that charge", async ({ page }) => {
  const api = await mockApi(page);
  api.washes = [wash("a", 0, "BG111AA")];
  api.plan = ["offline", "offline"];
  await open(page);
  await finishButton(page, "BG111AA").click();
  await cash(page).click();
  await sign(page);
  await closePanel(page);
  await addFromCard(page, "BG111AA", "Vosak");
  await closePanel(page);

  await finishButton(page, "BG111AA").click();
  await expect(panel(page)).toContainText("Nije poslato i nije u ovoj naplati: Vosak");
  await expect(priceButton(page)).toContainText("1.500 RSD");
  await expect(remove(page, "Vosak")).toHaveCount(0);
  await inPanelAdd(page).click();
  await expect(service(page, "Vosak")).toContainText("Nije poslato");
  await service(page, "Vosak").click();
  // Picked by hand, under the id it already has.
  await expect(panel(page)).not.toContainText("nije u ovoj naplati");
  await expect(priceButton(page)).toContainText("2.000 RSD");
  await sign(page);
  await expect(notice(page, "Naplaćeno")).toContainText("2.000 RSD");
  expect((api.writes[2].body.extras as Json[])[0].id).toBe(api.writes[1].body.id);
  await expect(bar(page)).toHaveCount(0);
});

const settle = (page: Page) => page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));

const noHorizontalScroll = async (page: Page) =>
  expect(
    await page.evaluate(() =>
      Math.max(
        document.documentElement.scrollWidth - document.documentElement.clientWidth,
        ...[...document.querySelectorAll('[role="dialog"]')].map((d) => d.scrollWidth - d.clientWidth),
      ),
    ),
  ).toBeLessThanOrEqual(0);

async function expectAtLeast(targets: Locator, size: number) {
  const count = await targets.count();
  expect(count).toBeGreaterThan(0);
  for (let i = 0; i < count; i++) {
    const box = (await targets.nth(i).boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(size);
    expect(box.height).toBeGreaterThanOrEqual(size);
  }
}

test("touch targets and design review screenshots", async ({ page }) => {
  test.setTimeout(180_000);
  const api = await mockApi(page);
  const data = () => {
    api.reservations = [reservation("r1", "12"), reservation("r2", "11", "Boban Bobić")];
    api.washes = [
      wash("a", 0, "BG111AA", { extras: [extra("x1")], listPriceRsd: 2000 }),
      wash("b", 1, "BG222BB", { extras: [extra("x2")], listPriceRsd: 2000, priceRsd: 2000 }),
    ];
  };
  data();
  await open(page);

  for (const theme of ["light", "dark"]) {
    for (const size of SIZES) {
      await page.setViewportSize(size);
      const shot = async (view: string) => {
        await settle(page);
        await noHorizontalScroll(page);
        await page.screenshot({
          path: `${SCREENS}/extra-${view}-${theme}-${size.width}x${size.height}.png`,
          fullPage: view === "completed",
        });
      };
      const targets = () => expectAtLeast(panel(page).locator("button:visible, input:visible"), 64);
      data();
      await page.evaluate((t) => localStorage.setItem("washbook_terminal_theme", t), theme);
      await reload(page);
      await expect(page.locator("html")).toHaveAttribute("data-terminal-theme", theme);
      await expectAtLeast(addButton(page, "BG111AA"), 64);
      await shot("completed");

      await page.getByRole("button", { name: /Počni/ }).first().click();
      await expect(page.getByTestId("reserved-service")).toBeVisible();
      await expect(circle(page, "Jovana")).toBeVisible();
      await shot("reserved-start");
      await closePanel(page);

      await addButton(page, "BG111AA").click();
      await service(page, "Pranje motora").click();
      await expect(panel(page)).toContainText(NEXT);
      await targets();
      await shot("add");
      await closePanel(page);

      await finishButton(page, "BG111AA").click();
      await pickInCharge(page, "Pranje motora");
      await expect(circle(page, "Jovana")).toBeVisible();
      await targets();
      await shot("charge");
      await inPanelAdd(page).click();
      await targets();
      await shot("charge-list");
      await closePanel(page);
    }
  }
});
