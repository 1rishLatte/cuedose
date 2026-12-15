import { expect, Page, APIRequestContext } from "@playwright/test";
import path from "node:path";

export const BACKEND = "http://127.0.0.1:8000";
export const STRIP_FILES = [
  path.resolve(process.cwd(), "../backend/seed_assets/strips/telma_40.png"),
  path.resolve(process.cwd(), "../backend/seed_assets/strips/dolo_650.png"),
  path.resolve(process.cwd(), "../backend/seed_assets/strips/glycomet_gp1.png"),
];

export async function seedBackend(request: APIRequestContext): Promise<void> {
  const response = await request.post(`${BACKEND}/api/demo/seed-or-reset`);
  expect(response.ok()).toBeTruthy();
}

/** NON-NEGOTIABLE guardrail: body innerText must be completely empty. */
export async function expectZeroText(page: Page): Promise<void> {
  await expect
    .poll(async () => await page.evaluate(() => document.body.innerText.trim()), {
      message: "document.body.innerText must stay empty on zero-text routes",
      timeout: 8000,
    })
    .toBe("");
}

export async function installVibrateSpy(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const store: unknown[] = [];
    (window as unknown as { __vibrations: unknown[] }).__vibrations = store;
    try {
      Object.defineProperty(navigator, "vibrate", {
        configurable: true,
        value: (pattern: number | number[]) => {
          store.push(pattern);
          return true;
        },
      });
    } catch {
      // ignore
    }
  });
}

export async function openPatientSlot(page: Page, slot: "morning" | "noon" | "night"): Promise<void> {
  await page.goto(`/patient/?slot=${slot}`);
  await page.waitForSelector('[data-testid="dose-card"]');
  await expectZeroText(page);
}
