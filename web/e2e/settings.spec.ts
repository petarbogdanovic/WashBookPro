import { readFile } from "node:fs/promises";
import { expect, test, type Page, type Route } from "@playwright/test";
import QRCode from "qrcode";
import { ROLES } from "./roles";

// Every API call is faked: nothing here reads or changes the real wash.
test.use({ storageState: ROLES.owner.state });

const CORS = { "access-control-allow-origin": "http://localhost:3000" };
const SIZES = [
  { width: 390, height: 844 },
  { width: 1280, height: 800 },
];
const screens = () => `${test.info().project.outputDir}/screens`;

const WEEK = [1, 2, 3, 4, 5, 6, 7].map((day) => ({
  day,
  opensAt: day === 7 ? null : "08:00",
  closesAt: day === 7 ? null : "18:00",
}));

type Sent = { method: string; path: string; type: string | undefined; body: Buffer | null };

async function mockApi(page: Page) {
  const api = {
    settings: {
      name: "Autopraonica Perić",
      slug: "peric-nis",
      address: "Bulevar Nemanjića 25, Niš",
      phone: "+381 18 123 456",
      brandColor: null as string | null,
      logoVersion: null as string | null,
    },
    week: WEEK,
    sent: [] as Sent[],
    // "METHOD /path" -> answer instead of the normal one, once or until removed.
    fail: {} as Record<string, { status: number; error?: string }>,
    hold: null as Promise<void> | null,
    logo: await QRCode.toBuffer("logo", { width: 96, margin: 1 }),
  };

  await page.route(/:8080\/(tenant\/|tenants\/by-slug\/)/, async (route: Route) => {
    const request = route.request();
    const method = request.method();
    if (method === "OPTIONS") return route.fallback();
    const path = new URL(request.url()).pathname;
    if (path.endsWith("/logo") && method === "GET") {
      return route.fulfill({ body: api.logo, contentType: "image/png", headers: CORS });
    }
    if (method !== "GET") {
      api.sent.push({ method, path, type: request.headers()["content-type"], body: request.postDataBuffer() });
      await api.hold;
    }
    const failure = api.fail[`${method} ${path}`];
    if (failure) {
      return route.fulfill({ status: failure.status, json: failure.error ? { error: failure.error } : {}, headers: CORS });
    }
    const json = (body: unknown) => route.fulfill({ json: body as object, headers: CORS });

    if (path === "/tenant/settings") {
      if (method === "PUT") Object.assign(api.settings, request.postDataJSON());
      return json(api.settings);
    }
    if (path === "/tenant/logo") {
      if (method === "DELETE") {
        api.settings.logoVersion = null;
        return route.fulfill({ status: 204, headers: CORS });
      }
      api.settings.logoVersion = "v2";
      return json({ logoVersion: "v2" });
    }
    if (path === "/tenant/opening-hours") {
      if (method === "PUT") api.week = request.postDataJSON();
      return json(api.week);
    }
    return route.fulfill({ status: 404, headers: CORS });
  });
  return api;
}

async function open(page: Page) {
  await page.goto("/dashboard/settings");
  await expect(page.getByRole("img", { name: "QR kod stranice za zakazivanje" })).toBeVisible();
  await expect(section(page, "Radno vreme")).toBeVisible();
}

const section = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const save = (page: Page, name: string) => section(page, name).getByRole("button", { name: /Sačuvaj|Čuvanje/ });
// A real image padded to the wanted size; bytes after its end are ignored.
async function png(bytes: number) {
  const image = await QRCode.toBuffer("new logo", { width: 96, margin: 1 });
  const buffer = Buffer.concat([image, Buffer.alloc(bytes - image.length)]);
  return { name: "logo.png", mimeType: "image/png", buffer };
}

test("data is saved, sent once on a double tap, and typed values survive an error", async ({ page }) => {
  const api = await mockApi(page);
  await open(page);
  const data = section(page, "Podaci");
  const name = data.getByLabel("Naziv perionice");

  await expect(name).toHaveValue("Autopraonica Perić");
  await expect(data.getByRole("link", { name: "/book/peric-nis" })).toHaveAttribute("href", "/book/peric-nis");

  await name.fill("P");
  await save(page, "Podaci").click();
  await expect(data.getByRole("alert")).toHaveText("Naziv mora imati od 2 do 100 znakova.");
  expect(api.sent).toHaveLength(0);

  api.fail["PUT /tenant/settings"] = { status: 400, error: "Telefon je predugačak." };
  await name.fill("  Perić i sin  ");
  await data.getByLabel("Adresa").fill("");
  await save(page, "Podaci").click();
  await expect(data.getByRole("alert")).toHaveText("Telefon je predugačak.");
  await expect(name).toHaveValue("  Perić i sin  ");
  await expect(data.getByText("Izmene nisu sačuvane.")).toBeVisible();

  delete api.fail["PUT /tenant/settings"];
  api.sent.length = 0;
  let release!: () => void;
  api.hold = new Promise<void>((resolve) => (release = resolve));
  await save(page, "Podaci").dblclick();
  await expect(save(page, "Podaci")).toBeDisabled();
  await expect(save(page, "Podaci")).toHaveText("Čuvanje…");
  release();

  await expect(data.getByRole("status")).toHaveText("Sačuvano.");
  expect(api.sent).toHaveLength(1);
  expect(JSON.parse(api.sent[0].body!.toString())).toEqual({
    name: "Perić i sin",
    address: null,
    phone: "+381 18 123 456",
    brandColor: null,
  });
  await expect(name).toHaveValue("Perić i sin");
});

test("the logo is checked before sending, uploaded raw, and removed", async ({ page }) => {
  const api = await mockApi(page);
  await open(page);
  const look = section(page, "Izgled");
  const input = look.locator('input[type="file"]');
  const preview = look.getByRole("group", { name: "Pregled zaglavlja" });

  await expect(preview).toContainText("AP");
  await input.setInputFiles(await png(200 * 1024 + 1));
  await expect(look.getByRole("alert")).toContainText("Slika ima 201 KB, a najviše može 200 KB.");
  await input.setInputFiles({ name: "logo.svg", mimeType: "image/svg+xml", buffer: Buffer.from("<svg/>") });
  await expect(look.getByRole("alert")).toHaveText("Izaberite sliku u formatu PNG, JPG ili WebP.");
  expect(api.sent).toHaveLength(0);

  await input.setInputFiles(await png(200 * 1024));
  await expect(look.getByRole("alert")).toHaveCount(0);
  await expect(preview.getByRole("img")).toHaveAttribute("src", /^blob:/);

  api.fail["PUT /tenant/logo"] = { status: 413 };
  await save(page, "Izgled").click();
  await expect(look.getByRole("alert")).toHaveText("Slika je prevelika. Najviše 200 KB.");
  await expect(preview.getByRole("img")).toHaveAttribute("src", /^blob:/);

  delete api.fail["PUT /tenant/logo"];
  api.sent.length = 0;
  await save(page, "Izgled").click();
  await expect(look.getByRole("status")).toHaveText("Sačuvano.");
  expect(api.sent.map((s) => [s.method, s.path, s.type, s.body?.length])).toEqual([
    ["PUT", "/tenant/logo", "image/png", 200 * 1024],
  ]);
  await expect(preview.getByRole("img")).toHaveAttribute("src", /\/tenants\/by-slug\/peric-nis\/logo\?v=v2$/);

  await look.getByRole("button", { name: "Ukloni logo" }).click();
  await expect(preview).toContainText("AP");
  await save(page, "Izgled").click();
  await expect(look.getByRole("status")).toHaveText("Sačuvano.");
  expect(api.sent.at(-1)).toMatchObject({ method: "DELETE", path: "/tenant/logo" });
});

test("one color, with a readable preview, and no color", async ({ page }) => {
  const api = await mockApi(page);
  await open(page);
  const look = section(page, "Izgled");
  const hex = look.getByLabel("Boja zaglavlja");
  const band = look.getByTestId("brand-band");

  await hex.fill("#12");
  await save(page, "Izgled").click();
  await expect(look.getByRole("alert")).toContainText("#RRGGBB");
  expect(api.sent).toHaveLength(0);

  await hex.fill("#ffe600");
  await expect(band).toHaveCSS("background-color", "rgb(255, 230, 0)");
  await expect(band).toHaveCSS("color", "rgb(10, 14, 39)");
  await look.getByLabel("Izbor boje").fill("#14532d");
  await expect(hex).toHaveValue("#14532D");
  await expect(band).toHaveCSS("color", "rgb(255, 255, 255)");
  await save(page, "Izgled").click();
  await expect(look.getByRole("status")).toHaveText("Sačuvano.");
  expect(JSON.parse(api.sent[0].body!.toString())).toEqual({
    name: "Autopraonica Perić",
    address: "Bulevar Nemanjića 25, Niš",
    phone: "+381 18 123 456",
    brandColor: "#14532D",
  });

  await look.getByRole("button", { name: "Bez boje" }).click();
  await expect(hex).toHaveValue("");
  await save(page, "Izgled").click();
  await expect.poll(() => api.sent.length).toBe(2);
  expect(JSON.parse(api.sent[1].body!.toString()).brandColor).toBeNull();
});

test("two sections saved together do not undo each other", async ({ page }) => {
  const api = await mockApi(page);
  await open(page);
  let release!: () => void;
  api.hold = new Promise<void>((resolve) => (release = resolve));

  await section(page, "Podaci").getByLabel("Telefon").fill("018 999 999");
  await save(page, "Podaci").click();
  await section(page, "Izgled").getByLabel("Boja zaglavlja").fill("#14532D");
  await save(page, "Izgled").click();
  release();

  await expect(section(page, "Izgled").getByRole("status")).toHaveText("Sačuvano.");
  expect(JSON.parse(api.sent[1].body!.toString())).toMatchObject({ phone: "018 999 999", brandColor: "#14532D" });
});

test("data and logo saved together go one after the other", async ({ page }) => {
  const api = await mockApi(page);
  await open(page);
  let release!: () => void;
  api.hold = new Promise<void>((resolve) => (release = resolve));
  const look = section(page, "Izgled");

  await section(page, "Podaci").getByLabel("Telefon").fill("018 999 999");
  await save(page, "Podaci").click();
  await look.locator('input[type="file"]').setInputFiles(await png(1024));
  await save(page, "Izgled").click();
  await expect(save(page, "Izgled")).toBeDisabled();
  // The upload waits for the answer about the data, which still has the old logo.
  expect(api.sent.map((s) => s.path)).toEqual(["/tenant/settings"]);
  release();

  await expect(look.getByRole("status")).toHaveText("Sačuvano.");
  expect(api.sent.map((s) => s.path)).toEqual(["/tenant/settings", "/tenant/logo"]);
  await expect(look.getByRole("group", { name: "Pregled zaglavlja" }).getByRole("img")).toHaveAttribute("src", /\?v=v2$/);
});

test("opening hours: five minute steps, closed days, copy to workdays", async ({ page }) => {
  const api = await mockApi(page);
  await open(page);
  const hours = section(page, "Radno vreme");
  const day = (name: string) => hours.getByRole("group", { name, exact: true });

  await expect(hours.getByRole("group")).toHaveCount(7);
  await expect(hours.getByText("Već zakazani termini ostaju")).toBeVisible();
  await expect(day("Nedelja").getByRole("checkbox", { name: "Zatvoreno" })).toBeChecked();
  await expect(day("Nedelja").getByRole("combobox")).toHaveCount(0);
  await expect(day("Ponedeljak").getByLabel("Od, sat").locator("option")).toHaveCount(24);
  await expect(day("Ponedeljak").getByLabel("Od, minuti").locator("option")).toHaveCount(12);

  await day("Ponedeljak").getByLabel("Do, sat").selectOption("06");
  await save(page, "Radno vreme").click();
  await expect(hours.getByRole("alert")).toHaveText("Ponedeljak: početak mora biti pre kraja.");
  expect(api.sent).toHaveLength(0);

  await day("Ponedeljak").getByLabel("Do, sat").selectOption("20");
  await day("Ponedeljak").getByLabel("Od, minuti").selectOption("30");
  await day("Utorak").getByRole("checkbox").check();
  await hours.getByRole("button", { name: "Primeni na sve radne dane" }).click();
  await expect(day("Utorak").getByRole("checkbox")).not.toBeChecked();

  api.fail["PUT /tenant/opening-hours"] = { status: 500 };
  await save(page, "Radno vreme").click();
  await expect(hours.getByRole("alert")).toHaveText("Čuvanje nije uspelo. Pokušajte ponovo.");
  await expect(day("Petak").getByLabel("Do, sat")).toHaveValue("20");

  delete api.fail["PUT /tenant/opening-hours"];
  await save(page, "Radno vreme").click();
  await expect(hours.getByRole("status")).toHaveText("Sačuvano.");
  expect(JSON.parse(api.sent.at(-1)!.body!.toString())).toEqual(
    [1, 2, 3, 4, 5, 6, 7].map((n) => ({
      day: n,
      opensAt: n === 7 ? null : n === 6 ? "08:00" : "08:30",
      closesAt: n === 7 ? null : n === 6 ? "18:00" : "20:00",
    })),
  );
});

test("a failed load says so and can be retried, each part on its own", async ({ page }) => {
  const api = await mockApi(page);
  api.fail["GET /tenant/settings"] = { status: 500 };
  await page.goto("/dashboard/settings");

  await expect(page.getByText("Greška pri učitavanju podataka o perionici.")).toBeVisible();
  await expect(section(page, "Radno vreme")).toBeVisible();
  await expect(section(page, "Podaci")).toHaveCount(0);

  delete api.fail["GET /tenant/settings"];
  await page.getByRole("button", { name: "Pokušaj ponovo" }).click();
  await expect(section(page, "Podaci")).toBeVisible();
});

test("leaving with unsaved changes asks first", async ({ page }) => {
  await mockApi(page);
  await open(page);
  await section(page, "Podaci").getByLabel("Naziv perionice").fill("Novo ime");
  const link = page.getByRole("link", { name: "Radnici", exact: true });

  const asked: string[] = [];
  page.once("dialog", (dialog) => {
    asked.push(dialog.message());
    void dialog.dismiss();
  });
  await link.click();
  expect(asked).toEqual(["Imate nesačuvane izmene. Da li želite da napustite stranicu?"]);
  await expect(page).toHaveURL(/\/dashboard\/settings$/);

  // Sign-out asks too. Never accepted here: it would end the saved login.
  page.once("dialog", (dialog) => {
    asked.push(dialog.message());
    void dialog.dismiss();
  });
  await page.getByRole("button", { name: "Odjavi se" }).click();
  expect(asked).toHaveLength(2);
  await expect(page).toHaveURL(/\/dashboard\/settings$/);

  // Reload and close go through the browser's own question.
  expect(
    await page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }))),
  ).toBe(true);

  page.once("dialog", (dialog) => void dialog.accept());
  await link.click();
  await expect(page).toHaveURL(/\/dashboard\/workers$/);
});

test("the QR code holds the public address; PNG, copy and print", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const api = await mockApi(page);
  api.settings.logoVersion = "v1";
  await page.addInitScript(() => localStorage.setItem("washbook_dashboard_theme", "dark"));
  await open(page);
  const url = "http://localhost:3000/book/peric-nis";
  const code = page.getByRole("img", { name: "QR kod stranice za zakazivanje" });

  await expect(code).toHaveAttribute("data-qr-value", url);
  // Black on white also in the dark theme.
  const pixel = await code.evaluate((img: HTMLImageElement) => {
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = [img.naturalWidth, img.naturalHeight];
    const context = canvas.getContext("2d")!;
    context.drawImage(img, 0, 0);
    return [...context.getImageData(1, 1, 1, 1).data];
  });
  expect(pixel).toEqual([255, 255, 255, 255]);

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("link", { name: "Preuzmi PNG" }).click(),
  ]);
  expect(download.suggestedFilename()).toBe("qr-peric-nis.png");
  const file = await readFile(await download.path());
  expect(file.readUInt32BE(16)).toBeGreaterThanOrEqual(1000);
  expect(file.readUInt32BE(20)).toBeGreaterThanOrEqual(1000);

  // Printing is the main action; the link at the top leads to this section.
  await expect(page.getByRole("button", { name: "Štampaj" })).toHaveCSS("background-color", "rgb(37, 99, 235)");
  await page.getByRole("link", { name: "QR kod", exact: true }).click();
  await expect(section(page, "QR kod").getByRole("heading")).toBeInViewport();

  await page.getByRole("button", { name: "Kopiraj link" }).click();
  await expect(page.getByText("Link je kopiran.")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(url);

  await page.evaluate(() => (window.print = () => void (document.body.dataset.printed = "1")));
  await page.getByRole("button", { name: "Štampaj" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-printed", "1");

  const sheet = page.locator(".wb-print-sheet");
  await expect(sheet).toBeHidden();
  // A4 at 96 dpi.
  await page.setViewportSize({ width: 794, height: 1123 });
  await page.emulateMedia({ media: "print" });
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText("Autopraonica Perić");
  await expect(sheet).toContainText("Zakažite pranje");
  await expect(sheet).toContainText(url);
  await expect(sheet.locator("img")).toHaveCount(2);
  await expect(page.getByRole("heading", { name: "Podešavanja" })).toBeHidden();
  await expect(sheet).toHaveCSS("color", "rgb(0, 0, 0)");
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await page.screenshot({ path: `${screens()}/settings-print.png`, fullPage: true });
  const pdf = await page.pdf({ preferCSSPageSize: true, path: `${screens()}/settings-print.pdf` });
  expect(pdf.toString("latin1").match(/\/Type\s*\/Page\b/g)).toHaveLength(1);
});

for (const theme of ["light", "dark"]) {
  for (const size of SIZES) {
    const suffix = `${theme}-${size.width}x${size.height}`;
    test(`the page fits: ${suffix}`, async ({ page }) => {
      const api = await mockApi(page);
      api.settings.brandColor = "#14532D";
      api.settings.logoVersion = "v1";
      await page.addInitScript((t) => localStorage.setItem("washbook_dashboard_theme", t), theme);
      await page.setViewportSize(size);
      await open(page);
      await expect(page.locator("html")).toHaveAttribute("data-dashboard-theme", theme);
      // The layout's <main> scrolls on its own only on a wide screen.
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width);
      // The file input is hidden; its label is what gets tapped.
      for (const control of await page.locator("main").locator('button, label:has(input[type="file"])').all()) {
        expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }
      await page.screenshot({ path: `${screens()}/settings-${suffix}.png`, fullPage: true, animations: "disabled" });
    });
  }
}
