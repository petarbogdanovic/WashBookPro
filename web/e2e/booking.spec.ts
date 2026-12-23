import { expect, test, type Locator, type Page, type Route } from "@playwright/test";
import QRCode from "qrcode";
import { ROLES, SLUG } from "./roles";

// The public pages need no login. All but the last test fake the API.

const API = "http://localhost:8080";
const CORS = { "access-control-allow-origin": "http://localhost:3000" };
const PHONE = { width: 390, height: 844 };
const SIZES = [PHONE, { width: 1280, height: 800 }];
// Wednesday, 11:00 in Belgrade.
const NOW = "2026-12-23T11:00:00+01:00";
const PAGE = `/book/${SLUG}`;
const screens = () => `${test.info().project.outputDir}/screens`;

const services = [
  { id: "s1", name: "Automobil — obično pranje", vehicleCategory: "Car", serviceType: "Basic", durationMinutes: 30, priceRsd: 800 },
  { id: "s2", name: "Kombi — obično pranje", vehicleCategory: "Van", serviceType: "Basic", durationMinutes: 60, priceRsd: 1400 },
];

const tenant = {
  id: "t1",
  name: "Autopraonica Perić",
  slug: SLUG,
  address: "Bulevar Nemanjića 25, Niš",
  phone: "018/123-456",
  openingTime: "08:00",
  closingTime: "18:00",
  // Closed on Sundays.
  openingHours: [1, 2, 3, 4, 5, 6, 7].map((day) => ({
    day,
    opensAt: day === 7 ? null : "08:00",
    closesAt: day === 7 ? null : "18:00",
  })),
  brandColor: "#FFE600" as string | null,
  logoVersion: "v1" as string | null,
};

async function mockApi(page: Page, wash: Partial<typeof tenant> | "fail" = {}) {
  const api = { sent: [] as Record<string, unknown>[], emailSent: true };
  const logo = await QRCode.toBuffer("logo", { width: 96, margin: 1 });

  await page.route(`${API}/**`, (route: Route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fallback();
    const path = new URL(request.url()).pathname;
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body as object, headers: CORS });

    if (path.endsWith("/logo")) return route.fulfill({ body: logo, contentType: "image/png", headers: CORS });
    if (path === `/tenants/by-slug/${SLUG}`) {
      return wash === "fail" ? json({}, 500) : json({ ...tenant, ...wash });
    }
    if (path === "/services") return json(services);
    if (path === "/availability") {
      const date = new URL(request.url()).searchParams.get("date");
      return json([
        { startsAt: `${date}T09:00:00+01:00`, endsAt: `${date}T10:00:00+01:00`, bayId: "b1", bayName: "Boks 1" },
      ]);
    }
    if (path === "/reservations") {
      api.sent.push(request.postDataJSON());
      return json({ id: "r1", status: 1, emailSent: api.emailSent }, 201);
    }
    return json({}, 404);
  });
  return api;
}

async function open(page: Page, size = PHONE) {
  await page.clock.setFixedTime(NOW);
  await page.setViewportSize(size);
  await page.goto(PAGE);
  await expect(page.getByRole("button", { name: /Kombi — obično pranje/ })).toBeVisible();
}

// Both layouts are mounted; only one is shown.
const visible = (page: Page, selector: string) => page.locator(selector).filter({ visible: true });
const dayCell = (page: Page, date: string) => visible(page, `[data-day="${date}"] button`);
const field = (page: Page, label: string) =>
  visible(page, `label:has-text("${label}") + input, label:has-text("${label}") + textarea`);
const times = (page: Page) => page.getByRole("button", { name: /^\d{2}:\d{2}$/ });

async function fillCustomer(page: Page, name: string, email: string) {
  await field(page, "Ime i prezime").fill(name);
  await field(page, "Telefon").fill("+381601234567");
  await field(page, "Email").fill(email);
}

test("the header shows the wash, with map, phone and hours", async ({ page }) => {
  await mockApi(page);
  await open(page);
  const header = page.locator("header");

  await expect(header.getByRole("heading", { level: 1 })).toHaveText("Autopraonica Perić");
  await expect(header.getByRole("img", { name: "Logo: Autopraonica Perić" })).toHaveAttribute(
    "src",
    `${API}/tenants/by-slug/${SLUG}/logo?v=v1`,
  );
  const map = header.getByRole("link", { name: "Otvori mapu" });
  await expect(map).toHaveAttribute(
    "href",
    `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent("Autopraonica Perić, Bulevar Nemanjića 25, Niš")}`,
  );
  await expect(map).toHaveAttribute("rel", "noopener noreferrer");
  await expect(header.getByRole("link", { name: "018/123-456" })).toHaveAttribute("href", "tel:018123456");
  await expect(header).toContainText("Za otkazivanje termina pozovite perionicu.");

  // The brand color fills only the band, with text that can be read on it.
  const band = header.getByTestId("brand-band");
  await expect(band).toHaveCSS("background-color", "rgb(255, 230, 0)");
  await expect(band).toHaveCSS("color", "rgb(10, 14, 39)");
  await expect(map).toHaveCSS("color", "rgb(37, 99, 235)");

  await expect(header.getByRole("term")).toHaveCount(0);
  await header.getByRole("button", { name: "Danas 08:00–18:00" }).click();
  await expect(header.getByRole("term")).toHaveCount(7);
  await expect(header.getByRole("definition").last()).toHaveText("Zatvoreno");
  await header.getByRole("button", { name: "Danas 08:00–18:00" }).click();

  // The first step starts on the first screen of a phone.
  const step = (await page.getByRole("heading", { name: "Izaberi kategoriju" }).boundingBox())!;
  const chip = (await page.getByRole("button", { name: "Kombi", exact: true }).boundingBox())!;
  expect(step.y).toBeLessThan(PHONE.height / 2);
  expect(chip.y + chip.height).toBeLessThan(PHONE.height);
});

test("a dark brand color gets white text, and without a logo the initials stand in", async ({ page }) => {
  await mockApi(page, { brandColor: "#14532D", logoVersion: null });
  await open(page);
  const band = page.getByTestId("brand-band");

  await expect(band).toHaveCSS("color", "rgb(255, 255, 255)");
  await expect(band.getByRole("img")).toHaveCount(0);
  await expect(band).toContainText("AP");
});

test("a closed day is said and cannot be picked", async ({ page }) => {
  await mockApi(page);
  await page.clock.setFixedTime("2026-12-27T11:00:00+01:00"); // Sunday
  await page.setViewportSize(PHONE);
  await page.goto(PAGE);
  await expect(page.getByRole("button", { name: "Danas zatvoreno" })).toBeVisible();

  await page.getByRole("button", { name: /Kombi — obično pranje/ }).click();
  await expect(dayCell(page, "2026-12-27")).toBeDisabled();
  await expect(dayCell(page, "2026-12-28")).toBeEnabled();
});

// 60 days from NOW is 21 February 2027, a Sunday, so the wash is open all week here.
const everyDay = tenant.openingHours.map((d) => ({ ...d, opensAt: "08:00", closesAt: "18:00" }));

for (const size of SIZES) {
  test(`online booking ends 60 days ahead: ${size.width}x${size.height}`, async ({ page }) => {
    await mockApi(page, { openingHours: everyDay });
    await open(page, size);
    await page.getByRole("button", { name: /Kombi — obično pranje/ }).click();
    const next = page.getByRole("button", { name: /next month/i });
    await next.click();
    await next.click();

    await expect(page.getByText("februar 2027.").filter({ visible: true })).toBeVisible();
    await expect(dayCell(page, "2027-02-21")).toBeEnabled();
    await expect(dayCell(page, "2027-02-22")).toBeDisabled();
    await expect(next).toBeDisabled();

    // The arrow that leads nowhere looks it, and does not light up under the pointer.
    await expect(next).toHaveCSS("opacity", "0.3");
    await expect(page.getByRole("button", { name: /previous month/i })).toHaveCSS("opacity", "1");
    await next.hover();
    // Let the color transition end, or the background is still transparent at its start.
    await next.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    await expect(next).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    if (size === PHONE) {
      await page.screenshot({ path: `${screens()}/booking-last-month-390x844.png` });
    }

    // The keyboard does not get past the last day either.
    await dayCell(page, "2027-02-21").focus();
    for (const key of ["ArrowRight", "ArrowDown", "PageDown"]) {
      await page.keyboard.press(key);
      await expect(dayCell(page, "2027-02-21")).toBeFocused();
    }
    await dayCell(page, "2027-02-21").click();
    await expect(times(page)).toHaveCount(1);
  });
}

test.describe("in a browser that is already on the next day", () => {
  test.use({ timezoneId: "Pacific/Auckland" });

  test("both ends of the calendar are Belgrade days", async ({ page }) => {
    await mockApi(page, { openingHours: everyDay });
    await page.clock.setFixedTime("2026-12-23T23:30:00+01:00");
    await page.setViewportSize(PHONE);
    await page.goto(PAGE);
    await page.getByRole("button", { name: /Kombi — obično pranje/ }).click();

    await expect(dayCell(page, "2026-12-23")).toBeEnabled();
    await expect(dayCell(page, "2026-12-22")).toBeDisabled();
    const next = page.getByRole("button", { name: /next month/i });
    await next.click();
    await next.click();
    await expect(dayCell(page, "2027-02-21")).toBeEnabled();
    await expect(dayCell(page, "2027-02-22")).toBeDisabled();
  });
});

test("booking works when the wash's header cannot be loaded", async ({ page }) => {
  await mockApi(page, "fail");
  await open(page);

  await expect(page.locator("header")).toHaveCount(0);
  await page.getByRole("button", { name: /Kombi — obično pranje/ }).click();
  await dayCell(page, "2026-12-27").click();
  await expect(times(page)).toHaveCount(1);
});

test("categories are in Serbian and the overview never says undefined", async ({ page }) => {
  await mockApi(page);
  await open(page, SIZES[1]);
  const overview = page.getByRole("complementary");

  await expect(page.getByRole("button", { name: "Automobil", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /^(Car|Van)$/ })).toHaveCount(0);

  // A service picked straight from the list, without a category chip.
  await page.getByRole("button", { name: /Kombi — obično pranje/ }).click();
  await expect(overview).toContainText("Kombi · Kombi — obično pranje");
  await expect(overview).not.toContainText("undefined");
  await dayCell(page, "2026-12-28").click();
  await times(page).click();
  await fillCustomer(page, "Marko Marković", "marko@example.com");
  await page.getByRole("button", { name: "Dalje" }).click();
  await expect(page.getByRole("definition").filter({ hasText: "Kombi · Kombi — obično pranje" }).first()).toBeVisible();
  await expect(page.locator("body")).not.toContainText("undefined");

  // Another category drops the service picked from the first one.
  await overview.getByRole("button", { name: "Promeni" }).first().click();
  await page.getByRole("button", { name: "Automobil", exact: true }).click();
  await expect(overview).not.toContainText("Kombi — obično pranje");
});

test("a booking ends with how to cancel it, and the data notice is one tap away", async ({ page, context }) => {
  const api = await mockApi(page);
  await open(page);
  await page.getByRole("button", { name: /Kombi — obično pranje/ }).click();
  await dayCell(page, "2026-12-28").click();
  await times(page).click();
  await fillCustomer(page, "Marko Marković", "marko@example.com");

  const notice = page.getByRole("link", { name: "Obaveštenje o podacima o ličnosti" });
  await expect(notice).toHaveAttribute("href", `${PAGE}/privatnost`);
  await expect(notice).toHaveAttribute("target", "_blank");
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await page.screenshot({ path: `${screens()}/booking-form-${size.width}x${size.height}.png`, fullPage: true });
  }
  await page.setViewportSize(PHONE);

  await page.getByRole("button", { name: "Dalje" }).click();
  await page.getByRole("button", { name: "Potvrdi rezervaciju" }).click();
  // Only an id in the address: nothing personal, nothing that can be forged.
  await expect(page).toHaveURL(`http://localhost:3000${PAGE}/success?id=r1`);
  await expect(page.getByText("Pozdrav, Marko Marković!")).toBeVisible();
  await expect(page.getByText("Ako ne možete da dođete, otkažite termin pozivom na")).toBeVisible();
  await page.reload();
  await expect(page.getByText("Pozdrav, Marko Marković!")).toBeVisible();
  await expect(page.getByText("1.400 RSD")).toBeVisible();
  await expect(page.getByRole("link", { name: "018/123-456" }).first()).toHaveAttribute("href", "tel:018123456");
  await expect(page.locator("header")).toContainText("Autopraonica Perić");
  expect(api.sent).toHaveLength(1);
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await page.screenshot({ path: `${screens()}/booking-success-${size.width}x${size.height}.png`, fullPage: true });
  }
  expect(context.pages()).toHaveLength(1);
});

const NAME_ERROR =
  "Ime ne sme da sadrži „/“, „:“, „@“, „www.“ ni tačku iza koje odmah slede slova (kao u „sajt.com“). Posle tačke ostavite razmak.";
const PLATE_ERROR =
  "Tablica ne sme da sadrži „/“, „:“, „@“, „www.“ ni tačku iza koje odmah slede slova. Unesite samo registarsku oznaku.";

test("a refused booking says why and leads back to what was typed", async ({ page }) => {
  await mockApi(page);
  let body: object | undefined = { error: "Server kaže: <b>proverite ime</b>." };
  await page.route(`${API}/reservations`, (route) => {
    if (route.request().method() === "OPTIONS") return route.fallback();
    return route.fulfill({ status: 400, json: body, body: body ? undefined : "", headers: CORS });
  });
  await open(page);
  await page.getByRole("button", { name: /Kombi — obično pranje/ }).click();
  await dayCell(page, "2026-12-28").click();
  await times(page).click();
  await fillCustomer(page, "Marko Marković", "marko@example.com");
  await page.getByRole("button", { name: "Dalje" }).click();
  await page.getByRole("button", { name: "Potvrdi rezervaciju" }).click();

  // Shown as text, not as markup.
  await expect(page.getByText("Server kaže: <b>proverite ime</b>.")).toBeVisible();
  await expect(page.getByText("Greška pri slanju rezervacije")).toHaveCount(0);
  await page.getByRole("button", { name: "Izmeni podatke" }).click();
  await expect(field(page, "Ime i prezime")).toHaveValue("Marko Marković");
  await expect(field(page, "Telefon")).toHaveValue("+381601234567");
  await expect(field(page, "Email")).toHaveValue("marko@example.com");

  body = undefined;
  await page.getByRole("button", { name: "Dalje" }).click();
  await page.getByRole("button", { name: "Potvrdi rezervaciju" }).click();
  await expect(page.getByText("Greška pri slanju rezervacije. Pokušajte ponovo.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Izmeni podatke" })).toHaveCount(0);
});

const DAILY_LIMIT = "Limit online rezervacija za danas je dostignut. Za termin možete pozvati autopraonicu.";
const SHORT_LIMIT = "Previše pokušaja. Pokušajte ponovo za nekoliko minuta.";

for (const size of SIZES) {
  test(`a limited booking shows the server's text and keeps the data: ${size.width}x${size.height}`, async ({ page }) => {
    await mockApi(page);
    let body: object | undefined = { error: DAILY_LIMIT };
    await page.route(`${API}/reservations`, (route) => {
      if (route.request().method() === "OPTIONS") return route.fallback();
      return route.fulfill({ status: 429, json: body, body: body ? undefined : "", headers: CORS });
    });
    await open(page, size);
    await page.getByRole("button", { name: /Kombi — obično pranje/ }).click();
    await dayCell(page, "2026-12-28").click();
    await times(page).click();
    await fillCustomer(page, "Marko Marković", "marko@example.com");
    await page.getByRole("button", { name: "Dalje" }).click();
    const confirm = page.getByRole("button", { name: "Potvrdi rezervaciju" });
    const alert = page.getByRole("alert").filter({ visible: true }).filter({ hasText: /\S/ });
    const call = alert.getByRole("link", { name: "018/123-456" });

    await confirm.click();
    await expect(alert).toContainText(DAILY_LIMIT);
    await expect(call).toHaveAttribute("href", "tel:018123456");
    for (const typed of [/^Marko Marković$/, /^\+381601234567$/, /^marko@example\.com$/]) {
      await expect(page.getByRole("definition").filter({ hasText: typed })).toBeVisible();
    }
    await expect(confirm).toBeEnabled();
    await page.screenshot({ path: `${screens()}/booking-daily-limit-${size.width}x${size.height}.png`, fullPage: true });

    body = { error: SHORT_LIMIT };
    await confirm.click();
    await expect(alert).toContainText(SHORT_LIMIT);
    await expect(call).toHaveAttribute("href", "tel:018123456");

    body = undefined;
    await confirm.click();
    await expect(alert).toContainText("Previše pokušaja rezervacije. Pokušajte ponovo za nekoliko minuta.");
    await expect(call).toHaveAttribute("href", "tel:018123456");
  });
}

test("a limited booking at a wash without a phone offers no call", async ({ page }) => {
  await mockApi(page, { phone: "" });
  await page.route(`${API}/reservations`, (route) => {
    if (route.request().method() === "OPTIONS") return route.fallback();
    return route.fulfill({ status: 429, json: { error: DAILY_LIMIT }, headers: CORS });
  });
  await open(page);
  await page.getByRole("button", { name: /Kombi — obično pranje/ }).click();
  await dayCell(page, "2026-12-28").click();
  await times(page).click();
  await fillCustomer(page, "Marko Marković", "marko@example.com");
  await page.getByRole("button", { name: "Dalje" }).click();
  await page.getByRole("button", { name: "Potvrdi rezervaciju" }).click();

  const alert = page.getByRole("alert").filter({ visible: true }).filter({ hasText: /\S/ });
  await expect(alert).toHaveText(DAILY_LIMIT);
  await expect(alert.getByRole("link")).toHaveCount(0);
});

test("a time that can no longer be booked sends the customer back to pick another", async ({ page }) => {
  await mockApi(page);
  await page.route(`${API}/reservations`, (route) => {
    if (route.request().method() === "OPTIONS") return route.fallback();
    return route.fulfill({ status: 409, json: { error: "Termin nije dostupan." }, headers: CORS });
  });
  await open(page);
  await page.getByRole("button", { name: /Kombi — obično pranje/ }).click();
  await dayCell(page, "2026-12-28").click();
  await times(page).click();
  await fillCustomer(page, "Marko Marković", "marko@example.com");
  await page.getByRole("button", { name: "Dalje" }).click();
  await page.getByRole("button", { name: "Potvrdi rezervaciju" }).click();

  await expect(
    page.getByText("Termin koji ste izabrali više nije dostupan. Izaberite drugi termin.").filter({ visible: true }),
  ).toBeVisible();
  await expect(times(page)).toHaveCount(1);
});

test("a name or a plate with a link or an address does not go on", async ({ page }) => {
  const api = await mockApi(page);
  await open(page);
  await page.getByRole("button", { name: /Kombi — obično pranje/ }).click();
  await dayCell(page, "2026-12-28").click();
  await times(page).click();
  await fillCustomer(page, "Marko Marković", "marko@example.com");
  const next = page.getByRole("button", { name: "Dalje" });

  for (const name of ["a/b", "Marko: 1", "marko@example.com", "WWW.primer.rs", "evil.com"]) {
    await field(page, "Ime i prezime").fill(name);
    await expect(page.getByText(NAME_ERROR).filter({ visible: true })).toBeVisible();
    await expect(next).toBeDisabled();
  }
  for (const name of ["Petar ml.", "Firma d.o.o.", "Marko Marković"]) {
    await field(page, "Ime i prezime").fill(name);
    await expect(page.getByText(NAME_ERROR)).toHaveCount(0);
    await expect(next).toBeEnabled();
  }

  const plate = field(page, "Registarska tablica");
  for (const value of ["evil.com", "a/b", "www.x"]) {
    await plate.fill(value);
    await expect(page.getByText(PLATE_ERROR).filter({ visible: true })).toBeVisible();
    await expect(next).toBeDisabled();
  }
  for (const value of ["BG 123-AB", "Petar ml.", "d.o.o.", ""]) {
    await plate.fill(value);
    await expect(page.getByText(PLATE_ERROR)).toHaveCount(0);
    await expect(next).toBeEnabled();
  }
  expect(api.sent).toHaveLength(0);
});

test("a made-up success link confirms nothing", async ({ page }) => {
  await mockApi(page);
  await page.setViewportSize(PHONE);
  for (const query of ["?name=Pera&service=Pranje&startsAt=2027-01-05T09:00:00Z&price=1&emailSent=1", "?id=r1", ""]) {
    await page.goto(`${PAGE}/success${query}`);
    await expect(page.getByText("Podaci o rezervaciji nisu dostupni na ovom uređaju.")).toBeVisible();
    await expect(page.getByText("U suprotnom pozovite perionicu.")).toBeVisible();
    await expect(page.locator("header")).toContainText("Autopraonica Perić");
    await expect(page.locator("body")).not.toContainText(/Pera|primljena|rezervisan/);
  }
  await page.screenshot({ path: `${screens()}/booking-success-unknown-390x844.png`, fullPage: true });
});

test("with storage blocked the booking is still shown right after booking", async ({ page }) => {
  const api = await mockApi(page);
  api.emailSent = false;
  await page.addInitScript(() => {
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (this === window.sessionStorage) throw new DOMException("full", "QuotaExceededError");
      setItem.call(this, key, value);
    };
  });
  await open(page);
  await page.getByRole("button", { name: /Kombi — obično pranje/ }).click();
  await dayCell(page, "2026-12-28").click();
  await times(page).click();
  await fillCustomer(page, "Marko Marković", "marko@example.com");
  await page.getByRole("button", { name: "Dalje" }).click();
  await page.getByRole("button", { name: "Potvrdi rezervaciju" }).click();

  await expect(page.getByText("Pozdrav, Marko Marković!")).toBeVisible();
  await expect(page.getByText("Napravite snimak ekrana ili dodajte termin u kalendar.")).toBeVisible();
  await expect(page.locator("body")).not.toContainText("sačuvajte ovu stranicu");

  // A reload drops the copy in memory.
  await page.reload();
  await expect(page.getByText("Podaci o rezervaciji nisu dostupni na ovom uređaju.")).toBeVisible();
  await expect(page.locator("body")).not.toContainText("stiže");
});

test("the calendar file waits for the address of the wash", async ({ page }) => {
  await mockApi(page);
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(`${API}/tenants/by-slug/${SLUG}`, async (route) => {
    await held;
    await route.fallback();
  });
  await page.addInitScript(
    (key) =>
      sessionStorage.setItem(
        key,
        JSON.stringify({ name: "Marko", service: "Pranje", startsAt: "2026-12-28T08:00:00Z", endsAt: "2026-12-28T09:00:00Z", price: 800, emailSent: true }),
      ),
    `washbook_booking_${SLUG}_r9`,
  );
  await page.goto(`${PAGE}/success?id=r9`);
  const calendar = page.getByRole("button", { name: "Dodaj u kalendar" });

  await expect(calendar).toBeDisabled();
  release();
  await expect(calendar).toBeEnabled();
});

test("the data notice names the wash and what is kept", async ({ page }) => {
  await mockApi(page);
  for (const size of SIZES) {
    await page.setViewportSize(size);
    await page.goto(`${PAGE}/privatnost`);
    const main = page.getByRole("main");
    await expect(main.getByText("Autopraonica Perić", { exact: true })).toBeVisible();
    await expect(main).not.toContainText("Perionica Autopraonica");
    await expect(main).toContainText("Adresa: Bulevar Nemanjića 25, Niš");
    await expect(main).toContainText("registarska tablica i napomena");
    await expect(main).toContainText("WashBook, kao obrađivač");
    await expect(main).toContainText("Pozovite perionicu na 018/123-456.");
    await expect(main).not.toContainText(/nacrt/i);
    await page.screenshot({ path: `${screens()}/booking-privacy-${size.width}x${size.height}.png`, fullPage: true });
  }
});

test("the data notice says when it cannot be loaded", async ({ page }) => {
  await mockApi(page, "fail");
  await page.goto(`${PAGE}/privatnost`);
  await expect(page.getByRole("main").getByRole("alert")).toHaveText(
    "Greška pri učitavanju obaveštenja. Pokušajte ponovo.",
  );
  await expect(page.getByRole("button", { name: "Pokušaj ponovo" })).toBeVisible();
});

for (const size of SIZES) {
  test(`the first step fits: ${size.width}x${size.height}`, async ({ page }) => {
    await mockApi(page, { brandColor: "#14532D" });
    await open(page, size);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width);
    await page.screenshot({ path: `${screens()}/booking-first-${size.width}x${size.height}.png`, fullPage: true });
  });
}

test("the terminal shows the wash with a stripe, and nothing else moves", async ({ browser }) => {
  const context = await browser.newContext({ storageState: ROLES.owner.state });
  const page = await context.newPage();
  let branding: "none" | "fail" = "fail";
  const logo = await QRCode.toBuffer("logo", { width: 96, margin: 1 });
  // Everything is faked, so the saved login is not used up.
  await page.route(`${API}/**`, (route) => {
    if (route.request().method() === "OPTIONS") return route.fallback();
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/logo")) return route.fulfill({ body: logo, contentType: "image/png", headers: CORS });
    if (path.startsWith("/tenants/by-slug/")) {
      return branding === "fail"
        ? route.fulfill({ status: 500, headers: CORS })
        : route.fulfill({ json: tenant, headers: CORS });
    }
    return route.fulfill({ json: [], headers: CORS });
  });
  const header = page.locator("header");
  const boxes = async () => {
    await expect(page.getByRole("button", { name: "+ Novo pranje" })).toBeVisible();
    return Promise.all(
      ["Odjavi se", "Zakaži termin", "+ Novo pranje", "Prethodni dan", "Sledeći dan"].map((name) =>
        header.getByRole("button", { name }).boundingBox(),
      ),
    );
  };

  for (const size of [{ width: 1280, height: 800 }, { width: 800, height: 1280 }]) {
    await page.setViewportSize(size);
    branding = "fail";
    await page.goto(`/terminal/${SLUG}`);
    await expect(header.getByRole("heading")).toHaveText("Terminal");
    const before = await boxes();
    const height = (await header.boundingBox())!.height;

    branding = "none";
    await page.reload();
    await expect(header.getByRole("heading")).toHaveText("Autopraonica Perić");
    await expect(header.getByRole("img", { name: "Logo: Autopraonica Perić" })).toBeVisible();
    await expect(header).toHaveCSS("box-shadow", /rgb\(255, 230, 0\).*inset/);
    expect(await boxes()).toEqual(before);
    expect((await header.boundingBox())!.height).toBe(height);
    await page.screenshot({ path: `${screens()}/booking-terminal-header-${size.width}x${size.height}.png` });
  }
  await context.close();
});

// The one real booking of the suite: the backend allows 6 per 15 minutes per IP.
test("real booking, from opening the page to the confirmation, then cancelled", async ({ page, browser }) => {
  // Checked first, so that nothing is booked that cannot be cancelled afterwards.
  const staff = await browser.newContext({ storageState: ROLES.owner.state });
  const dashboard = await staff.newPage();
  const loaded = dashboard.waitForResponse((r) => r.url().includes("/reservations?date=") && r.ok());
  await dashboard.goto("/dashboard/reservations");
  await loaded;
  await staff.storageState({ path: ROLES.owner.state });
  const token = await dashboard.evaluate(() => localStorage.getItem("washbook_access_token"));

  await page.setViewportSize(PHONE);
  await page.goto(PAGE);
  await expect(page.locator("header").getByRole("heading", { level: 1 })).toBeVisible();
  await page.getByRole("button", { name: /Kombi — obično pranje/ }).click();

  // Three weeks ahead, so it does not collide with what others book for today.
  const date = new Date(Date.now() + 21 * 86_400_000).toLocaleDateString("en-CA", { timeZone: "Europe/Belgrade" });
  const month = new Date().toLocaleDateString("en-CA", { timeZone: "Europe/Belgrade" }).slice(0, 7);
  if (!date.startsWith(month)) await page.getByRole("button", { name: /next month/i }).click();
  await dayCell(page, date).click();
  await times(page).last().click();
  await fillCustomer(page, "E2E Test Booking", "e2e@example.com");
  await field(page, "Napomena").fill("automatski test, otkazuje se sam");
  await page.getByRole("button", { name: "Dalje" }).click();

  const answer = page.waitForResponse((r) => r.url() === `${API}/reservations` && r.request().method() === "POST");
  await page.getByRole("button", { name: "Potvrdi rezervaciju" }).click();
  const response = await answer;
  expect(response.status()).toBe(201);
  const { id } = await response.json();

  try {
    await expect(page).toHaveURL(/\/success\?/);
    await expect(page.getByText("Vaša rezervacija je primljena. Termin je rezervisan za vas.")).toBeVisible();
    await expect(page.getByText("Ako ne možete da dođete")).toBeVisible();
    await page.screenshot({ path: `${screens()}/booking-real-success-390x844.png`, fullPage: true });
  } finally {
    const cancelled = await staff.request.delete(`${API}/reservations/${id}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(cancelled.status()).toBe(204);
    await staff.close();
  }
});

// What a customer who scanned the QR code holds in the hand.
const HANDS = [
  { width: 360, height: 640 },
  { width: 390, height: 844 },
];

// As the server answers: each start once, sorted, with the bay that is free at it.
const FREE = [
  ["09:00", "b2"],
  ["10:00", "b1"],
  ["11:00", "b3"],
];

async function mockTimes(page: Page, free: string[][]) {
  await page.route(`${API}/availability**`, (route) => {
    if (route.request().method() === "OPTIONS") return route.fallback();
    const date = new URL(route.request().url()).searchParams.get("date");
    const slots = free.map(([time, bayId]) => ({
      startsAt: `${date}T${time}:00+01:00`,
      endsAt: `${date}T${time.slice(0, 2)}:59:00+01:00`,
      bayId,
      bayName: `Boks ${bayId.slice(1)}`,
    }));
    return route.fulfill({ json: slots, headers: CORS });
  });
}

async function mockBays(page: Page, bays: 1 | 3) {
  const api = await mockApi(page);
  if (bays === 3) await mockTimes(page, FREE);
  return api;
}

// The time buttons look as buttons, and each day sits in the middle of its cell.
async function looksRight(page: Page) {
  await expect(times(page).first()).toHaveCSS("font-weight", "600");
  await expect(times(page).first()).toHaveCSS("font-size", "14px");
  const offsets = await visible(page, "[data-day] button").evaluateAll((buttons) =>
    buttons.map((button) => {
      const inner = button.getBoundingClientRect();
      const outer = button.parentElement!.getBoundingClientRect();
      return Math.abs(inner.x + inner.width / 2 - (outer.x + outer.width / 2));
    }),
  );
  expect(offsets.length).toBeGreaterThan(27);
  expect(Math.max(...offsets)).toBeLessThanOrEqual(1);
}

const stepHeading = (page: Page, name: string) => visible(page, `h2:text-is("${name}")`);

// The open step was brought to the top of the screen, and focus is on its heading.
async function atTop(page: Page, name: string) {
  const heading = stepHeading(page, name);
  await expect(heading).toBeFocused();
  // Within the range, not only under its top: a smooth scroll passes through on its way.
  await expect
    .poll(async () => {
      const { y } = (await heading.boundingBox())!;
      return y >= 0 && y < 60;
    })
    .toBe(true);
}

async function atLeast(locator: Locator, size: { width?: number; height: number }) {
  await expect(locator.first()).toBeVisible();
  for (const element of await locator.all()) {
    const box = (await element.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(size.height);
    if (size.width) expect(box.width).toBeGreaterThanOrEqual(size.width);
  }
}

const noSideScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

for (const size of HANDS) {
  const name = `${size.width}x${size.height}`;
  for (const bays of [1, 3] as const) {
    test(`phone, ${bays} bay(s): the whole booking stays on the screen: ${name}`, async ({ page }) => {
      const api = await mockBays(page, bays);
      await open(page, size);
      const header = page.locator("header");
      const shot = (what: string) =>
        bays === 1 ? page.screenshot({ path: `${screens()}/phone-${what}-${name}.png` }) : Promise.resolve();
      // Nothing moves on the first load.
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
      await noSideScroll(page);
      await atLeast(visible(page, "button.rounded-full"), { width: 44, height: 44 });
      await shot("step1");

      await page.getByRole("button", { name: /Kombi — obično pranje/ }).click();
      await atTop(page, "Datum i vreme");
      await expect(header.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(header.getByRole("img", { name: "Logo: Autopraonica Perić" })).toBeVisible();
      await expect(header.getByRole("link")).toHaveCount(0);
      await expect(header.getByRole("button")).toHaveCount(0);
      await expect(header).not.toContainText("Bulevar", { useInnerText: true });
      await expect(header).not.toContainText("Za otkazivanje", { useInnerText: true });
      await atLeast(page.getByRole("button", { name: /(next|previous) month/i }), { width: 44, height: 44 });
      await atLeast(visible(page, "[data-day] button"), { width: 44, height: 44 });
      await atLeast(page.getByRole("button", { name: "← Nazad" }), { height: 44 });
      await noSideScroll(page);
      await shot("step2");

      await dayCell(page, "2026-12-28").click();
      await expect(times(page).first()).toBeInViewport({ ratio: 1 });
      await expect(times(page)).toHaveText(bays === 3 ? ["09:00", "10:00", "11:00"] : ["09:00"]);
      await atLeast(times(page), { width: 44, height: 44 });
      await looksRight(page);
      await shot("times");

      await times(page).first().click();
      await atTop(page, "Podaci");
      await noSideScroll(page);
      await shot("step3");

      for (const [label, autocomplete] of [
        ["Ime i prezime", "name"],
        ["Telefon", "tel"],
        ["Email", "email"],
        ["Registarska tablica", "off"],
        ["Napomena", null],
      ] as const) {
        const input = field(page, label);
        if (autocomplete) await expect(input).toHaveAttribute("autocomplete", autocomplete);
        expect(await input.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
        await visible(page, `label:has-text("${label}")`).click();
        await expect(input).toBeFocused();
      }
      await expect(field(page, "Telefon")).toHaveAttribute("inputmode", "tel");
      await expect(field(page, "Email")).toHaveAttribute("inputmode", "email");
      await expect(field(page, "Registarska tablica")).toHaveAttribute("autocapitalize", "characters");
      await expect(field(page, "Registarska tablica")).toHaveAttribute("spellcheck", "false");
      // Ids are not repeated between the two mounted layouts.
      expect(
        await page.evaluate(() => {
          const ids = [...document.querySelectorAll("[id]")].map((el) => el.id);
          return ids.length - new Set(ids).size;
        }),
      ).toBe(0);

      await fillCustomer(page, "Marko Marković", "marko.markovic.veoma.duga.adresa@example.com");
      const next = page.getByRole("button", { name: "Dalje" });
      await atLeast(next, { width: size.width - 80, height: 44 });
      await atLeast(page.getByRole("button", { name: "← Nazad" }), { height: 44 });
      await next.click();

      await atTop(page, "Potvrda");
      // The header is above the screen here, so the wash is named among the details.
      await expect(page.getByRole("definition").filter({ hasText: "Autopraonica Perić" })).toBeInViewport();
      const confirm = page.getByRole("button", { name: "Potvrdi rezervaciju" });
      await atLeast(confirm, { width: size.width - 80, height: 44 });
      await atLeast(page.getByRole("button", { name: "← Nazad" }), { height: 44 });
      await noSideScroll(page);
      await shot("step4");

      // Back, and by tapping a finished row.
      await page.getByRole("button", { name: "← Nazad" }).click();
      await atTop(page, "Podaci");
      await page.getByRole("button", { name: /Datum i vreme/ }).click();
      await atTop(page, "Datum i vreme");
      await page.getByRole("button", { name: "← Nazad" }).click();
      await expect(stepHeading(page, "Izaberi kategoriju")).toBeInViewport({ ratio: 1 });
      await expect(header.getByRole("link", { name: "Otvori mapu" })).toBeVisible();
      await expect(header).toContainText("Za otkazivanje termina pozovite perionicu.", { useInnerText: true });
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);

      await page.getByRole("button", { name: /Kombi — obično pranje/ }).click();
      await times(page).last().click();
      await next.click();
      await confirm.click();
      await expect(page).toHaveURL(`http://localhost:3000${PAGE}/success?id=r1`);
      expect(api.sent).toHaveLength(1);
      // The bay of the chosen time.
      expect(api.sent[0]).toMatchObject(
        bays === 3
          ? { bayId: "b3", startsAt: "2026-12-28T11:00:00+01:00" }
          : { bayId: "b1", startsAt: "2026-12-28T09:00:00+01:00" },
      );
    });
  }
}

test("desktop: the header stays full and the page does not scroll by itself", async ({ page }) => {
  await mockBays(page, 3);
  // Playwright scrolls on its own before a click, so the page's own calls are counted.
  await page.addInitScript(() => {
    const scrolls: string[] = [];
    Object.assign(window, { scrolls });
    Element.prototype.scrollIntoView = () => void scrolls.push("into view");
    window.scrollTo = () => void scrolls.push("to");
  });
  await open(page, SIZES[1]);
  const full = () => expect(page.locator("header").getByRole("link", { name: "Otvori mapu" })).toBeVisible();

  await full();
  await page.getByRole("button", { name: /Kombi — obično pranje/ }).click();
  await full();
  await dayCell(page, "2026-12-28").click();
  await expect(times(page)).toHaveText(["09:00", "10:00", "11:00"]);
  await looksRight(page);
  await times(page).first().click();
  await full();
  await fillCustomer(page, "Marko Marković", "marko@example.com");
  await page.getByRole("button", { name: "Dalje" }).click();
  await full();
  await expect(page.getByRole("button", { name: "Potvrdi rezervaciju" })).toBeVisible();
  await expect(visible(page, 'dt:text-is("Perionica")')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { scrolls: string[] }).scrolls)).toEqual([]);
});

test("phone: with many times the first ones are in sight after picking a day", async ({ page }) => {
  await mockApi(page);
  const many = Array.from({ length: 20 }, (_, i) => [
    `${String(8 + Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`,
    "b1",
  ]);
  await mockTimes(page, many);
  await open(page, HANDS[0]);
  await page.getByRole("button", { name: /Kombi — obično pranje/ }).click();
  await atTop(page, "Datum i vreme");
  await dayCell(page, "2026-12-28").click();

  await expect(times(page)).toHaveCount(20);
  await expect(times(page).nth(0)).toBeInViewport({ ratio: 1 });
  await expect(times(page).nth(1)).toBeInViewport({ ratio: 1 });
  // Let the smooth scroll end before the picture.
  let last = -1;
  await expect
    .poll(async () => {
      const y = await page.evaluate(() => window.scrollY);
      const still = y === last;
      last = y;
      return still;
    })
    .toBe(true);
  await expect(times(page).nth(0)).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: `${screens()}/phone-times-many-360x640.png` });
});

test("phone: with reduced motion a step is reached without a smooth scroll", async ({ page }) => {
  await mockApi(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => {
    const behaviors: unknown[] = [];
    Object.assign(window, { behaviors });
    const into = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (options) {
      behaviors.push((options as ScrollIntoViewOptions).behavior);
      into.call(this, options);
    };
  });
  await open(page);
  await page.getByRole("button", { name: /Kombi — obično pranje/ }).click();
  await atTop(page, "Datum i vreme");
  expect(await page.evaluate(() => (window as unknown as { behaviors: string[] }).behaviors)).toEqual(["instant"]);
});
