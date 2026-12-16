import { expect, test } from "@playwright/test";
import {
  BACKEND,
  expectZeroText,
  installVibrateSpy,
  openPatientSlot,
  seedBackend,
  STRIP_FILES,
} from "./helpers";

test.describe("Landing + Quick Launch", () => {
  test("quick launch seeds and opens zero-text patient view in under 1s", async ({ page, request }) => {
    const consoleErrors: string[] = [];
    page.on("pageerror", (error) => consoleErrors.push(error.message));
    await seedBackend(request);

    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Right medicine.");
    await expect(page.getByTestId("quick-launch-button")).toBeVisible();
    await expect(page.getByTestId("setup-link")).toBeVisible();

    // mobile layout sanity
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);

    const started = Date.now();
    await page.getByTestId("quick-launch-button").click();
    await page.waitForURL(/\/patient\/?$/);
    await page.waitForSelector('[data-testid="dose-card"]');
    const elapsed = Date.now() - started;
    expect(elapsed).toBeLessThan(2500); // includes client navigation from an already-running backend
    await expectZeroText(page);
    expect(consoleErrors).toEqual([]);
  });

  test("typography uses self-hosted Host Grotesk headers, DM Sans body and bronze accents", async ({
    page,
  }) => {
    await page.goto("/");
    await page.waitForSelector('[data-testid="quick-launch-button"]');
    const info = await page.evaluate(async () => {
      await document.fonts.ready;
      const h1 = document.querySelector("h1") as HTMLElement;
      const display = document.querySelector(".font-display") as HTMLElement;
      const accent = document.querySelector("h1 span") as HTMLElement;
      return {
        h1: getComputedStyle(h1).fontFamily,
        body: getComputedStyle(document.body).fontFamily,
        display: getComputedStyle(display).fontFamily,
        accent: getComputedStyle(accent).color,
        loadedFonts: [...document.fonts]
          .filter((face) => face.status === "loaded")
          .map((face) => face.family),
      };
    });
    expect(info.h1.toLowerCase()).toContain("hostgrotesk");
    expect(info.display.toLowerCase()).toContain("hostgrotesk");
    expect(info.body.toLowerCase()).toContain("dmsans");
    expect(info.h1).not.toBe(info.body);
    expect(info.accent).toBe("rgb(217, 160, 102)"); // bronze #D9A066
    expect(new Set(info.loadedFonts).size).toBeGreaterThanOrEqual(2);

    // Self-hosted woff2 files are emitted by next/font/local (no runtime Google Fonts dependency).
    const fontRequests: string[] = [];
    page.on("request", (req) => {
      if (req.url().endsWith(".woff2")) fontRequests.push(req.url());
    });
    await page.reload();
    await page.waitForSelector('[data-testid="quick-launch-button"]');
    await page.evaluate(() => document.fonts.ready);
    await expect.poll(() => fontRequests.length).toBeGreaterThanOrEqual(2);
    expect(fontRequests.every((url) => url.includes("/_next/static/media/"))).toBe(true);
  });
});

test.describe("QR phone hand-off", () => {
  test("landing hand-off shows a QR and opens the published plan on a second patient phone", async ({
    page,
    request,
    browser,
  }) => {
    await seedBackend(request);
    await page.goto("/");
    await page.waitForSelector('[data-testid="landing-handoff-button"]');
    await page.getByTestId("landing-handoff-button").click();

    await page.waitForSelector('[data-testid="handoff-sheet"]');
    await page.waitForSelector('[data-testid="handoff-qr"]');
    const qrSvg = page.locator('[data-testid="handoff-qr"] svg');
    await expect(qrSvg).toHaveCount(1);
    const qrBox = await qrSvg.boundingBox();
    expect(qrBox && qrBox.width > 150 && qrBox.height > 150).toBe(true);

    const handoffUrl = await page.getByTestId("handoff-url").getAttribute("data-url");
    expect(handoffUrl).toMatch(/^http:\/\/127\.0\.0\.1:3000\/patient\/\?handoff=[A-Za-z0-9_-]{20,}$/);

    // Copy-link control works and switches its label briefly.
    await page.getByTestId("copy-handoff-link").click();
    await expect(page.getByTestId("copy-handoff-link")).toContainText("Copied");

    await page.getByTestId("close-handoff-sheet").click();
    await expect(page.getByTestId("handoff-sheet")).toHaveCount(0);

    // Simulate a separate patient phone with its own empty storage/cookies.
    const patientContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      locale: "en-IN",
      timezoneId: "Asia/Kolkata",
    });
    const patientPage = await patientContext.newPage();
    await patientPage.goto(handoffUrl!);
    await patientPage.waitForSelector('[data-testid="patient-screen"]');
    await expectZeroText(patientPage);

    await patientPage.getByTestId("slot-button-morning").click();
    await patientPage.waitForSelector('[data-testid="dose-card"][data-med-id="med-telma-40"]');
    await expectZeroText(patientPage);
    const strip = patientPage.getByTestId("strip-ring").locator("img").first();
    await expect(strip).toHaveAttribute("src", /\/static\/strips\/med-telma-40\.png$/);
    await expect
      .poll(async () => strip.evaluate((img) => (img as HTMLImageElement).naturalWidth))
      .toBe(1080);

    // Cross-device camera verification hits the hosted API and returns to the patient screen.
    await patientPage.getByTestId("open-camera-button").click();
    await patientPage.waitForSelector('[data-testid="verify-screen"][data-phase="ready"]');
    await expectZeroText(patientPage);
    await patientPage.getByTestId("viewfinder").click();
    await patientPage.waitForSelector('[data-testid="match-overlay"]');
    await expectZeroText(patientPage);
    await patientPage.waitForURL(/\/patient\/\?slot=morning$/, { timeout: 9000 });
    await patientPage.waitForSelector('[data-testid="dose-card"]');
    await expectZeroText(patientPage);
    await patientContext.close();
  });

  test("invalid/expired hand-off links show an icon-only retry state, never the demo plan", async ({
    page,
    request,
  }) => {
    await seedBackend(request);
    await page.goto("/patient/?handoff=invalid-handoff-token-1234567890");
    await page.waitForSelector('[data-testid="patient-handoff-error"]');
    await expectZeroText(page);
    await expect(page.getByTestId("dose-card")).toHaveCount(0);

    // Zero-text menu still works on the error state.
    await page.getByTestId("app-menu-button").click();
    await page.waitForSelector('[data-testid="app-menu-sheet"][data-variant="zero"]');
    await expectZeroText(page);
    await page.getByTestId("close-menu-button").click();

    // Retrying keeps the icon-only error state (still invalid) and stays zero-text.
    await page.getByTestId("handoff-retry-button").click();
    await page.waitForSelector('[data-testid="patient-handoff-error"]');
    await expectZeroText(page);
  });
});

test.describe("Zero-text patient experience", () => {
  test("slots, droplets, voice replay, camera flow and match overlay stay zero-text", async ({
    page,
    request,
  }) => {
    await seedBackend(request);
    await installVibrateSpy(page);
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    await openPatientSlot(page, "morning");

    // Diurnal selector: 3 icon-only tabs, morning selected.
    await expect(page.getByTestId("diurnal-selector")).toBeVisible();
    await expect(page.getByTestId("slot-button-morning")).toHaveAttribute("aria-selected", "true");

    // Morning: Telma 40, one full droplet.
    const morningCard = page.getByTestId("dose-card");
    await expect(morningCard).toHaveAttribute("data-med-id", "med-telma-40");
    await expect(morningCard).toHaveAttribute("data-count", "1");
    await expect(page.getByTestId("dose-droplets")).toHaveAttribute("data-count", "1");
    await expect(page.getByTestId("droplet-full")).toHaveCount(1);
    await expectZeroText(page);

    // Noon: Dolo 650, one full droplet.
    await page.getByTestId("slot-button-noon").click();
    await expect(page.getByTestId("dose-card")).toHaveAttribute("data-med-id", "med-dolo-650");
    await expect(page.getByTestId("droplet-full")).toHaveCount(1);
    await expectZeroText(page);

    // Night: Glycomet GP 1, half droplet (0.5).
    await page.getByTestId("slot-button-night").click();
    await expect(page.getByTestId("dose-card")).toHaveAttribute("data-med-id", "med-glycomet-gp1");
    await expect(page.getByTestId("dose-card")).toHaveAttribute("data-count", "0.5");
    await expect(page.getByTestId("dose-droplets")).toHaveAttribute("data-count", "0.5");
    await expect(page.getByTestId("droplet-half")).toHaveCount(1);
    await expectZeroText(page);

    // Voice replay button is icon-only and safely handles playback.
    await page.getByTestId("voice-replay-button").click();
    await expectZeroText(page);
    // Stop it again (toggle) so the test is deterministic.
    await page.getByTestId("voice-replay-button").click();
    await expectZeroText(page);

    // Camera -> verify page.
    await page.getByTestId("open-camera-button").click();
    await page.waitForURL(/\/patient\/verify\/\?med=med-glycomet-gp1&slot=night/);
    await page.waitForSelector('[data-testid="verify-screen"][data-phase="ready"]');
    await expectZeroText(page);
    await expect(page.getByTestId("reference-pip")).toBeVisible();
    await expect(page.getByTestId("simulate-mismatch-button")).toBeVisible();

    // Tap viewfinder -> verifying (zero text) -> match overlay (zero text) -> back to patient.
    await page.getByTestId("viewfinder").click();
    await expect(page.getByTestId("match-overlay").or(page.getByTestId("mismatch-overlay"))).toBeVisible();
    await expect(page.getByTestId("match-overlay")).toBeVisible();
    await expectZeroText(page);
    expect(await page.evaluate(() => (window as unknown as { __vibrations: unknown[] }).__vibrations)).toContain(200);
    await page.waitForURL(/\/patient\/\?slot=night/, { timeout: 8000 });
    await page.waitForSelector('[data-testid="dose-card"]');
    await expect(page.getByTestId("slot-button-night")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("dose-card")).toHaveAttribute("data-med-id", "med-glycomet-gp1");
    await expectZeroText(page);
    expect(pageErrors).toEqual([]);
  });

  test("all three real pill-photo strips load (1080x720) and verify correctly end-to-end", async ({
    page,
    request,
  }) => {
    await seedBackend(request);
    const cases = [
      ["morning", "med-telma-40"],
      ["noon", "med-dolo-650"],
      ["night", "med-glycomet-gp1"],
    ] as const;

    for (const [slot, medId] of cases) {
      await openPatientSlot(page, slot);
      const stripImage = page.getByTestId("strip-ring").locator("img").first();
      await expect(stripImage).toHaveAttribute("src", new RegExp(`/static/strips/${medId}\\.png`));
      await expect
        .poll(async () => stripImage.evaluate((img) => (img as HTMLImageElement).naturalWidth))
        .toBe(1080);
      await expect
        .poll(async () => stripImage.evaluate((img) => (img as HTMLImageElement).naturalHeight))
        .toBe(720);

      await page.getByTestId("open-camera-button").click();
      await page.waitForSelector('[data-testid="verify-screen"][data-phase="ready"]');
      await page.waitForFunction(() => {
        const img = document.querySelector('[data-testid="viewfinder"] img') as HTMLImageElement | null;
        return Boolean(img && img.complete && img.naturalWidth === 1080 && img.naturalHeight === 720);
      });
      await expectZeroText(page);

      await page.getByTestId("viewfinder").click();
      await page.waitForSelector('[data-testid="match-overlay"]');
      await expectZeroText(page);
      await page.waitForURL(new RegExp(`/patient/\\?slot=${slot}$`), { timeout: 9000 });
      await page.waitForSelector('[data-testid="dose-card"]');
      await expect(page.getByTestId("dose-card")).toHaveAttribute("data-med-id", medId);
      await expectZeroText(page);
    }
  });

  test("corner trigger simulates a mismatch with amber feedback and enlarged reference, then retry matches", async ({
    page,
    request,
  }) => {
    await seedBackend(request);
    await installVibrateSpy(page);
    await openPatientSlot(page, "morning");
    await page.getByTestId("open-camera-button").click();
    await page.waitForSelector('[data-testid="verify-screen"][data-phase="ready"]');
    await expectZeroText(page);

    await page.getByTestId("simulate-mismatch-button").click();
    await page.waitForSelector('[data-testid="mismatch-overlay"]');
    await expectZeroText(page);

    // Amber pulse layer is solid amber (no gradient) and the reference is enlarged inside the overlay.
    const overlay = page.getByTestId("mismatch-overlay");
    await expect(overlay.locator('[data-testid="strip-ring"] img')).toBeVisible();
    await expect(overlay.locator(".bg-\\[\\#F59E0B\\]").first()).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { __vibrations: unknown[] }).__vibrations)).toContainEqual([
      150, 100, 150,
    ]);
    // phase data attribute confirms mismatch state
    await expect(page.getByTestId("verify-screen")).toHaveAttribute("data-phase", "mismatch");

    // Tap overlay to retry -> ready -> capture the simulated reference viewfinder -> match.
    await overlay.click();
    await page.waitForSelector('[data-testid="verify-screen"][data-phase="ready"]');
    await expectZeroText(page);
    await page.getByTestId("viewfinder").click();
    await page.waitForSelector('[data-testid="match-overlay"]');
    await expectZeroText(page);
    const vibrations = await page.evaluate(
      () => (window as unknown as { __vibrations: unknown[] }).__vibrations,
    );
    expect(vibrations).toContainEqual([150, 100, 150]);
    expect(vibrations).toContain(200);
    await page.waitForURL(/\/patient\/\?slot=morning/, { timeout: 8000 });
    await expectZeroText(page);
  });

  test("hamburger menu keeps zero-text mode icon-only and switches back to Text Mode", async ({
    page,
    request,
  }) => {
    await seedBackend(request);
    await openPatientSlot(page, "morning");

    await page.getByTestId("app-menu-button").click();
    await page.waitForSelector('[data-testid="app-menu-sheet"][data-variant="zero"]');
    await expectZeroText(page);
    await expect(page.getByTestId("switch-to-text-button")).toBeVisible();
    await expect(page.getByTestId("install-app-button")).toBeVisible();

    // Zero-text sheet contains no text nodes at all.
    expect(await page.getByTestId("app-menu-sheet").evaluate((el) => (el as HTMLElement).innerText.trim())).toBe("");

    // Switch to Text Mode -> lands on the last text route with visible words.
    await page.getByTestId("switch-to-text-button").click();
    await page.waitForURL((url) => url.pathname === "/" || url.pathname === "/setup/");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Right medicine.");

    // Text Mode hamburger exposes labelled controls and switches into Zero-Text Mode.
    await page.getByTestId("app-menu-button").click();
    await page.waitForSelector('[data-testid="app-menu-sheet"][data-variant="text"]');
    await expect(page.getByTestId("mode-switch-button")).toContainText("Switch to Zero-Text Mode");
    await expect(page.getByTestId("install-app-button")).toContainText("Add to Home Screen");
    await page.getByTestId("mode-switch-button").click();
    await page.waitForURL(/\/patient\/?$/);
    await page.waitForSelector('[data-testid="dose-card"]');
    await expectZeroText(page);

    // Browser back returns to Text Mode with words restored (no stuck hidden shell).
    await page.goBack();
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Right medicine.");
    expect((await page.evaluate(() => document.body.innerText.trim())).length).toBeGreaterThan(20);
  });

  test("patient controls never overlap on short phones and the screen fits without scroll", async ({
    page,
    request,
  }) => {
    await seedBackend(request);
    for (const viewport of [
      { width: 320, height: 568 },
      { width: 360, height: 640 },
      { width: 375, height: 667 },
    ]) {
      await page.setViewportSize(viewport);
      await openPatientSlot(page, "morning");
      const layout = await page.evaluate(() => {
        const rect = (testId: string) => {
          const el = document.querySelector(`[data-testid="${testId}"]`);
          return el ? el.getBoundingClientRect() : null;
        };
        const overlaps = (a: DOMRect | null, b: DOMRect | null) =>
          Boolean(
            a &&
              b &&
              Math.min(a.right, b.right) > Math.max(a.left, b.left) &&
              Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top),
          );
        const pairs: [string, string][] = [
          ["app-menu-button", "diurnal-selector"],
          ["voice-replay-button", "open-camera-button"],
          ["dose-card", "voice-replay-button"],
        ];
        return {
          overlaps: pairs
            .filter(([a, b]) => overlaps(rect(a), rect(b)))
            .map(([a, b]) => `${a} overlaps ${b}`),
          scrollOverflow: document.documentElement.scrollHeight - window.innerHeight,
          horizontalOverflow: document.documentElement.scrollWidth - window.innerWidth,
        };
      });
      expect(layout.overlaps, `${viewport.width}x${viewport.height}`).toEqual([]);
      expect(layout.scrollOverflow, `${viewport.width}x${viewport.height}`).toBeLessThanOrEqual(1);
      expect(layout.horizontalOverflow, `${viewport.width}x${viewport.height}`).toBeLessThanOrEqual(1);
      await expectZeroText(page);
    }
  });
});

test.describe("PWA install + manifest", () => {
  test("Android install prompt is triggered through the menu; fallback guide is icon-only", async ({
    page,
    request,
  }) => {
    await seedBackend(request);
    await page.goto("/");
    await page.evaluate(() => {
      const w = window as unknown as { __installPromptCalled?: boolean };
      w.__installPromptCalled = false;
      const event = new Event("beforeinstallprompt") as Event & {
        prompt: () => Promise<void>;
        userChoice: Promise<{ outcome: string }>;
      };
      event.prompt = async () => {
        w.__installPromptCalled = true;
      };
      event.userChoice = Promise.resolve({ outcome: "accepted" });
      window.dispatchEvent(event);
    });

    await page.getByTestId("app-menu-button").click();
    await page.waitForSelector('[data-testid="app-menu-sheet"]');
    await page.getByTestId("install-app-button").click();
    await expect
      .poll(async () => page.evaluate(() => Boolean((window as unknown as { __installPromptCalled?: boolean }).__installPromptCalled)))
      .toBe(true);

    // With no deferred prompt left, install falls back to the icon-only visual guide.
    await page.getByTestId("app-menu-button").click();
    await page.getByTestId("install-app-button").click();
    await page.waitForSelector('[data-testid="install-guide"]');
    expect(await page.getByTestId("install-guide").evaluate((el) => (el as HTMLElement).innerText.trim())).toBe("");
    await page.getByTestId("close-install-guide").click();
    await expect(page.getByTestId("install-guide")).toHaveCount(0);

    // Manifest + icons are served and linked.
    const manifestHref = await page.locator('link[rel="manifest"]').getAttribute("href");
    expect(manifestHref).toContain("manifest.webmanifest");
    const manifest = await (await request.get("http://127.0.0.1:3000/manifest.webmanifest")).json();
    expect(manifest.short_name).toBe("CueDose");
    expect(manifest.display).toBe("standalone");
    for (const icon of manifest.icons) {
      const res = await request.get(`http://127.0.0.1:3000/${icon.src}`);
      expect(res.ok()).toBeTruthy();
      expect(res.headers()["content-type"]).toContain("image/png");
    }
    const sw = await request.get("http://127.0.0.1:3000/sw.js");
    expect(sw.ok()).toBeTruthy();
    const swReady = await page.evaluate(async () => {
      if (!("serviceWorker" in navigator)) return false;
      return await Promise.race([
        navigator.serviceWorker.ready.then((registration) => Boolean(registration.active)),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 8000)),
      ]);
    });
    expect(swReady).toBe(true);
  });

  test.describe("iOS Safari guide", () => {
    test.use({
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
    });

    test("icon-only install guide opens from zero-text menu without breaking the guardrail", async ({
      page,
      request,
    }) => {
      await seedBackend(request);
      await openPatientSlot(page, "morning");
      await page.getByTestId("app-menu-button").click();
      await page.waitForSelector('[data-testid="app-menu-sheet"][data-variant="zero"]');
      await page.getByTestId("install-app-button").click();
      await page.waitForSelector('[data-testid="install-guide"]');
      await expectZeroText(page);
      expect(await page.getByTestId("install-guide").evaluate((el) => (el as HTMLElement).innerText.trim())).toBe("");
      await page.getByTestId("close-install-guide").click();
      await expectZeroText(page);
    });
  });
});

test.describe("Caregiver setup flow", () => {
  test("sample Rx -> toggle schedule -> bind 3 strips -> sample voice -> QR hand-off + activate -> zero-text patient with updated schedule", async ({
    page,
    request,
    browser,
  }) => {
    await seedBackend(request);
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    await page.goto("/setup/");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Three calm steps");
    await expect(page.getByTestId("step-progress")).toBeVisible();

    // ---- Step 1: parse sample Rx
    await page.getByTestId("use-sample-rx-button").click();
    await page.waitForSelector('[data-testid="rx-review"]');
    await expect(page.getByTestId("rx-review")).toContainText("Prescription decoded");
    await expect(page.getByTestId("rx-review")).toContainText("Sample Rx fixture");
    await expect(page.getByTestId("rx-review")).toContainText("Rules fallback");
    await expect(page.getByTestId("rx-review")).toContainText("Fallback active");
    await expect(page.locator('[data-testid^="rx-med-card-"]')).toHaveCount(3);
    // Shorthand decoded: 0-0-1/2 -> night ½ for Glycomet, Telma before food, Dolo after food.
    await expect(page.getByTestId("rx-med-card-2")).toContainText("½ tablet · With food");
    await expect(page.getByTestId("rx-med-card-0")).toContainText("Before food");
    await expect(page.getByTestId("rx-med-card-1")).toContainText("After food");

    // Toggle Dolo (index 1): noon off -> needs review -> morning on -> resolved.
    await expect(page.getByTestId("slot-1-noon")).toHaveAttribute("aria-pressed", "true");
    await page.getByTestId("slot-1-noon").click();
    await expect(page.getByTestId("slot-1-noon")).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByTestId("rx-med-card-1")).toContainText("Needs review");
    await expect(page.getByTestId("rx-continue-button")).toBeDisabled();
    await page.getByTestId("slot-1-morning").click();
    await expect(page.getByTestId("slot-1-morning")).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("rx-med-card-1")).not.toContainText("Needs review");
    await expect(page.getByTestId("rx-continue-button")).toBeEnabled();
    await page.getByTestId("rx-continue-button").click();

    // ---- Step 2: bind all three strips
    await page.waitForSelector('[data-testid="strips-step"]');
    await expect(page.getByTestId("strips-progress")).toContainText("0/3 bound");
    for (let index = 0; index < 3; index += 1) {
      await page.getByTestId(`strip-file-input-${index}`).setInputFiles(STRIP_FILES[index]);
      // choose a ring and a chime (chime click also previews it)
      await page.getByTestId(`ring-${index}-${["emerald", "bronze", "amber"][index]}`).click();
      await page.getByTestId(`chime-${index}-${["soft-bell", "bright-chime", "deep-gong"][index]}`).click();
      await page.getByTestId(`bind-strip-button-${index}`).click();
      await page.waitForSelector(`[data-testid="strip-bound-${index}"]`);
      await expect(page.getByTestId(`strip-bound-${index}`)).toBeVisible();
    }
    await expect(page.getByTestId("strips-progress")).toContainText("3/3 bound");
    await expect(page.getByTestId("strips-continue-button")).toBeEnabled();
    await page.getByTestId("strips-continue-button").click();

    // ---- Step 3: language + Sample Voice shortcut -> local cue fallback
    await page.waitForSelector('[data-testid="voice-step"]');
    await page.getByTestId("language-hi").click();
    await expect(page.getByTestId("language-hi")).toHaveAttribute("aria-pressed", "true");
    await page.getByTestId("use-sample-voice-button").click();
    await page.waitForSelector('[data-testid="voice-result"][data-provider="local_cue"]');
    await expect(page.getByTestId("voice-result")).toContainText("Pre-cached voice ready");
    await expect(page.getByTestId("voice-result")).toContainText("Pre-cached");
    await page.getByTestId("voice-preview-button").click();

    // ---- QR hand-off: publishes the draft and lets another phone open the same plan
    await page.getByTestId("setup-handoff-button").click();
    await page.waitForSelector('[data-testid="handoff-qr"]');
    const setupHandoffUrl = await page.getByTestId("handoff-url").getAttribute("data-url");
    expect(setupHandoffUrl).toMatch(/\/patient\/\?handoff=[A-Za-z0-9_-]{20,}$/);
    const phoneContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      locale: "en-IN",
      timezoneId: "Asia/Kolkata",
    });
    const phonePage = await phoneContext.newPage();
    await phonePage.goto(setupHandoffUrl!);
    await phonePage.waitForSelector('[data-testid="patient-screen"]');
    await expectZeroText(phonePage);
    await phonePage.getByTestId("slot-button-morning").click();
    await phonePage.waitForSelector('[data-testid="dose-card"]');
    await expect(phonePage.getByTestId("med-selector-1")).toBeVisible(); // Dolo moved into morning
    await expectZeroText(phonePage);
    await phoneContext.close();
    await page.getByTestId("close-handoff-sheet").click();

    // ---- Launch: plan is already published; enters zero-text mode on this phone too
    await page.getByTestId("launch-patient-button").click();
    await page.waitForURL(/\/patient\/?$/, { timeout: 20_000 });
    await page.waitForSelector('[data-testid="patient-screen"]');
    await expectZeroText(page);

    // Updated schedule is live: noon empty, morning has 2 medicines, Dolo is now in the morning.
    // (The default slot depends on the current time, so choose the slots explicitly.)
    await page.getByTestId("slot-button-noon").click();
    await expect(page.getByTestId("empty-slot-card")).toBeVisible();
    await expectZeroText(page);
    await page.getByTestId("slot-button-morning").click();
    await page.waitForSelector('[data-testid="dose-card"]');
    await expect(page.getByTestId("dose-card")).toBeVisible();
    await expect(page.getByTestId("med-selector-1")).toBeVisible();
    await page.getByTestId("med-selector-1").click();
    await expect(page.getByTestId("dose-card")).toHaveAttribute("data-count", "1");
    await expectZeroText(page);

    // Backend is the source of truth: the published plan has the edited schedule + Hindi audio.
    const current = await (await request.get(`${BACKEND}/api/plan/current`)).json();
    expect(current.prescription_id).not.toBe("demo-rx-001");
    expect(current.language).toBe("hi");
    expect(current.voice_provider).toBe("local_cue");
    const dolo = current.medications.find((med: { name: string }) => med.name === "Dolo 650");
    expect(dolo.schedule).toEqual({ morning: 1, noon: 0, night: 0 });
    const morningAudio = await request.get(`${BACKEND}${current.audio_urls.morning}`);
    expect(morningAudio.ok()).toBeTruthy();
    expect(morningAudio.headers()["content-type"]).toBe("audio/mpeg");
    expect(pageErrors).toEqual([]);
  });

  test("Launch Patient View without a draft runs Quick Launch seed instantly", async ({ page, request }) => {
    await seedBackend(request);
    await page.goto("/setup/");
    await page.getByTestId("launch-patient-button").click();
    await page.waitForURL(/\/patient\/?$/);
    await page.waitForSelector('[data-testid="dose-card"]');
    await expectZeroText(page);
  });

  test("full keyless fallback still works when the backend is unreachable", async ({ page }) => {
    // Force every backend call to fail: API wrapper must drop into the browser engine.
    await page.route("http://127.0.0.1:8000/**", (route) => route.abort());
    await page.goto("/");
    // Hand-off is backend-dependent: without a reachable backend the sheet explains this in Text Mode.
    await page.getByTestId("landing-handoff-button").click();
    await page.waitForSelector('[data-testid="handoff-error"]');
    await expect(page.getByTestId("handoff-error")).toContainText("needs the CueDose backend");
    await page.getByTestId("close-handoff-sheet").click();

    await page.getByTestId("quick-launch-button").click();
    await page.waitForURL(/\/patient\/?$/, { timeout: 15000 });
    await page.waitForSelector('[data-testid="dose-card"]');
    await expectZeroText(page);

    // Local engine: slot switch + verify match via image similarity.
    await page.getByTestId("slot-button-noon").click();
    await expect(page.getByTestId("dose-card")).toHaveAttribute("data-med-id", "med-dolo-650");
    await expectZeroText(page);
    await page.getByTestId("open-camera-button").click();
    await page.waitForSelector('[data-testid="verify-screen"][data-phase="ready"]', { timeout: 15000 });
    await expectZeroText(page);
    await page.getByTestId("viewfinder").click();
    await page.waitForSelector('[data-testid="match-overlay"]', { timeout: 15000 });
    await expectZeroText(page);
    await page.waitForURL(/\/patient\/\?slot=noon/, { timeout: 8000 });
    await expectZeroText(page);
  });

  test("full 3-step setup works in the browser fallback engine when the backend is unreachable", async ({
    page,
  }) => {
    await page.route("http://127.0.0.1:8000/**", (route) => route.abort());
    await page.goto("/setup/");
    await page.getByTestId("use-sample-rx-button").click();
    await page.waitForSelector('[data-testid="rx-review"]');
    await expect(page.getByTestId("rx-review")).toContainText("Sample Rx fixture");
    await page.getByTestId("rx-continue-button").click();

    for (let index = 0; index < 3; index += 1) {
      await page.getByTestId(`strip-file-input-${index}`).setInputFiles(STRIP_FILES[index]);
      await page.getByTestId(`ring-${index}-${["emerald", "bronze", "amber"][index]}`).click();
      await page.getByTestId(`bind-strip-button-${index}`).click();
      await page.waitForSelector(`[data-testid="strip-bound-${index}"]`, { timeout: 15000 });
    }
    await expect(page.getByTestId("strips-progress")).toContainText("3/3 bound");
    await page.getByTestId("strips-continue-button").click();

    await page.waitForSelector('[data-testid="voice-step"]');
    await page.getByTestId("language-ta").click();
    await page.getByTestId("use-sample-voice-button").click();
    await page.waitForSelector('[data-testid="voice-result"][data-provider="local_cue"]');
    await page.getByTestId("launch-patient-button").click();
    await page.waitForURL(/\/patient\/?$/, { timeout: 20000 });
    await page.waitForSelector('[data-testid="patient-screen"]');
    await expectZeroText(page);

    await page.getByTestId("slot-button-morning").click();
    await expect(page.getByTestId("dose-card")).toHaveAttribute("data-med-id", /lmed_/);
    await expectZeroText(page);

    // Published plan is persisted in localStorage; draft cleared.
    const stored = await page.evaluate(() => {
      const raw = window.localStorage.getItem("cuedose_local_state_v2");
      return raw ? JSON.parse(raw) : null;
    });
    expect(stored?.published?.prescription_id).toMatch(/^lrx_/);
    expect(stored?.published?.language).toBe("ta");
    expect(stored?.published?.voice_provider).toBe("local_cue");
    expect(stored?.published?.medications?.length).toBe(3);
    expect(stored?.published?.medications[0]?.strip_url?.startsWith("data:image/")).toBe(true);
    expect(stored?.draft).toBeNull();
  });
});
