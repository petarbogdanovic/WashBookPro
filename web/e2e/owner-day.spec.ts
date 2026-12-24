import { expect, test, type Locator, type Page } from "@playwright/test";
import { ROLES } from "./roles";

// Every API call is faked: nothing here depends on what the backend has or holds.
test.use({ storageState: ROLES.owner.state });

const CORS = { "access-control-allow-origin": "http://localhost:3000" };
const API = /:8080\/(reports|washes|audit|reservations|bays)([/?]|$)/;
const SCREENS = "test-results/screens";
const SIZES = [
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
];
const LOAD_ERROR = "Greška pri učitavanju pregleda dana. Pokušajte ponovo.";

const day = (offset = 0) =>
  new Date(Date.now() + offset * 86_400_000).toLocaleDateString("en-CA", { timeZone: "Europe/Belgrade" });
const TODAY = day();
const at = (time: string) => `${TODAY}T${time}:00Z`;

const marko = { id: "w1", name: "Marko" };
const jovana = { id: "w2", name: "Jovana" };

function wash(id: string, plate: string, over: Record<string, unknown> = {}) {
  return {
    id,
    reservationId: null,
    plateNumber: plate,
    status: 1,
    startedAt: at("08:00"),
    completedAt: at("08:40") as string | null,
    listPriceRsd: 1500,
    priceRsd: 1500 as number | null,
    priceReason: null as string | null,
    paymentMethod: 0 as number | null,
    voidedAt: null as string | null,
    voidReason: null as string | null,
    bay: { id: "b1", name: "Boks 1" },
    service: { id: "s1", name: "Spoljno pranje" },
    startedBy: marko,
    completedBy: jovana as typeof jovana | null,
    lastCorrection: null,
    extras: [] as unknown[],
    ...over,
  };
}

const sampleWashes = () => [
  wash("a", "BG100AA", {
    priceRsd: 12000,
    listPriceRsd: 12000,
    extras: [{ id: "e1", service: { id: "s2", name: "Vosak" }, priceRsd: 500, addedBy: marko, addedAt: at("08:10") }],
  }),
  wash("b", "NS200BB", { priceRsd: 7500, listPriceRsd: 8000, priceReason: "stalni kupac", paymentMethod: 1 }),
  wash("c", "NI300CC", { status: 0, completedAt: null, priceRsd: null, paymentMethod: null, completedBy: null }),
  wash("d", "SU400DD", { status: 2, voidedAt: at("09:00"), voidReason: "greška u unosu" }),
];

const attention = [
  {
    kind: "price_lowered",
    at: at("08:40"),
    washId: "b",
    reservationId: null,
    plateNumber: "NS200BB",
    customerName: null,
    customerPhone: null,
    worker: jovana,
    text: "Cenovnik 8.000, naplaćeno 7.500. Razlog: stalni kupac.",
  },
  {
    kind: "no_show",
    at: at("10:00"),
    washId: null,
    reservationId: "r1",
    plateNumber: null,
    customerName: "Ana Anić <b>x</b>",
    customerPhone: "+381 60 123 4567",
    worker: null,
    text: "Termin u 11:00.",
  },
  { ...{ kind: "something_new", at: at("10:30"), washId: null, reservationId: null }, plateNumber: null, customerName: null, customerPhone: null, worker: null, text: "Novo." },
];

type Cash = { openingCashRsd: number; countedCashRsd: number; posCardRsd: number | null; note: string | null };
type Sent = { method: string; path: string; body: Record<string, unknown> };

async function mock(page: Page, { empty = false } = {}) {
  const api = {
    empty,
    washes: empty ? [] : sampleWashes(),
    cash: null as Cash | null,
    sent: [] as Sent[],
    gets: [] as string[],
    fail: false,
    failSave: null as null | { status: number; error?: string },
    delay: 0,
    audit: [] as unknown[],
    older: [] as unknown[],
    failOlder: false,
    reservations: [] as unknown[],
    attention: attention as unknown[],
    revenueByDate: {} as Record<string, number>,
  };
  const done = () => api.washes.filter((w) => w.status === 1);
  // Money is exact in the backend (decimal), so the fake rounds to paras.
  const money = (n: number) => Math.round(n * 100) / 100;
  const sum = (list: typeof api.washes) => money(list.reduce((s, w) => s + (w.priceRsd ?? 0), 0));
  const cashObject = () => {
    if (!api.cash) return null;
    const cash = sum(done().filter((w) => w.paymentMethod === 0));
    const card = sum(done().filter((w) => w.paymentMethod === 1));
    const expectedCashRsd = money(api.cash.openingCashRsd + cash);
    return {
      ...api.cash,
      savedAt: new Date().toISOString(),
      expectedCashRsd,
      cashDifferenceRsd: money(api.cash.countedCashRsd - expectedCashRsd),
      cardDifferenceRsd: api.cash.posCardRsd === null ? null : money(api.cash.posCardRsd - card),
    };
  };
  const report = (date: string) => ({
    date,
    totals: {
      count: done().length,
      listRsd: done().reduce((s, w) => s + w.listPriceRsd, 0),
      revenueRsd: api.revenueByDate[date] ?? sum(done()),
      discountRsd: 500,
      cashRsd: sum(done().filter((w) => w.paymentMethod === 0)),
      cardRsd: sum(done().filter((w) => w.paymentMethod === 1)),
      inProgressCount: api.washes.filter((w) => w.status === 0).length,
      voidedCount: api.washes.filter((w) => w.status === 2).length,
    },
    byWorker: done().length ? [{ worker: jovana, count: done().length, revenueRsd: sum(done()), cashRsd: 12000, cardRsd: 7500 }] : [],
    byService: done().length ? [{ service: { id: "s1", name: "Spoljno pranje" }, count: 2, listRsd: 20000 }] : [],
    cash: cashObject(),
    suggestedOpeningCashRsd: api.empty ? 0 : 5000,
    attention: api.empty ? [] : api.attention,
  });

  await page.route(API, async (route) => {
    const request = route.request();
    const method = request.method();
    const url = new URL(request.url());
    const path = url.pathname;
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body, headers: CORS });

    if (method === "GET") {
      api.gets.push(path + url.search);
      if (api.fail) return route.fulfill({ status: 500, headers: CORS });
      if (path === "/reports/daily") return json(report(url.searchParams.get("date")!));
      if (path === "/washes") return json(api.washes);
      if (path === "/bays")
        return json([
          { id: "b1", name: "Boks 1", isActive: true },
          { id: "b2", name: "Boks 2", isActive: true },
          { id: "b3", name: "Stari boks", isActive: false },
        ]);
      if (path === "/reservations") return json(api.reservations);
      if (url.searchParams.get("before")) {
        return api.failOlder ? route.fulfill({ status: 500, headers: CORS }) : json({ items: api.older, next: null });
      }
      return json({ items: api.audit, next: api.older.length ? "c1" : null });
    }

    const body = request.postDataJSON();
    api.sent.push({ method, path, body });
    if (api.delay) await new Promise((resolve) => setTimeout(resolve, api.delay));
    if (api.failSave) return json({ error: api.failSave.error }, api.failSave.status);
    if (path.endsWith("/cash")) {
      api.cash = body;
      return json(cashObject());
    }
    const target = api.washes.find((w) => w.id === path.split("/")[2])!;
    if (path.endsWith("/void")) Object.assign(target, { status: 2, voidedAt: at("12:00"), voidReason: body.reason });
    else Object.assign(target, { priceRsd: body.priceRsd, paymentMethod: body.paymentMethod });
    return json(target);
  });
  return api;
}

const section = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const total = (page: Page) => section(page, "Ukupno");
const outcome = (page: Page) => section(page, "Stanje kase");
const kasa = (page: Page) => section(page, "Kasa");
const result = (page: Page) => kasa(page).getByRole("group", { name: "Rezultat" });
const washRow = (page: Page, plate: string) => section(page, "Pranja tog dana").getByRole("listitem").filter({ hasText: plate });
const dialog = (page: Page) => page.getByRole("dialog");
const button = (scope: Page | Locator, name: string) => scope.getByRole("button", { name, exact: true });
const counted = (page: Page) => page.getByLabel("Izbrojano u kasi");
const pos = (page: Page) => page.getByLabel("Zbir sa POS terminala");
const opening = (page: Page) => page.getByLabel("Početno stanje kase");
const save = (page: Page) => button(kasa(page), "Sačuvaj");

async function open(page: Page) {
  await page.goto("/dashboard/day");
  await expect(total(page)).toBeVisible();
}

test.describe("day report", () => {
  test("is the first page of the dashboard", async ({ page }) => {
    await mock(page);
    await page.goto("/dashboard");

    await expect(page).toHaveURL(/\/dashboard\/day/);
    await expect(page.locator("nav a").first()).toHaveText("Pregled dana");
    await expect(page.getByRole("link", { name: "Istorija promena" })).toBeVisible();
  });

  test("shows the sums, what to check, workers, services and washes", async ({ page }) => {
    const api = await mock(page);
    await open(page);

    await expect(total(page)).toContainText("19.500 RSD");
    await expect(total(page)).toContainText("12.000 RSD");
    await expect(total(page)).toContainText("7.500 RSD");
    await expect(total(page)).toContainText("U toku: 1 · Stornirano: 1");
    await expect(outcome(page)).toContainText("Kasa još nije prebrojana");
    await expect(outcome(page)).toContainText("U kasi treba: 17.000 RSD");
    await expect(outcome(page)).toContainText("predloženo početno stanje 5.000 RSD");
    expect(api.gets).toContain(`/reports/daily?date=${TODAY}`);
    expect(api.gets).toContain(`/washes?date=${TODAY}`);

    const check = section(page, "Obratite pažnju");
    await expect(check).toContainText("Snižena cena");
    await expect(check).toContainText("Radnik: Jovana");
    await expect(check).toContainText("Klijent nije došao");
    await expect(check).toContainText("Za proveru");
    // User text is shown as text.
    await expect(check).toContainText("Ana Anić <b>x</b>");
    await expect(check.getByRole("link", { name: "+381 60 123 4567" })).toHaveAttribute("href", "tel:+381601234567");

    await expect(section(page, "Po radnicima")).toContainText("2 pranja · 19.500 RSD");
    await expect(section(page, "Po uslugama")).toContainText("2 puta · 20.000 RSD");
    await expect(section(page, "Po radnicima")).toContainText("Jovana");
    await expect(section(page, "Po uslugama")).toContainText("Spoljno pranje");
    await expect(washRow(page, "BG100AA")).toContainText("+ Vosak 500 RSD");
    await expect(washRow(page, "BG100AA")).toContainText("Početak:");
    await expect(washRow(page, "NS200BB")).toContainText("stalni kupac");
    await expect(washRow(page, "NI300CC")).toContainText("U toku");
    await expect(button(washRow(page, "NI300CC"), "Ispravi")).toHaveCount(0);
    await expect(washRow(page, "SU400DD")).toContainText("Stornirano");
    await expect(washRow(page, "SU400DD")).toContainText("greška u unosu");
    await expect(washRow(page, "SU400DD").getByRole("button")).toHaveCount(0);
  });

  for (const size of SIZES) {
    test(`warns about unresolved and same day cancelled reservations at ${size.width}`, async ({ page }) => {
      const api = await mock(page);
      const item = (kind: string, time: string, customerName: string | null, customerPhone: string | null, text: string) => ({
        kind,
        at: at(time),
        washId: null,
        reservationId: null,
        plateNumber: null,
        customerName,
        customerPhone,
        worker: null,
        text,
      });
      api.attention = [
        item("reservation_unresolved", "09:00", "Petar Perić", "+381 60 111 2222", "Termin u 10:00. Usluga: Dubinsko pranje, 3.000 RSD. Nema pranja ni „Nije došao“."),
        item("cancelled_same_day", "09:55", "Mila Milić", "064/333-444", "Termin u 10:00, otkazano u 09:55. Usluga: Dubinsko pranje."),
        item("something_new", "10:30", null, null, "Novo."),
      ];
      await page.setViewportSize(size);
      await open(page);

      const check = section(page, "Obratite pažnju");
      const rows = check.getByRole("listitem");
      const hint = "Pozovite kupca i proverite da li je auto opran.";
      if (size.width === 390) await button(check, "Obratite pažnju (3)").click();
      await expect(rows).toHaveCount(3);
      await expect(rows.nth(0)).toContainText("Rezervacija bez pranja");
      await expect(rows.nth(0)).toContainText("Petar Perić");
      await expect(rows.nth(0)).toContainText(hint);
      await expect(rows.nth(0).getByRole("link")).toHaveAttribute("href", "tel:+381601112222");
      await expect(rows.nth(1)).toContainText("Otkazano na dan termina");
      await expect(rows.nth(1)).toContainText("Mila Milić");
      await expect(rows.nth(1)).not.toContainText(hint);
      await expect(rows.nth(1).getByRole("link")).toHaveAttribute("href", "tel:064333444");
      await expect(rows.nth(2)).toContainText("Za proveru");
      await expect(rows.nth(2)).toContainText("Novo.");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width);
      await check.screenshot({ path: `${SCREENS}/owner-attention-${size.width}x${size.height}.png` });
    });
  }

  test("shows a reservation cancelled before its day with the date of cancelling", async ({ page }) => {
    const api = await mock(page);
    const text = "Termin u 10:00, otkazano 14. januar 2026. u 20:00. Usluga: Dubinsko pranje.";
    api.attention = [
      {
        kind: "cancelled_before_day",
        at: "2026-01-14T19:00:00Z",
        washId: null,
        reservationId: "r1",
        plateNumber: null,
        customerName: "Mila Milić",
        customerPhone: "064/333-444",
        worker: null,
        text,
      },
    ];
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page);

    const check = section(page, "Obratite pažnju");
    const row = check.getByRole("listitem");
    await button(check, "Obratite pažnju (1)").click();
    await expect(row).toContainText("Otkazano pre dana termina");
    await expect(row).toContainText(text);
    // Another day than the shown one: never a time on its own.
    await expect(row.getByText("14. januar 2026. 20:00", { exact: true })).toBeVisible();
    await expect(row.getByText("20:00", { exact: true })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await check.screenshot({ path: `${SCREENS}/owner-day-cancelled-before-390x844.png` });
  });

  test("counts the cash: shortage and surplus before and after saving", async ({ page }) => {
    const api = await mock(page);
    await open(page);

    await expect(opening(page)).toHaveValue("5000");
    await expect(counted(page)).toHaveValue("");
    await counted(page).fill("16.500");
    await expect(result(page)).toContainText("U kasi treba da bude 17.000 RSD");
    await expect(result(page)).toContainText("Manjak 500 RSD");
    await expect(result(page)).toContainText("bez zbira sa POS terminala");
    expect(api.sent).toHaveLength(0);

    await save(page).click();
    await expect(outcome(page)).toContainText("Kasa: Manjak 500 RSD");
    await expect(outcome(page)).toContainText("U kasi treba: 17.000 RSD · izbrojano: 16.500 RSD");
    await expect(outcome(page)).not.toContainText("POS");
    const headline = outcome(page).getByText("Manjak 500 RSD");
    expect(await headline.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(24);
    await expect(kasa(page).getByRole("status")).toHaveText("Sačuvano.");
    expect(api.sent[0]).toEqual({
      method: "PUT",
      path: `/reports/daily/${TODAY}/cash`,
      body: { openingCashRsd: 5000, countedCashRsd: 16500, posCardRsd: null, note: null },
    });

    await counted(page).fill("17500");
    await expect(kasa(page)).toContainText("Izmene nisu sačuvane.");
    await pos(page).fill("7500");
    await page.getByLabel("Napomena").fill("  sitniš  ");
    await expect(result(page)).toContainText("Višak 500 RSD");
    await expect(result(page)).toContainText("Slaže se");
    await save(page).click();
    await expect(outcome(page)).toContainText("Višak 500 RSD");
    await expect(outcome(page)).toContainText("Kartice: Slaže se");
    await expect(outcome(page)).toContainText("Karticama treba: 7.500 RSD · na POS terminalu: 7.500 RSD");
    await expect(kasa(page)).not.toContainText("Izmene nisu sačuvane.");
    expect(api.sent[1].body).toEqual({ openingCashRsd: 5000, countedCashRsd: 17500, posCardRsd: 7500, note: "sitniš" });
  });

  // 0.1 + 0.2 is not 0.3 in floating point.
  test("decimals do not leave a false shortage, and Serbian amounts are read", async ({ page }) => {
    const api = await mock(page);
    api.washes = [wash("a", "BG100AA", { priceRsd: 0.2, listPriceRsd: 0.2 })];
    await open(page);
    await opening(page).fill("0,1");
    await counted(page).fill("0,3");
    await expect(result(page)).toContainText("Slaže se");
    await expect(result(page)).not.toContainText("Manjak");

    await opening(page).fill("1.500");
    await counted(page).fill("1500,50");
    await save(page).click();
    await expect(outcome(page)).toContainText("Višak 0,3 RSD");
    expect(api.sent[0].body).toEqual({ openingCashRsd: 1500, countedCashRsd: 1500.5, posCardRsd: null, note: null });
  });

  test("rejects missing and unreadable amounts and keeps the input on failure", async ({ page }) => {
    const api = await mock(page);
    await open(page);

    await save(page).click();
    await expect(kasa(page).getByRole("alert")).toHaveText("Unesite koliko je izbrojano u kasi.");
    await counted(page).fill("abc");
    await save(page).click();
    await expect(kasa(page).getByRole("alert")).toHaveText("Unesite ispravan iznos (od 0 do 10.000.000).");
    await counted(page).fill("100");
    await pos(page).fill("-5");
    await save(page).click();
    await expect(kasa(page).getByRole("alert")).toHaveText("Unesite ispravan iznos (od 0 do 10.000.000).");
    expect(api.sent).toHaveLength(0);

    await pos(page).fill("");
    api.failSave = { status: 500 };
    await save(page).click();
    await expect(kasa(page).getByRole("alert")).toHaveText("Čuvanje nije uspelo. Pokušajte ponovo.");
    await expect(counted(page)).toHaveValue("100");
    api.failSave = { status: 400, error: "Datum je u budućnosti." };
    await save(page).click();
    await expect(kasa(page).getByRole("alert")).toHaveText("Datum je u budućnosti.");
    await expect(outcome(page)).toContainText("Kasa još nije prebrojana");
  });

  test("a double tap on save sends one request", async ({ page }) => {
    const api = await mock(page);
    api.delay = 500;
    await open(page);
    await counted(page).fill("17000");
    await save(page).dblclick();

    await expect(outcome(page)).toContainText("Slaže se");
    expect(api.sent).toHaveLength(1);
  });

  test("an empty day says so", async ({ page }) => {
    await mock(page, { empty: true });
    await open(page);

    await expect(section(page, "Obratite pažnju")).toContainText("Nema ničeg neobičnog.");
    await expect(section(page, "Pranja tog dana")).toContainText("Nema pranja za izabrani dan.");
    await expect(section(page, "Po radnicima")).toContainText("Nema naplaćenih pranja.");
  });

  test("an API error never looks like zero money and can be retried", async ({ page }) => {
    const api = await mock(page);
    api.fail = true;
    await page.goto("/dashboard/day");

    await expect(page.getByText(LOAD_ERROR)).toBeVisible();
    await expect(page.getByText("RSD")).toHaveCount(0);
    await expect(total(page)).toHaveCount(0);
    api.fail = false;
    await button(page, "Pokušaj ponovo").click();
    await expect(total(page)).toContainText("19.500 RSD");
  });

  test("moves between days and never into the future", async ({ page }) => {
    const api = await mock(page);
    await open(page);
    await expect(button(page, "Sledeći dan")).toBeDisabled();
    await expect(button(page, "Danas")).toHaveCount(0);
    await counted(page).fill("123");

    await button(page, "Prethodni dan").click();
    await expect.poll(() => api.gets).toContain(`/reports/daily?date=${day(-1)}`);
    // What was typed for one day is not carried to another.
    await expect(counted(page)).toHaveValue("");
    await button(page, "Sledeći dan").click();
    await expect(button(page, "Danas")).toHaveCount(0);

    await button(page, "Prethodni dan").click();
    await button(page, "Danas").click();
    await expect(button(page, "Sledeći dan")).toBeDisabled();

    await page.locator('[aria-haspopup="dialog"]').click();
    await expect(dialog(page)).toContainText("Izaberite datum");
    await dialog(page).getByRole("button", { name: "Prethodni mesec" }).click();
    await dialog(page).getByRole("gridcell").getByRole("button").nth(10).click();
    await expect(dialog(page)).toBeHidden();
    await expect(button(page, "Danas")).toBeVisible();
  });

  test("voids only with a reason, then refreshes the sums", async ({ page }) => {
    const api = await mock(page);
    await open(page);

    await button(washRow(page, "BG100AA"), "Storniraj").click();
    await expect(dialog(page)).toContainText("Ovo ne može da se poništi.");
    await button(dialog(page), "Storniraj pranje").click();
    await expect(dialog(page).getByRole("alert")).toHaveText("Upišite razlog storniranja.");
    await page.getByLabel("Razlog").fill("   ");
    await button(dialog(page), "Storniraj pranje").click();
    await expect(dialog(page).getByRole("alert")).toHaveText("Upišite razlog storniranja.");
    await button(dialog(page), "Otkaži").click();
    expect(api.sent).toHaveLength(0);

    await button(washRow(page, "BG100AA"), "Storniraj").click();
    await page.getByLabel("Razlog").fill("dupli unos");
    api.delay = 300;
    await button(dialog(page), "Storniraj pranje").dblclick();

    await expect(dialog(page)).toBeHidden();
    await expect(page.getByRole("status").filter({ hasText: "Pranje BG100AA je stornirano." })).toBeVisible();
    await expect(total(page)).toContainText("Stornirano: 2");
    await expect(total(page)).not.toContainText("19.500");
    await expect(washRow(page, "BG100AA")).toContainText("dupli unos");
    expect(api.sent).toEqual([{ method: "POST", path: "/washes/a/void", body: { reason: "dupli unos" } }]);
  });

  test("corrects price and payment with a reason", async ({ page }) => {
    const api = await mock(page);
    await open(page);
    await counted(page).fill("17000");
    await save(page).click();
    await expect(outcome(page)).toContainText("Slaže se");

    await button(washRow(page, "BG100AA"), "Ispravi").click();
    await button(dialog(page), "Sačuvaj").click();
    await expect(dialog(page).getByRole("alert")).toHaveText("Cena i način plaćanja nisu promenjeni.");
    await page.getByLabel("Cena (RSD)").fill("11.000");
    await button(dialog(page), "Sačuvaj").click();
    await expect(dialog(page).getByRole("alert")).toHaveText("Upišite razlog ispravke.");
    await page.getByLabel("Razlog").fill("pogrešna cena");
    api.failSave = { status: 403, error: "Nije dozvoljeno." };
    await button(dialog(page), "Sačuvaj").click();
    await expect(dialog(page).getByRole("alert")).toHaveText("Nije dozvoljeno.");
    api.failSave = null;
    await button(dialog(page), "Sačuvaj").click();

    await expect(dialog(page)).toBeHidden();
    await expect(total(page)).toContainText("18.500 RSD");
    // The expected cash follows the correction.
    await expect(outcome(page)).toContainText("Višak 1.000 RSD");
    expect(api.sent.at(-1)).toEqual({
      method: "PATCH",
      path: "/washes/a",
      body: { paymentMethod: 0, priceRsd: 11000, reason: "pogrešna cena" },
    });
  });

  test("says so when the sums could not be refreshed", async ({ page }) => {
    const api = await mock(page);
    await open(page);
    await counted(page).fill("17000");
    api.fail = true;
    await save(page).click();

    await expect(page.getByText("Pregled nije osvežen, pa prikazani zbirovi možda nisu tačni.")).toBeVisible();
    // The save itself went through, and the page says so.
    await expect(outcome(page)).toContainText("Slaže se");
    await expect(kasa(page)).toContainText("Poslednji put sačuvano");
    await expect(kasa(page)).not.toContainText("Izmene nisu sačuvane.");
    await counted(page).fill("16900");
    await expect(kasa(page)).toContainText("Izmene nisu sačuvane.");
    await save(page).click();
    await expect(outcome(page)).toContainText("Manjak 100 RSD");
    await expect(kasa(page)).not.toContainText("Izmene nisu sačuvane.");
    api.fail = false;
    await button(page, "Pokušaj ponovo").click();
    await expect(outcome(page)).toContainText("Manjak 100 RSD");
    await expect(page.getByText("Pregled nije osvežen", { exact: false })).toHaveCount(0);
  });
});

// A phone taken out of a pocket fires both.
const comeBack = (page: Page) =>
  page.evaluate(() => {
    window.dispatchEvent(new Event("focus"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
const reportGets = (gets: string[]) => gets.filter((g) => g.startsWith("/reports/daily"));
const atNoon = (offset: number) => new Date(`${day(offset)}T11:00:00Z`);

test.describe("staying up to date", () => {
  test("the same day picked again after an error loads it again", async ({ page }) => {
    const api = await mock(page);
    api.fail = true;
    await page.goto("/dashboard/day");
    await expect(page.getByText(LOAD_ERROR)).toBeVisible();

    api.fail = false;
    await page.locator('[aria-haspopup="dialog"]').click();
    await dialog(page).locator('[data-selected="true"] button').click();

    await expect(total(page)).toContainText("19.500 RSD");
    await expect(page.getByText(LOAD_ERROR)).toHaveCount(0);
  });

  test("coming back reloads once and keeps what was typed", async ({ page }) => {
    const api = await mock(page);
    await open(page);
    await counted(page).fill("12345");
    const before = reportGets(api.gets).length;
    api.washes.push(wash("z", "KG900ZZ", { priceRsd: 1000 }));

    await comeBack(page);

    await expect(total(page)).toContainText("20.500 RSD");
    await expect(counted(page)).toHaveValue("12345");
    // Long enough for a second request to have been sent.
    await page.waitForTimeout(500);
    expect(reportGets(api.gets)).toHaveLength(before + 1);
  });

  test("a new day is shown on return when nothing was typed", async ({ page }) => {
    await page.clock.setFixedTime(atNoon(0));
    const api = await mock(page);
    await open(page);

    await page.clock.setFixedTime(atNoon(1));
    await comeBack(page);

    await expect.poll(() => api.gets).toContain(`/reports/daily?date=${day(1)}`);
    await expect(button(page, "Danas")).toHaveCount(0);
    await expect(page.getByText("Počeo je novi dan.", { exact: false })).toHaveCount(0);
  });

  for (const leave of ["save", "Danas"]) {
    test(`a new day does not throw away typed amounts: ${leave}`, async ({ page }) => {
      await page.clock.setFixedTime(atNoon(0));
      const api = await mock(page);
      await open(page);
      await counted(page).fill("17000");

      await page.clock.setFixedTime(atNoon(1));
      await comeBack(page);

      await expect(page.getByText("Počeo je novi dan.", { exact: false })).toBeVisible();
      await expect(counted(page)).toHaveValue("17000");
      expect(api.gets).not.toContain(`/reports/daily?date=${day(1)}`);
      if (leave === "save") {
        await save(page).click();
        await expect(outcome(page)).toContainText("Slaže se");
        expect(api.sent[0].path).toBe(`/reports/daily/${TODAY}/cash`);
        // Stays on the saved day, with the way to today next to it.
        await expect(button(page, "Danas")).toBeVisible();
      } else {
        await button(page, "Danas").click();
        await expect.poll(() => api.gets).toContain(`/reports/daily?date=${day(1)}`);
        await expect(counted(page)).toHaveValue("");
      }
      await expect(page.getByText("Počeo je novi dan.", { exact: false })).toHaveCount(0);
    });
  }

  test("a save that finishes late does not move the page back", async ({ page }) => {
    const api = await mock(page);
    api.delay = 1500;
    await open(page);
    await counted(page).fill("17000");
    const answered = page.waitForResponse((r) => r.request().method() === "PUT");
    await save(page).click();
    await button(page, "Prethodni dan").click();
    await expect.poll(() => api.gets).toContain(`/reports/daily?date=${day(-1)}`);
    await counted(page).fill("4321");

    await answered;
    await page.waitForTimeout(300);

    await expect(button(page, "Danas")).toBeVisible();
    await expect(counted(page)).toHaveValue("4321");
    expect(api.sent).toHaveLength(1);
    expect(api.sent[0].path).toBe(`/reports/daily/${TODAY}/cash`);
  });

  test("a late answer for an earlier day is not shown", async ({ page }) => {
    const api = await mock(page);
    api.revenueByDate = { [day(-1)]: 111, [day(-2)]: 222 };
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(`**/reports/daily?date=${day(-1)}`, async (route) => {
      await held;
      await route.fallback();
    });
    await open(page);
    await button(page, "Prethodni dan").click();
    await button(page, "Prethodni dan").click();
    await expect(total(page)).toContainText("222 RSD");

    const late = page.waitForResponse(`**/reports/daily?date=${day(-1)}`);
    release();
    await late;
    await page.waitForTimeout(300);
    await expect(total(page)).toContainText("222 RSD");
    await expect(total(page)).not.toContainText("111 RSD");
  });

  test("a late answer for an earlier day of reservations is not shown", async ({ page }) => {
    await mock(page);
    const list = (name: string) => [
      {
        id: name,
        startsAt: at("09:00"),
        endsAt: at("09:30"),
        status: 1,
        notes: null,
        createdBy: 0,
        bay: { id: "b1", name: "Boks 1" },
        service: { id: "s1", name: "Pranje", durationMinutes: 30, priceRsd: 1000 },
        customer: { id: name, name, phone: "+381600000000" },
      },
    ];
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/reservations?date=*", async (route) => {
      const date = new URL(route.request().url()).searchParams.get("date");
      if (date === day(-1)) await held;
      await route.fulfill({ json: list(date === day(-1) ? "Stari" : date === day(-2) ? "Novi" : "Danasnji"), headers: CORS });
    });
    await page.goto("/dashboard/reservations");
    await expect(page.getByText("Danasnji")).toBeVisible();
    await button(page, "←").click();
    await button(page, "←").click();
    await expect(page.getByText("Novi", { exact: true })).toBeVisible();

    const late = page.waitForResponse(`**/reservations?date=${day(-1)}`);
    release();
    await late;
    await page.waitForTimeout(300);
    await expect(page.getByText("Novi", { exact: true })).toBeVisible();
    await expect(page.getByText("Stari")).toHaveCount(0);
  });
});

const entry = (id: string, over: Record<string, unknown>) => ({
  id,
  at: at("09:05"),
  action: "wash.corrected",
  important: true,
  actor: { kind: "worker", name: "Jovana" },
  subject: { type: "Wash", id: "a", label: "BG100AA" },
  changes: [] as unknown[],
  reason: null,
  ...over,
});

const auditItems = [
  entry("1", {
    changes: [
      { field: "priceRsd", old: 1500, new: 500 },
      { field: "priceReason", old: null, new: "popust" },
    ],
    reason: "popust",
  }),
  entry("2", {
    action: "reservation.status",
    actor: { kind: "terminal", name: null },
    subject: { type: "Reservation", id: "r1", label: null },
    changes: [{ field: "status", old: 1, new: 5 }],
  }),
  entry("3", {
    action: "tenant.renamed",
    actor: { kind: "owner", name: null },
    subject: { type: "Tenant", id: "t", label: null },
    changes: [{ field: "displayName", old: "A", new: { nested: true } }],
  }),
  entry("4", {
    action: "cash.saved",
    subject: { type: "CashCount", id: "c", label: null },
    changes: [
      { field: "countedCashRsd", old: null, new: 16500 },
      { field: "tenantId", old: null, new: "0f000000-0000-4000-8000-000000000000" },
    ],
  }),
];

test.describe("audit", () => {
  const list = (page: Page) => page.getByRole("list", { name: "Promene" });

  test("reads as sentences, asks for important first and loads more", async ({ page }) => {
    const api = await mock(page);
    api.audit = auditItems;
    api.older = [entry("9", { action: "wash.voided", reason: "greška", changes: [{ field: "status", old: 1, new: 2 }] })];
    await page.goto("/dashboard/audit");

    const items = list(page).getByRole("listitem");
    await expect(items.nth(0)).toContainText("Jovana: ispravka naplate, cena 1.500 RSD → 500 RSD.");
    await expect(items.nth(0)).toContainText("Razlog: popust");
    await expect(items.nth(1)).toContainText("Tablet (bez PIN-a): promena rezervacije, status Potvrđena → Nije došao.");
    await expect(items.nth(2)).toContainText("Vlasnik: promena, drugi podatak A → (više podataka).");
    await expect(items.nth(3)).toContainText("brojanje kase, izbrojano u kasi 16.500 RSD.");
    const text = await list(page).innerText();
    expect(text).not.toMatch(/priceRsd|countedCashRsd|displayName|tenantId|0f000000|[{}]|reservation\.status/);
    await expect(page.getByLabel("Samo važno")).toBeChecked();
    expect(api.gets).toContain(`/audit?date=${TODAY}&important=true`);

    api.failOlder = true;
    await button(page, "Učitaj još").click();
    await expect(page.getByText("Starije promene nisu učitane. Pokušajte ponovo.")).toBeVisible();
    await expect(items).toHaveCount(4);
    api.failOlder = false;
    await button(page, "Učitaj još").click();
    await expect(items).toHaveCount(5);
    await expect(items.nth(4)).toContainText("storniranje pranja.");
    await expect(button(page, "Učitaj još")).toHaveCount(0);
    expect(api.gets).toContain(`/audit?date=${TODAY}&important=true&before=c1`);

    await page.getByLabel("Samo važno").uncheck();
    await expect.poll(() => api.gets).toContain(`/audit?date=${TODAY}&important=false`);
    await button(page, "Prethodni dan").click();
    await expect.poll(() => api.gets).toContain(`/audit?date=${day(-1)}&important=false`);
  });

  test("says which lockout of a worker it was, if the server does", async ({ page }) => {
    const api = await mock(page);
    const locked = (id: string, ...more: { field: string; old: null; new: number }[]) =>
      entry(id, {
        action: "worker.locked",
        subject: { type: "Worker", id: "w1", label: "Jovana" },
        changes: [{ field: "lockedUntil", old: null, new: at("12:00") }, ...more],
      });
    api.audit = [locked("1", { field: "lockoutCount", old: null, new: 3 }), locked("2")];
    await page.goto("/dashboard/audit");

    const items = list(page).getByRole("listitem");
    await expect(items.nth(0)).toContainText(/zaključan do \d\d:\d\d, zaključavanje po redu: 3\./);
    await expect(items.nth(1)).toContainText(/PIN zaključan posle pogrešnih pokušaja, zaključan do \d\d:\d\d\./);
    await expect(items.nth(1)).not.toContainText("po redu");
    await list(page).screenshot({ path: `${SCREENS}/audit-worker-locked.png`, animations: "disabled" });
  });

  test("shows the empty and the error state", async ({ page }) => {
    const api = await mock(page);
    api.fail = true;
    await page.goto("/dashboard/audit");
    await expect(page.getByText("Greška pri učitavanju istorije promena. Pokušajte ponovo.")).toBeVisible();
    await expect(page.getByText(/Nema .*promena/)).toHaveCount(0);

    api.fail = false;
    await button(page, "Pokušaj ponovo").click();
    await expect(page.getByText("Nema važnih promena za izabrani dan.")).toBeVisible();
  });
});

test.describe("audit changes as the server sends them", () => {
  const change = (field: string, next: unknown, old: unknown = null) => ({ field, old, new: next });

  test("names the service, bay and worker and leaves no field unnamed", async ({ page }) => {
    const api = await mock(page);
    api.audit = [
      entry("1", {
        action: "wash.started",
        changes: [
          change("bayName", "Boks 1"),
          change("serviceName", "Spoljno pranje"),
          change("plateNumber", "BG100AA"),
          change("workerName", "Jovana"),
          change("startedAt", at("08:00")),
          change("listPriceRsd", 1500),
          change("status", 0),
        ],
      }),
      entry("2", {
        action: "wash.extra_added",
        changes: [change("serviceName", "Vosak"), change("priceRsd", 500), change("listPriceRsd", 2000, 1500)],
      }),
      entry("3", {
        action: "wash.completed",
        changes: [
          change("status", 1, 0),
          change("completedAt", at("08:40")),
          change("workerName", "Marko"),
          change("priceRsd", 1500),
          change("paymentMethod", 1),
        ],
      }),
      entry("4", {
        action: "wash.voided",
        actor: { kind: "owner", name: null },
        changes: [change("status", 2, 1), change("voidedAt", at("09:00"))],
        reason: "greška",
      }),
      entry("5", {
        action: "cash.saved",
        actor: { kind: "owner", name: null },
        subject: { type: "CashCount", id: "c", label: "2. januar 2026." },
        changes: [
          change("date", "2026-01-02"),
          change("openingCashRsd", 5000),
          change("countedCashRsd", 6500),
          change("posCardRsd", 0),
          change("note", "sitniš"),
        ],
      }),
    ];
    await page.goto("/dashboard/audit");

    const items = page.getByRole("list", { name: "Promene" }).getByRole("listitem");
    await expect(items.nth(0)).toContainText(
      "početak pranja, boks Boks 1, usluga Spoljno pranje, tablica BG100AA, radnik Jovana, ukupno po cenovniku 1.500 RSD.",
    );
    await expect(items.nth(1)).toContainText(
      "dodata usluga Vosak, cena dodatka 500 RSD, ukupno po cenovniku 1.500 RSD → 2.000 RSD.",
    );
    await expect(items.nth(2)).toContainText("naplata pranja, radnik Marko, cena 1.500 RSD, plaćanje Kartica.");
    await expect(items.nth(3)).toContainText("Vlasnik: storniranje pranja.");
    await expect(items.nth(4)).toContainText("Kasa · 2. januar 2026.");
    await expect(items.nth(4)).toContainText(
      "početno stanje kase 5.000 RSD, izbrojano u kasi 6.500 RSD, zbir sa POS terminala 0 RSD, napomena sitniš.",
    );
    await expect(page.getByText("drugi podatak")).toHaveCount(0);
  });

  const settings = (id: string, action: string, changes: unknown[]) =>
    entry(id, { action, changes, subject: { type: "Tenant", id: "t1", label: null }, actor: { kind: "owner", name: null } });
  // As the server writes it: a closed day has no times at all.
  const week = (over: Record<number, [string, string] | null> = {}) =>
    [1, 2, 3, 4, 5, 6, 7].map((day) => {
      const times = day in over ? over[day] : ["08:00", "18:00"];
      return times ? { day, opensAt: times[0], closesAt: times[1] } : { day };
    });

  test("reads changes of the settings at 390", async ({ page }) => {
    await page.setViewportSize(SIZES[0]);
    const api = await mock(page);
    api.audit = [
      settings("1", "tenant.name", [change("name", "Sjaj Plus", "Sjaj")]),
      settings("2", "tenant.address", [change("address", null, "Bulevar 1")]),
      settings("3", "tenant.phone", [change("phoneChanged", true)]),
      settings("4", "tenant.brand_color", [change("brandColor", "#FF8800")]),
      settings("5", "tenant.logo", [change("logoVersion", "0123abcd")]),
      settings("6", "tenant.logo", [change("logoVersion", "4567ef01", "0123abcd")]),
      settings("7", "tenant.logo", [change("logoVersion", null, "4567ef01")]),
      settings("8", "tenant.opening_hours", [
        change("openingHours", week({ 2: null, 3: ["10:00", "13:00"], 7: ["09:00", "14:00"] }), week({ 7: null })),
      ]),
    ];
    await page.goto("/dashboard/audit");

    const items = page.getByRole("list", { name: "Promene" }).getByRole("listitem");
    await expect(items.nth(0)).toContainText("Podešavanja");
    await expect(items.nth(0)).toContainText("promena naziva, naziv Sjaj → Sjaj Plus.");
    await expect(items.nth(1)).toContainText("promena adrese, adresa Bulevar 1 → —.");
    await expect(items.nth(2)).toContainText("promena telefona.");
    await expect(items.nth(3)).toContainText("promena boje, boja #FF8800.");
    await expect(items.nth(4)).toContainText("dodat logo.");
    await expect(items.nth(5)).toContainText("zamenjen logo.");
    await expect(items.nth(6)).toContainText("uklonjen logo.");
    await expect(items.nth(7)).toContainText(
      "promena radnog vremena, utorak: 08:00–18:00 → zatvoreno, sreda: 08:00–18:00 → 10:00–13:00, nedelja: zatvoreno → 09:00–14:00.",
    );
    const text = await page.getByRole("list", { name: "Promene" }).innerText();
    expect(text).not.toMatch(/phoneChanged|logoVersion|openingHours|opensAt|brandColor|0123abcd|Ostalo|drugi podatak|[{}]/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(SIZES[0].width);
  });

  test("survives missing and unknown values of the settings", async ({ page }) => {
    const api = await mock(page);
    api.audit = [
      settings("1", "tenant.opening_hours", [change("openingHours", "?", week())]),
      settings("2", "tenant.opening_hours", [change("openingHours", [null, 5, { day: 9 }, { day: 2 }])]),
      settings("3", "tenant.logo", []),
      settings("4", "tenant.something_new", [change("somethingNew", { a: 1 })]),
    ];
    await page.goto("/dashboard/audit");

    const items = page.getByRole("list", { name: "Promene" }).getByRole("listitem");
    await expect(items.nth(0)).toContainText("Vlasnik: promena radnog vremena.");
    await expect(items.nth(1)).toContainText("promena radnog vremena, utorak: zatvoreno.");
    await expect(items.nth(2)).toContainText("promena logoa.");
    await expect(items.nth(3)).toContainText("promena, drugi podatak (više podataka).");
  });
});

test.describe("a long attention list", () => {
  const items = (count: number) =>
    Array.from({ length: count }, (_, i) => ({
      kind: "no_show",
      at: at("10:00"),
      washId: null,
      reservationId: `r${i}`,
      plateNumber: null,
      customerName: `Kupac ${i + 1}`,
      customerPhone: "+381 60 123 4567",
      worker: null,
      text: "Termin u 11:00.",
    }));
  const check = (page: Page) => section(page, "Obratite pažnju");
  const toggle = (page: Page, count = 15) => button(page, `Obratite pažnju (${count})`);
  const box = async (locator: Locator) => (await locator.boundingBox())!;
  const sameHeight = async (page: Page) => {
    await expect
      .poll(async () => Math.abs((await box(check(page))).height - (await box(kasa(page))).height))
      .toBeLessThanOrEqual(1);
  };
  const shots = async (page: Page, name: string, fullPage = false) => {
    for (const theme of ["light", "dark"] as const) {
      await page.evaluate((value) => document.documentElement.setAttribute("data-dashboard-theme", value), theme);
      await page.screenshot({
        path: `${SCREENS}/owner-attention-${name}${theme === "dark" ? "-dark" : ""}.png`,
        animations: "disabled",
        fullPage,
      });
    }
  };

  test("is as tall as the cash box and scrolls inside at 1280", async ({ page }) => {
    const api = await mock(page);
    api.attention = items(15);
    await page.setViewportSize(SIZES[1]);
    await open(page);

    const list = check(page).getByRole("list");
    await expect(check(page).getByRole("heading")).toHaveText("Obratite pažnju (15)", { useInnerText: true });
    await expect(toggle(page)).toBeHidden();
    await sameHeight(page);
    expect(await list.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0);
    const below = await box(section(page, "Po radnicima"));
    const cash = await box(kasa(page));
    expect(Math.abs(below.y - (cash.y + cash.height) - 16)).toBeLessThanOrEqual(1);
    await shots(page, "long-1280x800", true);

    await check(page).scrollIntoViewIfNeeded();
    const heading = await box(check(page).getByRole("heading"));
    await list.focus();
    await page.keyboard.press("End");
    await expect(list.getByRole("listitem").last()).toBeInViewport();
    await expect.poll(() => list.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThanOrEqual(1);
    // The wheel at the end of the list does not move the page on.
    await list.hover();
    await page.mouse.wheel(0, 2000);
    await page.waitForTimeout(300);
    expect(await box(check(page).getByRole("heading"))).toEqual(heading);

    // An error makes the cash box taller; the list follows.
    const before = (await box(kasa(page))).height;
    await save(page).click();
    await expect(kasa(page).getByRole("alert")).toBeVisible();
    expect((await box(kasa(page))).height).toBeGreaterThan(before);
    await sameHeight(page);

    api.attention = items(1);
    await page.reload();
    await expect(check(page).getByRole("listitem")).toHaveCount(1);
    await sameHeight(page);
    // Nothing to scroll in the box, so the wheel over it moves the page.
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    await list.hover();
    const y = await page.evaluate(() => window.scrollY);
    await page.mouse.wheel(0, 300);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(y);
  });

  test("is collapsed behind a button at 390", async ({ page }) => {
    const api = await mock(page);
    api.attention = items(15);
    await page.setViewportSize(SIZES[0]);
    await open(page);

    const rows = check(page).getByRole("listitem");
    const first = check(page).getByText("Kupac 1", { exact: true });
    const noOverflow = async () =>
      expect(
        await page.evaluate(() =>
          [document.documentElement, document.querySelector("main")!].map((el) => el.scrollWidth - el.clientWidth),
        ),
      ).toEqual([0, 0]);

    await expect(toggle(page)).toHaveAttribute("aria-expanded", "false");
    expect((await box(toggle(page))).height).toBeGreaterThanOrEqual(44);
    await expect(first).toBeHidden();
    await expect(rows).toHaveCount(0);
    await noOverflow();
    await check(page).scrollIntoViewIfNeeded();
    await shots(page, "collapsed-390x844");

    await toggle(page).click();
    await expect(toggle(page)).toHaveAttribute("aria-expanded", "true");
    await expect(rows).toHaveCount(15);
    const list = check(page).getByRole("list");
    expect(await list.getAttribute("id")).toBe(await toggle(page).getAttribute("aria-controls"));
    expect(await list.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0);
    await noOverflow();
    await shots(page, "open-390x844", true);
    // A reload of the same day leaves it open.
    api.washes.push(wash("z", "KG900ZZ", { priceRsd: 1000 }));
    await comeBack(page);
    await expect(total(page)).toContainText("20.500 RSD");
    await expect(first).toBeVisible();
    await toggle(page).click();
    await expect(first).toBeHidden();

    const link = page.getByRole("link", { name: "Za proveru: 15" });
    for (let turn = 0; turn < 2; turn++) {
      await link.click();
      await expect(toggle(page)).toHaveAttribute("aria-expanded", "true");
      await expect(toggle(page)).toBeInViewport();
      await expect(first).toBeInViewport();
      await toggle(page).click();
      await expect(first).toBeHidden();
      await link.scrollIntoViewIfNeeded();
    }

    await toggle(page).click();
    await button(page, "Prethodni dan").click();
    await expect(toggle(page)).toHaveAttribute("aria-expanded", "false");
    await button(page, "Danas").click();
    await expect(button(page, "Danas")).toHaveCount(0);
    await expect(toggle(page)).toHaveAttribute("aria-expanded", "false");
  });
});

// The real API, read only: any write fails the test. Needs the running backend and
// a fresh owner login.
test.describe("real data", () => {
  const PAST = "2026-01-02";
  const rsd = (amount: number) => `${amount.toLocaleString("sr-Latn-RS")} RSD`;

  async function pickDay(page: Page, date: string) {
    const [year, month] = date.split("-").map(Number);
    const [nowYear, nowMonth] = day().split("-").map(Number);
    await page.locator('[aria-haspopup="dialog"]').click();
    for (let i = (nowYear - year) * 12 + nowMonth - month; i > 0; i--) {
      await button(dialog(page), "Prethodni mesec").click();
    }
    await dialog(page)
      .locator(`[data-day="${date}"]:not([data-outside])`)
      .getByRole("button")
      .click();
    await expect(dialog(page)).toBeHidden();
  }

  const answer = (page: Page, path: string) =>
    page.waitForResponse((r) => r.url().includes(path) && r.request().method() === "GET" && r.ok());

  test("the day and the history match what the API answers", async ({ page, context }) => {
    const writes: string[] = [];
    await page.route(/:8080\//, (route) => {
      const request = route.request();
      const method = request.method();
      if (method === "GET" || method === "OPTIONS" || request.url().endsWith("/auth/refresh")) return route.continue();
      writes.push(`${method} ${request.url()}`);
      return route.abort();
    });
    // The refresh token rotates: the next run must get the new one.
    let refreshed = false;
    page.on("response", (r) => {
      if (r.url().endsWith("/auth/refresh") && r.ok()) refreshed = true;
    });

    for (const size of SIZES) {
      await page.setViewportSize(size);
      for (const date of [TODAY, PAST]) {
        const shot = (view: string) =>
          page.screenshot({
            path: `${SCREENS}/real-${view}-${date}-${size.width}x${size.height}.png`,
            animations: "disabled",
            fullPage: true,
          });

        const reportAnswer = answer(page, `/reports/daily?date=${date}`);
        const washesAnswer = answer(page, `/washes?date=${date}`);
        await page.goto("/dashboard/day");
        if (date !== TODAY) await pickDay(page, date);
        const report = await (await reportAnswer).json();
        const washes = await (await washesAnswer).json();

        const { totals } = report;
        const figure = (label: string) => total(page).getByText(label, { exact: true }).locator("xpath=following-sibling::p");
        await expect(figure("Broj pranja")).toHaveText(String(totals.count));
        await expect(figure("Ukupno")).toHaveText(rsd(totals.revenueRsd));
        await expect(figure("Keš")).toHaveText(rsd(totals.cashRsd));
        await expect(figure("Kartica")).toHaveText(rsd(totals.cardRsd));
        await expect(total(page)).toContainText(`U toku: ${totals.inProgressCount} · Stornirano: ${totals.voidedCount}`);
        if (report.cash) {
          await expect(outcome(page)).toContainText(
            `U kasi treba: ${rsd(report.cash.expectedCashRsd)} · izbrojano: ${rsd(report.cash.countedCashRsd)}`,
          );
        } else {
          await expect(outcome(page)).toContainText("Kasa još nije prebrojana");
        }
        const rows = (name: string) => section(page, name).getByRole("listitem");
        if (size.width === 390 && report.attention.length > 0) {
          await button(page, `Obratite pažnju (${report.attention.length})`).click();
        }
        await expect(rows("Obratite pažnju")).toHaveCount(report.attention.length);
        await expect(rows("Po radnicima")).toHaveCount(report.byWorker.length);
        for (const [i, w] of report.byWorker.entries()) {
          await expect(rows("Po radnicima").nth(i)).toContainText(w.worker.name);
          await expect(rows("Po radnicima").nth(i)).toContainText(rsd(w.revenueRsd));
        }
        await expect(rows("Po uslugama")).toHaveCount(report.byService.length);
        for (const [i, s] of report.byService.entries()) {
          await expect(rows("Po uslugama").nth(i)).toContainText(s.service.name);
          await expect(rows("Po uslugama").nth(i)).toContainText(rsd(s.listRsd));
        }
        await expect(rows("Pranja tog dana")).toHaveCount(washes.length);
        await shot("day");

        let auditAnswer = answer(page, `/audit?date=${TODAY}`);
        await page.goto("/dashboard/audit");
        let audit = await (await auditAnswer).json();
        if (date !== TODAY) {
          auditAnswer = answer(page, `/audit?date=${date}`);
          await pickDay(page, date);
          audit = await (await auditAnswer).json();
        }
        const list = page.getByRole("list", { name: "Promene" });
        if (audit.items.length) await expect(list.getByRole("listitem")).toHaveCount(audit.items.length);
        else await expect(page.getByText("Nema važnih promena za izabrani dan.")).toBeVisible();
        await shot("audit");
        // Every change, not only the important ones.
        auditAnswer = answer(page, `/audit?date=${date}&important=false`);
        await page.getByLabel("Samo važno").uncheck();
        const all = await (await auditAnswer).json();
        if (all.items.length) await expect(list.getByRole("listitem")).toHaveCount(all.items.length);
        await expect(page.getByText("drugi podatak")).toHaveCount(0);
        await expect(page.getByText("(više podataka)")).toHaveCount(0);
        await shot("audit-all");
        console.log(
          `${date} ${size.width}: washes ${washes.length}, total ${totals.revenueRsd}, attention ${report.attention.length}, ` +
            `audit ${audit.items.length}/${all.items.length}, actions ${[...new Set(all.items.map((i: { action: string }) => i.action))]}`,
        );
      }
    }

    expect(writes).toEqual([]);
    if (refreshed) await context.storageState({ path: ROLES.owner.state });
  });
});

test.describe("owner reservations", () => {
  test("an API error is not an empty day", async ({ page }) => {
    const api = await mock(page);
    api.fail = true;
    await page.goto("/dashboard/reservations");

    await expect(page.getByText("Greška pri učitavanju rezervacija. Pokušajte ponovo.")).toBeVisible();
    await expect(page.getByText("Nema rezervacija za izabrani dan.")).toHaveCount(0);
    api.fail = false;
    await button(page, "Pokušaj ponovo").click();
    await expect(page.getByText("Nema rezervacija za izabrani dan.")).toBeVisible();
  });

  test("the calendar has every active bay and the list names a no-show", async ({ page }) => {
    const api = await mock(page);
    await page.goto("/dashboard/reservations");
    await button(page, "Kalendar").click();
    await expect(page.getByText("Boks 1", { exact: true })).toBeVisible();
    await expect(page.getByText("Boks 2", { exact: true })).toBeVisible();
    await expect(page.getByText("Stari boks")).toHaveCount(0);

    api.reservations = [
      {
        id: "r1",
        startsAt: at("09:00"),
        endsAt: at("09:30"),
        status: 5,
        notes: null,
        createdBy: 0,
        bay: { id: "b1", name: "Boks 1" },
        service: { id: "s1", name: "Pranje", durationMinutes: 30, priceRsd: 1000 },
        customer: { id: "c", name: "Ana", phone: "+381600000000" },
      },
    ];
    await page.reload();
    await expect(page.getByRole("cell", { name: "Nije došao" })).toBeVisible();
  });
});

for (const size of SIZES) {
  test(`owner layout and screenshots at ${size.width}x${size.height}`, async ({ page }) => {
    await page.setViewportSize(size);
    const api = await mock(page);
    const shot = async (view: string, fullPage = false) => {
      const overflow = await page.evaluate(() =>
        [document.documentElement, ...document.querySelectorAll('main, [role="dialog"]')].map(
          (el) => el.scrollWidth - el.clientWidth,
        ),
      );
      expect(overflow, view).toEqual(overflow.map(() => 0));
      await page.screenshot({
        path: `${SCREENS}/owner-${view}-${size.width}x${size.height}.png`,
        animations: "disabled",
        fullPage,
      });
    };
    const touchTargets = async (scope: Page | Locator) => {
      if (size.width > 390) return;
      for (const target of await scope.locator('button:visible, input:visible:not([type="radio"]):not([type="checkbox"]), textarea:visible, a:visible').all()) {
        const box = (await target.boundingBox())!;
        expect(Math.round(box.height), await target.innerText()).toBeGreaterThanOrEqual(44);
        expect(Math.round(box.width), await target.innerText()).toBeGreaterThanOrEqual(44);
      }
    };

    await open(page);
    await counted(page).fill("16500");
    await save(page).click();
    await expect(outcome(page)).toContainText("Manjak 500 RSD");
    await page.evaluate(() => window.scrollTo(0, 0));
    await touchTargets(page.locator("aside, main"));
    await shot("day-shortage");
    await shot("day-shortage-full", true);
    await kasa(page).scrollIntoViewIfNeeded();
    await shot("cash-form");

    await button(washRow(page, "BG100AA"), "Storniraj").click();
    await dialog(page).evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    await touchTargets(dialog(page));
    await shot("void-dialog");
    await button(dialog(page), "Otkaži").click();

    await button(washRow(page, "BG100AA"), "Ispravi").click();
    await dialog(page).evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    await touchTargets(dialog(page));
    await shot("correct-dialog");
    await button(dialog(page), "Otkaži").click();

    await counted(page).fill("17000");
    await pos(page).fill("7500");
    await save(page).click();
    await expect(outcome(page)).toContainText("Kartice: Slaže se");
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.locator("main").evaluate((el) => el.scrollTo(0, 0));
    await shot("day-match");

    await page.locator('[aria-haspopup="dialog"]').first().click();
    await dialog(page).evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    await shot("calendar-dialog");
    await dialog(page).getByRole("button", { name: "Zatvori" }).click();

    api.empty = true;
    api.washes = [];
    api.cash = null;
    await page.reload();
    await expect(section(page, "Obratite pažnju")).toContainText("Nema ničeg neobičnog.");
    await shot("day-empty");
    await shot("day-empty-full", true);

    api.audit = auditItems;
    await page.goto("/dashboard/audit");
    await expect(page.getByRole("list", { name: "Promene" })).toBeVisible();
    await touchTargets(page.locator("main"));
    await shot("audit");
  });
}
