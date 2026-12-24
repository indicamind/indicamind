const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");
(async () => {
  const root = path.resolve("dist/indica-mind/browser");
  const assets = [];
  async function visit(dir) {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) await visit(file);
      else if (
        !/\.(map|txt)$/.test(entry.name) &&
        !["offline-manifest.json", "sw.js"].includes(entry.name)
      )
        assets.push(path.relative(root, file).split(path.sep).join("/"));
    }
  }
  await visit(root);
  assets.sort();
  const digest = createHash("sha256");
  for (const asset of assets) {
    digest.update(asset);
    digest.update(await fs.readFile(path.join(root, asset)));
  }
  const version = digest.digest("hex").slice(0, 16);
  await fs.writeFile(
    path.join(root, "offline-manifest.json"),
    JSON.stringify({ version, assets }),
  );
  const worker = await fs.readFile(path.resolve("public/sw.js"), "utf8");
  await fs.writeFile(
    path.join(root, "sw.js"),
    worker.replace("__BUILD_ID__", version),
  );
  console.log("Offline shell prepared: " + assets.length + " local assets.");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
