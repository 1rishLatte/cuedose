# CueDose

**Right medicine. Right time. Shown, spoken, verified.**

## ▶ Live app: [https://cuedose.vercel.app](https://cuedose.vercel.app)

> **Built for phones.** CueDose is designed to run on two smartphones: the caregiver opens the live link on their phone to scan, set up and hand off the plan, and the patient opens it on their own phone via the QR hand-off. Use a mobile browser (Chrome on Android or Safari on iOS) — the patient experience is a zero-text, touch-and-voice interface with camera verification.

[![Live PWA](https://img.shields.io/badge/live-cuedose.vercel.app-C98B55?style=flat-square)](https://cuedose.vercel.app)
[![GitHub Pages](https://img.shields.io/badge/GitHub%20Pages-1rishlatte.github.io%2Fcuedose-18181A?style=flat-square&logo=github)](https://1rishlatte.github.io/cuedose/)
[![API](https://img.shields.io/badge/API-cuedose--api.vercel.app-22C55E?style=flat-square)](https://cuedose-api.vercel.app/api/health)
[![Tests](https://img.shields.io/badge/backend%20tests-61%20passed-22C55E?style=flat-square)](#testing)

CueDose is a phone-first, zero-text PWA with a FastAPI backend for patients who cannot read prescriptions. A caregiver scans a prescription photo on their phone, CueDose transcribes and decodes the dosage shorthand (`OD`, `BD`, `TDS`, `HS`, `AC`, `PC`, `1-0-1`, `1/2-0-1/2`), the caregiver binds each physical strip to a colour ring + chime and records a family voice, and then **hands the plan to the patient's phone via QR code**. The patient sees only icons, strip photos, dose droplets, spoken instructions and camera verification — no words or numbers on screen.

Everything works **without any API keys** through explicit, labelled fallbacks. Adding provider keys switches on Gemini vision, optional Adaption analysis and ElevenLabs voice cloning without code changes.

| Deployment | URL | Notes |
|---|---|---|
| **PWA (Vercel)** | https://cuedose.vercel.app | Wired to the hosted API |
| **PWA (GitHub Pages)** | https://1rishlatte.github.io/cuedose/ | Wired to the hosted API (`basePath=/cuedose`) |
| **Backend API** | https://cuedose-api.vercel.app | FastAPI on Vercel serverless + Blob mirror |
| **Repository** | https://github.com/1rishLatte/cuedose | `main` = source, `gh-pages` = static export |

---

## Table of contents

1. [Features](#features)
2. [Architecture](#architecture)
3. [How the QR hand-off works](#how-the-qr-hand-off-works)
4. [Repository layout](#repository-layout)
5. [Quick start (local)](#quick-start-local)
6. [Configuration & API keys](#configuration--api-keys)
7. [API reference](#api-reference)
8. [Demo seed](#demo-seed)
9. [Testing](#testing)
10. [Deployment](#deployment)
11. [Troubleshooting](#troubleshooting)
12. [Design system](#design-system)
13. [Medical disclaimer](#medical-disclaimer)

---

## Features

- **Real prescription scanning** — Gemini Vision reads the photo and returns raw shorthand only; schedules are computed by a separate analyzer. A failed real scan returns a clear error instead of silently showing demo medicines.
- **Deterministic demo mode** — `use_sample=true` (the "Use sample prescription" button) always returns the 3-medicine demo fixture, even when live keys are present.
- **Closed-loop strip binding** — photograph each strip; the strip gets a ring colour, a chime, and is verified against the patient's camera frame.
- **Family voice** — ElevenLabs instant voice clone + `eleven_multilingual_v2` MP3s in Tamil, Hindi or English. "Use Sample Voice" uses a stock premade ElevenLabs voice. Keyless demo uses pre-generated spoken ElevenLabs clips (`local_cue`), never tones.
- **QR hand-off to the patient phone** — caregiver generates a 24-hour opaque hand-off link/QR; the patient opens it on their own phone and gets the strict zero-text patient experience.
- **Zero-text guardrail** — on `/patient` and `/patient/verify`, `document.body.innerText.trim()` is always `""`, including loading, menus, verification, and hand-off errors.
- **Hosted persistence** — Vercel serverless writes SQLite + media through a Vercel Blob mirror so plans, strips and audio survive cold starts and multiple instances.
- **Keyless browser fallback** — the static PWA includes a browser engine used automatically when no backend is configured or reachable (hand-off requires the backend).
- **Mobile-first PWA** — installable on Android/iOS, self-hosted fonts, flat visual system, zero gradients.

---

## Architecture

### Prescription pipeline

```text
Rx photo (or use_sample=true)
  │
  ▼
[1] Extractor — Gemini Vision                     backend/services/gemini_extractor.py
    image → rx-extract/v1 (raw shorthand tokens only; no schedule fields allowed)
    primary:  gemini-3.1-flash-lite
    fallback: gemini-3.5-flash-lite (only on overload/retirement; bounded 14s/model, 32s total)
    keyless:  Sample Rx fixture (same schema, clearly labelled)
    live failure: HTTP 422 rx_extraction_failed — NEVER substitutes demo medicines
  │
  ▼
[2] Analyzer — Adaption (if configured) or deterministic rules
    rx-extract/v1 → rx-analysis/v1                    backend/services/adaption_analyzer.py
    canonical dose, morning/noon/night, meal timing,  backend/services/rule_analyzer.py
    unresolved flags, confidence, needs_review
  │
  ▼
[3] Deterministic finalizer                         backend/services/safety_rules.py
    schema guardrails + local safety table + needs_review flags → SQLite DRAFT
  │
  ▼  caregiver reviews/toggles → binds strips → records voice
[4] ElevenLabs — voice provider                     backend/services/voice_service.py
    finalized plan → localized scripts → content-addressed audio_key
    instant voice clone + sequential, rate-limit-safe eleven_multilingual_v2 TTS → cached MP3s
    "Use Sample Voice" → real ElevenLabs premade voice when keyed
    keyless / failure fallback: pre-generated SPOKEN ElevenLabs clips (labelled local_cue)
  │
  ▼
[5] POST /api/plan/activate (atomic publish) → GET /api/plan/current → zero-text patient PWA
         │
         └─ POST /api/handoff/create → QR / 24h token → GET /api/plan/current?handoff=<token>
```

Strip verification (`POST /api/verify/strip`) is a separate bounded Gemini Vision call; without a key it uses a labelled Pillow perceptual-similarity fallback.

### Hosted backend and Blob mirror

```text
Caregiver / Patient phone ──HTTPS──► cuedose-api.vercel.app (FastAPI, bom1, maxDuration 60s)
                                            │
                         ┌──────────────────┴──────────────────┐
                         ▼                                     ▼
              /tmp/cuedose-data                     Vercel Blob (cuedose-blob)
              SQLite + media (ephemeral)            cuedose/state/cuedose.db
                                                    cuedose/static/**
```

- `backend/api/index.py` exposes the FastAPI app for Vercel's Python runtime; `backend/vercel.json` rewrites all routes to it and includes `seed_assets/**`.
- `backend/services/blob_sync.py` (`BlobMirror`, enabled automatically when `BLOB_READ_WRITE_TOKEN` is set) hydrates the SQLite DB before reads/writes and persists it after mutating `/api/*` requests.
- Media (strips, cloned audio) hydrates lazily on `/static/*` and `/api/verify/strip` so binding/scan requests don't download every blob; seed/reset hydrates fully so stale demo media is removed.
- A failed remote refresh returns `503 storage_unavailable` instead of serving an empty database. A cold instance falls back to `head_blob` if listing transiently misses the DB blob.
- Local and Docker runs use plain SQLite + local files (`backend/cuedose.db`, `backend/static/`) or `CUEDOSE_DATA_DIR`.

### Reliability rules

- **Gemini cannot make schedule decisions.** Its output schema (`ExtractedLine`) forbids `morning/noon/night/dose_per_intake`.
- **One analyzer of record.** When `ADAPTION_MODEL_ID` + `ADAPTION_API_KEY` are configured Adaption is authoritative; invalid/missing lines fall back per-line to `RuleAnalyzer` and are flagged `needs_review`. With no Adaption configured, `RuleAnalyzer` (`rules-v1`) runs the identical contract. Unclear shorthand (e.g. `SOS`) is never guessed into a schedule.
- **Draft vs published.** Parsing creates a draft; edits, strip binding and voice work never leak into `GET /api/plan/current` until `POST /api/plan/activate` publishes atomically.
- **Voice cache follows content.** `audio_key = hash(localized scripts + language + provider + voice_id + model + script_version)`. Editing a schedule invalidates stale audio automatically; re-synthesis reuses the stored ElevenLabs `voice_id` (no second recording). Voice samples are only kept in memory for the clone request.
- **ElevenLabs safeguards.** A new recording always triggers a fresh clone (never short-circuited by seeded audio); `Use Sample Voice` synthesizes with a real premade voice; clones flagged `requires_verification` are deleted and reported as `clone_requires_verification`; TTS runs sequentially with 0.4 s gaps and 3-attempt backoff on HTTP 429/5xx; `ensure_audio` upgrades a cached `local_cue` run to ElevenLabs when a cloned `voice_id` exists.
- **Fallbacks are never silent.** Responses carry `analysis.extractor`, `analysis.extractor_model`, `analysis.analyzer`, `analysis.used_fallback`, `analysis.fallback_reason`, and `voice_provider`.
- **Demo seed never spends voice quota.** Reset uses committed spoken ElevenLabs demo clips, even with live keys configured.

---

## How the QR hand-off works

1. **Caregiver** opens the landing page or reaches the hand-off card on `setup` and taps **Hand off to patient phone**.
2. The frontend calls `POST /api/handoff/create` with `{ "prescription_id": "<draft or published rx id>" }`.
3. The backend stores **only the SHA-256 hash** of a random 32-byte token in `handoff_tokens`, with a 24-hour expiry, and returns the raw token once.
4. The caregiver phone shows a QR code and copyable link:

   ```text
   https://cuedose.vercel.app/patient/?handoff=<token>
   https://1rishlatte.github.io/cuedose/patient/?handoff=<token>
   ```

5. **Patient** scans the QR with their own phone's camera. The patient app fetches `GET /api/plan/current?handoff=<token>` in strict mode (no browser-fallback substitution) and renders the plan zero-text.
6. If the token is invalid, expired, revoked, or the plan is missing/archived, the patient screen stays icon-only and shows a retry/icon error state — `document.body.innerText` remains empty.

**Notes**

- Hand-off **requires the backend**. In pure static/keyless mode the caregiver sheet shows a Text-Mode error instead of a QR.
- `POST /api/demo/seed-or-reset` revokes outstanding hand-off tokens.
- `GET /api/plan/current` without `handoff` keeps its normal published-plan behaviour. With `handoff`, errors are structured (`401 invalid_handoff`, `410 handoff_expired`, `410 handoff_revoked`, `410 handoff_plan_missing`, `410 handoff_plan_archived`).

---

## Repository layout

```text
.
├── backend/
│   ├── api/index.py                     # Vercel Python serverless entry (exposes FastAPI app)
│   ├── vercel.json / .vercelignore      # rewrite -> /api/index, include seed_assets, 60s maxDuration
│   ├── Dockerfile / .dockerignore       # container image for any host with persistent /data disk
│   ├── main.py                          # FastAPI app factory, endpoints, Blob middleware
│   ├── config.py / db.py / schemas.py   # env settings, SQLite (incl. handoff_tokens), Pydantic contracts
│   ├── services/
│   │   ├── gemini_extractor.py          # Stage 1: image → rx-extract/v1 (model fallback, bounds)
│   │   ├── adaption_analyzer.py         # Stage 2: Adaption HTTP adapter (sends dataset_id)
│   │   ├── rule_analyzer.py             # Stage 2 fallback: deterministic rules-v1
│   │   ├── rx_parser.py                 # orchestrator + draft persistence
│   │   ├── safety_rules.py              # deterministic warnings + finalizer
│   │   ├── voice_scripts.py             # localized scripts + content hashing
│   │   ├── voice_service.py             # Stage 4: ElevenLabs clone/TTS + cache + spoken fallback
│   │   ├── strip_verifier.py            # closed-loop verification
│   │   └── blob_sync.py                 # Vercel Blob mirror (DB + lazy media hydration)
│   ├── scripts/                         # deterministic asset + ElevenLabs demo audio generators
│   ├── seed_assets/                     # strips/audio + CC0 photo credits
│   ├── tests/                           # pytest: 61 tests (providers mocked, keyless paths live)
│   ├── requirements.txt / .env.example / pytest.ini
└── frontend/
    ├── app/
    │   ├── page.tsx                     # Text Mode landing hub + hand-off + Quick Launch
    │   ├── setup/page.tsx               # 3-step caregiver setup + hand-off card
    │   └── patient/…                    # zero-text dose + verify routes (strict handoff loading)
    ├── components/                      # brand, shell menu/guide, setup, patient, handoff/HandoffSheet
    ├── lib/                             # api, localEngine, useHandoff, audio, haptics, similarity, demoData
    ├── public/                          # manifest, sw.js, icons, demo strips/audio, .nojekyll
    ├── tests/e2e/                       # Playwright: zero-text, handoff, fallback, PWA, fonts, color scans
    ├── playwright.config.ts             # starts backend with CUEDOSE_KEYLESS=1 for deterministic E2E
    └── scripts/
        ├── serve-out.mjs                # local static preview server
        ├── deploy-pages.mjs             # builds + force-pushes static export to gh-pages
        └── live-smoke.mjs               # live smoke test (backend mode by default; LIVE_STATIC=1 static)
```

---

## Quick start (local)

**Prerequisites:** Python 3.12+, Node.js 20+, npm. Optional: Vercel CLI for deployment.

### 1. Backend

**Windows (PowerShell)**

```powershell
cd backend
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
Copy-Item .env.example .env      # optional: add provider keys here
.\.venv\Scripts\python.exe -m uvicorn main:app --host 127.0.0.1 --port 8000 --reload
```

**macOS / Linux**

```bash
cd backend
python3.12 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env             # optional: add provider keys here
uvicorn main:app --host 127.0.0.1 --port 8000 --reload
```

- API: http://127.0.0.1:8000
- Interactive docs: http://127.0.0.1:8000/docs
- Health check: http://127.0.0.1:8000/api/health
- No keys needed: the keyless demo works out of the box.

### 2. Frontend

In a second terminal:

```powershell
cd frontend
npm ci
npm run dev
```

Open http://localhost:3000. On `localhost` with no `NEXT_PUBLIC_API_BASE_URL`, the frontend calls `http://127.0.0.1:8000` automatically and falls back to the browser engine if the backend is unreachable.

To point the dev server at a specific backend (e.g. the hosted API):

```powershell
$env:NEXT_PUBLIC_API_BASE_URL = "https://cuedose-api.vercel.app"
npm run dev
```

> **Note:** `NEXT_PUBLIC_API_BASE_URL` is inlined at build time. Restart `npm run dev` / rebuild after changing it.

### 3. Try it

1. Open `/setup` and upload a prescription photo, or tap **Use sample prescription** (sends `use_sample=true`).
2. Review/edit schedules, photograph the 3 strips (or sample photos), choose **Sample Voice**, and publish.
3. On the landing page or setup page, tap **Hand off to patient phone** and scan the QR with a second phone (or open the link in a second browser tab/incognito).
4. Open `/patient` to try the zero-text experience: dose cards, voice replay, and camera verification (allow camera access).

### 4. Production build & local preview

```powershell
cd frontend
$env:NEXT_PUBLIC_API_BASE_URL = "http://127.0.0.1:8000"   # optional; empty = keyless browser engine
npm run build
npm run preview
```

---

## Configuration & API keys

Copy `backend/.env.example` → `backend/.env` and fill in only what you need. `backend/.env` is gitignored — never commit real keys. `CUEDOSE_KEYLESS=1` forces all keys off even if `.env` has values (used by Playwright/CI).

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `GEMINI_API_KEY` | No | — | Gemini Vision: prescription extraction + live strip verification. Key only for Gemini. |
| `GEMINI_MODEL` | No | `gemini-3.1-flash-lite` | Primary vision model. `gemini-2.5-flash` is retired for new keys (HTTP 404). |
| `GEMINI_FALLBACK_MODELS` | No | `gemini-3.5-flash-lite` | Comma-separated fallback models tried on 429/5xx/404. |
| `GEMINI_TIMEOUT_S` / `GEMINI_TOTAL_TIMEOUT_S` | No | `14` / `32` | Per-model and total extraction bounds. |
| `VERIFY_TIMEOUT_S` | No | `12` | Strip verification request timeout. |
| `GEMINI_ENDPOINT` | No | `https://generativelanguage.googleapis.com/v1beta` | Override Gemini API base. |
| `ADAPTION_MODEL_ID` | No | — | Fine-tuned shorthand analyzer model. Both model id + key required. |
| `ADAPTION_API_KEY` | No | — | Adaption API key. |
| `ADAPTION_DATASET_ID` | No | — | Fine-tuning dataset id sent as `dataset_id` in inference payload. Project dataset: `82931fad-3c62-4483-98c8-127549e5f09f`. |
| `ADAPTION_API_BASE_URL` | No | `https://api.adaption.ai/v1` | Adaption base URL override. |
| `ADAPTION_TIMEOUT_S` | No | `20` | Analyzer request timeout. |
| `ELEVENLABS_API_KEY` | No | — | Instant Voice Cloning + TTS. |
| `ELEVENLABS_MODEL_ID` | No | `eleven_multilingual_v2` | TTS model. |
| `ELEVENLABS_SAMPLE_VOICE_ID` | No | auto | Premade voice for "Use Sample Voice"; if unset, first premade voice is used. |
| `ELEVENLABS_BASE_URL` / `ELEVENLABS_TIMEOUT_S` | No | ElevenLabs v1 / `45` | Overrides. |
| `CUEDOSE_CORS_ORIGINS` | No | `*` | Comma-separated allowed origins. |
| `CUEDOSE_DATA_DIR` | No | `backend/` | Where SQLite + `static/` live (Docker uses `/data`; Vercel uses `/tmp/cuedose-data`). |
| `CUEDOSE_KEYLESS` | No | off | `1` disables all provider keys for deterministic tests. |
| `BLOB_READ_WRITE_TOKEN` | No | auto on Vercel | Set automatically when a Vercel Blob store is connected; enables `BlobMirror`. |

### Provider notes

- **Gemini** — create an API key in Google AI Studio and set `GEMINI_API_KEY`. The extractor only transcribes; it is forbidden from producing schedule fields. Recovery order is `GEMINI_MODEL`, then each model in `GEMINI_FALLBACK_MODELS`; quick retry on 429/5xx/404; a slow/timeout call moves to the next model; the whole call is bounded by `GEMINI_TOTAL_TIMEOUT_S`. A blank/unreadable photo or a valid "no legible medications" response returns `422 rx_extraction_failed` immediately without retrying other models.
- **Adaption** — set both `ADAPTION_MODEL_ID` and `ADAPTION_API_KEY` (plus `ADAPTION_DATASET_ID`). Payload envelope and response unwrapping live in `backend/services/adaption_analyzer.py`. Any network/HTTP/contract failure falls back explicitly to `RuleAnalyzer` (`fallback_reason: adaption_…`). Adaption's host may be unreachable from some networks; the app then uses rules and labels it.
- **ElevenLabs** — set `ELEVENLABS_API_KEY`. Live family-voice cloning requires the FastAPI backend; pure static hosting plays the pre-cached spoken demo clips. Clone tests delete temporary voices afterwards. Demo seed uses committed spoken clips and does not spend TTS quota.
- **Secrets hygiene** — keys belong only in local `backend/.env` and the backend host's environment variables (e.g. Vercel production), never in frontend env vars, source control, or chat. Vercel sensitive env values are write-only; `vercel env pull` shows `[SENSITIVE]` for them.
- **Rotating a key on Vercel** (changing env requires a redeploy to take effect):

  ```powershell
  cd backend
  vercel env rm GEMINI_API_KEY production --yes --project cuedose-api
  vercel env add GEMINI_API_KEY production --value "<new-key>" --sensitive --project cuedose-api
  vercel deploy --prod --yes --project cuedose-api
  ```

---

## API reference

Local base URL: `http://127.0.0.1:8000` · Hosted base URL: `https://cuedose-api.vercel.app` · Docs: `/docs`

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/health` | Provider capability flags + model names (never exposes keys) |
| `POST` | `/api/rx/parse` | Multipart `file` (or form `use_sample=true`): extract → analyze → finalize, saves a **draft**; returns `{prescription_id, medications, analysis}`. Real-photo extraction failure → `422 rx_extraction_failed`. |
| `PATCH` | `/api/medications/{id}` | JSON `{schedule:{morning,noon,night}}`; edits draft schedule only |
| `POST` | `/api/strips/bind` | Multipart `file`, `medication_id`, `ring_color`, `chime_id`; saves strip + binding |
| `POST` | `/api/voice/clone` | Multipart `prescription_id`, `language` (`ta\|hi\|en`), `use_sample`, optional `sample`; ElevenLabs clone/stock voice or pre-cached spoken clips (`local_cue`) |
| `POST` | `/api/plan/activate` | JSON `{prescription_id}`; validates strips/schedules, ensures fresh audio, publishes atomically |
| `POST` | `/api/handoff/create` | JSON `{prescription_id}`; returns a 24h opaque hand-off token + expiry (only SHA-256 stored) |
| `GET` | `/api/plan/current` | Active published plan + strip/audio URLs + provider metadata; optional `?handoff=<token>` strict hand-off lookup (401/410 structured errors) |
| `POST` | `/api/demo/seed-or-reset` | Deterministic 1-tap demo reset (3 medicines, strips, pre-generated spoken audio); revokes hand-off tokens |
| `POST` | `/api/verify/strip` | Multipart `frame`, `expected_medication_id`; strict `{match, detected_medication_id, expected_medication_id}` |
| `GET` | `/static/...` | Strips and cached audio |

### Quick API calls

```powershell
# Health
curl.exe https://cuedose-api.vercel.app/api/health

# Deterministic sample prescription (never calls Gemini)
curl.exe -X POST -F "use_sample=true" https://cuedose-api.vercel.app/api/rx/parse

# Real prescription photo (requires GEMINI_API_KEY on the backend)
curl.exe -X POST -F "file=@C:\path\to\prescription.jpg;type=image/jpeg" https://cuedose-api.vercel.app/api/rx/parse

# Create a hand-off token for the current published/draft prescription
curl.exe -X POST -H "Content-Type: application/json" -d "{\"prescription_id\":\"demo-rx-001\"}" https://cuedose-api.vercel.app/api/handoff/create

# Fetch the plan with the hand-off token
curl.exe "https://cuedose-api.vercel.app/api/plan/current?handoff=<token>"
```

---

## Demo seed

| Medicine | Shorthand | Decoded schedule | Meal | Ring / chime |
|---|---|---|---|---|
| Telma 40 (Telmisartan 40 mg) | `OD AC` | morning 1 | before food | emerald / soft bell |
| Dolo 650 (Paracetamol 650 mg) | `0-1-0 PC` | noon 1 | after food | bronze / bright chime |
| Glycomet GP 1 (Metformin 500 mg + Glimepiride 1 mg) | `0-0-1/2 WF` | night 0.5 | with food | amber / deep gong |

Dose droplets support `0.5` (half-filled droplet), `1` and `2` (and sums such as `1.5`).

---

## Testing

Everything is deterministic and keyless: pytest fixtures set provider keys to `None`, and Playwright starts the backend with `CUEDOSE_KEYLESS=1`. Live keys in `backend/.env` never affect test results.

### Backend

```powershell
cd backend
.\.venv\Scripts\python.exe -m pytest -o addopts="" -q --disable-warnings
```

Current result: **61 passed** — contracts, pipeline order, partial Adaption fallback, per-line review flags, rule edge cases, seed/reset, draft/publish atomicity, strip match/mismatch, real photo strip assets, hand-off API (create/fetch/hash-only/invalid/expired/revoked/draft/archived/reset), Blob mirror (hydrate/persist/etag skip/remote clear/lazy media/head_blob fallback), Gemini fallback + empty-image handling + prompt hygiene, ElevenLabs clone/cache/invalidation/verification cleanup/sample-voice, and mocked provider HTTP payloads.

### Frontend

```powershell
cd frontend
npx tsc --noEmit
npm run lint
npm run build
npx playwright test
```

- Latest verified: `tsc` clean, lint clean, production build clean, **Playwright 20 passed, 1 skipped** (optional visual capture enabled with `CAPTURE_SCREENSHOTS=1`).
- The E2E suite covers Quick Launch, zero-text across every patient state, **no-overlap/no-scroll patient layout on short phones (320×568, 360×640, 375×667)**, all three real strip photos loading/verifying, half-droplet, voice replay, mismatch → retry → match, hamburger text/zero-text switch, install guide, Android `beforeinstallprompt`, iOS guide, PWA manifest/service worker, full setup with schedule toggle + strip binding + sample voice + publish, **landing and setup QR hand-off into a second browser context**, **invalid hand-off zero-text retry**, backend-unreachable browser fallback, self-hosted fonts, bronze-only colour scan, no-gradient scan, and export asset completeness.
- Playwright needs full Chromium (`channel: "chromium"`) for the fake microphone; install with `npx playwright install chromium`.

### Live smoke test

```powershell
cd frontend
# Backend-wired mode (default): QR hand-off on a second context, API calls, live Sample Voice
node scripts/live-smoke.mjs https://cuedose.vercel.app

# Static/keyless mode
$env:LIVE_STATIC = "1"
node scripts/live-smoke.mjs https://1rishlatte.github.io/cuedose/
```

- Backend mode checks the QR sheet, second-phone hand-off patient load, zero-text, verify mismatch → match, deterministic sample Rx, 3 strip binds, and live ElevenLabs Sample Voice (`provider === "elevenlabs"`), asserting zero 4xx/5xx API responses, console errors, page errors and failed requests. Latest run on Vercel: **32 checks passed**.
- Override API base with `LIVE_API_BASE`; default is `https://cuedose-api.vercel.app`.
- If local DNS blocks Chromium from one Vercel edge IP, pin a reachable edge for the smoke run only: `$env:LIVE_SMOKE_RESOLVE = "cuedose.vercel.app:216.198.79.67"`.
- Screenshots go to `frontend/test-results/live/`.

---

## Deployment

### 1. Backend → Vercel Python serverless + Blob (live setup)

Current production: project `cuedose-api` (scope `hope-0079`), URL https://cuedose-api.vercel.app, Blob store `cuedose-blob` (public, `iad1`) connected to the project.

**One-time setup from scratch**

```powershell
npm install -g vercel
vercel login
cd backend
vercel link --project cuedose-api
```

1. **Create/connect Blob storage** in the Vercel dashboard: Project `cuedose-api` → Storage → create a Blob store → connect it to the project. This injects `BLOB_READ_WRITE_TOKEN` into the project automatically.
2. **Set environment variables** for Production (values are secret; CLI prompts or `--value` works):

   ```powershell
   vercel env add GEMINI_API_KEY production --project cuedose-api
   vercel env add GEMINI_MODEL production --value "gemini-3.1-flash-lite" --project cuedose-api
   vercel env add ADAPTION_MODEL_ID production --project cuedose-api
   vercel env add ADAPTION_API_KEY production --project cuedose-api
   vercel env add ADAPTION_DATASET_ID production --value "82931fad-3c62-4483-98c8-127549e5f09f" --project cuedose-api
   vercel env add ELEVENLABS_API_KEY production --project cuedose-api
   vercel env add ELEVENLABS_MODEL_ID production --value "eleven_multilingual_v2" --project cuedose-api
   vercel env add CUEDOSE_DATA_DIR production --value "/tmp/cuedose-data" --project cuedose-api
   vercel env add CUEDOSE_CORS_ORIGINS production --value "*" --project cuedose-api
   ```

   Optional: `ADAPTION_API_BASE_URL`, `GEMINI_FALLBACK_MODELS`, `ELEVENLABS_SAMPLE_VOICE_ID`.

3. **Deploy** (also redeploy after any env change):

   ```powershell
   vercel deploy --prod --yes --project cuedose-api
   ```

4. **Verify**:

   ```powershell
   curl.exe https://cuedose-api.vercel.app/api/health
   curl.exe -X POST -F "use_sample=true" https://cuedose-api.vercel.app/api/rx/parse
   ```

**How serverless persistence works**

- Runtime SQLite + media live in `/tmp/cuedose-data` (writable, ephemeral).
- `BlobMirror` mirrors them to Blob at `cuedose/state/cuedose.db` and `cuedose/static/**`.
- Every API request refreshes the DB snapshot (etag-aware); `/static/*` and strip verification hydrate media lazily; mutations persist after the response is computed. Cold instances hydrate from Blob instead of starting empty. If Blob is unreachable, API requests fail with `503 storage_unavailable` rather than losing state.
- Local and Docker deployments ignore Blob sync unless `BLOB_READ_WRITE_TOKEN` is set.

### 2. Backend → Docker / any container host (alternative)

`backend/Dockerfile` packages FastAPI for Render, Railway, Fly.io, a VPS, etc.

```bash
cd backend
docker build -t cuedose-api .
docker run -p 8000:8000 --env-file .env -v cuedose-data:/data cuedose-api
```

- Mount a persistent disk at `/data`; the image already sets `CUEDOSE_DATA_DIR=/data` and listens on `$PORT` (default `8000`).
- Configure env vars from the table above; health check path `/api/health`.
- CORS defaults to `*`; restrict `CUEDOSE_CORS_ORIGINS` for production if desired.

### 3. Frontend → Vercel (live setup)

Project `cuedose` (scope `hope-0079`), URL https://cuedose.vercel.app. Production env has `NEXT_PUBLIC_API_BASE_URL=https://cuedose-api.vercel.app`.

```powershell
cd frontend
vercel env add NEXT_PUBLIC_API_BASE_URL production --value "https://cuedose-api.vercel.app" --project cuedose
vercel deploy --prod --yes --project cuedose
```

`NEXT_PUBLIC_API_BASE_URL` is baked into the static export at build time — redeploy after changing it. With it empty, the site runs the keyless browser engine (no QR hand-off, no live scanning/cloning).

### 4. Frontend → GitHub Pages (live setup)

GitHub Pages serves the `gh-pages` branch at https://1rishlatte.github.io/cuedose/ (base path `/cuedose`). Publish from `main`:

```powershell
cd frontend
$env:NEXT_PUBLIC_API_BASE_URL = "https://cuedose-api.vercel.app"
node scripts/deploy-pages.mjs
```

- The script builds the static export with `NEXT_PUBLIC_BASE_PATH=/cuedose` (default), stages `frontend/out` in a temp repo, and force-pushes `gh-pages`.
- Omit `NEXT_PUBLIC_API_BASE_URL` (or set it empty) to publish the purely static browser-engine build.
- Pages rebuilds asynchronously; wait for the new deployment before running the live smoke.
- `main` holds source; `gh-pages` holds only the exported site (deployment does not use GitHub Actions).

### 5. Demo assets

Regenerate committed strips/icons deterministically (Pillow + `lameenc`):

```powershell
cd backend
.\.venv\Scripts\python.exe scripts\generate_demo_assets.py
```

Existing spoken ElevenLabs clips are preserved by default; tones are only generated for missing clips (`--force-cues` overwrites with tones). No system FFmpeg is required.

Regenerate the 15 spoken demo clips with ElevenLabs (uses `ELEVENLABS_API_KEY` from `backend/.env`):

```powershell
.\.venv\Scripts\python.exe scripts\generate_elevenlabs_demo_audio.py
```

---

## Troubleshooting

| Symptom | Cause / fix |
|---|---|
| Every real scan returns the same 3 medicines | Fixed — previously a retired Gemini model (404) silently fell back to the demo fixture. Ensure `GEMINI_MODEL=gemini-3.1-flash-lite` and a valid `GEMINI_API_KEY`; real failures now return `422 rx_extraction_failed`. |
| Scan returns `422 rx_extraction_failed` | Blurry/dark/blank photo, or all Gemini models are overloaded/unavailable. Retake in good light with the full Rx visible, or use the sample prescription. Check backend logs for `rx_extraction_failed: gemini_http_…`. |
| `gemini_http_404: … no longer available to new users` | Configured model was retired; use `gemini-3.1-flash-lite` (fallback `gemini-3.5-flash-lite`). |
| No QR code / "Phone hand-off needs the CueDose backend" | The frontend was built without `NEXT_PUBLIC_API_BASE_URL`, or the backend is unreachable. Rebuild with the hosted API URL and redeploy. |
| Hand-off link shows "expired"/"revoked" | Hand-off tokens last 24 h; demo seed/reset revokes tokens. Generate a new QR from the caregiver phone. |
| Patient phone can't load the plan | The second phone needs network access to `cuedose-api.vercel.app`; the QR encodes the same origin the caregiver used, so use a reachable deployment URL (Vercel or Pages). |
| Strip binding feels slow | Mitigated — API hydration skips media downloads and only hydrates lazily for `/static` and verification. First request after a cold start also pays a Blob/DB fetch. |
| `503 storage_unavailable` from API | Blob refresh failed twice in a row (Vercel Blob outage or missing `BLOB_READ_WRITE_TOKEN`). Retry; check the Blob store connection and backend logs. |
| Env var change has no effect on Vercel | Redeploy after changing env vars. Sensitive vars read as `[SENSITIVE]` via `vercel env pull` — verify behavior via `/api/health` and a live request. |
| Adaption fallback in `analysis.fallback_reason` | Adaption host unreachable from the running network, or missing model/key. Rules still run and are labelled; no action needed for demos. |
| Live smoke can't reach Vercel from Chromium | Pin a reachable edge IP for the run: `LIVE_SMOKE_RESOLVE="cuedose.vercel.app:216.198.79.67"` (smoke only). |
| Playwright tests use fake/empty providers | Intentional: backend is started with `CUEDOSE_KEYLESS=1`, pytest uses `None` keys. |

---

## Design system

- **Colors:** Soft Black `#18181A` background, elevated `#222225` surfaces, Butter Cream `#F3E7CC` cards/typography. Bronze accents: light bronze `#D9A066` (text/icons on dark), fill bronze `#C98B55` (droplets, rings, icon), deep bronze `#8A5728` (on Butter Cream). Semantic Emerald `#22C55E` (correct strip) and Amber `#F59E0B` (wrong strip).
- **Typography:** **Host Grotesk** (variable 300–800) for headings/brand; **DM Sans** (variable 100–1000) for body/controls. Self-hosted via `next/font/local` from `frontend/app/fonts/` with OFL licenses — no runtime Google Fonts requests.
- **Radii:** rectangular buttons 10–16px (primary CTAs 14px, menu rows 16px, pills/chimes 10–12px); only true icon discs are circular.
- **Real pill photography:** demo strips are cropped from CC0 Wikimedia Commons photos (credits/crops in `backend/seed_assets/photos/CREDITS.md`). They are illustrative, not the named Indian brands; caregiver setup replaces them with photos of the patient's actual strips.
- **Zero gradients** — enforced by a Playwright static scan over source and compiled CSS; all surfaces, glows, overlays and artwork use flat fills, borders, rings, opacity and motion.
- **Mobile shell:** `max-w-md mx-auto min-h-[100dvh]`, safe-area insets, ≥56px touch targets, thumb-zone camera button, Framer Motion spring transitions.
- **Zero-text guardrail:** on `/patient` and `/patient/verify`, `document.body.innerText.trim()` is always `""`. Icons are inline SVG/Lucide with `aria-hidden`; patient images use `alt=""`; labels exist only as `aria-label`.
- **Navigation:** a single 56×56 hamburger button on every route owns the two-way Text/Zero-Text toggle and the Add-to-Home-Screen / install guide (Android `beforeinstallprompt`, iOS Share → Add to Home Screen glyphs).

---

## Medical disclaimer

CueDose is a demonstration project for prescription literacy. It is not a medical device and does not replace professional medical advice. Always confirm schedules and doses with the prescriber or a pharmacist.
