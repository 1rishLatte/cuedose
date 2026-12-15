import { expect, test } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

function walk(dir: string, extensions: string[], out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "out" || entry.name === ".next") continue;
      walk(full, extensions, out);
    } else if (extensions.includes(path.extname(entry.name))) {
      out.push(full);
    }
  }
  return out;
}

test.describe("Static quality gates", () => {
  test("no CSS or SVG gradients anywhere in app code or generated static CSS", async () => {
    const root = process.cwd();
    const files = [
      ...walk(path.join(root, "app"), [".ts", ".tsx", ".css"]),
      ...walk(path.join(root, "components"), [".ts", ".tsx", ".css"]),
      ...walk(path.join(root, "lib"), [".ts", ".tsx"]),
      path.join(root, "public", "sw.js"),
      path.join(root, "public", "manifest.webmanifest"),
    ];
    const patterns = [
      /gradient\s*\(/i,
      /\b(?:bg|text|from|via|to)-(?:gradient|linear|radial|conic)-/i,
    ];
    const violations: string[] = [];
    for (const file of files) {
      const content = fs.readFileSync(file, "utf8");
      for (const pattern of patterns) {
        if (pattern.test(content)) violations.push(`${path.relative(root, file)} :: ${pattern}`);
      }
    }
    expect(violations).toEqual([]);

    // Also inspect the compiled static CSS that ships to GitHub Pages.
    const cssDir = path.join(root, "out", "_next", "static", "css");
    if (fs.existsSync(cssDir)) {
      const cssFiles = walk(cssDir, [".css"]);
      const cssViolations = cssFiles.filter((file) => /gradient\s*\(/i.test(fs.readFileSync(file, "utf8")));
      expect(cssViolations).toEqual([]);
    }
  });

  test("bronze accent only: no orange/coral tokens or raw coral hex left in UI code or compiled CSS", async () => {
    const root = process.cwd();
    const files = [
      ...walk(path.join(root, "app"), [".ts", ".tsx", ".css"]),
      ...walk(path.join(root, "components"), [".ts", ".tsx", ".css"]),
      ...walk(path.join(root, "lib"), [".ts", ".tsx"]),
      path.join(root, "tailwind.config.ts"),
    ];
    const patterns = [
      /#FF5A36/i,
      /\b(?:text|bg|border|ring|fill|stroke|shadow|outline|accent|caret|decoration|from|via|to)-coral\b/,
    ];
    const violations: string[] = [];
    for (const file of files) {
      const content = fs.readFileSync(file, "utf8");
      for (const pattern of patterns) {
        if (pattern.test(content)) violations.push(`${path.relative(root, file)} :: ${pattern}`);
      }
    }
    expect(violations).toEqual([]);
    const tailwind = fs.readFileSync(path.join(root, "tailwind.config.ts"), "utf8");
    expect(tailwind).toContain("#D9A066");
    expect(tailwind).toContain("#8A5728");
    expect(tailwind).toContain("#C98B55");

    const cssDir = path.join(root, "out", "_next", "static", "css");
    const cssFiles = walk(cssDir, [".css"]);
    const css = cssFiles.map((file) => fs.readFileSync(file, "utf8")).join("\n");
    expect(css.toLowerCase()).not.toContain("coral");
    expect(css.toLowerCase()).not.toContain("#ff5a36");
    expect(css.toLowerCase()).toContain("#d9a066");
  });

  test("exported static site includes self-hosted Host Grotesk and DM Sans fonts without external font URLs", async () => {
    const root = process.cwd();
    const mediaDir = path.join(root, "out", "_next", "static", "media");
    const fonts = fs.existsSync(mediaDir) ? walk(mediaDir, [".woff2"]) : [];
    expect(fonts.length).toBeGreaterThanOrEqual(2);
    const cssDir = path.join(root, "out", "_next", "static", "css");
    const css = walk(cssDir, [".css"])
      .map((file) => fs.readFileSync(file, "utf8"))
      .join("\n");
    expect(css.toLowerCase()).toContain("hostgrotesk");
    expect(css.toLowerCase()).toContain("dmsans");
    expect(css).not.toContain("fonts.googleapis.com");
    expect(css).not.toContain("fonts.gstatic.com");
  });

  test("exported static site has all routes and required demo assets", async () => {
    const out = path.join(process.cwd(), "out");
    for (const rel of [
      "index.html",
      "setup/index.html",
      "patient/index.html",
      "patient/verify/index.html",
      "manifest.webmanifest",
      "sw.js",
      ".nojekyll",
      "icons/icon-192.png",
      "icons/icon-512.png",
      "icons/maskable-512.png",
      "icons/apple-touch-icon.png",
      "demo/strips/telma_40.png",
      "demo/strips/dolo_650.png",
      "demo/strips/glycomet_gp1.png",
      "demo/audio/en/morning.mp3",
      "demo/audio/hi/morning.mp3",
      "demo/audio/ta/morning.mp3",
    ]) {
      expect(fs.existsSync(path.join(out, rel)), `missing exported asset: ${rel}`).toBe(true);
    }
  });
});
