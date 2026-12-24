const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const { mkdir } = require("node:fs/promises");
const path = require("node:path");
const artifacts = path.resolve("test-results/integration");
const baseUrl = process.env.TEST_BASE_URL || "http://127.0.0.1:4300";
(async () => {
  await mkdir(artifacts, { recursive: true });
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.PLAYWRIGHT_EXECUTABLE_PATH
      ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH }
      : { channel: "chrome" }),
  });
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
    acceptDownloads: true,
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
    if (m.type() === "warning") console.log("WARN", m.text());
  });
  try {
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    assert.equal(await page.locator("#websites article").count(), 2);
    const editorUrl = baseUrl + "/video-editor";
    assert.equal(
      await page.locator(".whiteboard-card .visit-button").getAttribute("href"),
      "/video-editor",
    );
    for (const suffix of ["", "/whiteboard"]) {
      await page.goto(baseUrl + "/whiteboard-video" + suffix, {
        waitUntil: "networkidle",
      });
      assert.equal(page.url(), editorUrl + suffix);
    }
    await page.goto(baseUrl, { waitUntil: "networkidle" });
    await page
      .getByRole("link", { name: "Whiteboard Video", exact: true })
      .click();
    await page
      .getByRole("link", { name: "Whiteboard & Cutter ↗", exact: true })
      .click();
    await page.getByRole("heading", { name: "Build your story" }).waitFor();
    assert.equal(page.url(), editorUrl + "/whiteboard");
    await page.waitForFunction(() => !!document.querySelector("canvas"));
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#ecf0ff"/><circle cx="160" cy="90" r="50" fill="#4566dc"/></svg>',
    );
    await page.locator(".upload-card input").setInputFiles([
      { name: "scene-one.svg", mimeType: "image/svg+xml", buffer: svg },
      { name: "scene-two.svg", mimeType: "image/svg+xml", buffer: svg },
    ]);
    await page.locator(".scene").nth(1).waitFor();
    await page
      .getByLabel("Project name", { exact: true })
      .fill("Integration project");
    await page
      .locator(".scene")
      .first()
      .getByLabel("Scene duration in seconds")
      .fill("1");
    await page
      .locator(".scene")
      .nth(1)
      .getByLabel("Scene duration in seconds")
      .fill("1");
    await page
      .getByRole("button", { name: "✂ Video Cutter", exact: true })
      .click();
    await page.getByRole("heading", { name: "Cut a video" }).waitFor();
    await page
      .getByRole("button", { name: "Whiteboard Studio", exact: true })
      .click();
    assert.equal(await page.locator(".scene").count(), 2);
    await page.locator("canvas").waitFor({ state: "visible" });
    await page.locator(".play-button").click();
    await page.waitForFunction(
      () => document.querySelector(".play-button").textContent.trim() === "Ⅱ",
    );
    await page.locator(".play-button").click();
    // Leave before the debounce finishes; the route guard must flush the save.
    await page
      .getByLabel("Project name", { exact: true })
      .fill("Saved on leaving");
    await page.getByRole("link", { name: "Projects", exact: true }).click();
    await page.locator("#websites").waitFor();
    await page.getByRole("link", { name: "Open studio", exact: true }).click();
    await page
      .getByRole("link", { name: "Whiteboard & Cutter ↗", exact: true })
      .click();
    await page.waitForFunction(
      () =>
        document.querySelector(".project-name")?.value === "Saved on leaving",
    );
    assert.equal(await page.locator(".scene").count(), 2);
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForFunction(() => document.querySelector(".scene"));
    assert.equal(
      await page.getByLabel("Project name", { exact: true }).inputValue(),
      "Saved on leaving",
    );
    await page
      .getByRole("button", { name: "New project", exact: true })
      .click();
    await page.waitForFunction(
      () => document.querySelectorAll(".scene").length === 0,
    );
    const options = await page
      .getByLabel("Open project", { exact: true })
      .locator("option")
      .allTextContents();
    assert.equal(options.length, 2);
    await page
      .getByLabel("Open project", { exact: true })
      .selectOption({ label: "Saved on leaving" });
    await page.waitForFunction(
      () => document.querySelectorAll(".scene").length === 2,
    );
    const downloadPromise = page.waitForEvent("download", { timeout: 120000 });
    await page
      .getByRole("button", { name: "Export video", exact: false })
      .click();
    const download = await downloadPromise;
    await download.saveAs(path.join(artifacts, download.suggestedFilename()));
    await page.waitForFunction(
      () => !document.querySelector(".export-button").disabled,
    );
    console.log(
      "PASS: navigation, import, scene timings, preview, cutter tabs, save on leaving, reload, project switching, WebM export",
    );
    for (const width of [320, 375, 390, 600, 768, 850, 1024, 1280, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const overflow = await page.evaluate(() => ({
        width: innerWidth,
        scroll: document.documentElement.scrollWidth,
        items: [...document.querySelectorAll("body *")]
          .filter((el) => el.getBoundingClientRect().right > innerWidth + 1)
          .map((el) => ({
            tag: el.tagName,
            cls: el.className,
            right: el.getBoundingClientRect().right,
          }))
          .slice(0, 10),
      }));
      assert.ok(overflow.scroll <= width, JSON.stringify(overflow));
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.screenshot({
      path: path.join(artifacts, "studio-desktop.png"),
      fullPage: true,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({
      path: path.join(artifacts, "studio-mobile.png"),
      fullPage: true,
    });
    console.log("PASS: studio responsive at 9 viewport widths");
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page
      .getByRole("button", { name: "✂ Video Cutter", exact: true })
      .click();
    await page
      .locator(".cutter-dropzone input")
      .setInputFiles(path.join(artifacts, download.suggestedFilename()));
    await page.waitForFunction(
      () => Number(document.querySelector(".end-range input")?.max) > 0,
    );
    await page.locator(".start-range input").evaluate((input) => {
      input.value = "0.25";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await page.locator(".end-range input").evaluate((input) => {
      input.value = "1.25";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    // The end slider must remain at the chosen end, without jumping to start.
    await page.waitForFunction(
      () => document.querySelector(".cutter-preview video").currentTime > 1.2,
    );
    await page.screenshot({
      path: path.join(artifacts, "cutter-desktop.png"),
      fullPage: true,
    });
    for (const width of [320, 390, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        `Cutter overflow at ${width}`,
      );
    }
    await page
      .getByRole("button", { name: "Add cut to project", exact: true })
      .click();
    await page.locator(".scene.video-scene").waitFor({ timeout: 60000 });
    assert.equal(await page.locator(".scene").count(), 3);
    await page.waitForFunction(
      () =>
        Number(
          document
            .querySelector(".video-scene .scene-meta small")
            .textContent.match(/[\d.]+/)[0],
        ) > 0.9,
    );
    await page
      .getByRole("button", { name: "Move scene left", exact: true })
      .click();
    await page.waitForFunction(() =>
      document.querySelector(".scene").classList.contains("video-scene"),
    );
    await page
      .getByRole("button", { name: "Move scene right", exact: true })
      .click();
    await page.waitForFunction(() =>
      document.querySelectorAll(".scene")[1].classList.contains("video-scene"),
    );
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    await page.waitForFunction(
      () => document.querySelectorAll(".scene").length === 2,
    );
    assert.equal(await page.locator(".scene.video-scene").count(), 0);
    console.log(
      "PASS: cutter range, trim to timeline, finite clip duration, reordering and removal",
    );

    await page.evaluate(() => {
      window.testVideoEncoder = window.VideoEncoder;
      window.testMediaRecorder = window.MediaRecorder;
      window.VideoEncoder = undefined;
    });
    const fallbackDownload = page.waitForEvent("download", { timeout: 60000 });
    await page
      .getByRole("button", { name: "Export video", exact: false })
      .click();
    await (
      await fallbackDownload
    ).saveAs(path.join(artifacts, "compatibility-export.webm"));
    await page.waitForFunction(
      () => !document.querySelector(".export-button").disabled,
    );
    await page.evaluate(() => {
      window.MediaRecorder = undefined;
    });
    await page
      .getByRole("button", { name: "Export video", exact: false })
      .click();
    await page.waitForFunction(() =>
      document
        .querySelector(".save-state")
        .textContent.includes("Export failed"),
    );
    assert.equal(await page.locator(".export-button").isEnabled(), true);
    await page.evaluate(() => {
      window.VideoEncoder = window.testVideoEncoder;
      window.MediaRecorder = window.testMediaRecorder;
    });
    console.log(
      "PASS: compatibility export and recovery when export APIs are unavailable",
    );

    await page.evaluate(() => {
      navigator.mediaDevices.getUserMedia = async () => {
        throw new DOMException("Denied for test", "NotAllowedError");
      };
      navigator.mediaDevices.getDisplayMedia = undefined;
    });
    await page
      .getByRole("button", { name: "Start recording", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Dismiss message" })
      .filter({ hasText: "Microphone permission was not granted" })
      .waitFor();
    await page.locator(".screencast-card button").click();
    await page
      .getByRole("button", { name: "Dismiss message" })
      .filter({ hasText: "Screen recording is not supported" })
      .waitFor();

    const deletedId = await page
      .getByLabel("Open project", { exact: true })
      .inputValue();
    await page
      .getByLabel("Project name", { exact: true })
      .fill("Delete while save is pending");
    page.once("dialog", (dialog) => dialog.accept());
    await page
      .getByRole("button", { name: "Delete current project", exact: true })
      .click();
    await page.waitForFunction(
      () => document.querySelectorAll(".project-switcher option").length === 1,
    );
    // Cross the original 350ms debounce boundary to detect deleted projects being resurrected.
    await page.waitForTimeout(600);
    const projectIds = await page.evaluate(
      () =>
        new Promise((resolve, reject) => {
          const request = indexedDB.open("scribble-studio", 1);
          request.onsuccess = () => {
            const db = request.result;
            const query = db
              .transaction("projects")
              .objectStore("projects")
              .getAllKeys();
            query.onsuccess = () => {
              resolve(query.result);
              db.close();
            };
            query.onerror = () => reject(query.error);
          };
          request.onerror = () => reject(request.error);
        }),
    );
    assert.ok(!projectIds.includes(deletedId));
    await page.getByRole("link", { name: "Projects", exact: true }).click();
    await page.locator("#websites").waitFor();
    for (const width of [320, 390, 600, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        `Portfolio overflow at ${width}`,
      );
    }
    await page.screenshot({
      path: path.join(artifacts, "portfolio-desktop.png"),
      fullPage: true,
    });
    console.log(
      "PASS: permission errors, pending-save deletion and portfolio responsive layout",
    );

    const blocked = await browser.newPage();
    blocked.on("pageerror", (e) => errors.push(e.message));
    await blocked.addInitScript(() => {
      Object.defineProperty(window, "indexedDB", {
        value: {
          open() {
            throw new Error("Storage blocked for test");
          },
        },
      });
    });
    await blocked.goto(baseUrl + "/video-editor/whiteboard", {
      waitUntil: "networkidle",
    });
    await blocked
      .getByRole("button", { name: "Dismiss message" })
      .filter({ hasText: "Browser storage is unavailable" })
      .waitFor();
    await blocked.getByRole("link", { name: "Projects", exact: true }).click();
    await blocked.locator("#websites").waitFor();
    await blocked.close();
    console.log(
      "PASS: unavailable browser storage is handled without trapping navigation",
    );
    console.log("BROWSER ERRORS", JSON.stringify(errors));
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
