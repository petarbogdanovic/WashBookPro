import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./session-fixtures";
import { SLUG } from "./roles";

// Serial: all tests share the worker's rotating refresh token.
test.describe.configure({ mode: "serial" });

const TERMINAL = `/terminal/${SLUG}`;
const CORS = { "access-control-allow-origin": "http://localhost:3000" };
const LIST = "**/reservations?date=*";
const SCREENS = "test-results/screens";
// Tuesday, 11:00 in Belgrade.
const NOW = "2026-12-22T11:00:00+01:00";
const TODAY = "2026-12-22";

test.use({ viewport: { width: 1280, height: 800 } });

// The day also loads its washes; these tests are about reservations only.
test.beforeEach(async ({ page }) => {
  await page.route("**/washes?date=*", (route) => route.fulfill({ json: [], headers: CORS }));
});

function reservation(id: string, status: number, name: string, date = TODAY, hour = 9) {
  const time = `${String(hour).padStart(2, "0")}`;
  return {
    id,
    status,
    startsAt: `${date}T${time}:00:00+01:00`,
    endsAt: `${date}T${time}:45:00+01:00`,
    createdBy: 0,
    notes: id === "r1" ? "Zvati kad bude gotovo" : undefined,
    bay: { id: "bay", name: "Boks 1" },
    service: { id: "service", name: "Kompletno pranje", durationMinutes: 45, priceRsd: 1500 },
    customer: { id, name, phone: "+381601234567" },
  };
}

const fullDay = (date: string) => [
  reservation("r1", 1, "Marko Marković", date, 9),
  reservation("r2", 0, "Jelena Jovanović", date, 10),
  reservation("r3", 2, "Nikola Nikolić", date, 11),
  reservation("r4", 3, "Ana Anić", date, 8),
  reservation("r5", 4, "Petar Petrović", date, 12),
  reservation("r6", 5, "Ivana Ivić", date, 13),
];

const dateOf = (url: string) => new URL(url).searchParams.get("date")!;

async function mockDays(page: Page, items: (date: string) => object[] = fullDay) {
  await page.route(LIST, (route) =>
    route.fulfill({ json: items(dateOf(route.request().url())), headers: CORS }),
  );
}

async function open(page: Page, now = NOW) {
  await page.clock.install({ time: new Date(now) });
  await page.goto(TERMINAL);
}

const dateButton = (page: Page) => page.locator('nav button[aria-haspopup="dialog"]');
const next = (page: Page) => page.getByRole("button", { name: "Sledeći dan" });
const previous = (page: Page) => page.getByRole("button", { name: "Prethodni dan" });
const todayButton = (page: Page) => page.getByRole("button", { name: "Danas", exact: true });
const column = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const actions = (page: Page) => page.getByRole("button", { name: /Počni|Završi|Otkaži|Walk-in|Potvrdi|Novo pranje|Zakaži|Nije došao|Gotovo|Ispravi/ });

test("columns group the statuses", async ({ page }) => {
  await mockDays(page);
  await open(page);

  await expect(column(page, "Zakazano").getByRole("article")).toHaveCount(2);
  await expect(column(page, "U toku").getByRole("article")).toHaveCount(1);
  await expect(column(page, "Završeno").getByRole("article")).toHaveCount(1);
  await expect(column(page, "Otkazano / nije došao").getByRole("article")).toHaveCount(2);
  await expect(column(page, "Otkazano / nije došao")).toContainText("Nije došao");
  // Pending behaves like confirmed, and there is no confirm step.
  await expect(column(page, "Zakazano").getByRole("button", { name: /Počni/ })).toHaveCount(2);
  await expect(page.getByRole("button", { name: /Potvrdi/i })).toHaveCount(0);
  // Both scheduled reservations have started by 11:00.
  await expect(column(page, "Zakazano").getByRole("button", { name: "Nije došao" })).toHaveCount(2);
  await expect(page.getByRole("button", { name: "Nije došao" })).toHaveCount(2);
});

test("only a confirmed cancel calls the API, and nothing finishes a wash", async ({ page }) => {
  await mockDays(page);
  const calls: string[] = [];
  await page.route(/\/reservations\/r\d(\/status)?$/, (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fallback();
    calls.push(`${request.method()} ${new URL(request.url()).pathname} ${request.postData() ?? ""}`);
    return route.fulfill({ status: 204, headers: CORS });
  });
  await open(page);

  const scheduled = column(page, "Zakazano");
  await expect(column(page, "U toku").getByRole("article")).toHaveCount(1);
  await expect(page.getByRole("button", { name: /Završi/ })).toHaveCount(0);

  await scheduled.getByRole("button", { name: /Otkaži/ }).first().click();
  await page.getByRole("button", { name: "Ne, zadrži" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await scheduled.getByRole("button", { name: /Otkaži/ }).first().click();
  await page.getByRole("button", { name: "Da, otkaži" }).click();

  await expect.poll(() => calls).toEqual(["DELETE /reservations/r1 "]);
});

test("a failed cancel is reported after switching days, until closed", async ({ page }) => {
  await mockDays(page, (date) =>
    Array.from({ length: 8 }, (_, i) => reservation(`r${i + 1}`, 1, `Kupac ${i + 1}`, date, 8 + i)),
  );
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/reservations\/r1$/, async (route) => {
    if (route.request().method() === "OPTIONS") return route.fallback();
    await held;
    await route.fulfill({ status: 500, headers: CORS });
  });
  await open(page);

  await page.getByRole("button", { name: /Otkaži/ }).first().click();
  await page.getByRole("button", { name: "Da, otkaži" }).click();
  await next(page).click();
  await expect(dateButton(page)).toHaveText(/^sreda/);
  release();

  const message = page.getByRole("alert").filter({ hasText: "Greška pri otkazivanju" });
  await expect(message).toContainText("Kupac 1, utorak, 22. decembar 2026. u 08:00");
  await previous(page).click();
  await next(page).click();
  await expect(message).toBeVisible();

  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(200);
  await expect(message).toBeInViewport({ ratio: 1 });

  const close = message.getByRole("button", { name: "Zatvori poruku" });
  await expectBigEnough(close);
  await close.click();
  await expect(message).toBeHidden();
});

test("the next action clears an old action error", async ({ page }) => {
  await mockDays(page);
  let status = 500;
  await page.route(/\/reservations\/r\d$/, (route) =>
    route.request().method() === "OPTIONS" ? route.fallback() : route.fulfill({ status, headers: CORS }),
  );
  await open(page);
  const cancel = async () => {
    await column(page, "Zakazano").getByRole("button", { name: /Otkaži/ }).first().click();
    await page.getByRole("button", { name: "Da, otkaži" }).click();
  };
  const message = page.getByText(/Greška pri otkazivanju: Marko Marković/);

  await cancel();
  await expect(message).toBeVisible();
  status = 204;
  await cancel();
  await expect(message).toBeHidden();
});

test("the cancel dialog closes when polling moves the reservation on", async ({ page }) => {
  let status = 1;
  await mockDays(page, (date) => [reservation("r1", status, "Marko Marković", date)]);
  let deletes = 0;
  page.on("request", (r) => {
    if (r.method() === "DELETE") deletes++;
  });
  await open(page);

  await page.getByRole("button", { name: /Otkaži/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("utorak, 22. decembar 2026. u 09:00");
  status = 2;
  await page.clock.runFor(31_000);

  await expect(dialog).toBeHidden();
  await expect(column(page, "U toku").getByRole("article")).toHaveCount(1);
  expect(deletes).toBe(0);
});

test("the day navigation sits top right and its arrows never move", async ({ page }) => {
  await mockDays(page);
  await open(page);

  for (const size of SIZES) {
    await page.setViewportSize(size);
    await expect(page.getByRole("article")).toHaveCount(6);
    const box = async (target: Locator) => (await target.boundingBox())!;
    const logout = page.getByRole("button", { name: "Odjavi se" });
    const positions = async () => [await box(previous(page)), await box(next(page))];

    const today = await positions();
    const [left, right] = today;
    // Top right corner: the header has 24px side and 16px top padding.
    expect(size.width - (right.x + right.width)).toBeLessThanOrEqual(25);
    expect(right.y).toBeLessThanOrEqual(17);
    const out = await box(logout);
    const apart = Math.max(left.x - (out.x + out.width), out.y - (left.y + left.height));
    expect(apart).toBeGreaterThanOrEqual(out.y > left.y ? 12 : 150);

    await next(page).click();
    await expect(todayButton(page)).toBeVisible();
    expect(await positions()).toEqual(today);
    await previous(page).click();
    await previous(page).click();
    await expect(page.getByText("Prošli dan, samo pregled")).toBeVisible();
    expect(await positions()).toEqual(today);
    await next(page).click();
    if (size.width === 800) expect(out.x).toBeLessThanOrEqual(25);
  }
});

test("arrows move one day and Danas returns", async ({ page }) => {
  await mockDays(page, (date) => [reservation("r1", 1, `Kupac ${date}`, date)]);
  await open(page);

  await expect(dateButton(page)).toHaveText(/^utorak, 22\. decembar 2026/);
  await expect(todayButton(page)).toBeHidden();
  await next(page).click();
  await expect(dateButton(page)).toHaveText(/^sreda, 23\. decembar 2026/);
  await expect(page.getByText("Kupac 2026-12-23")).toBeVisible();
  await todayButton(page).click();
  await expect(page.getByText("Kupac 2026-12-22")).toBeVisible();
  await previous(page).click();
  await expect(page.getByText("Kupac 2026-12-21")).toBeVisible();
  await expect(todayButton(page)).toBeVisible();
});

test("a day is picked in the calendar, which also closes on X and outside", async ({ page }) => {
  await mockDays(page, (date) => [reservation("r1", 1, `Kupac ${date}`, date)]);
  await open(page);
  const calendar = page.getByRole("dialog");

  await dateButton(page).click();
  await expect(calendar).toContainText("decembar 2026");
  await expect(calendar.locator("th").first()).toHaveText(/pon/i);
  await calendar.getByRole("button", { name: "Zatvori" }).click();
  await expect(calendar).toBeHidden();

  await dateButton(page).click();
  await page.mouse.click(20, 400);
  await expect(calendar).toBeHidden();

  await dateButton(page).click();
  await calendar.getByRole("button", { name: "Sledeći mesec" }).click();
  await expect(calendar).toContainText("januar 2027");
  await calendar.getByRole("button", { name: /petak, 15\. januar 2027/ }).click();
  await expect(calendar).toBeHidden();
  await expect(dateButton(page)).toHaveText(/^petak, 15\. januar 2027/);
  await expect(page.getByText("Kupac 2027-01-15")).toBeVisible();
});

test("a late answer for another day is ignored and loading is shown", async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  let delivered = false;
  await page.route(LIST, async (route) => {
    const date = dateOf(route.request().url());
    if (date === "2026-12-23") await held;
    await route.fulfill({ json: [reservation("r1", 1, `Kupac ${date}`, date)], headers: CORS });
    if (date === "2026-12-23") delivered = true;
  });
  await open(page);
  await expect(page.getByText("Kupac 2026-12-22")).toBeVisible();

  await next(page).click();
  await expect(page.getByText("Učitavanje...")).toBeVisible();
  await expect(page.getByRole("article")).toHaveCount(0);
  await next(page).click();
  await expect(page.getByText("Kupac 2026-12-24")).toBeVisible();

  const late = page.waitForResponse((r) => r.url().includes("date=2026-12-23") && r.request().method() === "GET");
  release();
  await (await late).finished();
  await expect.poll(() => delivered).toBe(true);
  // Give the page a moment to handle the late body before asserting.
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(page.getByText("Kupac 2026-12-24")).toBeVisible();
  await expect(page.getByText("Kupac 2026-12-23")).toHaveCount(0);
  await expect(page.getByText("Učitavanje...")).toBeHidden();
});

test("a past day has no actions", async ({ page }) => {
  await mockDays(page);
  await open(page);
  await expect(page.getByRole("article")).toHaveCount(6);

  await previous(page).click();

  await expect(page.getByText("Prošli dan, samo pregled")).toBeVisible();
  await expect(page.getByRole("article")).toHaveCount(6);
  await expect(actions(page)).toHaveCount(0);
});

test("a future day allows only cancelling", async ({ page }) => {
  await mockDays(page);
  await open(page);
  await expect(page.getByRole("article")).toHaveCount(6);

  await next(page).click();

  await expect(dateButton(page)).toHaveText(/^sreda/);
  await expect(page.getByRole("button", { name: /Otkaži/ })).toHaveCount(2);
  await expect(page.getByRole("button", { name: /Počni|Završi|Walk-in|Novo pranje|Nije došao/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Zakaži termin" })).toBeVisible();
  await expect(page.getByText("Prošli dan, samo pregled")).toBeHidden();
});

test("an error is not an empty day, and retry recovers", async ({ page }) => {
  let fail = true;
  await page.route(LIST, (route) =>
    route.fulfill(fail ? { status: 500, headers: CORS } : { json: [], headers: CORS }),
  );
  await open(page);
  const message = page.getByText("Greška pri učitavanju rezervacija.");
  const empty = page.getByText("Nema rezervacija za ovaj dan");

  await expect(message).toBeVisible();
  await expect(empty).toBeHidden();
  fail = false;
  await page.getByRole("button", { name: "Pokušaj ponovo" }).click();
  await expect(empty).toBeVisible();
  await expect(message).toBeHidden();
});

test("a failed poll keeps the shown data under the error", async ({ page }) => {
  let fail = false;
  await page.route(LIST, (route) =>
    route.fulfill(fail ? { status: 500, headers: CORS } : { json: fullDay(TODAY), headers: CORS }),
  );
  await open(page);
  await expect(page.getByRole("article")).toHaveCount(6);

  fail = true;
  await page.clock.runFor(31_000);

  await expect(page.getByText("Greška pri učitavanju rezervacija.")).toBeVisible();
  await expect(page.getByRole("article")).toHaveCount(6);
});

test("the theme choice survives a reload and stays in the terminal", async ({ page }) => {
  await mockDays(page);
  await open(page);
  const html = page.locator("html");
  await expect(html).toHaveAttribute("data-terminal-theme", "light");

  await page.getByRole("button", { name: "Uključi tamnu temu" }).click();
  await expect(html).toHaveAttribute("data-terminal-theme", "dark");

  // Records the attribute as soon as the server-rendered header is parsed,
  // which is the first moment anything of the terminal can be painted.
  await page.addInitScript(() => {
    new MutationObserver((_, observer) => {
      if (!document.querySelector("header")) return;
      (window as unknown as { early: string | null }).early =
        document.documentElement.getAttribute("data-terminal-theme");
      observer.disconnect();
    }).observe(document, { childList: true, subtree: true });
  });
  await page.reload();
  await expect(html).toHaveAttribute("data-terminal-theme", "dark");
  await expect(page.getByRole("button", { name: "Uključi svetlu temu" })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { early: string }).early)).toBe("dark");

  // Client-side leave: the rest of the app has no theme.
  await page.route("**/auth/**", (route) => route.abort());
  await page.getByRole("button", { name: "Odjavi se" }).click();
  await expect(page).toHaveURL(/\/login/);
  await expect(html).not.toHaveAttribute("data-terminal-theme");
});

async function expectBigEnough(targets: Locator) {
  const count = await targets.count();
  expect(count).toBeGreaterThan(0);
  const boxes = [];
  for (let i = 0; i < count; i++) {
    const box = (await targets.nth(i).boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(56);
    expect(box.height).toBeGreaterThanOrEqual(56);
    boxes.push(box);
  }
  // At least 8px between any two targets, on one axis or the other.
  for (let a = 0; a < boxes.length; a++) {
    for (let b = a + 1; b < boxes.length; b++) {
      const [p, q] = [boxes[a], boxes[b]];
      const gapX = Math.max(q.x - (p.x + p.width), p.x - (q.x + q.width));
      const gapY = Math.max(q.y - (p.y + p.height), p.y - (q.y + q.height));
      expect(Math.max(gapX, gapY)).toBeGreaterThanOrEqual(7.99);
    }
  }
}

const SIZES = [
  { width: 1280, height: 800 },
  { width: 800, height: 1280 },
];

for (const size of SIZES) {
  const label = `${size.width}x${size.height}`;

  test(`touch targets and no horizontal scroll at ${label}`, async ({ page }) => {
    await page.setViewportSize(size);
    await mockDays(page);
    await open(page);
    await expect(page.getByRole("article")).toHaveCount(6);
    const noScroll = async () =>
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      ).toBeLessThanOrEqual(0);

    await noScroll();
    await expectBigEnough(page.locator("header button:visible, main button:visible"));
    // With "Danas" shown.
    await next(page).click();
    await expect(page.getByRole("article")).toHaveCount(6);
    await noScroll();
    await expectBigEnough(page.locator("header button:visible, main button:visible"));

    await dateButton(page).click();
    const calendar = page.getByRole("dialog");
    await expect(calendar).toBeVisible();
    // Wait for the zoom-in animation before measuring.
    await calendar.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    await expectBigEnough(calendar.locator("button:visible"));
    const box = (await calendar.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(size.width);
    expect(box.y + box.height).toBeLessThanOrEqual(size.height);
    // Centered.
    expect(Math.abs(box.x + box.width / 2 - size.width / 2)).toBeLessThan(2);
    expect(Math.abs(box.y + box.height / 2 - size.height / 2)).toBeLessThan(2);
  });
}

test("day steps are right across the DST change", async ({ page }) => {
  await mockDays(page, () => []);
  // Just before midnight, where a fixed 24h step would skip a day.
  await open(page, "2027-03-27T23:30:00+01:00");

  await expect(dateButton(page)).toHaveText(/^subota, 27\. mart 2027/);
  await next(page).click();
  await expect(dateButton(page)).toHaveText(/^nedelja, 28\. mart 2027/);
  await next(page).click();
  await expect(dateButton(page)).toHaveText(/^ponedeljak, 29\. mart 2027/);
  await previous(page).click();
  await previous(page).click();
  await expect(dateButton(page)).toHaveText(/^subota, 27\. mart 2027/);
});

test("midnight moves today along, but not a day picked by hand", async ({ page }) => {
  const requested: string[] = [];
  await mockDays(page, (date) => {
    requested.push(date);
    return [];
  });
  await open(page, "2026-12-22T23:59:00+01:00");
  await expect(dateButton(page)).toHaveText(/22\. decembar/);

  await page.clock.runFor(70_000);

  await expect(dateButton(page)).toHaveText(/23\. decembar/);
  await expect(todayButton(page)).toBeHidden();
  await expect.poll(() => requested.at(-1)).toBe("2026-12-23");

  await previous(page).click();
  // Jump to just before the next midnight, then cross it tick by tick.
  await page.clock.fastForward("23:58:00");
  await page.clock.runFor(130_000);
  await expect(dateButton(page)).toHaveText(/22\. decembar/);
});

test("design review screenshots", async ({ page }) => {
  test.setTimeout(180_000);
  let state: "data" | "empty" | "error" = "data";
  await page.route(/\/reservations\/r\d$/, (route) =>
    route.request().method() === "OPTIONS" ? route.fallback() : route.fulfill({ status: 500, headers: CORS }),
  );
  await page.route(LIST, (route) => {
    const date = dateOf(route.request().url());
    return route.fulfill(
      state === "error"
        ? { status: 500, headers: CORS }
        : { json: state === "empty" ? [] : fullDay(date), headers: CORS },
    );
  });
  await open(page);

  for (const theme of ["light", "dark"]) {
    for (const size of SIZES) {
      await page.setViewportSize(size);
      const shot = async (name: string) => {
        // Let dialog animations end.
        await page.evaluate(() => Promise.allSettled(document.getAnimations().map((a) => a.finished)));
        await page.screenshot({
          path: `${SCREENS}/${name}-${theme}-${size.width}x${size.height}.png`,
          // A dialog covers the viewport only, not the page below the fold.
          fullPage: !["calendar", "phone-reservation", "cancel"].includes(name),
        });
      };
      const load = async (nextState: typeof state) => {
        state = nextState;
        await page.goto(TERMINAL);
      };

      await page.evaluate((t) => localStorage.setItem("washbook_terminal_theme", t), theme);
      await load("data");
      await expect(page.getByRole("article")).toHaveCount(6);
      await expect(page.locator("html")).toHaveAttribute("data-terminal-theme", theme);
      await shot("today");

      await dateButton(page).click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await shot("calendar");
      await page.keyboard.press("Escape");

      await page.getByRole("button", { name: "Zakaži termin" }).click();
      await expect(page.getByRole("heading", { name: "Zakaži termin" })).toBeVisible();
      await shot("phone-reservation");
      await page.getByRole("button", { name: "Zatvori" }).click();

      await page.getByRole("button", { name: /Otkaži/ }).first().click();
      await expect(page.getByRole("dialog")).toContainText("Otkazati rezervaciju?");
      await shot("cancel");
      await page.getByRole("button", { name: "Da, otkaži" }).click();
      await expect(page.getByRole("alert").filter({ hasText: "Greška pri otkazivanju" })).toBeVisible();
      await shot("action-error");
      await page.getByRole("button", { name: "Zatvori poruku" }).click();

      await previous(page).click();
      await expect(page.getByText("Prošli dan, samo pregled")).toBeVisible();
      await expect(page.getByRole("article")).toHaveCount(6);
      await shot("past-day");

      await load("empty");
      await expect(page.getByText("Nema rezervacija za ovaj dan")).toBeVisible();
      await shot("empty-day");

      await load("error");
      await expect(page.getByRole("button", { name: "Pokušaj ponovo" })).toBeVisible();
      await shot("error");
    }
  }
});
