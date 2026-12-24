const { spawnSync } = require("node:child_process");
for (const file of [
  "tests/editor-model.cjs",
  "tests/integration.cjs",
  "tests/editor.cjs",
  "tests/projects.cjs",
  "tests/mp4.cjs",
]) {
  const result = spawnSync(process.execPath, [file], {
    stdio: "inherit",
    env: process.env,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status || 1);
}
