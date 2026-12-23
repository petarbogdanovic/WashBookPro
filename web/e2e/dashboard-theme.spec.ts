import { expect, test, type Page } from "@playwright/test";
import { ROLES } from "./roles";

// Every API call is faked: nothing here depends on what the backend has or holds.
test.use({ storageState: ROLES.owner.state });

const CORS = { "access-control-allow-origin": "http://localhost:3000" };
const SCREENS = "test-results/screens";
const SIZES = [
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
];
const KEY = "washbook_dashboard_theme";
const TERMINAL_KEY = "washbook_terminal_theme";
const TO_DARK = "Uključi tamnu temu";
const TO_LIGHT = "Uključi svetlu temu";
type Theme = "light" | "dark";
const THEMES: Theme[] = ["light", "dark"];

const TODAY = new Date().toLocaleDateString("en-CA", { timeZone: "Europe/Belgrade" });
const at = (time: string) => `${TODAY}T${time}:00Z`;

const marko = { id: "w1", name: "Marko" };
const bays = [
  { id: "b1", name: "Boks 1", isActive: true },
  { id: "b2", name: "Boks 2", isActive: true },
  { id: "b3", name: "Stari boks", isActive: false },
];

// One reservation of every status.
const reservations = [0, 1, 2, 3, 4, 5].map((status) => ({
  id: `r${status}`,
  startsAt: at(`${String(7 + status).padStart(2, "0")}:00`),
  endsAt: at(`${String(7 + status).padStart(2, "0")}:45`),
  status,
  notes: null,
  createdBy: 0,
  bay: bays[status % 2],
  service: { id: "s1", name: "Kompletno dubinsko pranje", durationMinutes: 45, priceRsd: 12500 },
  customer: { id: `c${status}`, name: "Aleksandra Stanojević-Petrović", phone: "+381 60 123 4567" },
}));

const wash = (id: string, status: number, over: Record<string, unknown> = {}) => ({
  id,
  reservationId: null,
  plateNumber: `BG10${id}AA`,
  status,
  startedAt: at("08:00"),
  completedAt: status === 0 ? null : at("08:40"),
  listPriceRsd: 1500,
  priceRsd: status === 0 ? null : 1500,
  priceReason: null,
  paymentMethod: status === 0 ? null : 0,
  voidedAt: status === 2 ? at("09:00") : null,
  voidReason: status === 2 ? "greška u unosu" : null,
  bay: bays[0],
  service: { id: "s1", name: "Spoljno pranje" },
  startedBy: marko,
  completedBy: status === 0 ? null : marko,
  lastCorrection: null,
  extras: [],
  ...over,
});

const report = {
  date: TODAY,
  totals: { count: 2, listRsd: 3000, revenueRsd: 2500, discountRsd: 500, cashRsd: 2500, cardRsd: 0, inProgressCount: 1, voidedCount: 1 },
  byWorker: [{ worker: marko, count: 2, revenueRsd: 2500, cashRsd: 2500, cardRsd: 0 }],
  byService: [{ service: { id: "s1", name: "Spoljno pranje" }, count: 2, listRsd: 3000 }],
  // Cash matches and cards are short: both result colors are on screen.
  cash: {
    openingCashRsd: 5000,
    countedCashRsd: 7500,
    posCardRsd: 0,
    note: null,
    savedAt: at("12:00"),
    expectedCashRsd: 7500,
    cashDifferenceRsd: 0,
    cardDifferenceRsd: -100,
  },
  suggestedOpeningCashRsd: 5000,
  attention: [
    {
      kind: "no_show",
      at: at("10:00"),
      washId: null,
      reservationId: "r1",
      plateNumber: "NS200BB",
      customerName: "Ana Anić",
      customerPhone: "+381 60 123 4567",
      worker: marko,
      text: "Termin u 11:00.",
    },
  ],
};

const stats = {
  today: { total: 6, completed: 3, cancelled: 1, pending: 1, revenueRsd: 12500 },
  month: { total: 120, completed: 100, revenueRsd: 1250000 },
};

const services = [true, false].map((isActive, i) => ({
  id: `s${i}`,
  name: isActive ? "Automobil — kompletno dubinsko pranje" : "Automobil — obično pranje",
  vehicleCategory: "Car",
  serviceType: isActive ? "Deep" : "Basic",
  durationMinutes: 45,
  priceRsd: 12500,
  isActive,
}));

const workers = [
  { id: "w1", name: "Marko", isActive: true, isLocked: false },
  { id: "w2", name: "Jovan", isActive: true, isLocked: true },
  { id: "w3", name: "Stefan", isActive: false, isLocked: false },
];

const audit = {
  items: [
    {
      id: "a1",
      at: at("08:40"),
      action: "wash.voided",
      important: true,
      actor: { kind: "owner", name: "Vlasnik" },
      subject: { type: "Wash", id: "1", label: "BG100AA" },
      changes: [],
      reason: "greška u unosu",
    },
  ],
  next: "c1",
};

async function mock(page: Page) {
  const api = { fail: false, empty: false };
  await page.route(/:8080\//, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (api.fail) return route.fulfill({ status: 500, headers: CORS });
    const body =
      path === "/reports/daily" ? report
      : path === "/washes" ? [wash("0", 0), wash("1", 1), wash("2", 2)]
      : path === "/reservations/stats" ? stats
      : path === "/reservations" ? reservations
      : path === "/bays" ? bays
      : path === "/services/manage" ? services
      : path === "/workers" ? workers
      : path === "/audit" ? audit
      : [];
    const emptied = api.empty && (path === "/bays" || path === "/services/manage");
    return route.fulfill({ json: emptied ? [] : body, headers: CORS });
  });
  return api;
}

const PAGES: { view: string; path: string; ready: (page: Page) => Promise<unknown>; failed?: string }[] = [
  {
    view: "day",
    path: "/dashboard/day",
    ready: (page) => expect(page.getByRole("region", { name: "Ukupno", exact: true })).toBeVisible(),
    failed: "Greška pri učitavanju pregleda dana. Pokušajte ponovo.",
  },
  {
    view: "reservations",
    path: "/dashboard/reservations",
    ready: (page) => expect(page.getByText("Nije došao")).toBeVisible(),
    failed: "Greška pri učitavanju rezervacija. Pokušajte ponovo.",
  },
  {
    view: "bays",
    path: "/dashboard/bays",
    ready: (page) => expect(page.getByText("Stari boks")).toBeVisible(),
    failed: "Greška pri učitavanju boksova. Pokušajte ponovo.",
  },
  {
    view: "stats",
    path: "/dashboard/stats",
    ready: (page) => expect(page.getByText("Ovaj mesec")).toBeVisible(),
    failed: "Greška pri učitavanju statistika. Pokušajte ponovo.",
  },
  {
    view: "services",
    path: "/dashboard/services",
    ready: (page) => expect(page.getByText("Neaktivna", { exact: true })).toBeVisible(),
    failed: "Greška pri učitavanju usluga. Pokušajte ponovo.",
  },
  {
    view: "workers",
    path: "/dashboard/workers",
    ready: (page) => expect(page.getByText("Stefan")).toBeVisible(),
    failed: "Greška pri učitavanju radnika. Pokušajte ponovo.",
  },
  {
    view: "audit",
    path: "/dashboard/audit",
    ready: (page) => expect(page.getByRole("list", { name: "Promene" })).toBeVisible(),
    failed: "Greška pri učitavanju istorije promena. Pokušajte ponovo.",
  },
];

const setStored = (page: Page, key: string, value: string) =>
  page.addInitScript(([k, v]) => localStorage.setItem(k, v), [key, value]);
const stored = (page: Page, key: string) => page.evaluate((k) => localStorage.getItem(k), key);
const background = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
const DARK_BG = "rgb(11, 15, 31)";

const settle = (page: Page) =>
  page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)).then(() => {}));

// WCAG contrast of every visible text, with the colors the browser really paints:
// a canvas composites the backgrounds and reads any color syntax. Returns the
// texts below 4.5:1 (3:1 for large text). Disabled controls are exempt.
async function lowContrast(page: Page, scope = "body") {
  await settle(page);
  return page.evaluate((selector) => {
    const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    const paint = (colors: [string, number][]) => {
      context.clearRect(0, 0, 1, 1);
      for (const [color, alpha] of [["#fff", 1] as const, ...colors]) {
        context.globalAlpha = alpha;
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
      }
      const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
      const linear = (c: number) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
      return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
    };
    const root = document.querySelector(selector)!;
    const failures: string[] = [];
    let checked = 0;
    for (const element of [root, ...root.querySelectorAll("*")]) {
      if (!(element instanceof HTMLElement) || element.closest(":disabled, script, style, nextjs-portal")) continue;
      const field = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement ? element : null;
      if (field && ["checkbox", "radio"].includes(field.type)) continue;
      const own = field
        ? field.value || field.placeholder
        : [...element.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent).join("").trim();
      const box = element.getBoundingClientRect();
      if (!own || box.width <= 1 || box.height <= 1 || !element.checkVisibility({ visibilityProperty: true })) continue;

      const backgrounds: [string, number][] = [];
      let opacity = 1;
      for (let node: Element | null = element; node; node = node.parentElement) {
        const style = getComputedStyle(node);
        backgrounds.unshift([style.backgroundColor, 1]);
        opacity *= Number(style.opacity);
      }
      const style = getComputedStyle(element, field && !field.value ? "::placeholder" : null);
      const behind = paint(backgrounds);
      const text = paint([...backgrounds, [style.color, opacity]]);
      const ratio = (Math.max(behind, text) + 0.05) / (Math.min(behind, text) + 0.05);
      const size = parseFloat(style.fontSize);
      const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
      checked++;
      if (ratio < (large ? 3 : 4.5)) failures.push(`${own.slice(0, 40)} — ${ratio.toFixed(2)}`);
    }
    return checked ? failures : ["no text was checked"];
  }, scope);
}

// Nothing scrolls sideways, and nothing is cut off past the edge of the screen.
const tooWide = (page: Page) =>
  page.evaluate(() => {
    const scrolling = [document.documentElement, ...document.querySelectorAll('main, [role="dialog"]')]
      .filter((el) => el.scrollWidth > el.clientWidth)
      .map((el) => `${el.tagName} scrolls`);
    const outside = [...document.querySelectorAll("aside *, main *, [role='dialog'] *")]
      .filter((el) => el.getBoundingClientRect().right > window.innerWidth + 0.5)
      .map((el) => `${el.tagName} "${el.textContent?.slice(0, 30)}"`);
    return [...scrolling, ...outside];
  });

test.describe("theme switch", () => {
  test("is light by default, changes on a tap and survives a reload", async ({ page }) => {
    await mock(page);
    await page.goto("/dashboard/day");
    const html = page.locator("html");
    await expect(html).toHaveAttribute("data-dashboard-theme", "light");
    await expect(html).not.toHaveAttribute("data-terminal-theme");

    await page.getByRole("button", { name: TO_DARK }).click();
    await expect(html).toHaveAttribute("data-dashboard-theme", "dark");
    expect(await background(page)).toBe(DARK_BG);
    expect(await stored(page, KEY)).toBe("dark");
    expect(await stored(page, TERMINAL_KEY)).toBeNull();

    await page.reload();
    await expect(page.getByRole("button", { name: TO_LIGHT })).toBeVisible();
    await expect(html).toHaveAttribute("data-dashboard-theme", "dark");

    // Kept between dashboard pages.
    await page.getByRole("link", { name: "Boksovi" }).click();
    await expect(page).toHaveURL(/\/dashboard\/bays/);
    await expect(html).toHaveAttribute("data-dashboard-theme", "dark");

    await page.getByRole("button", { name: TO_LIGHT }).click();
    await expect(html).toHaveAttribute("data-dashboard-theme", "light");
    expect(await stored(page, KEY)).toBe("light");
  });

  test("applies the stored theme before the app's scripts run", async ({ page }) => {
    await mock(page);
    await setStored(page, KEY, "dark");
    await page.route("**/_next/**/*.js*", (route) => route.abort());
    await page.goto("/dashboard/day");

    await expect(page.locator("html")).toHaveAttribute("data-dashboard-theme", "dark");
    expect(await background(page)).toBe(DARK_BG);
  });

  test("does not follow the terminal's theme", async ({ page }) => {
    await mock(page);
    await setStored(page, TERMINAL_KEY, "dark");
    await page.goto("/dashboard/day");

    await expect(page.locator("html")).toHaveAttribute("data-dashboard-theme", "light");
    await expect(page.getByRole("button", { name: TO_DARK })).toBeVisible();
    expect(await stored(page, TERMINAL_KEY)).toBe("dark");
  });

  test("signing out leaves the theme behind", async ({ page }) => {
    await mock(page);
    await setStored(page, KEY, "dark");
    await page.goto("/dashboard/day");
    const html = page.locator("html");
    await expect(html).toHaveAttribute("data-dashboard-theme", "dark");

    await page.getByRole("button", { name: "Odjavi se" }).click();
    await expect(page).toHaveURL(/\/login/);
    await expect(html).not.toHaveAttribute("data-dashboard-theme");
    expect(await background(page)).not.toBe(DARK_BG);
  });

  test("public pages have no theme", async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await mock(page);
    await setStored(page, KEY, "dark");
    for (const path of ["/", "/login", "/login/customer", "/book/dev-wash"]) {
      await page.goto(path);
      await expect(page.locator("html"), path).not.toHaveAttribute("data-dashboard-theme");
      expect(await background(page), path).not.toBe(DARK_BG);
    }
    await context.close();
  });
});

test.describe("lists and errors", () => {
  test("services show Serbian names and save the stored values", async ({ page }) => {
    await mock(page);
    const sent: unknown[] = [];
    await page.route(/:8080\/services$/, (route) => {
      sent.push(route.request().postDataJSON());
      return route.fulfill({ status: 201, json: services[0], headers: CORS });
    });
    await page.goto("/dashboard/services");
    await page.getByRole("button", { name: "Nova usluga" }).click();
    // By name: the combobox popover is a dialog too.
    const dialog = page.getByRole("dialog", { name: "Nova usluga" });
    const [category, type] = [dialog.getByRole("combobox").nth(0), dialog.getByRole("combobox").nth(1)];
    await expect(category).toHaveText("Automobil");
    await expect(type).toHaveText("Obično pranje");

    await type.click();
    await page.getByPlaceholder("Izaberi ili unesi novi...").fill("dubinsko");
    await page.getByRole("option", { name: "Dubinsko pranje" }).click();
    await expect(type).toHaveText("Dubinsko pranje");
    // The popover is still fading out; the next one has the same placeholder.
    await expect(page.getByPlaceholder("Izaberi ili unesi novi...")).toHaveCount(0);
    // The Serbian name typed in full is the listed option, not a second one.
    await category.click();
    await page.getByPlaceholder("Izaberi ili unesi novi...").fill("Automobil");
    await expect(page.getByRole("option")).toHaveCount(1);
    await page.getByRole("option").click();
    await dialog.getByRole("button", { name: "Sačuvaj" }).click();
    await expect(dialog).toBeHidden();
    expect(sent).toEqual([expect.objectContaining({ vehicleCategory: "Car", serviceType: "Deep" })]);
  });

  const createService = async (page: Page, category: string, type: string) => {
    const sent: unknown[] = [];
    await page.route(/:8080\/services$/, (route) => {
      sent.push(route.request().postDataJSON());
      return route.fulfill({ status: 201, json: services[0], headers: CORS });
    });
    await page.goto("/dashboard/services");
    await page.getByRole("button", { name: "Nova usluga" }).click();
    const dialog = page.getByRole("dialog", { name: "Nova usluga" });
    const search = page.getByPlaceholder("Izaberi ili unesi novi...");
    for (const [i, text] of [category, type].entries()) {
      await dialog.getByRole("combobox").nth(i).click();
      await search.fill(text);
      await expect(page.getByRole("option")).toHaveCount(1);
      await page.getByRole("option").click();
      await expect(search).toHaveCount(0);
    }
    await dialog.getByRole("button", { name: "Sačuvaj" }).click();
    await expect(dialog).toBeHidden();
    return sent;
  };

  test("the first service of a kind is saved with its code, not the Serbian name", async ({ page }) => {
    const api = await mock(page);
    api.empty = true;
    const sent = await createService(page, "Kombi", "Dubinsko pranje");
    expect(sent).toEqual([expect.objectContaining({ vehicleCategory: "Van", serviceType: "Deep" })]);
  });

  test("spaces around a typed value do not make a new one", async ({ page }) => {
    const api = await mock(page);
    api.empty = true;
    const sent = await createService(page, "Kombi ", "  Voskiranje  ");
    expect(sent).toEqual([expect.objectContaining({ vehicleCategory: "Van", serviceType: "Voskiranje" })]);
  });

  test("an unknown category is shown as it is stored", async ({ page }) => {
    await mock(page);
    await page.route(/:8080\/services\/manage$/, (route) =>
      route.fulfill({ json: [{ ...services[0], vehicleCategory: "Kamion", serviceType: "Voskiranje" }], headers: CORS }),
    );
    await page.goto("/dashboard/services");
    await expect(page.getByRole("heading", { name: "Kamion" })).toBeVisible();
    await expect(page.getByText("Voskiranje")).toBeVisible();
  });

  test("a failed load shows no table or zeros and can be retried", async ({ page }) => {
    const api = await mock(page);
    for (const { view, path, ready, failed } of PAGES) {
      if (!["bays", "stats", "services"].includes(view)) continue;
      api.fail = true;
      await page.goto(path);
      await expect(page.getByText(failed!)).toBeVisible();
      await expect(page.locator("main table"), view).toHaveCount(0);
      await expect(page.locator("main"), view).not.toContainText(/RSD|Ukupno|Još nema/);
      api.fail = false;
      await page.getByRole("button", { name: "Pokušaj ponovo" }).click();
      await ready(page);
    }
  });

  test("empty lists say what to do", async ({ page }) => {
    const api = await mock(page);
    api.empty = true;
    await page.goto("/dashboard/bays");
    await expect(page.getByText("Još nema boksova.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Dodaj" })).toBeVisible();
    await page.goto("/dashboard/services");
    await expect(page.getByText("Još nema usluga.")).toBeVisible();
    await expect(page.locator("main table")).toHaveCount(0);
  });
});

test.describe("the terminal", () => {
  test.use({ storageState: ROLES.worker.state });

  test("does not follow the dashboard's theme", async ({ page }) => {
    await mock(page);
    await setStored(page, KEY, "dark");
    await page.goto("/terminal/dev-wash");
    const html = page.locator("html");

    await expect(page.getByRole("button", { name: TO_DARK })).toBeVisible();
    await expect(html).toHaveAttribute("data-terminal-theme", "light");
    await expect(html).not.toHaveAttribute("data-dashboard-theme");
    await page.getByRole("button", { name: TO_DARK }).click();
    await expect(html).toHaveAttribute("data-terminal-theme", "dark");
    expect(await stored(page, TERMINAL_KEY)).toBe("dark");
  });
});

for (const theme of THEMES) {
  for (const size of SIZES) {
    const suffix = `${theme}-${size.width}x${size.height}`;

    test(`pages are readable and fit: ${suffix}`, async ({ page }) => {
      test.setTimeout(180_000);
      await page.setViewportSize(size);
      await setStored(page, KEY, theme);
      const api = await mock(page);
      const check = async (view: string, scope?: string) => {
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.mouse.move(0, 0);
        expect.soft(await lowContrast(page, scope), `contrast: ${view}`).toEqual([]);
        if (size.width === 390) expect.soft(await tooWide(page), `width: ${view}`).toEqual([]);
        await page.screenshot({ path: `${SCREENS}/theme-${view}-${suffix}.png`, animations: "disabled", fullPage: !scope });
      };
      const dialog = page.getByRole("dialog");

      for (const { view, path, ready } of PAGES) {
        await page.goto(path);
        await ready(page);
        await expect(page.locator("html")).toHaveAttribute("data-dashboard-theme", theme);
        await check(view);
      }

      await page.goto("/dashboard/reservations");
      await page.getByRole("button", { name: "Kalendar" }).click();
      await expect(page.getByText("Boks 1", { exact: true })).toBeVisible();
      await check("calendar");

      await page.goto("/dashboard/day");
      await page.locator('[aria-haspopup="dialog"]').click();
      await check("date-dialog", '[role="dialog"]');
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Ispravi", exact: true }).click();
      await check("correct-dialog", '[role="dialog"]');
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await page.getByRole("button", { name: "Storniraj", exact: true }).first().click();
      await check("void-dialog", '[role="dialog"]');

      await page.goto("/dashboard/workers");
      await page.getByRole("button", { name: "Dodaj radnika" }).click();
      await page.getByRole("button", { name: "Sačuvaj" }).click();
      await check("worker-dialog", '[role="dialog"]');

      await page.goto("/dashboard/services");
      await page.getByRole("button", { name: "Nova usluga" }).click();
      await check("service-dialog", '[role="dialog"]');
      await dialog.getByRole("combobox").first().click();
      await expect(page.getByPlaceholder("Izaberi ili unesi novi...")).toBeVisible();
      await check("combobox", "[data-slot=popover-content]");

      api.fail = true;
      for (const { view, path, failed } of PAGES) {
        if (!failed) continue;
        await page.goto(path);
        await expect(page.getByText(failed)).toBeVisible();
        await check(`${view}-error`);
      }
    });
  }
}
