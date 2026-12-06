// Client build: bundle the React app with Bun.build, compile the
// Tailwind v4 stylesheet with the Tailwind CLI, and copy index.html —
// everything lands in dist/ for server/src/index.ts to serve.

import { join } from "node:path";

const result = await Bun.build({
  entrypoints: ["client/src/main.tsx"],
  outdir: "dist",
  target: "browser",
  minify: true,
});
if (!result.success) {
  for (const log of result.logs) console.error(log);
  process.exit(1);
}

const tailwindBin = join("node_modules", ".bin", "tailwindcss");
const css = Bun.spawnSync(
  [tailwindBin, "-i", "client/src/theme.css", "-o", "dist/style.css", "--minify"],
  { stdout: "inherit", stderr: "inherit" },
);
if (css.exitCode !== 0) {
  console.error("tailwindcss CLI failed");
  process.exit(css.exitCode ?? 1);
}

await Bun.write("dist/index.html", Bun.file("client/index.html"));
console.log("build ok -> dist/ (main.js, style.css, index.html)");
