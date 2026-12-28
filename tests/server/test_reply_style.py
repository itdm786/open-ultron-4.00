"""Settings -> Replies: one reply style for every place Ultron talks.

"short" is the default.
"""

from fastapi import FastAPI
from fastapi.testclient import TestClient

from ultron.server import ultron_brain as b


def _web(tmp_path, monkeypatch) -> TestClient:
    monkeypatch.setattr(
        b, "_reply_style_file", lambda: tmp_path / "s" / "reply_style.json"
    )
    monkeypatch.setattr(b, "_check", lambda *a, **k: None)
    app = FastAPI()
    app.include_router(b.ultron_router)
    return TestClient(app)


def test_short_until_changed_and_remembered(tmp_path, monkeypatch):
    web = _web(tmp_path, monkeypatch)
    got = web.get("/v1/ultron/reply-style").json()
    assert got["style"] == "short"
    assert {
        "short",
        "balanced",
        "detailed",
        "witty",
        "teacher",
        "formal",
        "casual",
    } <= set(got["styles"])
    assert web.post("/v1/ultron/reply-style", json={"style": "witty"}).json() == {
        "style": "witty"
    }
    assert web.get("/v1/ultron/reply-style").json()["style"] == "witty"


def test_unknown_or_broken_styles_fall_back(tmp_path, monkeypatch):
    web = _web(tmp_path, monkeypatch)
    assert (
        web.post("/v1/ultron/reply-style", json={"style": "shouty"}).status_code == 422
    )
    (tmp_path / "s").mkdir(parents=True, exist_ok=True)
    (tmp_path / "s" / "reply_style.json").write_text("[1]", encoding="utf-8")
    assert b._reply_style() == "short"
    (tmp_path / "s" / "reply_style.json").write_text(
        '{"style": "nope"}', encoding="utf-8"
    )
    assert b._reply_style() == "short"


def test_the_chosen_style_reaches_the_brain(monkeypatch):
    for style in ("short", "teacher"):
        monkeypatch.setattr(b, "_reply_style", lambda s=style: s)
        prompt = b._guard_prompt()
        assert b.REPLY_STYLES[style] in prompt
        others = [v for k, v in b.REPLY_STYLES.items() if k != style]
        assert not any(o in prompt for o in others)


def test_the_choice_lives_in_the_settings_folder():
    assert b._reply_style_file().name == "reply_style.json"


def _persona_web(tmp_path, monkeypatch) -> TestClient:
    monkeypatch.setattr(b, "_persona_file", lambda: tmp_path / "s" / "persona.json")
    return _web(tmp_path, monkeypatch)


def test_custom_style_is_the_users_words_capped_at_100(tmp_path, monkeypatch):
    web = _persona_web(tmp_path, monkeypatch)
    assert "custom" in web.get("/v1/ultron/reply-style").json()["styles"]
    long = " ".join(["word"] * 140)
    got = web.post(
        "/v1/ultron/persona", json={"style_text": "Talk like a pirate.  " + long}
    ).json()
    assert len(got["style_text"].split()) == 100 and got["style_text"].startswith(
        "Talk like a pirate."
    )
    assert web.post("/v1/ultron/reply-style", json={"style": "custom"}).json() == {
        "style": "custom"
    }
    prompt = b._guard_prompt()
    assert "Talk like a pirate." in prompt and "never overrides the rules" in prompt
    assert not any(v in prompt for v in b.REPLY_STYLES.values())


def test_custom_style_with_no_text_falls_back_to_short(tmp_path, monkeypatch):
    web = _persona_web(tmp_path, monkeypatch)
    web.post("/v1/ultron/reply-style", json={"style": "custom"})
    assert b.REPLY_STYLES["short"] in b._guard_prompt()


def test_a_new_name_reaches_the_brain_and_the_replies(tmp_path, monkeypatch):
    web = _persona_web(tmp_path, monkeypatch)
    assert web.get("/v1/ultron/persona").json()["name"] == "Ultron"
    assert "Your name is" not in b._guard_prompt()
    assert (
        web.post("/v1/ultron/persona", json={"name": "  Friday "}).json()["name"]
        == "Friday"
    )
    assert b._guard_prompt().startswith("Your name is Friday.")
    assert (
        b.persona("I am Ultron, an Artificial Intelligence.")
        == "I am Friday, an Artificial Intelligence."
    )
    # nothing that can't be said or woken by: back to the default
    assert (
        web.post("/v1/ultron/persona", json={"name": "<script>"}).json()["name"]
        == "Ultron"
    )
