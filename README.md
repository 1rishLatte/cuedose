# CueDose

**Right medicine. Right time. Shown, spoken, verified.**

CueDose is a mobile-first PWA + FastAPI backend for patients who cannot read prescriptions. A caregiver scans a handwritten Indian prescription, CueDose decodes shorthand (`OD`, `BD`, `TDS`, `HS`, `AC`, `PC`, `1-0-1`, `1/2-0-1/2`), binds each blister strip with a color ring + chime, and records a family voice. The patient then gets a **zero-text** screen (no words, numbers, punctuation, or visible alt text in the DOM) with strip photos, dose droplets, voice replay, and closed-loop camera verification.

It works immediately **without any API keys** using explicit, labelled fallbacks; adding provider keys later switches on Gemini, Adaption and ElevenLabs without code changes.

- **Live site (Vercel):** https://cuedose.vercel.app
- **Live site (GitHub Pages):** https://1rishlatte.github.io/cuedose/
- **Repository:** https://github.com/1rishLatte/cuedose
- **Backend keys file (local, gitignored):** `backend/.env` (copied from `backend/.env.example`; open in Notepad / any editor)

---

## Architecture

### Prescription pipeline (single source of truth per stage)

```text
Rx photo
  │
  ▼
[1] Gemini 2.5 Flash — extractor ONLY              backend/services/gemini_extractor.py
    image → rx-extract/v1 (structured raw shorthand tokens; no schedule fields allowed)
    keyless fallback: Sample Rx fixture (same schema, clearly labelled)
  │
  ▼
[2] Adaption analyzer (or deterministic rules)     backend/services/adaption_analyzer.py
    rx-extract/v1 JSON → rx-analysis/v1            backend/services/rule_analyzer.py
    (canonical dose, morning/noon/night, meal timing, unresolved flags, confidence)
  │
  ▼
[3] Deterministic finalizer                        backend/services/safety_rules.py
    schema guardrails + local safety table + needs_review flags → SQLite DRAFT
  │
  ▼  caregiver reviews/toggles → binds strips → records voice
[4] ElevenLabs — sole real voice provider          backend/services/voice_service.py
    finalized plan → localized scripts → content-addressed audio_key
    instant voice clone + sequential, rate-limit-safe eleven_multilingual_v2 TTS → cached MP3s
    "Use Sample Voice" → real ElevenLabs premade voice when keyed
    keyless/API-failure fallback: pre-cached SPOKEN ElevenLabs demo clips (labelled local_cue)
  │
  ▼
[5] POST /api/plan/activate (atomic publish) → GET /api/plan/current → zero-text patient PWA
```

Strip verification (`POST /api/verify/strip`) is a separate bounded Gemini Vision call; without a key it uses a labelled Pillow perceptual-similarity fallback.

### Reliability rules

- **Gemini cannot make schedule decisions.** Its output schema (`ExtractedLine`) forbids `morning/noon/night/dose_per_intake`.
- **One analyzer of record.** When `ADAPTION_MODEL_ID` + `ADAPTION_API_KEY` are configured Adaption is authoritative; invalid/missing lines fall back per-line to `RuleAnalyzer` and are flagged `needs_review`. With no Adaption configured, `RuleAnalyzer` (`rules-v1`) runs through the identical contract. Unclear shorthand (e.g. `SOS`) is never guessed into a schedule.
- **Draft vs published.** Parsing creates a draft; edits, strip binding and voice work never leak into `GET /api/plan/current` until `POST /api/plan/activate` publishes atomically.
- **Voice cache follows content.** `audio_key = hash(localized scripts + language + provider + voice_id + model + script_version)`. Editing a schedule invalidates stale audio automatically; re-synthesis reuses the stored ElevenLabs `voice_id` (no second recording). Voice samples are only kept in memory for the clone request.
- **ElevenLabs reliability fixes:** a newly uploaded recording always triggers a fresh clone and is never short-circuited by seeded/cached local-cue audio; `Use Sample Voice` synthesizes with a real premade ElevenLabs voice when a key is configured (`ELEVENLABS_SAMPLE_VOICE_ID` optional override); clones flagged `requires_verification` (samples matching protected Voice Library voices, or needing dashboard verification) are deleted and reported as `clone_requires_verification` instead of leaving an unusable voice; TTS runs sequentially with 0.4s gaps and 3-attempt backoff for HTTP 429/5xx (free/creator plans reject 5 simultaneous requests); `ensure_audio` upgrades a cached local-cue run to ElevenLabs when a cloned `voice_id` and key exist.
- **Fallbacks are never silent.** API responses carry `analysis.extractor`, `analysis.analyzer`, `analysis.used_fallback`, `analysis.fallback_reason`, and `voice_provider`.

### Why a browser fallback engine?

GitHub Pages only serves static files. The exported PWA (`frontend/`, `output: "export"`) therefore includes `frontend/lib/localEngine.ts`, which mirrors the keyless backend behaviour in the browser (same demo regimen, schedule editing, strip binding to localStorage, pre-cached spoken ElevenLabs demo clips, and the same perceptual strip matching). It is used automatically when no backend URL is configured or the backend is unreachable.

When you deploy the FastAPI backend and rebuild the PWA with `NEXT_PUBLIC_API_BASE_URL=https://your-backend.example.com` (see [Deploying](#deploying-github-pages--backend)), the live site talks to the backend; API keys then belong only in `backend/.env` (or your host's environment variables).

---

## Visual system

- Soft Black `#18181A` background, elevated `#222225` surfaces, Butter Cream `#F3E7CC` cards/typography
- **Bronze accent scheme** (replaced orange/coral brand accents): light bronze `#D9A066` for text/icons on dark surfaces, fill bronze `#C98B55` for dose droplets, strip rings and PWA icon, deep bronze `#8A5728` for bronze-on-Butter-Cream contrast. Semantic states keep Emerald `#22C55E` (correct strip) and Amber `#F59E0B` (wrong strip).
- **Typography:** **Host Grotesk** (variable, 300–800) for headings, brand wordmark and display labels; **DM Sans** (variable, 100–1000) for body, controls and patient text. Both are self-hosted via `next/font/local` from `frontend/app/fonts/` (OFL licenses included) — no runtime Google Fonts requests, works offline and on static hosts. Native Tamil/Hindi labels fall back to system script fonts.
- **Tighter modern-SaaS button radii:** rectangular buttons use 10–16px corners (primary CTAs 14px, menu rows 16px, pills/chimes 10–12px); only true icon discs (camera, ear, hamburger-slot tabs, ring swatches) stay circular.
- **Real pill photography:** demo strips are cropped from CC0 Wikimedia Commons pill/blister photos (credits and crop boxes in `backend/seed_assets/photos/CREDITS.md`). They are illustrative stock photos, not the named Indian brands; caregiver setup replaces them with real photos of the patient's strips.
- **Zero gradients** — enforced by a Playwright static scan across source and compiled CSS; all surfaces, glows/halos, overlays and artwork use flat fills, borders, rings, opacity and motion.
- Mobile-only shell (`max-w-md mx-auto min-h-[100dvh]`), safe-area insets, ≥56px touch targets, thumb-zone camera button, Framer Motion spring transitions.

### Navigation (hamburger menu)

A single 56×56 hamburger button owns both controls on every route:

- **Text Mode / Zero-Text Mode toggle** — two-way. Text → Zero-Text immediately hides the text shell and navigates to `/patient`; Zero-Text menu is icon-only and can switch back to the last Text Mode route (`/` or `/setup`).
- **Add to Home Screen / Install** — calls `beforeinstallprompt.prompt()` on Android Chrome when available; otherwise opens an icon-only visual install guide (iOS Share → Add to Home Screen glyphs).

### Zero-text guardrail

On `/patient` and `/patient/verify`, `document.body.innerText.trim()` is **always `""`** — idle, loading, menu open, install guide open, verifying, match, mismatch, and after returning to `/patient`. Verified by Playwright. Icons are inline SVG/Lucide SVGs with `aria-hidden`; every patient image has `alt=""`; labels exist only as `aria-label`.

---

## Repository layout

```text
.
├── backend/
│   ├── Dockerfile / .dockerignore       # container image for hosted backend + persistent /data disk
│   ├── main.py                          # FastAPI app factory + endpoints
│   ├── config.py / db.py / schemas.py   # env settings, SQLite, Pydantic contracts
│   ├── services/
│   │   ├── gemini_extractor.py          # Stage 1: image → rx-extract/v1
│   │   ├── adaption_analyzer.py         # Stage 2: Adaption HTTP adapter
│   │   ├── rule_analyzer.py             # Stage 2 fallback: deterministic rules-v1
│   │   ├── rx_parser.py                 # orchestrator + draft persistence
│   │   ├── safety_rules.py              # deterministic warnings + finalizer
│   │   ├── voice_scripts.py             # localized scripts + content hashing
│   │   ├── voice_service.py             # Stage 4: ElevenLabs clone/TTS + cache + spoken fallback
│   │   └── strip_verifier.py            # closed-loop verification
│   ├── scripts/
│   │   ├── generate_demo_assets.py      # photo crops, PWA icons, tone cues only when clips missing
│   │   └── generate_elevenlabs_demo_audio.py  # spoken demo clips (premade ElevenLabs voice)
│   ├── seed_assets/                     # strips/audio + photos/ (CC0 CREDITS) + audio/CREDITS.md
│   ├── tests/                           # pytest (49 tests; providers mocked, keyless paths live)
│   ├── requirements.txt / .env.example / pytest.ini
└── frontend/
    ├── app/                             # Next.js 14 App Router (static export)
    │   ├── fonts/                       # self-hosted HostGrotesk + DMSans variable woff2 + OFL licenses
    │   ├── page.tsx                     # Text Mode landing hub + Quick Launch
    │   ├── setup/page.tsx               # 3-step caregiver setup
    │   └── patient/…                    # zero-text dose + verify routes
    ├── components/                      # BrandMark, providers, shell menu/guide, setup, patient
    ├── lib/                             # api + localEngine, audio, haptics, similarity, demoData
    ├── public/                          # manifest, sw.js, icons, demo strips/audio, .nojekyll
    ├── tests/e2e/                       # Playwright: zero-text, flows, PWA, fonts, bronze & no-gradient scans
    ├── playwright.config.ts             # runs backend with CUEDOSE_KEYLESS=1 so .env keys never affect E2E
    └── scripts/
        ├── serve-out.mjs                # local static preview server
        ├── deploy-pages.mjs             # builds + force-pushes static export to gh-pages
        └── live-smoke.mjs               # 29-check live smoke test against the deployed URL
```

---

## API

Base URL: `http://127.0.0.1:8000` locally (interactive docs at `/docs`).

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/health` | Provider capability flags (never exposes keys) |
| `POST` | `/api/rx/parse` | multipart `file`: extract → analyze → finalize, saves a **draft**; returns `{prescription_id, medications, analysis}` |
| `PATCH` | `/api/medications/{id}` | JSON `{schedule:{morning,noon,night}}`; edits draft schedule only |
| `POST` | `/api/strips/bind` | multipart `file`, `medication_id`, `ring_color`, `chime_id`; saves strip + binding |
| `POST` | `/api/voice/clone` | multipart `prescription_id`, `language` (`ta|hi|en`), `use_sample`, optional `sample`; ElevenLabs clone/stock voice or pre-cached spoken demo clips (`local_cue`) |
| `POST` | `/api/plan/activate` | JSON `{prescription_id}`; validates strips/schedules, ensures fresh audio, publishes atomically |
| `GET` | `/api/plan/current` | active published plan + strip/audio URLs + provider metadata |
| `POST` | `/api/demo/seed-or-reset` | deterministic 1-tap demo reset (3 Indian medicines, strips, audio) |
| `POST` | `/api/verify/strip` | multipart `frame`, `expected_medication_id`; strict `{match, detected_medication_id, expected_medication_id}` |
| `GET` | `/static/...` | strips and cached audio |

### Demo seed

| Medicine | Shorthand | Decoded schedule | Meal | Ring / chime |
|---|---|---|---|---|
| Telma 40 (Telmisartan 40 mg) | `OD AC` | morning 1 | before food | emerald / soft bell |
| Dolo 650 (Paracetamol 650 mg) | `0-1-0 PC` | noon 1 | after food | bronze / bright chime |
| Glycomet GP 1 (Metformin 500 mg + Glimepiride 1 mg) | `0-0-1/2 WF` | night 0.5 | with food | amber / deep gong |

Dose droplets support `0.5` (half-filled droplet), `1` and `2` (and sums such as `1.5`).

---

## Adding API keys later

Copy `backend/.env.example` → `backend/.env` and set any of:

```dotenv
GEMINI_API_KEY=...            # Gemini 2.5 Flash: Rx extraction + live strip verification
ADAPTION_MODEL_ID=...         # fine-tuned shorthand analyzer
ADAPTION_API_KEY=...
ADAPTION_API_BASE_URL=https://api.adaption.ai/v1   # optional override
ELEVENLABS_API_KEY=...        # Instant Voice Cloning + eleven_multilingual_v2 TTS
ELEVENLABS_MODEL_ID=eleven_multilingual_v2
ELEVENLABS_SAMPLE_VOICE_ID=   # optional premade voice id for the Sample Voice shortcut
```

Notes:
- **Adaption API contract:** because no Adaption credentials/docs were available, the adapter follows a documented-in-code JSON envelope (`POST {base}/models/{model_id}/infer` with `{model, task, output_schema, input}`). The request builder and response unwrapping live in `backend/services/adaption_analyzer.py`; adjust those two functions if your Adaption endpoint differs.
- Automated tests force keyless mode (`CUEDOSE_KEYLESS=1` in `frontend/playwright.config.ts`, None keys in pytest fixtures) so live keys in `backend/.env` never make E2E non-deterministic or incur API calls. Normal backend runs still load and use `backend/.env` (verified: `{'extractor': True, 'analyzer': True, 'voice': True}`).
- Gemini / ElevenLabs paths are mock-tested (HTTP payloads, clone-once, cache hits, invalidation, failure fallback), and the ElevenLabs path was additionally validated live with the configured key in `backend/.env` (real clone + five ID3 MP3s, provider `elevenlabs`, no fallback). Live clone tests use a temporary voice that is deleted afterwards.
- Pre-cached fallback audio (`local_cue`) is **real spoken ElevenLabs demo speech** generated with a premade stock voice (`backend/seed_assets/audio/CREDITS.md`), not cloned speech and not tones. Live family-voice cloning requires the FastAPI backend with `ELEVENLABS_API_KEY`.
- Important deployment note: the static Vercel/Pages sites do not execute the Python backend, so they play the pre-cached spoken ElevenLabs demo clips. To clone a family voice on the live site, host `backend/` and build the PWA with `NEXT_PUBLIC_API_BASE_URL` pointing at it.

### Launching locally

```powershell
# Backend (Python 3.12)
cd backend
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m uvicorn main:app --host 127.0.0.1 --port 8000 --reload

# Frontend (separate terminal, Node 20+)
cd frontend
npm ci
npm run dev            # http://localhost:3000 (auto-targets backend on 127.0.0.1:8000)
```

On `localhost` the frontend automatically calls `http://127.0.0.1:8000`; if that backend is down it silently drops into the browser fallback engine. Build a static preview with `npm run build && npm run preview`.

### Asset generation

Committed demo strips/icons can be regenerated deterministically (Pillow + `lameenc`):

```powershell
cd backend
.\.venv\Scripts\python.exe scripts\generate_demo_assets.py
```

This rewrites the photo-cropped strips, `frontend/public/demo/strips`, `frontend/public/icons`, and copies existing audio. Existing spoken ElevenLabs clips are preserved by default; tone cues are only generated for missing clips (or pass `--force-cues` to overwrite with tones). No system FFmpeg is needed.

To regenerate the 15 spoken demo clips with ElevenLabs (uses `ELEVENLABS_API_KEY` from `backend/.env`):

```powershell
.\.venv\Scripts\python.exe scripts\generate_elevenlabs_demo_audio.py
```

---

## Verification

```powershell
# Backend
cd backend
.\.venv\Scripts\python.exe -m pytest -q

# Frontend
cd frontend
npx tsc --noEmit
npm run lint
npm run build
npx playwright test
```

- `pytest`: **49 passed** — contracts, pipeline order, partial Adaption fallback, rule edge cases, seed/reset, draft/publish atomicity, strip match/mismatch, real photo strip assets (1080×720, >300 KB, cross-photo similarity <0.75), mock ElevenLabs clone/cache/invalidation/failure, **recorded-sample clone bypassing seeded cue cache**, **Sample Voice using a real ElevenLabs stock voice**, **verification-required clone cleanup/reporting**, and mocked Gemini/Adaption HTTP payloads.
- Playwright: **17 passed, 1 skipped** (optional visual capture, enabled with `CAPTURE_SCREENSHOTS=1`) — Quick Launch, zero-text across all states, all three real pill-photo strips loading (1080×720) and verifying end-to-end, half-droplet, voice replay, corner-triggered mismatch → retry → match, two-way hamburger mode switch, zero-text menu/install guide, Android `beforeinstallprompt`, iOS guide, PWA manifest/icons/service worker, full 3-step setup with schedule toggle + strip binding + Sample Voice + publish, microphone recording with countdown ring + waveform (Chromium fake mic), full browser fallback when backend is unreachable, **Host Grotesk/DM Sans typography + self-hosted font checks**, **bronze-only/no-coral token & compiled-CSS scan**, no-gradient scan, and exported asset completeness.
- Live smoke: **29 checks passed** on both https://cuedose.vercel.app and https://1rishlatte.github.io/cuedose/ (includes live computed-font check, bronze accent color `rgb(217, 160, 102)`, and 1080×720 real pill-photo load check).

### Deploying (GitHub Pages + backend)

**Vercel (live now):** https://cuedose.vercel.app — project `cuedose` (scope `hope-0079`, framework preset Next.js, CLI deploy from `frontend/`). After frontend changes:

```powershell
cd frontend
vercel deploy --prod --yes --project cuedose
```

This builds the same static PWA on Vercel's builder with an empty base path, so it runs the keyless browser engine and plays the pre-cached spoken ElevenLabs demo clips. To point the Vercel site at a hosted backend for live family-voice cloning, add `NEXT_PUBLIC_API_BASE_URL=https://your-backend.example.com` to the Vercel project's Production environment variables and redeploy. Keys belong on the backend host (or in local `backend/.env` when running the backend locally), never in the frontend project.

**GitHub Pages:** configured with source `gh-pages` branch (`/`), serving https://1rishlatte.github.io/cuedose/. After frontend changes, publish a new build from `frontend/`:

```powershell
node scripts/deploy-pages.mjs
```

The script runs the static export with `NEXT_PUBLIC_BASE_PATH=/cuedose`, stages `frontend/out` in a temporary repo, and force-pushes the `gh-pages` branch. Set `NEXT_PUBLIC_API_BASE_URL=https://your-backend.example.com` in the environment to build against a live backend instead of the keyless browser engine. The GitHub CLI token available during this build lacked the `workflow` scope, so deployment uses the `gh-pages` branch instead of an Actions workflow; `main` holds the source and `gh-pages` holds only the exported site.

**Backend (when API keys are ready):** `backend/Dockerfile` packages the FastAPI app for any container host (Render, Railway, Fly.io, etc.). Configure it with:

- Environment variables from `backend/.env.example` (`GEMINI_API_KEY`, `ADAPTION_MODEL_ID`, `ADAPTION_API_KEY`, `ELEVENLABS_API_KEY`, optional `ADAPTION_API_BASE_URL`).
- A persistent disk mounted at `/data` (`CUEDOSE_DATA_DIR=/data` keeps `cuedose.db`, uploaded strips and cached MP3s across restarts).
- Health check path `/api/health`; the app listens on `$PORT` (default `8000`).

Then rebuild the PWA with `NEXT_PUBLIC_API_BASE_URL=https://your-backend.example.com` and `node scripts/deploy-pages.mjs`; CORS is already open (`CUEDOSE_CORS_ORIGINS=*`) for the Pages origin and mobile tunnels.

### Live verification

```powershell
cd frontend
node scripts/live-smoke.mjs          # defaults to https://1rishlatte.github.io/cuedose/
```

The live smoke exercises a deployed site in mobile Chromium (defaults to GitHub Pages; pass `https://cuedose.vercel.app` to test Vercel): manifest/icons/service worker, landing, Quick Launch, all three slots (including the 0.5 half-droplet), voice replay, zero-text menu, camera verify with mismatch → retry → match, full 3-step static setup, localStorage publish, and asserts zero backend/API calls, zero page errors, zero console errors and zero failed requests. Screenshots are written to `frontend/test-results/live/`.

If a local network blocks Chromium from one Vercel edge IP, set `LIVE_SMOKE_RESOLVE="cuedose.vercel.app:216.198.79.67"` (any reachable Vercel edge IP for that hostname) for the smoke run only; normal browsers and `curl` are unaffected.

---

## Medical disclaimer

CueDose is a demonstration project for prescription literacy. It is not a medical device and does not replace professional medical advice. Always confirm schedules and doses with the prescriber or a pharmacist.
