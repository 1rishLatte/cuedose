from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

import db
from tests.conftest import bind_all_strips, parse_sample, seed_strip_bytes

DEMO_IDS = ["med-telma-40", "med-dolo-650", "med-glycomet-gp1"]


def test_seed_strips_are_real_distinct_photo_assets(client: TestClient) -> None:
    """Demo strips are cropped CC0 pill photographs (not flat drawings) and stay distinguishable."""
    import io

    from PIL import Image

    from services.strip_verifier import local_similarity

    names = ["telma_40", "dolo_650", "glycomet_gp1"]
    images = []
    for name in names:
        data = seed_strip_bytes(name)
        # Photographic PNGs are substantially larger than the old flat-colour drawings.
        assert len(data) > 300_000, f"{name} looks too small to be a real photo asset ({len(data)} bytes)"
        image = Image.open(io.BytesIO(data)).convert("RGB")
        assert image.size == (1080, 720)
        images.append(image)
    for i in range(len(images)):
        for j in range(i + 1, len(images)):
            score = local_similarity(images[i], images[j])
            assert score < 0.75, f"{names[i]} vs {names[j]} similarity {score:.3f} is too close"


def test_handoff_tokens_enable_patient_phone_access_and_expire_cleanly(client: TestClient, settings) -> None:
    import hashlib
    from datetime import datetime, timedelta, timezone

    seed = client.post("/api/demo/seed-or-reset")
    assert seed.status_code == 200

    created = client.post("/api/handoff/create", json={"prescription_id": "demo-rx-001"})
    assert created.status_code == 200, created.text
    body = created.json()
    assert len(body["token"]) >= 24
    assert body["expires_in_seconds"] == 86400
    token = body["token"]

    # Only a hash is stored, never the raw hand-off token.
    with db.connection(settings.db_path) as conn:
        raw_rows = conn.execute("SELECT token_hash FROM handoff_tokens").fetchall()
    stored_hashes = {row["token_hash"] for row in raw_rows}
    assert hashlib.sha256(token.encode("utf-8")).hexdigest() in stored_hashes
    assert token not in stored_hashes

    # A second device can fetch the published plan using the hand-off token.
    fetched = client.get("/api/plan/current", params={"handoff": token})
    assert fetched.status_code == 200, fetched.text
    plan = fetched.json()
    assert plan["prescription_id"] == "demo-rx-001"
    assert plan["medications"][0]["strip_url"].startswith("/static/strips/")
    assert client.get(plan["medications"][0]["strip_url"]).status_code == 200
    assert client.get(plan["audio_urls"]["morning"]).status_code == 200

    # Invalid / blank tokens are rejected.
    for bad in ("definitely-not-a-token", ""):
        rejected = client.get("/api/plan/current", params={"handoff": bad})
        assert rejected.status_code == 401
        assert rejected.json()["detail"]["code"] == "invalid_handoff"

    # Expired and revoked tokens return explicit 410 codes.
    now = datetime.now(timezone.utc)
    expired_token = "expired-handoff-token"
    revoked_token = "revoked-handoff-token"
    with db.connection(settings.db_path) as conn:
        conn.execute(
            "INSERT INTO handoff_tokens (token_hash, prescription_id, created_at, expires_at) VALUES (?, 'demo-rx-001', ?, ?)",
            (
                hashlib.sha256(expired_token.encode()).hexdigest(),
                (now - timedelta(hours=2)).isoformat(timespec="seconds"),
                (now - timedelta(hours=1)).isoformat(timespec="seconds"),
            ),
        )
        conn.execute(
            "INSERT INTO handoff_tokens (token_hash, prescription_id, created_at, expires_at, revoked_at) VALUES (?, 'demo-rx-001', ?, ?, ?)",
            (
                hashlib.sha256(revoked_token.encode()).hexdigest(),
                now.isoformat(timespec="seconds"),
                (now + timedelta(hours=24)).isoformat(timespec="seconds"),
                now.isoformat(timespec="seconds"),
            ),
        )
    expired = client.get("/api/plan/current", params={"handoff": expired_token})
    assert expired.status_code == 410 and expired.json()["detail"]["code"] == "handoff_expired"
    revoked = client.get("/api/plan/current", params={"handoff": revoked_token})
    assert revoked.status_code == 410 and revoked.json()["detail"]["code"] == "handoff_revoked"

    # Drafts cannot be handed off until published.
    parsed = parse_sample(client)
    draft_id = parsed["prescription_id"]
    draft_handoff = client.post("/api/handoff/create", json={"prescription_id": draft_id})
    assert draft_handoff.status_code == 409
    assert draft_handoff.json()["detail"]["code"] == "not_published"

    # Publishing the new plan invalidates tokens for the archived plan;
    # a fresh token works for the newly published plan.
    bind_all_strips(client, parsed["medications"])
    assert client.post("/api/plan/activate", json={"prescription_id": draft_id}).status_code == 200
    archived = client.get("/api/plan/current", params={"handoff": token})
    assert archived.status_code == 410
    assert archived.json()["detail"]["code"] == "handoff_plan_archived"

    new_created = client.post("/api/handoff/create", json={"prescription_id": draft_id})
    assert new_created.status_code == 200, new_created.text
    new_token = new_created.json()["token"]
    new_plan = client.get("/api/plan/current", params={"handoff": new_token})
    assert new_plan.status_code == 200
    assert new_plan.json()["prescription_id"] == draft_id

    # Reset clears hand-off tokens too.
    client.post("/api/demo/seed-or-reset")
    cleared = client.get("/api/plan/current", params={"handoff": new_token})
    assert cleared.status_code == 401
    assert cleared.json()["detail"]["code"] == "invalid_handoff"


def test_health_reports_explicit_keyless_fallbacks(client: TestClient) -> None:
    response = client.get("/api/health")
    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "ok"
    assert body["providers"]["extractor"]["configured"] is False
    assert body["providers"]["extractor"]["fallback"] == "sample_fixture"
    assert body["providers"]["analyzer"]["configured"] is False
    assert body["providers"]["analyzer"]["fallback"] == "rules"
    assert body["providers"]["voice"]["configured"] is False
    assert body["providers"]["voice"]["fallback"] == "local_cue"


def test_plan_empty_then_seed_is_deterministic_and_assets_serve(client: TestClient) -> None:
    empty = client.get("/api/plan/current")
    assert empty.status_code == 404
    assert empty.json()["detail"]["code"] == "no_published_plan"

    first = client.post("/api/demo/seed-or-reset")
    assert first.status_code == 200, first.text
    plan = first.json()
    assert plan["prescription_id"] == "demo-rx-001"
    assert [m["id"] for m in plan["medications"]] == DEMO_IDS
    assert [m["name"] for m in plan["medications"]] == ["Telma 40", "Dolo 650", "Glycomet GP 1"]
    assert plan["medications"][0]["schedule"] == {"morning": 1.0, "noon": 0.0, "night": 0.0}
    assert plan["medications"][1]["schedule"] == {"morning": 0.0, "noon": 1.0, "night": 0.0}
    assert plan["medications"][2]["schedule"] == {"morning": 0.0, "noon": 0.0, "night": 0.5}
    assert plan["medications"][2]["dose_per_intake"] == 0.5
    assert plan["language"] == "en"
    assert plan["voice_provider"] == "local_cue"
    assert plan["analysis"]["extractor"] == "sample_fixture"
    assert plan["analysis"]["analyzer"] == "rules"
    assert plan["analysis"]["used_fallback"] is True
    assert all(m["strip_url"] for m in plan["medications"])
    assert all(m["ring_color"].startswith("#") for m in plan["medications"])

    # static media
    for med in plan["medications"]:
        strip = client.get(med["strip_url"])
        assert strip.status_code == 200
        assert strip.headers["content-type"].startswith("image/")
        assert strip.content[:8] == b"\x89PNG\r\n\x1a\n"
    for clip in ("morning", "noon", "night", "match_confirm", "mismatch_warn"):
        audio = client.get(plan["audio_urls"][clip])
        assert audio.status_code == 200
        assert audio.headers["content-type"] == "audio/mpeg"
        assert len(audio.content) > 1000

    second = client.post("/api/demo/seed-or-reset")
    assert second.status_code == 200
    assert second.json()["medications"] == plan["medications"]
    assert second.json()["audio_urls"] == plan["audio_urls"]

    current = client.get("/api/plan/current")
    assert current.status_code == 200
    assert current.json()["prescription_id"] == "demo-rx-001"


def test_keyless_rx_parse_strict_shape_and_draft_does_not_replace_published(client: TestClient) -> None:
    client.post("/api/demo/seed-or-reset")
    parsed = parse_sample(client)
    assert set(parsed.keys()) == {"prescription_id", "medications", "analysis"}
    assert len(parsed["medications"]) == 3
    for med in parsed["medications"]:
        assert set(med.keys()) == {
            "id",
            "name",
            "dose_per_intake",
            "schedule",
            "meal_timing",
            "safety_warning",
            "needs_review",
        }
        assert set(med["schedule"].keys()) == {"morning", "noon", "night"}
        assert med["needs_review"] is False
        assert med["safety_warning"]
    assert parsed["analysis"]["extractor"] == "sample_fixture"
    assert parsed["analysis"]["analyzer"] == "rules"
    assert parsed["analysis"]["used_fallback"] is True
    assert "gemini_not_configured" in parsed["analysis"]["fallback_reason"]
    assert "adaption_not_configured" in parsed["analysis"]["fallback_reason"]

    # Review the three shorthand-derived schedules.
    by_name = {m["name"]: m for m in parsed["medications"]}
    assert by_name["Telma 40"]["meal_timing"] == "before_food"
    assert by_name["Dolo 650"]["meal_timing"] == "after_food"
    assert by_name["Dolo 650"]["schedule"] == {"morning": 0.0, "noon": 1.0, "night": 0.0}
    assert by_name["Glycomet GP 1"]["schedule"] == {"morning": 0.0, "noon": 0.0, "night": 0.5}
    assert by_name["Glycomet GP 1"]["meal_timing"] == "with_food"
    assert "Paracetamol" in by_name["Dolo 650"]["safety_warning"]
    assert "Blood-pressure" in by_name["Telma 40"]["safety_warning"]

    # Draft edits must not leak into the published plan.
    current = client.get("/api/plan/current").json()
    assert current["prescription_id"] == "demo-rx-001"


def test_parse_without_file_is_allowed_in_keyless_mode(client: TestClient) -> None:
    response = client.post("/api/rx/parse")
    assert response.status_code == 200
    assert len(response.json()["medications"]) == 3


def test_configured_gemini_failure_returns_clear_error_not_sample_medicines(client: TestClient, app, settings) -> None:
    from services.gemini_extractor import ExtractionError

    class FailingGemini:
        provider = "gemini"
        model = "gemini-3.5-flash-lite"

        async def extract(self, image_bytes, mime_type=None):
            raise ExtractionError("gemini_http_404: model no longer available")

    original_extractor = app.state.pipeline.extractor
    settings.gemini_api_key = "test-gemini-key"
    app.state.pipeline.extractor = FailingGemini()
    try:
        response = client.post(
            "/api/rx/parse",
            files={"file": ("prescription.png", seed_strip_bytes("dolo_650"), "image/png")},
        )
        assert response.status_code == 422
        detail = response.json()["detail"]
        assert detail["code"] == "rx_extraction_failed"
        assert "Could not read this prescription photo" in detail["message"]
        # No draft with demo medicines was created, and no published plan exists.
        assert client.get("/api/plan/current").status_code == 404
    finally:
        app.state.pipeline.extractor = original_extractor
        settings.gemini_api_key = None


def test_use_sample_flag_is_deterministic_even_when_gemini_is_configured(
    client: TestClient, settings
) -> None:
    settings.gemini_api_key = "test-gemini-key"
    try:
        # A real photo is still required for the live path.
        no_file = client.post("/api/rx/parse")
        assert no_file.status_code == 422
        assert no_file.json()["detail"]["code"] == "file_required"
        # The explicit sample shortcut never touches Gemini/Adaption and never needs a photo.
        sample = client.post("/api/rx/parse", data={"use_sample": "true"})
        assert sample.status_code == 200, sample.text
        body = sample.json()
        assert len(body["medications"]) == 3
        assert body["analysis"]["extractor"] == "sample_fixture"
        assert body["analysis"]["analyzer"] == "rules"
        assert body["analysis"]["used_fallback"] is True
        assert body["medications"][2]["schedule"] == {"morning": 0.0, "noon": 0.0, "night": 0.5}
    finally:
        settings.gemini_api_key = None


def test_review_toggle_bind_voice_and_atomic_activate(client: TestClient) -> None:
    client.post("/api/demo/seed-or-reset")
    parsed = parse_sample(client)
    pid = parsed["prescription_id"]
    meds = parsed["medications"]

    # Toggling Dolo from noon to morning+night via PATCH.
    dolo = next(m for m in meds if m["name"] == "Dolo 650")
    patch = client.patch(
        f"/api/medications/{dolo['id']}",
        json={"schedule": {"morning": 1, "noon": 0, "night": 1}},
    )
    assert patch.status_code == 200, patch.text
    assert patch.json()["schedule"] == {"morning": 1.0, "noon": 0.0, "night": 1.0}
    assert patch.json()["dose_per_intake"] == 1.0
    assert patch.json()["needs_review"] is False

    # A zero schedule becomes needs_review and blocks activation later.
    zero = client.patch(
        f"/api/medications/{dolo['id']}",
        json={"schedule": {"morning": 0, "noon": 0, "night": 0}},
    )
    assert zero.json()["needs_review"] is True
    assert "Schedule unclear" in zero.json()["safety_warning"]
    restored = client.patch(
        f"/api/medications/{dolo['id']}",
        json={"schedule": {"morning": 1, "noon": 0, "night": 1}},
    )
    assert restored.json()["needs_review"] is False

    # Validation errors.
    assert client.patch(f"/api/medications/{dolo['id']}", json={"schedule": {"morning": 5, "noon": 0, "night": 0}}).status_code == 422
    assert client.patch("/api/medications/nope", json={"schedule": {"morning": 1, "noon": 0, "night": 0}}).status_code == 404
    bad_chime = client.post(
        "/api/strips/bind",
        data={"medication_id": meds[0]["id"], "ring_color": "#22C55E", "chime_id": "airhorn"},
        files={"file": ("strip.png", seed_strip_bytes(), "image/png")},
    )
    assert bad_chime.status_code == 422
    bad_color = client.post(
        "/api/strips/bind",
        data={"medication_id": meds[0]["id"], "ring_color": "green", "chime_id": "soft-bell"},
        files={"file": ("strip.png", seed_strip_bytes(), "image/png")},
    )
    assert bad_color.status_code == 422

    # Activation without strips -> structured conflict, still not published.
    no_strips = client.post("/api/plan/activate", json={"prescription_id": pid})
    assert no_strips.status_code == 409
    assert no_strips.json()["detail"]["code"] == "strip_not_bound"
    assert len(no_strips.json()["detail"]["medication_ids"]) == 3
    assert client.get("/api/plan/current").json()["prescription_id"] == "demo-rx-001"

    # Bind strips with chosen ring colors + chimes.
    bind_all_strips(client, meds)

    # Voice clone local fallback (Hindi) via sample shortcut.
    voice = client.post(
        "/api/voice/clone",
        data={"prescription_id": pid, "language": "hi", "use_sample": "true"},
    )
    assert voice.status_code == 200, voice.text
    vbody = voice.json()
    assert vbody["provider"] == "local_cue"
    assert vbody["language"] == "hi"
    assert "ELEVENLABS_API_KEY not configured" in vbody["fallback_reason"]
    assert client.get(vbody["audio_urls"]["morning"]).status_code == 200
    assert client.post(
        "/api/voice/clone", data={"prescription_id": pid, "language": "fr", "use_sample": "true"}
    ).status_code == 422

    # Activate atomically.
    activated = client.post("/api/plan/activate", json={"prescription_id": pid})
    assert activated.status_code == 200, activated.text
    plan = activated.json()
    assert plan["prescription_id"] == pid
    assert plan["language"] == "hi"
    assert plan["medications"][1]["schedule"] == {"morning": 1.0, "noon": 0.0, "night": 1.0}
    assert plan["medications"][0]["ring_color"] == "#22C55E"
    assert plan["medications"][0]["chime_id"] == "soft-bell"
    assert plan["medications"][1]["ring_color"] == "#C98B55"
    assert plan["medications"][1]["chime_id"] == "bright-chime"
    assert plan["voice_provider"] == "local_cue"

    current = client.get("/api/plan/current").json()
    assert current["prescription_id"] == pid
    assert current["audio_urls"] == plan["audio_urls"]

    # Published plans cannot be edited or re-bound.
    assert client.patch(
        f"/api/medications/{dolo['id']}", json={"schedule": {"morning": 1, "noon": 0, "night": 0}}
    ).status_code == 409
    assert client.post(
        "/api/strips/bind",
        data={"medication_id": meds[0]["id"], "ring_color": "#F3E7CC", "chime_id": "soft-bell"},
        files={"file": ("strip.png", seed_strip_bytes(), "image/png")},
    ).status_code == 409

    # Reset restores the deterministic demo.
    reset = client.post("/api/demo/seed-or-reset").json()
    assert reset["prescription_id"] == "demo-rx-001"
    assert client.get("/api/plan/current").json()["prescription_id"] == "demo-rx-001"


def test_voice_clone_accepts_recorded_sample_and_language_switch(client: TestClient) -> None:
    parsed = parse_sample(client)
    pid = parsed["prescription_id"]
    bind_all_strips(client, parsed["medications"])

    ta = client.post(
        "/api/voice/clone",
        data={"prescription_id": pid, "language": "ta"},
        files={"sample": ("voice.webm", b"fake-webm-audio-bytes" * 20, "audio/webm")},
    )
    assert ta.status_code == 200, ta.text
    body = ta.json()
    # No ElevenLabs key -> explicit local cue fallback, never a broken URL.
    assert body["provider"] == "local_cue"
    assert "ELEVENLABS_API_KEY" in body["fallback_reason"]
    assert client.get(body["audio_urls"]["night"]).status_code == 200

    en = client.post(
        "/api/voice/clone",
        data={"prescription_id": pid, "language": "en", "use_sample": "true"},
    ).json()
    assert en["language"] == "en"
    assert en["audio_urls"]["morning"] != body["audio_urls"]["morning"]
    assert client.get(en["audio_urls"]["morning"]).status_code == 200


def test_verify_strip_match_mismatch_and_errors(client: TestClient) -> None:
    client.post("/api/demo/seed-or-reset")

    # Same strip (re-encoded JPEG like a canvas frame) -> match.
    from PIL import Image
    import io

    image = Image.open(io.BytesIO(seed_strip_bytes("telma_40"))).convert("RGB").resize((960, 640))
    buffer = io.BytesIO()
    image.save(buffer, format="JPEG", quality=82)
    same = client.post(
        "/api/verify/strip",
        data={"expected_medication_id": "med-telma-40"},
        files={"frame": ("frame.jpg", buffer.getvalue(), "image/jpeg")},
    )
    assert same.status_code == 200
    assert same.json() == {
        "match": True,
        "detected_medication_id": "med-telma-40",
        "expected_medication_id": "med-telma-40",
    }

    wrong = client.post(
        "/api/verify/strip",
        data={"expected_medication_id": "med-telma-40"},
        files={"frame": ("frame.png", seed_strip_bytes("dolo_650"), "image/png")},
    )
    assert wrong.status_code == 200
    assert wrong.json()["match"] is False
    assert wrong.json()["expected_medication_id"] == "med-telma-40"
    assert wrong.json()["detected_medication_id"] == "med-dolo-650"
    assert set(wrong.json().keys()) == {"match", "detected_medication_id", "expected_medication_id"}

    unknown = client.post(
        "/api/verify/strip",
        data={"expected_medication_id": "nope"},
        files={"frame": ("frame.png", seed_strip_bytes(), "image/png")},
    )
    assert unknown.status_code == 404

    invalid = client.post(
        "/api/verify/strip",
        data={"expected_medication_id": "med-telma-40"},
        files={"frame": ("frame.png", b"not an image", "image/png")},
    )
    assert invalid.status_code == 400

    # A draft medicine with no bound strip returns a structured 409.
    draft = parse_sample(client)
    unbound = client.post(
        "/api/verify/strip",
        data={"expected_medication_id": draft["medications"][0]["id"]},
        files={"frame": ("frame.png", seed_strip_bytes(), "image/png")},
    )
    assert unbound.status_code == 409
    assert unbound.json()["detail"]["code"] == "strip_not_bound"


def test_activate_blocks_unresolved_medication(client: TestClient) -> None:
    parsed = parse_sample(client)
    pid = parsed["prescription_id"]
    meds = parsed["medications"]
    bind_all_strips(client, meds)
    client.patch(f"/api/medications/{meds[2]['id']}", json={"schedule": {"morning": 0, "noon": 0, "night": 0}})
    conflict = client.post("/api/plan/activate", json={"prescription_id": pid})
    assert conflict.status_code == 409
    assert conflict.json()["detail"]["code"] == "unresolved_medications"
    assert conflict.json()["detail"]["medication_ids"] == [meds[2]["id"]]


def test_seed_reset_uses_pregenerated_clips_without_calling_elevenlabs(client: TestClient, app, settings) -> None:
    settings.elevenlabs_api_key = "test-eleven-key"
    service = app.state.voice_service

    async def forbidden_tts(voice_id, text):
        raise AssertionError("seed/reset must not call ElevenLabs TTS")

    async def forbidden_clone(sample_bytes, sample_mime, prescription_id):
        raise AssertionError("seed/reset must not clone voices")

    service._tts = forbidden_tts  # type: ignore[method-assign]
    service._clone_voice = forbidden_clone  # type: ignore[method-assign]

    response = client.post("/api/demo/seed-or-reset")
    assert response.status_code == 200, response.text
    plan = response.json()
    assert plan["voice_provider"] == "local_cue"
    assert plan["language"] == "en"
    for clip in ("morning", "noon", "night", "match_confirm", "mismatch_warn"):
        audio = client.get(plan["audio_urls"][clip])
        assert audio.status_code == 200
        # Pre-generated spoken clips are far larger than the old synthesised tone cues.
        assert len(audio.content) > 50_000
    # Hindi + Tamil pre-generated runs are also installed for later language switches.
    assert (settings.static_dir / "audio").exists()


def test_recorded_sample_clones_even_when_seeded_cue_cache_exists(client: TestClient, app, settings) -> None:
    """Regression: demo seed caches local cue clips; uploading a recording must still clone via ElevenLabs."""
    settings.elevenlabs_api_key = "test-eleven-key"
    seed = client.post("/api/demo/seed-or-reset")
    assert seed.status_code == 200
    assert seed.json()["voice_provider"] == "local_cue"  # seeded cues exist for en/hi/ta

    service = app.state.voice_service
    calls = {"clone": 0, "tts": 0}

    async def fake_clone(sample_bytes, sample_mime, prescription_id):
        calls["clone"] += 1
        assert sample_bytes.startswith(b"RIFF")
        assert sample_mime == "audio/wav"
        return "voice_family_real"

    async def fake_tts(voice_id, text):
        calls["tts"] += 1
        assert voice_id == "voice_family_real"
        assert isinstance(text, str) and text
        return b"ID3" + b"\x00" * 2048 + text.encode("utf-8")[:64]

    service._clone_voice = fake_clone  # type: ignore[method-assign]
    service._tts = fake_tts  # type: ignore[method-assign]

    response = client.post(
        "/api/voice/clone",
        data={"prescription_id": "demo-rx-001", "language": "en"},
        files={"sample": ("voice.wav", b"RIFF" + b"\x00" * 5000, "audio/wav")},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["provider"] == "elevenlabs"
    assert body["cached"] is False
    assert body["fallback_reason"] is None
    assert calls == {"clone": 1, "tts": 5}
    audio = client.get(body["audio_urls"]["morning"])
    assert audio.status_code == 200
    assert audio.content.startswith(b"ID3")


def test_sample_voice_shortcut_uses_elevenlabs_stock_voice_when_key_configured(
    client: TestClient, app, settings
) -> None:
    settings.elevenlabs_api_key = "test-eleven-key"
    client.post("/api/demo/seed-or-reset")
    service = app.state.voice_service
    calls = {"resolve": 0, "tts": 0}

    async def fake_resolve():
        calls["resolve"] += 1
        return "stock_voice_1"

    async def fake_tts(voice_id, text):
        calls["tts"] += 1
        assert voice_id == "stock_voice_1"
        assert isinstance(text, str) and text
        return b"ID3" + b"\x00" * 2048 + text.encode("utf-8")[:64]

    service._resolve_sample_voice = fake_resolve  # type: ignore[method-assign]
    service._tts = fake_tts  # type: ignore[method-assign]

    first = client.post(
        "/api/voice/clone",
        data={"prescription_id": "demo-rx-001", "language": "hi", "use_sample": "true"},
    )
    assert first.status_code == 200, first.text
    body = first.json()
    assert body["provider"] == "elevenlabs"
    assert body["cached"] is False
    assert body["fallback_reason"] is None
    assert calls == {"resolve": 1, "tts": 5}

    second = client.post(
        "/api/voice/clone",
        data={"prescription_id": "demo-rx-001", "language": "hi", "use_sample": "true"},
    )
    assert second.status_code == 200
    body2 = second.json()
    assert body2["provider"] == "elevenlabs"
    assert body2["cached"] is True
    assert body2["audio_key"] == body["audio_key"]
    assert calls["tts"] == 5  # cached stock-voice clips reused


def test_elevenlabs_path_clones_once_caches_and_invalidates_on_edit(client: TestClient, app, settings) -> None:
    from config import Settings
    from services.voice_service import VoiceError

    # Rebuild the app with an ElevenLabs key and mocked HTTP methods so no network is hit.
    settings.elevenlabs_api_key = "test-eleven-key"
    parsed = parse_sample(client)
    pid = parsed["prescription_id"]
    meds = parsed["medications"]
    bind_all_strips(client, meds)

    service = app.state.voice_service
    calls = {"clone": 0, "tts": 0, "tts_fail": False}

    async def fake_clone(sample_bytes, sample_mime, prescription_id):
        calls["clone"] += 1
        assert sample_bytes == b"sample-audio" * 40
        return f"voice_abc{calls['clone']}"

    async def fake_tts(voice_id, text):
        calls["tts"] += 1
        assert voice_id in {"voice_abc1", "voice_abc2"}
        assert isinstance(text, str) and text
        if calls["tts_fail"]:
            raise VoiceError("elevenlabs_tts_http_500", code="tts_failed")
        return b"ID3" + b"\x00" * 2048 + text.encode("utf-8")[:64]

    service._clone_voice = fake_clone  # type: ignore[method-assign]
    service._tts = fake_tts  # type: ignore[method-assign]

    first = client.post(
        "/api/voice/clone",
        data={"prescription_id": pid, "language": "en"},
        files={"sample": ("voice.webm", b"sample-audio" * 40, "audio/webm")},
    )
    assert first.status_code == 200, first.text
    first_body = first.json()
    assert first_body["provider"] == "elevenlabs"
    assert first_body["cached"] is False
    assert first_body["fallback_reason"] is None
    assert calls == {"clone": 1, "tts": 5, "tts_fail": False}
    audio_path = settings.static_dir / "audio" / first_body["audio_key"] / "morning.mp3"
    assert audio_path.is_file()
    assert client.get(first_body["audio_urls"]["morning"]).status_code == 200

    # Same plan + language -> cache hit, no new clone or TTS.
    second = client.post(
        "/api/voice/clone", data={"prescription_id": pid, "language": "en", "use_sample": "false"}
    ).json()
    assert second["provider"] == "elevenlabs"
    assert second["cached"] is True
    assert second["audio_key"] == first_body["audio_key"]
    assert calls["clone"] == 1 and calls["tts"] == 5

    # Edit schedule -> new content key, TTS re-synthesizes, voice_id is reused (no new clone).
    dolo = next(m for m in meds if m["name"] == "Dolo 650")
    client.patch(f"/api/medications/{dolo['id']}", json={"schedule": {"morning": 0, "noon": 0, "night": 1}})
    third = client.post(
        "/api/voice/clone", data={"prescription_id": pid, "language": "en", "use_sample": "false"}
    ).json()
    assert third["provider"] == "elevenlabs"
    assert third["cached"] is False
    assert third["audio_key"] != first_body["audio_key"]
    assert calls["clone"] == 1 and calls["tts"] == 10

    # Activation reuses current audio, published plan points at the fresh key.
    activated = client.post("/api/plan/activate", json={"prescription_id": pid})
    assert activated.status_code == 200, activated.text
    assert activated.json()["audio_key"] == third["audio_key"]
    assert activated.json()["voice_provider"] == "elevenlabs"

    # API failure on TTS for a new draft -> explicit local cue fallback.
    calls["tts_fail"] = True
    draft = parse_sample(client)
    draft_pid = draft["prescription_id"]
    bind_all_strips(client, draft["medications"])
    fallback = client.post(
        "/api/voice/clone",
        data={"prescription_id": draft_pid, "language": "en"},
        files={"sample": ("voice.webm", b"sample-audio" * 40, "audio/webm")},
    )
    assert fallback.status_code == 200, fallback.text
    fbody = fallback.json()
    assert fbody["provider"] == "local_cue"
    assert "elevenlabs_tts_failed" in fbody["fallback_reason"]
    assert client.get(fbody["audio_urls"]["morning"]).status_code == 200
    activated_draft = client.post("/api/plan/activate", json={"prescription_id": draft_pid})
    assert activated_draft.status_code == 200
    assert activated_draft.json()["voice_provider"] == "local_cue"
    # Even after failure, the newly cloned voice id is remembered for a future retry.
    stored = db.get_prescription(settings.db_path, draft_pid)
    assert stored and stored["voice_id"] == "voice_abc2"
    assert calls["clone"] == 2
