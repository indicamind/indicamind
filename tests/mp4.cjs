const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
(async () => {
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.PLAYWRIGHT_EXECUTABLE_PATH
      ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH }
      : { channel: "chrome" }),
  });
  try {
    const page = await browser.newPage({ acceptDownloads: true });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(
      (process.env.TEST_BASE_URL || "http://127.0.0.1:4300") +
        "/whiteboard-video",
      { waitUntil: "networkidle" },
    );
    await page.waitForFunction(() =>
      document
        .querySelector(".save-status")
        ?.textContent.includes("Saved on this device"),
    );
    await page
      .getByLabel("Canvas size", { exact: true })
      .selectOption("1280x720");
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await page.locator('[data-preset="chapter"]').click();
    await page.getByLabel("Clip duration", { exact: true }).fill("1");
    await page
      .getByRole("button", { name: "Export film", exact: false })
      .click();
    await page.getByLabel("Export format", { exact: true }).selectOption("mp4");
    await page.getByLabel("Export range end", { exact: true }).fill(".4");
    const waiting = Promise.race([
      page
        .waitForEvent("download", { timeout: 60000 })
        .then((download) => ({ download })),
      page
        .getByRole("status")
        .filter({ hasText: /MP4 encoding is unavailable|MP4 export requires/ })
        .waitFor({ timeout: 60000 })
        .then(() => ({ unsupported: true })),
    ]);
    await page
      .getByRole("button", { name: "Export MP4", exact: false })
      .click();
    const outcome = await waiting;
    if (outcome.download) {
      await fs.mkdir("test-results/editor", { recursive: true });
      await outcome.download.saveAs("test-results/editor/native-mp4.mp4");
      const bytes = await fs.readFile("test-results/editor/native-mp4.mp4");
      assert.equal(bytes.subarray(4, 8).toString(), "ftyp");
      const { Input, BlobSource, ALL_FORMATS } = await import("mediabunny");
      const input = new Input({
        source: new BlobSource(new Blob([bytes], { type: "video/mp4" })),
        formats: ALL_FORMATS,
      });
      const track = await input.getPrimaryVideoTrack();
      assert.equal(await track.getDisplayWidth(), 1280);
      assert.equal(await track.getDisplayHeight(), 720);
      assert.ok(Math.abs((await input.computeDuration()) - 0.4) < 0.1);
      assert.equal((await input.getAudioTracks()).length, 0);
      input.dispose();
      console.log(
        "PASS: native H.264 MP4 export produces a valid silent file with the requested resolution and range.",
      );
    } else {
      assert.equal(
        await page
          .getByRole("button", { name: "Export MP4", exact: false })
          .isEnabled(),
        true,
      );
      console.log(
        "PASS: unsupported MP4 codec is reported and the editor remains usable.",
      );
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
