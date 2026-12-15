// Reproducible GitHub Pages deployment for CueDose.
// Builds the static export for /<repo> and force-pushes frontend/out to the gh-pages branch.
// Usage (from frontend/): node scripts/deploy-pages.mjs
// Optional env: NEXT_PUBLIC_BASE_PATH (default /cuedose), NEXT_PUBLIC_API_BASE_URL (default empty).
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND = path.resolve(__dirname, "..");
const ROOT = path.resolve(FRONTEND, "..");
const OUT = path.join(FRONTEND, "out");
const BASE_PATH = (process.env.NEXT_PUBLIC_BASE_PATH || "/cuedose").replace(/\/+$/, "");
const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL || "";

function run(command, cwd, env = {}) {
  execSync(command, { cwd, stdio: "inherit", env: { ...process.env, ...env } });
}

console.log(`\n[1/4] Building static PWA (basePath=${BASE_PATH}, apiBase=${API_BASE || "keyless browser engine"})`);
run("npm run build", FRONTEND, {
  NEXT_PUBLIC_BASE_PATH: BASE_PATH,
  NEXT_PUBLIC_API_BASE_URL: API_BASE,
});

if (!fs.existsSync(path.join(OUT, "index.html"))) {
  throw new Error("Build did not produce frontend/out/index.html");
}

const remote = (
  process.env.PAGES_REMOTE ||
  execSync("git remote get-url origin", { cwd: ROOT, encoding: "utf8" }).trim()
).replace(/\/+$/, "");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cuedose-pages-"));
console.log(`[2/4] Staging exported files in ${tmp}`);
fs.cpSync(OUT, tmp, { recursive: true });

try {
  console.log("[3/4] Creating gh-pages commit");
  run("git init -b gh-pages", tmp);
  run("git add -A", tmp);
  const identity = {
    GIT_AUTHOR_NAME: "CueDose Deploy",
    GIT_AUTHOR_EMAIL: "cuedose-deploy@users.noreply.github.com",
    GIT_COMMITTER_NAME: "CueDose Deploy",
    GIT_COMMITTER_EMAIL: "cuedose-deploy@users.noreply.github.com",
  };
  run("git commit -m deploy-static-pwa", tmp, identity);
  console.log(`[4/4] Pushing gh-pages to ${remote}`);
  run(`git push -f "${remote}" HEAD:gh-pages`, tmp);
  console.log(`\nDeployed. Pages will rebuild shortly at https://<owner>.github.io${BASE_PATH}/`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
