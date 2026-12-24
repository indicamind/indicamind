const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs/promises");
const path = require("node:path");
const root = path.resolve("dist/indica-mind/browser");
const mime = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ttf": "font/ttf",
};
(async () => {
  await fs.access(path.join(root, "offline-manifest.json"));
  const server = http.createServer(async (req, res) => {
    if (req.method !== "GET") {
      res.writeHead(405);
      res.end();
      return;
    }
    try {
      const url = new URL(req.url, "http://localhost");
      let file = path.resolve(root, "." + decodeURIComponent(url.pathname));
      if (!file.startsWith(root + path.sep) && file !== root) {
        res.writeHead(403);
        res.end();
        return;
      }
      if (!path.extname(file)) file = path.join(root, "index.html");
      const data = await fs.readFile(file);
      res.writeHead(200, {
        "Content-Type": mime[path.extname(file)] || "application/octet-stream",
        "Cache-Control": "no-cache",
      });
      res.end(data);
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + server.address().port;
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.PLAYWRIGHT_EXECUTABLE_PATH
      ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH }
      : { channel: "chrome" }),
  });
  try {
    const context = await browser.newContext({ acceptDownloads: true });
    const page = await context.newPage();
    const errors = [];
    const external = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("request", (r) => {
      if (/^https?:/.test(r.url()) && !r.url().startsWith(base))
        external.push(r.url());
    });
    await page.goto(base, { waitUntil: "networkidle" });
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    const cached = await page.evaluate(async () => {
      const name = (await caches.keys()).find((n) =>
        n.startsWith("indicamind-studio-"),
      );
      return (await (await caches.open(name)).keys()).length;
    });
    assert.ok(cached >= 15);
    await context.setOffline(true);
    await page.goto(base + "/video-editor", { waitUntil: "networkidle" });
    await page.waitForFunction(() =>
      document
        .querySelector(".save-status")
        ?.textContent.includes("Saved on this device"),
    );
    await page.getByRole("button", { name: "Whiteboard", exact: true }).click();
    await page.getByLabel("Import whiteboard images").setInputFiles({
      name: "offline.svg",
      mimeType: "image/svg+xml",
      buffer: Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><circle cx="50" cy="50" r="50" fill="blue"/></svg>',
      ),
    });
    await page.locator(".board-scene").waitFor();
    await page
      .getByRole("button", { name: "Go to beginning", exact: true })
      .click();
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await page.locator('[data-preset="title"]').click();
    await page
      .getByLabel("Title text", { exact: true })
      .fill("Created completely offline");
    await page.getByLabel("Clip duration", { exact: true }).fill("1");
    await page
      .getByRole("button", { name: "Export film", exact: false })
      .click();
    await page.getByLabel("Export range end", { exact: true }).fill(".25");
    const exportPromise = page.waitForEvent("download", { timeout: 90000 });
    await page
      .getByRole("button", { name: "Export WEBM", exact: false })
      .click();
    const output = await exportPromise;
    await fs.mkdir("test-results/offline", { recursive: true });
    await output.saveAs("test-results/offline/offline-export.webm");
    assert.ok(
      (await fs.stat("test-results/offline/offline-export.webm")).size > 1000,
    );
    await page.locator(".export-dialog").waitFor({ state: "hidden" });
    await page.waitForFunction(() =>
      document
        .querySelector(".save-status")
        ?.textContent.includes("Saved on this device"),
    );
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForFunction(
      () => !!document.querySelector(".timeline-clip"),
    );
    assert.equal(await page.locator(".timeline-clip").count(), 2);
    assert.equal(await page.locator(".clip-whiteboard").count(), 1);
    const backupPromise = page.waitForEvent("download");
    await page
      .getByRole("button", { name: "Backup", exact: false })
      .first()
      .click();
    await (
      await backupPromise
    ).saveAs("test-results/offline/offline-project.ivideo");
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    console.log(
      "PASS: production static app precaches " +
        cached +
        " files; opens editor, creates, saves, reloads, exports video, and downloads project backups with the browser fully offline.",
    );
  } finally {
    await browser.close();
    await new Promise((resolve) => server.close(resolve));
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
