const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const base = process.env.TEST_BASE_URL || "http://127.0.0.1:4300";
(async () => {
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.PLAYWRIGHT_EXECUTABLE_PATH
      ? { executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH }
      : { channel: "chrome" }),
  });
  try {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 1000 },
      acceptDownloads: true,
    });
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(base + "/whiteboard-video", { waitUntil: "networkidle" });
    await page.waitForFunction(() =>
      document
        .querySelector(".save-status")
        ?.textContent.includes("Saved on this device"),
    );
    await page.evaluate(
      () =>
        new Promise((resolve, reject) => {
          const request = indexedDB.open("scribble-studio", 1);
          request.onupgradeneeded = () =>
            request.result.createObjectStore("projects", { keyPath: "id" });
          request.onsuccess = () => {
            const db = request.result;
            const svg = new Blob(
              [
                '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><rect width="160" height="90" fill="#b9a3df"/></svg>',
              ],
              { type: "image/svg+xml" },
            );
            const tx = db.transaction("projects", "readwrite");
            tx.objectStore("projects").put({
              id: "legacy-fixture",
              name: "Legacy whiteboard",
              updatedAt: Date.now(),
              scenes: [
                {
                  id: "page",
                  kind: "whiteboard",
                  name: "Two-image page",
                  duration: 4,
                  assets: [
                    { id: "one", name: "one.svg", blob: svg },
                    { id: "two", name: "two.svg", blob: svg },
                  ],
                },
              ],
              background: { id: "custom", name: "paper.svg", blob: svg },
              audioTracks: [],
            });
            tx.oncomplete = () => {
              db.close();
              resolve();
            };
            tx.onerror = () => reject(tx.error);
          };
          request.onerror = () => reject(request.error);
        }),
    );
    await page
      .getByRole("button", { name: "Open projects", exact: true })
      .click();
    await page
      .locator(".legacy-project")
      .filter({ hasText: "Legacy whiteboard" })
      .click();
    await page.waitForFunction(
      () =>
        document.querySelector(".film-name")?.value ===
        "Legacy whiteboard · editor",
    );
    await page.waitForFunction(() =>
      document
        .querySelector(".save-status")
        ?.textContent.includes("Saved on this device"),
    );
    const migrated = await page.evaluate(
      () =>
        new Promise((resolve) => {
          const r = indexedDB.open("indicamind-video-editor", 1);
          r.onsuccess = () => {
            const db = r.result;
            const q = db
              .transaction("projects")
              .objectStore("projects")
              .getAll();
            q.onsuccess = () => {
              const p = q.result.find(
                (p) => p.name === "Legacy whiteboard · editor",
              );
              resolve({
                id: p.id,
                clips: p.clips,
                media: p.media.map((m) => ({
                  id: m.id,
                  kind: m.kind,
                  size: m.blob.size,
                })),
              });
              db.close();
            };
          };
        }),
    );
    assert.equal(migrated.clips.length, 1);
    assert.equal(migrated.clips[0].kind, "whiteboard");
    assert.equal(migrated.clips[0].mediaIds.length, 2);
    assert.ok(migrated.clips[0].whiteboardBackgroundMediaId);
    assert.equal(migrated.media.length, 3);
    const original = await page.evaluate(
      () =>
        new Promise((resolve) => {
          const r = indexedDB.open("scribble-studio", 1);
          r.onsuccess = () => {
            const db = r.result;
            const q = db
              .transaction("projects")
              .objectStore("projects")
              .get("legacy-fixture");
            q.onsuccess = () => {
              resolve({
                name: q.result.name,
                count: q.result.scenes[0].assets.length,
                backgroundSize: q.result.background.blob.size,
              });
              db.close();
            };
          };
        }),
    );
    assert.equal(original.name, "Legacy whiteboard");
    assert.equal(original.count, 2);
    assert.ok(original.backgroundSize > 0);
    await page.getByLabel("Editor playhead", { exact: true }).evaluate((el) => {
      el.value = "2";
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await page.waitForTimeout(100);
    assert.ok(
      await page
        .locator("canvas")
        .evaluate(
          (canvas) =>
            canvas.getContext("2d").getImageData(100, 100, 1, 1).data[0] > 100,
        ),
    );
    console.log(
      "PASS: legacy multi-image whiteboard and custom background migrate as a copy; original project and media remain intact.",
    );
    await page
      .getByRole("button", { name: "Open projects", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Create new film", exact: true })
      .click();
    await page.waitForFunction(() =>
      document.querySelector(".film-name")?.value.startsWith("Untitled film "),
    );
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await page.locator('[data-preset="title"]').click();
    await page
      .getByLabel("Film name", { exact: true })
      .fill("Delete pending save");
    await page
      .getByRole("button", { name: "Open projects", exact: true })
      .click();
    page.once("dialog", (d) => d.accept());
    await page
      .getByRole("button", { name: "Delete current project", exact: true })
      .click();
    await page.waitForFunction(
      () =>
        document.querySelector(".film-name")?.value ===
        "Legacy whiteboard · editor",
    );
    await page.waitForTimeout(600);
    const names = await page.evaluate(
      () =>
        new Promise((resolve) => {
          const r = indexedDB.open("indicamind-video-editor", 1);
          r.onsuccess = () => {
            const db = r.result;
            const q = db
              .transaction("projects")
              .objectStore("projects")
              .getAll();
            q.onsuccess = () => {
              resolve(q.result.map((p) => p.name));
              db.close();
            };
          };
        }),
    );
    assert.ok(!names.includes("Delete pending save"));
    await page
      .getByRole("button", { name: "Open projects", exact: true })
      .click();
    await page
      .getByLabel("Restore project backup", { exact: true })
      .setInputFiles({
        name: "invalid.ivideo",
        mimeType: "application/json",
        buffer: Buffer.from('{"format":"unrelated","media":[]}'),
      });
    await page
      .getByRole("status")
      .filter({ hasText: "Choose an Indica Mind .ivideo project backup." })
      .waitFor();
    assert.equal(
      await page.getByLabel("Film name", { exact: true }).inputValue(),
      "Legacy whiteboard · editor",
    );
    console.log(
      "PASS: deleting with a queued save does not resurrect a project; invalid backups preserve the current project.",
    );
    const blocked = await browser.newPage({ acceptDownloads: true });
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
    await blocked.goto(base + "/whiteboard-video", {
      waitUntil: "networkidle",
    });
    await blocked
      .getByRole("status")
      .filter({ hasText: "Allow site storage to autosave." })
      .waitFor();
    await blocked.getByRole("button", { name: "Create", exact: true }).click();
    await blocked.locator('[data-preset="title"]').click();
    await blocked.waitForFunction(() =>
      document
        .querySelector(".save-status")
        ?.textContent.includes("Save failed"),
    );
    const backup = blocked.waitForEvent("download");
    await blocked
      .getByRole("button", { name: "Backup", exact: false })
      .first()
      .click();
    await fs.mkdir("test-results/projects", { recursive: true });
    await (await backup).saveAs("test-results/projects/without-storage.ivideo");
    await blocked.getByRole("link", { name: "Projects", exact: true }).click();
    await blocked.locator("#websites").waitFor();
    await blocked.close();
    assert.deepEqual(errors, []);
    console.log(
      "PASS: blocked browser storage still permits editing, portable backup, and safe navigation after backup.",
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
