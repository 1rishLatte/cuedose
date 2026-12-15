import { expect, test } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { seedBackend, STRIP_FILES } from "./helpers";

const enabled = process.env.CAPTURE_SCREENSHOTS === "1";
const OUT = path.resolve(process.cwd(), "test-results", "screens");

test.describe("Visual capture (manual review)", () => {
  test.skip(!enabled, "Set CAPTURE_SCREENSHOTS=1 to capture review screenshots");

  test("capture all key mobile screens", async ({ page, request }) => {
    fs.mkdirSync(OUT, { recursive: true });
    await seedBackend(request);
    const shot = async (name: string, fullPage = false) => {
      await page.waitForTimeout(350);
      await page.screenshot({ path: path.join(OUT, `${name}.png`), fullPage });
    };

    // Landing + text menu + install guide
    await page.goto("/");
    await page.waitForSelector('[data-testid="quick-launch-button"]');
    await shot("01-landing");
    await page.screenshot({ path: path.join(OUT, "01-landing-full.png"), fullPage: true });
    await page.getByTestId("app-menu-button").click();
    await page.waitForSelector('[data-testid="app-menu-sheet"][data-variant="text"]');
    await shot("02-menu-text");
    await page.getByTestId("install-app-button").click();
    await page.waitForSelector('[data-testid="install-guide"]');
    await shot("03-install-guide");
    await page.getByTestId("close-install-guide").click();

    // Setup flow
    await page.goto("/setup/");
    await page.waitForSelector('[data-testid="use-sample-rx-button"]');
    await shot("04-setup-scan");
    await page.getByTestId("use-sample-rx-button").click();
    await page.waitForSelector('[data-testid="rx-review"]');
    await shot("05-setup-review");
    await page.screenshot({ path: path.join(OUT, "05-setup-review-full.png"), fullPage: true });
    await page.getByTestId("rx-continue-button").click();
    await page.waitForSelector('[data-testid="strips-step"]');
    await shot("06-setup-strips-empty");
    for (let index = 0; index < 3; index += 1) {
      await page.getByTestId(`strip-file-input-${index}`).setInputFiles(STRIP_FILES[index]);
      await page.getByTestId(`bind-strip-button-${index}`).click();
      await page.waitForSelector(`[data-testid="strip-bound-${index}"]`);
    }
    await shot("07-setup-strips-bound");
    await page.getByTestId("strips-continue-button").click();
    await page.waitForSelector('[data-testid="voice-step"]');
    await shot("08-setup-voice-idle");
    await page.getByTestId("use-sample-voice-button").click();
    await page.waitForSelector('[data-testid="voice-result"]');
    await shot("09-setup-voice-ready", true);

    // Patient zero-text screens
    await page.getByTestId("launch-patient-button").click();
    await page.waitForURL(/\/patient\/?$/);
    await page.waitForSelector('[data-testid="patient-screen"]');
    await page.getByTestId("slot-button-morning").click();
    await page.waitForSelector('[data-testid="dose-card"]');
    await shot("10-patient-morning");
    await page.getByTestId("slot-button-noon").click();
    await shot("11-patient-noon");
    await page.getByTestId("slot-button-night").click();
    await shot("12-patient-night");
    await page.getByTestId("app-menu-button").click();
    await page.waitForSelector('[data-testid="app-menu-sheet"][data-variant="zero"]');
    await shot("13-menu-zero");
    await page.getByTestId("close-menu-button").click();

    // Verify: ready -> mismatch -> match
    await page.getByTestId("slot-button-morning").click();
    await page.waitForSelector('[data-testid="dose-card"]');
    await page.getByTestId("open-camera-button").click();
    await page.waitForSelector('[data-testid="verify-screen"][data-phase="ready"]');
    await shot("14-verify-ready");
    await page.getByTestId("simulate-mismatch-button").click();
    await page.waitForSelector('[data-testid="mismatch-overlay"]');
    await page.waitForTimeout(1250);
    await page.screenshot({ path: path.join(OUT, "15-verify-mismatch.png") });
    await page.waitForTimeout(900);
    await page.screenshot({ path: path.join(OUT, "15b-verify-mismatch-settled.png") });
    await page.getByTestId("mismatch-overlay").click();
    await page.waitForSelector('[data-testid="verify-screen"][data-phase="ready"]');
    await page.getByTestId("viewfinder").click();
    await page.waitForSelector('[data-testid="match-overlay"]');
    await page.waitForTimeout(1250);
    await page.screenshot({ path: path.join(OUT, "16-verify-match.png") });
    expect(fs.existsSync(path.join(OUT, "16-verify-match.png"))).toBe(true);
  });
});
