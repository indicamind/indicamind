const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const artifacts = path.resolve("test-results/editor");
const baseUrl = process.env.TEST_BASE_URL || "http://127.0.0.1:4300";
const launch = {
  headless: true,
  ...(process.env.PLAYWRIGHT_EXECUTABLE_PATH
    ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH }
    : { channel: "chrome" }),
};
(async () => {
  await fs.mkdir(artifacts, { recursive: true });
  const browser = await chromium.launch(launch);
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
    acceptDownloads: true,
  });
  const page = await context.newPage();
  const errors = [];
  const external = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("request", (r) => {
    if (/^https?:/.test(r.url()) && !r.url().startsWith(baseUrl))
      external.push(r.url());
  });
  async function saved() {
    await page.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(resolve)),
        ),
    );
    await page.waitForFunction(() =>
      document
        .querySelector(".save-status")
        ?.textContent.includes("Saved on this device"),
    );
  }
  async function state() {
    await saved();
    return page.evaluate(
      () =>
        new Promise((resolve, reject) => {
          const request = indexedDB.open("indicamind-video-editor", 1);
          request.onsuccess = () => {
            const db = request.result;
            const query = db
              .transaction("projects")
              .objectStore("projects")
              .getAll();
            query.onsuccess = () => {
              const p = query.result.find(
                (p) => p.name === document.querySelector(".film-name").value,
              );
              db.close();
              resolve({
                ...p,
                media: p.media.map((m) => ({
                  id: m.id,
                  name: m.name,
                  kind: m.kind,
                  size: m.blob.size,
                  hasAudio: m.hasAudio,
                })),
              });
            };
            query.onerror = () => reject(query.error);
          };
          request.onerror = () => reject(request.error);
        }),
    );
  }
  async function seek(time) {
    await page
      .getByLabel("Editor playhead", { exact: true })
      .evaluate((el, n) => {
        el.value = String(n);
        el.dispatchEvent(new Event("input", { bubbles: true }));
      }, time);
  }
  async function select(id) {
    const clip = page.locator('[data-clip-id="' + id + '"]');
    await clip.scrollIntoViewIfNeeded();
    await clip.focus();
    await clip.press("Enter");
  }
  const svg = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#ecbc64"/><circle cx="160" cy="90" r="55" fill="#3654aa"/></svg>',
  );
  try {
    await page.goto(baseUrl + "/whiteboard-video", {
      waitUntil: "networkidle",
    });
    await saved();
    await page
      .getByLabel("Film name", { exact: true })
      .fill("Browser editing test");
    await page
      .getByLabel("Canvas size", { exact: true })
      .selectOption("1280x720");
    await page
      .getByLabel("Project frame rate", { exact: true })
      .selectOption({ label: "24 fps" });
    await page.getByLabel("Import media", { exact: true }).setInputFiles([
      { name: "first.svg", mimeType: "image/svg+xml", buffer: svg },
      { name: "second.svg", mimeType: "image/svg+xml", buffer: svg },
    ]);
    await page.locator(".media-tile").nth(1).waitFor();
    assert.equal(await page.locator(".timeline-clip").count(), 0);
    await page
      .getByRole("button", { name: "Add first.svg to timeline", exact: true })
      .click();
    await page.getByLabel("Clip duration", { exact: true }).fill("2");
    await page
      .getByRole("button", { name: "Add second.svg to timeline", exact: true })
      .click();
    await page.getByLabel("Clip duration", { exact: true }).fill("2");
    let p = await state();
    assert.equal(p.clips.length, 2);
    assert.equal(p.clips[1].start, 2);
    const first = p.clips[0].id,
      second = p.clips[1].id;
    await page.getByRole("button", { name: "Snap clips", exact: true }).click();
    await page
      .locator('[data-clip-id="' + second + '"]')
      .scrollIntoViewIfNeeded();
    let box = await page
      .locator('[data-clip-id="' + second + '"]')
      .boundingBox();
    await page.mouse.move(box.x + 20, box.y + 20);
    await page.mouse.down();
    await page.mouse.move(box.x + 20 + 192, box.y + 20, { steps: 12 });
    await page.mouse.up();
    p = await state();
    assert.ok(Math.abs(p.clips.find((c) => c.id === second).start - 6) < 0.03);
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    p = await state();
    assert.equal(p.clips.find((c) => c.id === second).start, 2);
    await page.getByRole("button", { name: "Redo", exact: true }).click();
    p = await state();
    assert.ok(Math.abs(p.clips.find((c) => c.id === second).start - 6) < 0.03);
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await saved();
    const trim = page.getByRole("button", {
      name: "Trim end of second.svg",
      exact: true,
    });
    await trim.scrollIntoViewIfNeeded();
    box = await trim.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 - 24, box.y + box.height / 2, {
      steps: 8,
    });
    await page.mouse.up();
    p = await state();
    assert.ok(
      Math.abs(p.clips.find((c) => c.id === second).duration - 1.5) < 0.03,
    );
    await select(first);
    await seek(1);
    await page.locator('[data-clip-id="' + first + '"]').focus();
    await page.keyboard.press("s");
    p = await state();
    assert.equal(p.clips.length, 3);
    const right = p.clips.find((c) => c.id !== first && c.name === "first.svg");
    assert.equal(right.inPoint, 1);
    await page
      .getByRole("button", { name: "Ripple delete", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Delete selected clips", exact: true })
      .click();
    p = await state();
    assert.equal(p.clips.length, 2);
    assert.equal(p.clips.find((c) => c.id === second).start, 1);
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    p = await state();
    assert.equal(p.clips.length, 3);
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await page.locator('[data-preset="lower"]').click();
    await page
      .getByLabel("Title text", { exact: true })
      .fill("Built locally\nA browser-made film");
    await page.getByLabel("Clip duration", { exact: true }).fill("2");
    await page
      .getByRole("button", { name: "Add transform keyframe", exact: true })
      .click();
    await seek(2);
    await page.getByLabel("Position X", { exact: true }).fill("62");
    p = await state();
    const title = p.clips.find((c) => c.kind === "text");
    assert.equal(title.keyframes.length, 2);
    assert.equal(title.keyframes[1].x, 62);
    await select(first);
    await page.locator("summary").filter({ hasText: "Framing & crop" }).click();
    await page.getByLabel("Crop left", { exact: true }).fill("10");
    await page
      .locator("summary")
      .filter({ hasText: "Color & effects" })
      .click();
    await page.getByRole("button", { name: "Mono", exact: true }).click();
    p = await state();
    assert.equal(p.clips.find((c) => c.id === first).cropLeft, 10);
    assert.equal(p.clips.find((c) => c.id === first).saturation, 0);
    await page.getByRole("button", { name: "Add shape", exact: false }).click();
    await page
      .getByLabel("Shape type", { exact: true })
      .selectOption("ellipse");
    await page.getByLabel("Clip duration", { exact: true }).fill("1");
    const srt = Buffer.from(
      "1\n00:00:00,250 --> 00:00:00,750\nLocal captions\n\n2\n00:00:01,500 --> 00:00:02,000\nNothing uploaded\n",
    );
    await page.getByLabel("Import subtitles", { exact: true }).setInputFiles({
      name: "captions.srt",
      mimeType: "text/plain",
      buffer: srt,
    });
    p = await state();
    assert.equal(p.tracks.find((t) => t.name === "Subtitles").kind, "visual");
    assert.equal(p.clips.filter((c) => c.text === "Local captions").length, 1);
    await page
      .getByRole("button", { name: "Deselect clips", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Add timeline marker", exact: true })
      .click();
    await page
      .getByLabel("Marker label", { exact: true })
      .fill("The turning point");
    p = await state();
    assert.equal(p.markers[0].label, "The turning point");
    await page
      .getByRole("button", { name: "Add video track", exact: true })
      .click();
    p = await state();
    const extra = p.tracks.at(-1);
    await page
      .getByRole("button", { name: "Lock " + extra.name, exact: true })
      .click();
    p = await state();
    assert.equal(p.tracks.find((t) => t.id === extra.id).locked, true);
    await page
      .getByRole("button", { name: "Unlock " + extra.name, exact: true })
      .click();
    console.log(
      "PASS: media library, drag and trim, undo/redo, source-correct splitting, ripple delete, titles, keyframes, crop, effects, shapes, captions, markers, and track locks.",
    );

    // Generate only silent visual footage to exercise video decoding and speed changes.
    const videoBytes = await page.evaluate(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 320;
      canvas.height = 180;
      const ctx = canvas.getContext("2d");
      const stream = canvas.captureStream(24);
      const type = MediaRecorder.isTypeSupported("video/webm;codecs=vp8")
        ? "video/webm;codecs=vp8"
        : "video/webm";
      const recorder = new MediaRecorder(stream, { mimeType: type });
      const chunks = [];
      recorder.ondataavailable = (e) => chunks.push(e.data);
      const done = new Promise((resolve) => (recorder.onstop = resolve));
      recorder.start();
      const start = performance.now();
      await new Promise((resolve) => {
        const frame = () => {
          const t = performance.now() - start;
          ctx.fillStyle = t < 450 ? "#cb6c68" : "#548bc0";
          ctx.fillRect(0, 0, 320, 180);
          ctx.fillStyle = "#f4e1ae";
          ctx.fillRect(50 + t / 10, 50, 50, 60);
          if (t > 900) resolve();
          else requestAnimationFrame(frame);
        };
        frame();
      });
      recorder.stop();
      await done;
      stream.getTracks().forEach((t) => t.stop());
      return Array.from(
        new Uint8Array(await new Blob(chunks, { type }).arrayBuffer()),
      );
    });
    await page
      .getByRole("button", { name: "Media", exact: false })
      .filter({ hasText: /Media/ })
      .first()
      .click();
    await page.getByLabel("Import media", { exact: true }).setInputFiles({
      name: "silent-footage.webm",
      mimeType: "video/webm",
      buffer: Buffer.from(videoBytes),
    });
    await page
      .getByRole("button", {
        name: "Add silent-footage.webm to timeline",
        exact: true,
      })
      .click();
    await page.getByLabel("Clip start", { exact: true }).fill("0");
    await page
      .getByLabel("Clip speed", { exact: true })
      .selectOption({ label: "2×" });
    p = await state();
    const video = p.clips.find((c) => c.kind === "video");
    assert.equal(video.speed, 2);
    assert.ok(video.duration > 0.3 && video.duration < 0.7);
    assert.equal(p.media.find((m) => m.id === video.mediaId).hasAudio, false);
    await page
      .getByRole("button", { name: "Play preview", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Pause preview", exact: true })
      .waitFor();
    await page
      .getByRole("button", { name: "Pause preview", exact: true })
      .click();
    // Save immediately before routing away; pending edits must survive the guard and reload.
    await page
      .getByLabel("Film name", { exact: true })
      .fill("Saved local film");
    await page.getByRole("link", { name: "Projects", exact: true }).click();
    await page.locator("#websites").waitFor();
    await page
      .getByRole("link", { name: "Whiteboard Video", exact: true })
      .click();
    await page.waitForFunction(
      () => document.querySelector(".film-name")?.value === "Saved local film",
    );
    await page.reload({ waitUntil: "networkidle" });
    await saved();
    p = await state();
    assert.equal(p.clips.find((c) => c.kind === "video").speed, 2);
    assert.equal(p.markers[0].label, "The turning point");
    console.log(
      "PASS: silent video import/decoding, speed, playback, save-on-navigation, reload, and persisted edit state.",
    );

    await seek(0.6);
    await page.waitForTimeout(100);
    const expected = await page.locator("canvas").evaluate((canvas) => {
      const c = document.createElement("canvas");
      c.width = 64;
      c.height = 36;
      c.getContext("2d").drawImage(canvas, 0, 0, 64, 36);
      return Array.from(c.getContext("2d").getImageData(0, 0, 64, 36).data);
    });
    await page
      .getByRole("button", { name: "Export film", exact: false })
      .click();
    await page.getByLabel("Export range start", { exact: true }).fill(".2");
    await page.getByLabel("Export range end", { exact: true }).fill("1");
    const downloadPromise = page.waitForEvent("download", { timeout: 120000 });
    await page
      .getByRole("button", { name: "Export WEBM", exact: false })
      .click();
    const output = await downloadPromise;
    const exported = path.join(artifacts, "composited.webm");
    await output.saveAs(exported);
    await page.locator(".export-dialog").waitFor({ state: "hidden" });
    const bytes = await fs.readFile(exported);
    assert.ok(bytes.length > 1000);
    const { Input, BlobSource, ALL_FORMATS } = await import("mediabunny");
    const input = new Input({
      source: new BlobSource(new Blob([bytes], { type: "video/webm" })),
      formats: ALL_FORMATS,
    });
    const track = await input.getPrimaryVideoTrack();
    assert.equal(await track.getDisplayWidth(), 1280);
    assert.equal(await track.getDisplayHeight(), 720);
    assert.ok(Math.abs((await input.computeDuration()) - 0.8) < 0.1);
    assert.equal((await input.getAudioTracks()).length, 0);
    input.dispose();
    const decoded = await page.evaluate(async (data) => {
      const video = document.createElement("video");
      video.muted = true;
      video.src = URL.createObjectURL(
        new Blob([new Uint8Array(data)], { type: "video/webm" }),
      );
      await new Promise((resolve, reject) => {
        video.onloadeddata = resolve;
        video.onerror = reject;
      });
      video.currentTime = 0.4;
      await new Promise((resolve) => (video.onseeked = resolve));
      const canvas = document.createElement("canvas");
      canvas.width = 64;
      canvas.height = 36;
      canvas.getContext("2d").drawImage(video, 0, 0, 64, 36);
      const pixels = Array.from(
        canvas.getContext("2d").getImageData(0, 0, 64, 36).data,
      );
      URL.revokeObjectURL(video.src);
      video.removeAttribute("src");
      video.load();
      return pixels;
    }, Array.from(bytes));
    let difference = 0;
    for (let i = 0; i < expected.length; i++)
      if (i % 4 !== 3) difference += Math.abs(expected[i] - decoded[i]);
    difference /= (expected.length / 4) * 3;
    assert.ok(difference < 20, "Preview/export mean pixel error " + difference);
    console.log(
      "PASS: composited WebM export, exact resolution/range, no added audio, and preview/export frame agreement (mean error " +
        difference.toFixed(2) +
        ").",
    );

    const backupPromise = page.waitForEvent("download");
    await page
      .getByRole("button", { name: "Backup", exact: false })
      .first()
      .click();
    const backup = await backupPromise;
    const backupFile = path.join(artifacts, "film.ivideo");
    await backup.saveAs(backupFile);
    const data = JSON.parse(await fs.readFile(backupFile, "utf8"));
    assert.equal(data.format, "indicamind-video-project");
    assert.equal(data.media.length, 3);
    assert.ok(data.media.every((m) => m.data.length > 0));
    await page
      .getByRole("button", { name: "Open projects", exact: true })
      .click();
    await page
      .getByLabel("Restore project backup", { exact: true })
      .setInputFiles(backupFile);
    await page.waitForFunction(
      () =>
        document.querySelector(".film-name")?.value ===
        "Saved local film (imported)",
    );
    await saved();
    p = await state();
    assert.equal(p.media.length, 3);
    assert.equal(p.clips.length, data.clips.length);
    assert.equal(p.clips.find((c) => c.kind === "video").speed, 2);
    await page.getByRole("button", { name: "Create", exact: true }).click();
    const captionsPromise = page.waitForEvent("download");
    await page
      .getByRole("button", { name: "Download SRT", exact: false })
      .click();
    const captions = await captionsPromise;
    await captions.saveAs(path.join(artifacts, "captions.srt"));
    assert.match(
      await fs.readFile(path.join(artifacts, "captions.srt"), "utf8"),
      /Local captions/,
    );
    console.log(
      "PASS: portable project backup/restore preserves source media and edits; SRT downloads.",
    );

    await page
      .getByRole("button", { name: "Export film", exact: false })
      .click();
    await page.getByLabel("Export range end", { exact: true }).fill(".4");
    await page
      .getByLabel("Export render mode", { exact: true })
      .selectOption("realtime");
    const realtimePromise = page.waitForEvent("download", { timeout: 30000 });
    await page
      .getByRole("button", { name: "Export WEBM", exact: false })
      .click();
    await (
      await realtimePromise
    ).saveAs(path.join(artifacts, "compatibility.webm"));
    await page.locator(".export-dialog").waitFor({ state: "hidden" });
    await page
      .getByRole("button", { name: "Export film", exact: false })
      .click();
    await page
      .getByLabel("Export render mode", { exact: true })
      .selectOption("auto");
    await page
      .getByRole("button", { name: "Export WEBM", exact: false })
      .click();
    await page
      .getByRole("button", { name: "Cancel export", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Export WEBM", exact: false })
      .waitFor();
    await page
      .getByRole("button", { name: "Close export dialog", exact: true })
      .click();
    console.log(
      "PASS: compatibility export and cancellable offline rendering.",
    );

    await page
      .getByRole("button", { name: "Media", exact: false })
      .filter({ hasText: /Media/ })
      .first()
      .click();
    await page.evaluate(() => {
      navigator.mediaDevices.getUserMedia = async () => {
        throw new DOMException("Denied for test", "NotAllowedError");
      };
    });
    await page.getByRole("button", { name: "Voice", exact: false }).click();
    await page
      .getByRole("status")
      .filter({ hasText: "Recording permission was not granted." })
      .waitFor();
    await page
      .getByRole("button", { name: "Dismiss editor message", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Keyboard shortcuts", exact: true })
      .click();
    await page
      .getByRole("heading", { name: "Keep your hands on the story." })
      .waitFor();
    await page.keyboard.press("Escape");
    await page.locator(".help-dialog").waitFor({ state: "hidden" });
    await page.screenshot({
      path: path.join(artifacts, "editor-desktop.png"),
      fullPage: true,
    });
    for (const width of [320, 375, 390, 600, 768, 850, 1024, 1280, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        "Overflow at " + width,
      );
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({
      path: path.join(artifacts, "editor-mobile.png"),
      fullPage: true,
    });
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    console.log(
      "PASS: permission recovery, shortcuts, nine responsive widths, no browser errors, and no external media/network requests.",
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
