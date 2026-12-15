import { expect, test } from "@playwright/test";
import { expectZeroText, seedBackend, STRIP_FILES } from "./helpers";

test.describe("Voice recorder with fake microphone", () => {
  test.use({ permissions: ["microphone"] });

  test("records a 30s-capable voice sample with countdown ring, waveform and auto-submit to keyless fallback", async ({
    page,
    request,
  }) => {
    await seedBackend(request);
    await page.goto("/setup/");
    await page.getByTestId("use-sample-rx-button").click();
    await page.waitForSelector('[data-testid="rx-review"]');
    await page.getByTestId("rx-continue-button").click();
    for (let index = 0; index < 3; index += 1) {
      await page.getByTestId(`strip-file-input-${index}`).setInputFiles(STRIP_FILES[index]);
      await page.getByTestId(`bind-strip-button-${index}`).click();
      await page.waitForSelector(`[data-testid="strip-bound-${index}"]`);
    }
    await page.getByTestId("strips-continue-button").click();
    await page.waitForSelector('[data-testid="voice-step"]');

    // Idle countdown ring is full; status invites recording.
    await expect(page.getByTestId("recorder-status")).toContainText("Tap the mic");
    const ring = page.getByTestId("countdown-ring");
    const initialOffset = Number(await ring.getAttribute("stroke-dashoffset"));
    expect(initialOffset).toBeCloseTo(0, 1);

    await page.getByTestId("record-voice-button").click();
    await expect(page.getByTestId("recorder-status")).toContainText("left · tap to stop", { timeout: 8000 });
    await page.waitForTimeout(1100);
    // Countdown ring has progressed and waveform bars are active.
    const midOffset = Number(await ring.getAttribute("stroke-dashoffset"));
    expect(midOffset).toBeGreaterThan(initialOffset + 5);
    const bars = await page
      .getByTestId("voice-waveform")
      .locator("span")
      .evaluateAll((nodes) => nodes.map((node) => (node as HTMLElement).style.height));
    expect(new Set(bars).size).toBeGreaterThan(2);

    // Stop early -> MediaRecorder blob -> POST /api/voice/clone -> explicit keyless fallback.
    await page.getByTestId("record-voice-button").click();
    await page.waitForSelector('[data-testid="voice-result"][data-provider="local_cue"]', { timeout: 15000 });
    await expect(page.getByTestId("voice-result")).toContainText("Pre-cached voice ready");
    await expect(page.getByTestId("recorder-status")).toContainText("Tap the mic");

    // Launching from the recorded path still publishes atomically and lands in zero-text mode.
    await page.getByTestId("launch-patient-button").click();
    await page.waitForURL(/\/patient\/?$/, { timeout: 20000 });
    await page.waitForSelector('[data-testid="patient-screen"]');
    await expectZeroText(page);

    const current = await (await request.get("http://127.0.0.1:8000/api/plan/current")).json();
    expect(current.voice_provider).toBe("local_cue");
    expect(current.voice_provider).not.toBe("elevenlabs"); // no key configured -> honest fallback
    expect(current.prescription_id).not.toBe("demo-rx-001");
  });
});
