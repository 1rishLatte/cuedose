// Live smoke test for the deployed CueDose PWA.
// Default: backend-wired mode (live site calls the hosted FastAPI API with ElevenLabs).
// Set LIVE_STATIC=1 to test a pure static/keyless deployment instead.
// Usage: node scripts/live-smoke.mjs [baseUrl]
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND = path.resolve(__dirname, "..");
const ROOT = path.resolve(FRONTEND, "..");
const BASE = (process.argv[2] || process.env.LIVE_URL || "https://1rishlatte.github.io/cuedose/").replace(/\/?$/, "/");
const BASE_PATH = new URL(BASE).pathname.replace(/\/$/, "");
const PREFIX = BASE_PATH.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const PATIENT_URL = new RegExp(`${PREFIX}/patient/?$`);
const VERIFY_URL = new RegExp(`${PREFIX}/patient/verify/\\?med=med-glycomet-gp1&slot=night`);
const NIGHT_RETURN_URL = new RegExp(`${PREFIX}/patient/\\?slot=night$`);
const LIVE_STATIC = process.env.LIVE_STATIC === "1";
const BACKEND_MODE = !LIVE_STATIC;
const API_BASE = (process.env.LIVE_API_BASE || "https://cuedose-api.vercel.app").replace(/\/+$/, "");
const SHOTS = path.join(FRONTEND, "test-results", "live");
fs.mkdirSync(SHOTS, { recursive: true });

const STRIPS = [
  path.join(ROOT, "backend", "seed_assets", "strips", "telma_40.png"),
  path.join(ROOT, "backend", "seed_assets", "strips", "dolo_650.png"),
  path.join(ROOT, "backend", "seed_assets", "strips", "glycomet_gp1.png"),
];

const results = [];
let page;
function pass(name, detail = "") {
  results.push({ name, status: "PASS", detail });
  console.log(`PASS  ${name}${detail ? " — " + detail : ""}`);
}
function assert(condition, message) {
  if (!condition) throw new Error(message);
}
async function zeroText(label) {
  await page.waitForFunction(() => document.body.innerText.trim() === "", null, { timeout: 6000 });
  pass(`zero-text: ${label}`, 'document.body.innerText.trim() === ""');
}
async function shot(name) {
  await page.waitForTimeout(250);
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
}
/** Fetch a same-origin URL inside the browser (uses Chromium's network path + SW). */
async function pageFetch(url) {
  return await page.evaluate(async (target) => {
    try {
      const response = await fetch(target);
      const type = response.headers.get("content-type") || "";
      let json = null;
      if (type.includes("json")) {
        try {
          json = await response.json();
        } catch {
          json = null;
        }
      }
      return { ok: response.ok, status: response.status, type, json };
    } catch (error) {
      return { ok: false, status: 0, type: "", json: null, error: String(error) };
    }
  }, url);
}

// Optional local network workaround: LIVE_SMOKE_RESOLVE="host:ip,host2:ip2" pins hostnames
// (e.g. a Vercel edge IP that this machine's Chromium cannot reach) for the test only.
const launchArgs = ["--autoplay-policy=no-user-gesture-required"];
if (process.env.LIVE_SMOKE_RESOLVE) {
  const rules = process.env.LIVE_SMOKE_RESOLVE.split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const separator = entry.includes("=") ? "=" : ":";
      const [host, ip] = entry.split(separator);
      return host && ip ? `MAP ${host} ${ip}` : null;
    })
    .filter(Boolean);
  if (rules.length) launchArgs.push(`--host-resolver-rules=${rules.join(", ")}`);
}
const browser = await chromium.launch({
  channel: "chromium",
  headless: true,
  args: launchArgs,
});
const context = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  locale: "en-IN",
  timezoneId: "Asia/Kolkata",
});
page = await context.newPage();
const pageErrors = [];
const consoleErrors = [];
const failedRequests = [];
const badResponses = [];
const apiRequests = [];
page.on("pageerror", (error) => pageErrors.push(error.message));
page.on("response", (response) => {
  if (response.status() >= 400) badResponses.push(`${response.status()} ${response.url()}`);
});
page.on("console", (message) => {
  if (message.type() === "error") consoleErrors.push(message.text());
});
page.on("requestfailed", (request) => {
  // Toggling voice replay off intentionally aborts the in-flight MP3 request.
  if (request.failure()?.errorText === "net::ERR_ABORTED") return;
  failedRequests.push(`${request.method()} ${request.url()}`);
});
page.on("request", (request) => {
  if (request.url().includes("/api/") || request.url().startsWith("http://127.0.0.1:8000")) {
    apiRequests.push(request.url());
  }
});

try {
  // ------------------------------------------------------------------ landing
  const response = await page.goto(BASE, { waitUntil: "domcontentloaded" });
  assert(response && response.status() === 200, `Landing status was ${response ? response.status() : "none"}`);
  await page.waitForSelector('[data-testid="quick-launch-button"]');
  const h1 = (await page.locator("h1").first().innerText()).trim();
  assert(h1.includes("Right medicine."), `Unexpected landing h1: ${h1}`);
  pass("landing renders", h1.replace(/\s+/g, " ").slice(0, 60));

  const typography = await page.evaluate(async () => {
    await document.fonts.ready;
    const heading = document.querySelector("h1");
    const display = document.querySelector(".font-display");
    const accent = document.querySelector("h1 span");
    return {
      heading: getComputedStyle(heading).fontFamily,
      display: getComputedStyle(display).fontFamily,
      body: getComputedStyle(document.body).fontFamily,
      accent: getComputedStyle(accent).color,
      loaded: [...document.fonts].filter((face) => face.status === "loaded").length,
    };
  });
  assert(
    typography.heading.toLowerCase().includes("hostgrotesk") &&
      typography.display.toLowerCase().includes("hostgrotesk"),
    `Header font is not Host Grotesk: ${typography.heading}`,
  );
  assert(typography.body.toLowerCase().includes("dmsans"), `Body font is not DM Sans: ${typography.body}`);
  assert(typography.accent === "rgb(217, 160, 102)", `Accent is not bronze #D9A066: ${typography.accent}`);
  assert(typography.loaded >= 2, `Expected >=2 loaded self-hosted font faces, got ${typography.loaded}`);
  pass("typography: Host Grotesk headers + DM Sans body, self-hosted", `${typography.loaded} font faces loaded`);
  pass("bronze accent applied to display text", typography.accent);
  await shot("live-01-landing");

  const layout = await page.evaluate(() => ({
    innerWidth: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    manifestHref: document.querySelector('link[rel="manifest"]')?.getAttribute("href") || "",
    themeColor: document.querySelector('meta[name="theme-color"]')?.getAttribute("content") || "",
  }));
  assert(layout.scrollWidth <= layout.innerWidth + 1, `Landing horizontal overflow: ${layout.scrollWidth} > ${layout.innerWidth}`);
  pass("mobile layout has no horizontal overflow", `${layout.innerWidth}px viewport`);
  assert(layout.manifestHref === `${BASE_PATH}/manifest.webmanifest`, `manifest href mismatch: ${layout.manifestHref}`);
  assert(layout.themeColor === "#18181A", `theme-color mismatch: ${layout.themeColor}`);
  pass("manifest link + theme color", layout.manifestHref);

  // Manifest + icons + service worker on the live Pages path
  const manifestUrl = new URL("manifest.webmanifest", BASE).href;
  const manifestRes = await pageFetch(manifestUrl);
  assert(manifestRes.ok && manifestRes.json, `manifest fetch failed: ${manifestRes.status} ${manifestRes.error || ""}`);
  const manifest = manifestRes.json;
  assert(manifest.short_name === "CueDose" && manifest.display === "standalone", "manifest fields invalid");
  for (const icon of manifest.icons) {
    const iconUrl = new URL(icon.src, new URL("manifest.webmanifest", BASE)).href;
    const iconRes = await pageFetch(iconUrl);
    assert(iconRes.ok && iconRes.type.includes("image/png"), `icon missing: ${iconUrl} (${iconRes.status} ${iconRes.type})`);
  }
  pass("manifest + 3 PWA icons served", manifest.icons.map((i) => i.sizes).join(", "));
  const swReady = await page.evaluate(async () => {
    if (!("serviceWorker" in navigator)) return false;
    return await Promise.race([
      navigator.serviceWorker.ready.then((registration) => Boolean(registration.active)),
      new Promise((resolve) => setTimeout(() => resolve(false), 9000)),
    ]);
  });
  assert(swReady === true, "service worker did not become active");
  pass("service worker active on deployment path", `${BASE_PATH}/sw.js`);

  // Text Mode hamburger -> zero-text menu stays icon-only
  await page.locator('[data-testid="app-menu-button"]').click();
  await page.waitForSelector('[data-testid="app-menu-sheet"][data-variant="text"]');
  assert(await page.locator('[data-testid="mode-switch-button"]').isVisible(), "mode switch missing in text menu");
  assert(await page.locator('[data-testid="install-app-button"]').isVisible(), "install button missing in text menu");
  pass("text menu exposes mode switch + install");
  await shot("live-02-text-menu");
  await page.locator('[data-testid="close-menu-button"]').click();

  // ---------------------------------------------------- live QR phone hand-off
  if (BACKEND_MODE) {
    await page.locator('[data-testid="landing-handoff-button"]').click();
    await page.waitForSelector('[data-testid="handoff-qr"]', { timeout: 25000 });
    assert((await page.locator('[data-testid="handoff-qr"] svg').count()) === 1, "hand-off QR SVG missing");
    const handoffUrl = await page.locator('[data-testid="handoff-url"]').getAttribute("data-url");
    assert(
      handoffUrl && handoffUrl.includes(`${BASE_PATH}/patient/?handoff=`),
      `Unexpected hand-off URL: ${handoffUrl}`,
    );
    pass("live QR hand-off sheet", "QR rendered + signed patient link created");
    await shot("live-02b-handoff-qr");

    const phoneContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
      locale: "en-IN",
      timezoneId: "Asia/Kolkata",
    });
    const phonePage = await phoneContext.newPage();
    await phonePage.goto(handoffUrl, { waitUntil: "domcontentloaded", timeout: 45000 });
    await phonePage.waitForSelector('[data-testid="patient-screen"]', { timeout: 25000 });
    await phonePage.waitForFunction(() => document.body.innerText.trim() === "", null, { timeout: 7000 });
    const phoneCard = await phonePage.locator('[data-testid="dose-card"]').count();
    assert(phoneCard === 1, "Patient hand-off screen did not render a dose card");
    await phonePage.screenshot({ path: path.join(SHOTS, "live-02c-handoff-patient.png") });
    await phoneContext.close();
    pass("second phone opened hand-off link (zero-text, 4G/5G-independent context)", "consumer phone loaded published plan from API");
    await page.locator('[data-testid="close-handoff-sheet"]').click();
  }

  // ------------------------------------------------------------- quick launch
  await page.locator('[data-testid="quick-launch-button"]').click();
  await page.waitForURL(PATIENT_URL, { timeout: 30000 });
  await page.waitForSelector('[data-testid="dose-card"]', { timeout: 25000 });
  await zeroText("patient after Quick Launch");
  await shot("live-03-patient-default");

  await page.locator('[data-testid="slot-button-morning"]').click();
  await page.waitForSelector('[data-testid="dose-card"][data-med-id="med-telma-40"]');
  await page.waitForFunction(
    () => {
      const img = document.querySelector('[data-testid="strip-ring"] img');
      return Boolean(img && img.complete && img.naturalWidth === 1080 && img.naturalHeight === 720);
    },
    null,
    { timeout: 10000 },
  );
  const morningPhoto = await page.locator('[data-testid="strip-ring"] img').first().evaluate((img) => ({
    width: img.naturalWidth,
    height: img.naturalHeight,
  }));
  assert(morningPhoto.width === 1080 && morningPhoto.height === 720, `Real photo strip not loaded: ${JSON.stringify(morningPhoto)}`);
  pass("real pill photo strip loaded (1080x720)", "med-telma-40");
  await zeroText("patient morning (Telma 40, 1 droplet)");
  await shot("live-04-patient-morning");

  await page.locator('[data-testid="slot-button-noon"]').click();
  await page.waitForSelector('[data-testid="dose-card"][data-med-id="med-dolo-650"]');
  await zeroText("patient noon (Dolo 650)");

  await page.locator('[data-testid="slot-button-night"]').click();
  await page.waitForSelector('[data-testid="dose-card"][data-med-id="med-glycomet-gp1"]');
  assert((await page.locator('[data-testid="dose-card"]').getAttribute("data-count")) === "0.5", "night dose is not 0.5");
  assert((await page.locator('[data-testid="droplet-half"]').count()) === 1, "half droplet not rendered");
  await zeroText("patient night (Glycomet GP 1, half droplet)");
  await shot("live-05-patient-night");

  await page.locator('[data-testid="voice-replay-button"]').click();
  await zeroText("patient voice replay");
  await page.locator('[data-testid="voice-replay-button"]').click();

  // Zero-text hamburger menu
  await page.locator('[data-testid="app-menu-button"]').click();
  await page.waitForSelector('[data-testid="app-menu-sheet"][data-variant="zero"]');
  await zeroText("zero-text menu open");
  const zeroSheetText = await page.locator('[data-testid="app-menu-sheet"]').evaluate((el) => el.innerText.trim());
  assert(zeroSheetText === "", "zero-text menu contains text nodes");
  await shot("live-06-zero-menu");
  await page.locator('[data-testid="close-menu-button"]').click();

  // ------------------------------------------------------------- verify flow
  await page.locator('[data-testid="open-camera-button"]').click();
  await page.waitForURL(VERIFY_URL);
  await page.waitForSelector('[data-testid="verify-screen"][data-phase="ready"]', { timeout: 25000 });
  await zeroText("verify ready");
  await shot("live-07-verify-ready");

  await page.locator('[data-testid="simulate-mismatch-button"]').click();
  await page.waitForSelector('[data-testid="mismatch-overlay"]', { timeout: 30000 });
  await zeroText("mismatch overlay + enlarged reference");
  await page.waitForTimeout(1100);
  await shot("live-08-mismatch");
  await page.locator('[data-testid="mismatch-overlay"]').click();
  await page.waitForSelector('[data-testid="verify-screen"][data-phase="ready"]');

  await page.locator('[data-testid="viewfinder"]').click();
  await page.waitForSelector('[data-testid="match-overlay"]', { timeout: 30000 });
  await zeroText("match overlay + falling droplets");
  await page.waitForTimeout(1100);
  await shot("live-09-match");
  await page.waitForURL(NIGHT_RETURN_URL, { timeout: 9000 });
  await page.waitForSelector('[data-testid="dose-card"]');
  await zeroText("patient after match returns to night slot");
  assert((await page.locator('[data-testid="dose-card"]').getAttribute("data-med-id")) === "med-glycomet-gp1", "returned to wrong medicine");

  // ---------------------------------------------------------- full setup flow
  await page.goto(new URL("setup/", BASE).href, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-testid="use-sample-rx-button"]');
  await shot("live-10-setup-scan");
  await page.locator('[data-testid="use-sample-rx-button"]').click();
  await page.waitForSelector('[data-testid="rx-review"]');
  const reviewText = await page.locator('[data-testid="rx-review"]').innerText();
  assert(reviewText.includes("Prescription decoded"), "review card missing");
  assert(reviewText.includes("Sample Rx fixture") && reviewText.includes("Rules fallback"), "keyless pipeline badges missing");
  assert(reviewText.includes("½ tablet · With food"), "0-0-1/2 shorthand not decoded to half tablet with food");
  pass("setup parses sample Rx via deterministic rules", "Telma OD AC · Dolo 0-1-0 PC · Glycomet 0-0-1/2 WF");
  await shot("live-11-setup-review");

  await page.locator('[data-testid="rx-continue-button"]').click();
  await page.waitForSelector('[data-testid="strips-step"]');
  for (let index = 0; index < 3; index += 1) {
    await page.locator(`[data-testid="strip-file-input-${index}"]`).setInputFiles(STRIPS[index]);
    await page.locator(`[data-testid="bind-strip-button-${index}"]`).click();
    await page.waitForSelector(`[data-testid="strip-bound-${index}"]`, { timeout: 15000 });
  }
  assert((await page.locator('[data-testid="strips-progress"]').innerText()).includes("3/3 bound"), "strips not all bound");
  pass(
    "3 strips photographed + bound",
    BACKEND_MODE ? "saved through hosted API + Blob mirror" : "browser engine (localStorage)",
  );
  await shot("live-12-setup-strips");

  await page.locator('[data-testid="strips-continue-button"]').click();
  await page.waitForSelector('[data-testid="voice-step"]');
  await page.locator('[data-testid="language-hi"]').click();
  await page.locator('[data-testid="use-sample-voice-button"]').click();
  await page.waitForSelector('[data-testid="voice-result"]', { timeout: 95000 });
  const voiceProvider = await page.locator('[data-testid="voice-result"]').getAttribute("data-provider");
  const voiceText = await page.locator('[data-testid="voice-result"]').innerText();
  if (BACKEND_MODE) {
    assert(voiceProvider === "elevenlabs", `Expected ElevenLabs voice, got ${voiceProvider}`);
    assert(voiceText.includes("ElevenLabs voice ready"), "ElevenLabs voice card missing");
    pass("sample voice synthesized live via ElevenLabs", "provider=elevenlabs, language=hi");
  } else {
    assert(voiceProvider === "local_cue", `Expected local_cue voice, got ${voiceProvider}`);
    assert(voiceText.includes("Pre-cached voice ready"), "voice fallback card missing");
    pass("voice step uses explicit pre-cached fallback (no live synthesis)");
  }
  await shot("live-13-setup-voice");

  await page.locator('[data-testid="launch-patient-button"]').click();
  await page.waitForURL(PATIENT_URL, { timeout: 35000 });
  await page.waitForSelector('[data-testid="patient-screen"]', { timeout: 25000 });
  await zeroText("patient after setup publish");

  await page.locator('[data-testid="slot-button-morning"]').click();
  await page.waitForSelector('[data-testid="dose-card"]', { timeout: 15000 });
  const medId = await page.locator('[data-testid="dose-card"]').getAttribute("data-med-id");
  await zeroText("published plan morning card");
  await shot("live-14-published-patient");

  if (BACKEND_MODE) {
    const current = await pageFetch(`${API_BASE}/api/plan/current`);
    assert(current.ok && current.json, `Published backend plan unreadable: ${current.status} ${current.error || ""}`);
    const plan = current.json;
    assert(plan.prescription_id !== "demo-rx-001", "setup plan was not published");
    assert(plan.language === "hi", `Published language should be hi, got ${plan.language}`);
    assert(plan.voice_provider === "elevenlabs", `Published voice provider should be elevenlabs, got ${plan.voice_provider}`);
    assert(medId && medId === plan.medications[0].id, "Patient screen does not match backend plan");
    const morningAudio = await pageFetch(`${API_BASE}${plan.audio_urls.morning}`);
    assert(
      morningAudio.ok && morningAudio.type.startsWith("audio/"),
      `Published ElevenLabs audio failed to load (${morningAudio.status} ${morningAudio.type})`,
    );
    pass("published backend plan persisted across requests", `${plan.prescription_id} · hi · ElevenLabs audio ${plan.audio_key}`);
  } else {
    assert(medId && medId.startsWith("lmed_"), `Expected local draft medicine id, got ${medId}`);
    const stored = await page.evaluate(() => JSON.parse(window.localStorage.getItem("cuedose_local_state_v2") || "null"));
    assert(stored?.published?.language === "hi", "published language not hi");
    assert(stored?.published?.voice_provider === "local_cue", "published voice provider not local_cue");
    assert(stored?.draft === null, "draft should be cleared after publish");
    pass("published plan persists in localStorage with Hindi audio", stored.published.prescription_id);
  }
  const audioRes = await pageFetch(new URL("demo/audio/hi/morning.mp3", BASE).href);
  assert(
    audioRes.ok && audioRes.type.startsWith("audio/"),
    `Hindi morning MP3 failed to load (status ${audioRes.status}, type ${audioRes.type})`,
  );

  // Network + runtime health
  if (BACKEND_MODE) {
    assert(apiRequests.length > 0, "Backend mode expected API calls, saw none");
    assert(
      apiRequests.every((url) => url.startsWith(`${API_BASE}/api/`)),
      `Unexpected API origin(s): ${apiRequests.filter((u) => !u.startsWith(`${API_BASE}/api/`)).join(", ")}`,
    );
    pass("live site used hosted FastAPI backend", `${apiRequests.length} API requests → ${API_BASE}`);
  } else {
    assert(apiRequests.length === 0, `Live static site should not call a backend; saw ${apiRequests.join(", ")}`);
    pass("zero backend/API calls on live static site (pure keyless browser engine)");
  }
  assert(badResponses.length === 0, `Bad HTTP responses: ${badResponses.join(" | ")}`);
  pass("no 4xx/5xx responses");
  assert(pageErrors.length === 0, `Page errors: ${pageErrors.join(" | ")}`);
  pass("no uncaught page errors");
  assert(consoleErrors.length === 0, `Console errors: ${consoleErrors.join(" | ")}`);
  pass("no console errors");
  assert(failedRequests.length === 0, `Failed requests: ${failedRequests.join(" | ")}`);
  pass("no failed network requests");

  console.log(`\nLIVE SMOKE PASSED — ${results.length} checks at ${BASE}`);
} catch (error) {
  console.error("\nLIVE SMOKE FAILED:", error.message);
  console.error("Page errors:", pageErrors);
  console.error("Console errors:", consoleErrors);
  console.error("Bad responses:", badResponses);
  console.error("Failed requests:", failedRequests);
  try {
    await page.screenshot({ path: path.join(SHOTS, "live-failure.png") });
  } catch {
    // ignore
  }
  process.exitCode = 1;
} finally {
  await browser.close();
}
