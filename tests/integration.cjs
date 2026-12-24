const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const artifacts = path.resolve("test-results/integration");
const base = process.env.TEST_BASE_URL || "http://127.0.0.1:4300";
const editor = base + "/video-editor";
function picture(name, color) {
  return {
    name: name + ".svg",
    mimeType: "image/svg+xml",
    buffer: Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="' +
        color +
        '"/></svg>',
    ),
  };
}
(async () => {
  await fs.mkdir(artifacts, { recursive: true });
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
  });
  page.setDefaultTimeout(10000);
  const click = (name) =>
    page.getByRole("button", { name, exact: typeof name === "string" }).click();
  const label = (name) => page.getByLabel(name, { exact: true });
  const pixel = (u, v) =>
    page
      .locator("canvas")
      .evaluate(
        (canvas, [u, v]) =>
          Array.from(
            canvas
              .getContext("2d")
              .getImageData(u * canvas.width, v * canvas.height, 1, 1).data,
          ).slice(0, 3),
        [u, v],
      );
  async function backup() {
    const pending = page.waitForEvent("download");
    await click(/Backup/);
    const download = await pending;
    return JSON.parse(await fs.readFile(await download.path(), "utf8"));
  }
  try {
    await page.goto(base, { waitUntil: "networkidle" });
    assert.equal(await page.locator("#websites article").count(), 2);
    assert.equal(
      await page.locator(".whiteboard-card .visit-button").getAttribute("href"),
      "/video-editor",
    );
    for (const width of [320, 390, 600, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        "Portfolio overflow at " + width,
      );
    }
    for (const suffix of [
      "/whiteboard-video",
      "/whiteboard-video/whiteboard",
      "/video-editor/whiteboard",
    ]) {
      await page.goto(base + suffix, { waitUntil: "networkidle" });
      assert.equal(page.url(), editor);
      await page.locator(".timeline-panel").waitFor();
    }
    await page.goto(base);
    await page.getByRole("link", { name: "Video Editor", exact: true }).click();
    await label("Canvas size").selectOption("1280x720");
    await click("Whiteboard");
    await label("New scene duration").fill("1");
    await label("Import whiteboard images").setInputFiles([
      picture("first", "#ff0000"),
      picture("second", "#00ff00"),
    ]);
    await page.locator(".board-scene").nth(1).waitFor();
    await label("Show drawing hand").uncheck();
    await label("Add images to selected board").setInputFiles(
      picture("third", "#0000ff"),
    );
    await click("Move image 2 earlier");
    assert.deepEqual(await pixel(0.25, 0.5), [0, 0, 255]);
    assert.deepEqual(await pixel(0.75, 0.5), [255, 0, 0]);
    await click("Remove image 2 from board");
    await page
      .locator(".board-selection img")
      .nth(1)
      .waitFor({ state: "detached" });
    await click("Undo");
    await page.locator(".board-selection img").nth(1).waitFor();
    assert.equal(await page.locator(".board-selection img").count(), 2);
    await click("Blue grid");
    await page.waitForFunction(
      () =>
        document.querySelector('[aria-label="Board pattern"]')?.value ===
        "grid",
    );
    await label("Upload board background").setInputFiles(
      picture("paper", "#332255"),
    );
    await page
      .locator(".board-settings input[type=color]")
      .first()
      .waitFor({ state: "hidden" });
    assert.deepEqual(await pixel(0.02, 0.02), [51, 34, 85]);
    await click("Apply style to all unlocked boards");
    await label("Combine images on one board").check();
    await label("Import whiteboard images").setInputFiles([
      picture("four", "#ffaabb"),
      picture("five", "#aabbcc"),
    ]);
    await page.locator(".board-scene").nth(2).waitFor();
    assert.equal(await page.locator(".board-scene").count(), 3);
    assert.equal(await page.locator(".board-selection img").count(), 2);
    assert.equal(page.url(), editor);
    console.log(
      "PASS: all old bookmarks open one editor, scene batches, multi-image order, undo, presets and custom backgrounds.",
    );
    await click(/Draw a scene/);
    const canvas = page.locator("canvas.pen-active");
    await canvas.waitFor();
    const box = await canvas.boundingBox();
    assert.ok(box.width > 100 && box.height > 100);
    await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.5, {
      steps: 14,
    });
    await page.mouse.up();
    await click("Clear drawing");
    await click("Undo");
    await page.getByRole("button", { name: "Clear drawing" }).waitFor();
    await label("Transparent overlay").check();
    await label("Reveal seconds").fill("0.6");
    await click(/Finish drawing/);
    assert.deepEqual(await pixel(0.02, 0.02), [16, 20, 30]);
    assert.deepEqual(await pixel(0.35, 0.5), [50, 90, 200]);
    await click(/Replay/);
    await page.locator(".play-toggle[aria-label='Pause preview']").waitFor();
    await page.locator(".play-toggle[aria-label='Play preview']").waitFor();
    assert.deepEqual(await pixel(0.7, 0.5), [50, 90, 200]);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.screenshot({
      path: path.join(artifacts, "unified.png"),
      fullPage: true,
    });
    for (const width of [320, 375, 390, 600, 768, 850, 1024, 1280, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        "Whiteboard overflow at " + width,
      );
      if (width === 390)
        await page.screenshot({
          path: path.join(artifacts, "unified-mobile.png"),
          fullPage: true,
        });
    }
    await label("Film name").fill("One timeline");
    await page.getByRole("link", { name: "Projects", exact: true }).click();
    await page.getByRole("link", { name: "Open studio", exact: true }).click();
    await page.waitForFunction(
      () => document.querySelector(".film-name")?.value === "One timeline",
    );
    await page.reload({ waitUntil: "networkidle" });
    const state = await backup();
    assert.equal(state.clips.length, 4);
    assert.ok(
      state.clips.every(
        (c) => c.kind === "whiteboard" && c.whiteboardBackgroundMediaId,
      ),
    );
    assert.ok(state.clips[3].transparentBoard);
    assert.ok(state.clips[3].boardInk[0].points.length > 5);
    assert.equal(state.clips[3].revealDuration, 0.6);
    await click("Whiteboard");
    await page.locator(".board-scene").last().click();
    assert.deepEqual(await pixel(0.35, 0.5), [50, 90, 200]);
    console.log(
      "PASS: pen, transparent overlay, animation, responsive layouts, navigation, save, reload and backup.",
    );
    await click("Create");
    await page.locator('[data-preset="title"]').click();
    await label("Clip start").fill("0");
    await label("Clip duration").fill("1");
    await click(/Export film/);
    await label("Export range end").fill("1");
    const pending = page.waitForEvent("download", { timeout: 60000 });
    await click(/Export WEBM/);
    const video = await pending;
    const file = path.join(artifacts, "combined.webm");
    await video.saveAs(file);
    await page.locator(".export-dialog").waitFor({ state: "hidden" });
    await click(/^Media/);
    await label("Import media").setInputFiles(file);
    await click("Add combined.webm to timeline");
    await label("Source in point").fill("0.1");
    await label("Source out point").fill("0.8");
    await label("Source out point").press("Tab");
    await page.waitForFunction(
      () =>
        Number(
          document.querySelector('[aria-label="Clip duration"]')?.value,
        ) === 0.7,
    );
    await click(/Preview cut/);
    await page.locator(".play-toggle[aria-label='Pause preview']").waitFor();
    await page.locator(".play-toggle[aria-label='Play preview']").waitFor();
    await click("Export range");
    const start = Number(await label("Export range start").inputValue());
    assert.ok(
      Math.abs(
        Number(await label("Export range end").inputValue()) - start - 0.7,
      ) < 0.001,
    );
    await click("Close export dialog");
    const mixed = await backup();
    assert.deepEqual(
      mixed.clips.map((c) => c.kind),
      ["whiteboard", "whiteboard", "whiteboard", "whiteboard", "text", "video"],
    );
    await click(/Draw over selected clip/);
    await page.locator("canvas.pen-active").waitFor();
    const annotated = await backup();
    const overlay = annotated.clips.at(-1);
    const source = mixed.clips.at(-1);
    assert.ok(overlay.transparentBoard);
    assert.equal(overlay.start, source.start);
    assert.equal(overlay.duration, source.duration);
    assert.ok(
      annotated.tracks.findIndex((t) => t.id === overlay.trackId) >
        annotated.tracks.findIndex((t) => t.id === source.trackId),
    );
    assert.equal(page.url(), editor);
    assert.deepEqual(errors, []);
    console.log(
      "PASS: whiteboard and title export, video reimport, source cut, preview and range export controls on one timeline.",
    );
  } catch (error) {
    await page.screenshot({
      path: path.join(artifacts, "failed.png"),
      fullPage: true,
    });
    console.error(errors);
    throw error;
  } finally {
    await browser.close();
  }
})();
