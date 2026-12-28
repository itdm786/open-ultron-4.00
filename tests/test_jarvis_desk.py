"""JARVIS Desktop regressions. Use disposable storage, no network providers."""

import json
import socket
import threading
import time

import httpx
import pytest
from fastapi.testclient import TestClient

from ultron import owner_lock
from ultron.connectors import bundled_oauth, daybook, github_auth, google_auth, oauth
from ultron.connectors.account_hub import AccountHub
from ultron.desk_app import create_desk
from ultron.server import desk, ultron_safety
from ultron.server import desk_engines as eng

API = "/v1/ultron/desk/"
A = "/v1/ultron/accounts"
ORIGIN = "http://127.0.0.1:8851"


@pytest.fixture
def ui(monkeypatch, tmp_path):
    root = tmp_path / "connectors"
    monkeypatch.setenv("OPENJARVIS_HOME", str(tmp_path))
    monkeypatch.delenv("JARVIS_HERMES_KEY", raising=False)
    monkeypatch.delenv("OPENJARVIS_GITHUB_CLIENT_ID", raising=False)
    monkeypatch.setattr(eng, "hermes", eng.Hermes())
    monkeypatch.setattr(desk, "next_welcome", 0)
    monkeypatch.setattr(ultron_safety, "DB_PATH", tmp_path / "test.db")
    monkeypatch.setattr(owner_lock, "KEY", tmp_path / "owner.key")
    monkeypatch.setattr(oauth, "_CONNECTORS_DIR", root)
    monkeypatch.setattr(github_auth, "_TOKEN_PATH", root / "github.json")
    monkeypatch.setattr(github_auth, "_CLIENT_ID_PATH", root / "github_oauth.json")
    monkeypatch.setattr(bundled_oauth, "bundled_client_credentials", lambda name: None)
    with TestClient(
        create_desk(8851, "window"),
        base_url=ORIGIN,
        client=("127.0.0.1", 31234),
        headers={"x-ultron-desk": "window", "origin": ORIGIN},
    ) as c:
        yield c


def test_local_and_owner(ui):
    assert (
        ui.get(API + "overview", headers={"x-ultron-desk": "wrong"}).status_code == 401
    )
    for headers in [
        {"origin": "https://example.org"},
        {"host": "example.org"},
        {"x-forwarded-for": "192.0.2.2"},
        {"sec-fetch-site": "cross-site"},
    ]:
        assert ui.get(A, headers=headers).status_code == 403
    assert ui.get("/v1/ultron/apps").status_code == 404
    assert ui.get("/openapi.json").status_code == 404
    assert ui.get("/desk").status_code == 200
    assert "javascript" in ui.get("/ui/desk.js").headers["content-type"]
    key = owner_lock.enable()
    for path in (A, API + "overview"):
        assert ui.get(path).status_code == 403
        assert ui.get(path, headers={"x-ultron-owner": key}).status_code == 200


def test_local_shortcuts_without_model_or_accounts(ui, monkeypatch):
    def offline(*a, **kw):
        pytest.fail("Unexpected model/network call")

    monkeypatch.setattr(eng, "chat", offline)
    monkeypatch.setattr(daybook, "_get", offline)

    def ask(q):
        return ui.post(API + "ask", json={"text": q}).json()

    assert "باقي ليك 4 طلب" in ask("يا جارفيس، عندي ١٢ طلب والهدف ١٦")["text"]
    assert "حققت" in ask("عندي ١٣ طلب وهدفي ١٣")["text"]
    assert "تجاوزت" in ask("عندي ٢٢ طلب والتارجت ١٦")["text"]
    assert ask("افتح الحاسبة")["app"] == "calculator"
    assert all(s["status"] == "disconnected" for s in ask("ملخص اليوم")["sections"])
    assert "حفظت" in ask("احفظ رقم المكتب ٧")["text"]
    assert "المكتب ٧" in ask("ملاحظاتي")["text"]
    assert "ضبطت" in ask("ذكّرني بعد ١٥ دقيقة بمراجعة الجدول")["text"]
    assert "ضبطت" in ask("ذكرني بكرة 08:30 بالاجتماع")["text"]
    assert "لسه" in ask("ذكرني الخميس")["text"]
    assert (
        ui.post(API + "ask", json={"text": "ذكرني اليوم 25:70 بالموعد"}).status_code
        == 422
    )
    rows = ui.get(API + "overview").json()["items"]
    assert len(rows) == 3
    assert any(i["due"] and abs(i["due"] - time.time() - 900) < 5 for i in rows)
    for item in rows:
        body = {"id": item["id"]}
        assert ui.post(API + "remove", json=body).status_code == 200
        assert ui.post(API + "remove", json=body).status_code == 404
    assert ui.get(API + "overview").json()["items"] == []


def test_invalid_input_and_shortcut_boundaries(ui):
    for body in [
        {"kind": "reminder", "text": "x", "due": 1},
        {"kind": "note", "text": "  "},
        {"kind": "note", "text": "sk-" + "a" * 32},
        {"kind": "note", "text": "a" * 401},
    ]:
        r = ui.post(API + "items", json=body)
        assert r.status_code == 422 and "sk-" not in r.text
    assert ui.post(API + "profile", json={"routine": ["unknown"]}).status_code == 422
    assert (
        ui.post(API + "launch", json={"app": "calc.exe", "confirmed": True}).status_code
        == 422
    )
    assert ui.post(API + "welcome", json={}).status_code == 422
    assert ui.post(API + "launch", json={"app": "calculator"}).status_code == 422


def test_clap_routine_once(ui, monkeypatch):
    calls = []
    monkeypatch.setattr(desk, "open_app", lambda name: calls.append(name) or True)
    conf = {
        "name": "نورا",
        "routine": ["github", "cursor", "github"],
        "sensitivity": "high",
    }
    assert ui.post(API + "profile", json=conf).status_code == 200 and not calls
    assert "نورا" in ui.post(API + "welcome", json={"confirmed": True}).json()["text"]
    assert ui.post(API + "welcome", json={"confirmed": True}).status_code == 429
    assert calls == ["github", "cursor"]


def test_setup_google_github(ui, monkeypatch):
    assert len(ui.get(A).json()["services"]) == 11
    for service in ("google", "github"):
        result = ui.post(
            A + "/client-credentials",
            json={
                "service_id": service,
                "client_id": "sample-client",
                "client_secret": "private-value",
            },
        )
        assert result.status_code == 200 and "private-value" not in result.text
        item = next(s for s in result.json()["services"] if s["id"] == service)
        assert not item["setup_needed"] and not item["connected"]
    assert github_auth.resolve_client_id() == "sample-client"
    monkeypatch.setattr(
        oauth, "connect_google_account", lambda permission: "demo@example.org"
    )
    assert (
        ui.post(
            A + "/connect", json={"service_id": "google", "permission": "read"}
        ).status_code
        == 200
    )
    assert daybook.connected("google")
    assert ui.post(A + "/disconnect", json={"service_id": "google"}).status_code == 200
    assert (
        not daybook.connected("google")
        and not (oauth._CONNECTORS_DIR / "google.json").exists()
    )


def test_sections_and_check(ui, tmp_path, monkeypatch):
    hub = AccountHub.load(tmp_path / "accounts.json")
    hub.connect("google", "me", "read")
    hub.connect("github", "user", "read")
    oauth.save_tokens(str(github_auth._TOKEN_PATH), {"token": "private-test-token"})

    def get(token, url, params):
        if url.endswith("/INBOX"):
            return {"messagesUnread": 6}
        if url.endswith("/messages"):
            return {"messages": [{"id": "abc"}]}
        if url.endswith("/abc"):
            return {
                "payload": {
                    "headers": [
                        {"name": "Subject", "value": "موعد\u202e عاجل"},
                        {"name": "From", "value": "زميل"},
                    ]
                }
            }
        if url.endswith("/events"):
            return {"items": [{"start": {"date": "2026-12-27"}, "summary": "غداء"}]}
        if url.endswith("/files"):
            return {"files": [{"name": "sheet", "modifiedTime": "2026-12-25"}]}
        assert (
            url == "https://api.github.com/notifications"
            and token == "private-test-token"
        )
        return [
            {"subject": {"title": "issue"}, "repository": {"full_name": "org/project"}}
        ]

    monkeypatch.setattr(daybook, "_get", get)
    res = ui.post(API + "ask", json={"text": "ملخص اليوم"})
    assert "private-test-token" not in res.text and "\u202e" not in res.text
    inbox, calendar, files, github = res.json()["sections"]
    assert inbox["total"] == 6 and inbox["items"][0]["title"] == "موعد عاجل"
    assert calendar["items"][0]["title"] == "غداء"
    assert files["items"][0]["title"] == "sheet"
    assert github["items"][0]["detail"] == "org/project"
    assert ui.post(API + "check", json={"service": "google"}).json() == {
        "calendar": "ok",
        "drive": "ok",
        "inbox": "ok",
    }
    assert ui.post(A + "/disconnect", json={"service_id": "github"}).status_code == 200
    assert not github_auth._TOKEN_PATH.exists() and not daybook.connected("github")


def test_expiry_retry_once_revoked_and_offline(ui, monkeypatch, tmp_path):
    AccountHub.load(tmp_path / "accounts.json").connect("google", "test", "read")
    file = str(oauth._CONNECTORS_DIR / "google.json")
    oauth.save_tokens(file, {"access_token": "old"})
    calls = []

    def refresh(path):
        calls.append(path)
        oauth.save_tokens(path, {"access_token": "new"})
        return "new"

    def get(token, url, params):
        if token == "new":
            return {"files": []}
        httpx.Response(401, request=httpx.Request("GET", url)).raise_for_status()

    monkeypatch.setattr(daybook, "_get", get)
    monkeypatch.setattr(google_auth, "refresh_access_token", refresh)
    assert daybook.section("drive")["status"] == "ok" and calls == [file]

    def blocked(*a):
        httpx.Response(
            403, request=httpx.Request("GET", "https://example.org")
        ).raise_for_status()

    monkeypatch.setattr(daybook, "_get", blocked)
    assert daybook.section("drive")["status"] == "reauth" and calls == [file]

    def timeout(*a):
        raise httpx.ReadTimeout("offline")

    monkeypatch.setattr(daybook, "_get", timeout)
    assert daybook.section("drive")["status"] == "unavailable"


@pytest.mark.parametrize("deny", [True, False])
def test_callback_real_loopback(monkeypatch, deny):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    codes = []

    def respond():
        with httpx.Client(trust_env=False) as c:
            for path in [
                "/other?code=x&state=valid",
                "/callback?code=x&state=wrong",
                "/callback?state=valid&"
                + ("error=access_denied" if deny else "code=ok"),
            ]:
                codes.append(c.get(f"http://127.0.0.1:{port}" + path).status_code)

    t = threading.Thread(target=respond, daemon=True)
    monkeypatch.setattr(oauth, "open_browser", lambda url: t.start())

    def wait():
        return oauth._wait_for_callback_code(
            port=port, timeout=4, state="valid", auth_url="https://example.org"
        )

    if deny:
        with pytest.raises(RuntimeError, match="denied"):
            wait()
    else:
        assert wait() == "ok"
    t.join(3)
    assert codes == [400, 400, 400 if deny else 200]


def test_callback_timeout(monkeypatch):
    monkeypatch.setattr(oauth, "open_browser", lambda url: None)
    with pytest.raises(RuntimeError, match="timed out"):
        oauth._wait_for_callback_code(
            port=0, timeout=0.05, state="valid", auth_url="https://example.org"
        )


def test_github_cancel_during_user_fetch(ui, monkeypatch):
    monkeypatch.setattr(github_auth, "resolve_client_id", lambda: "sample-client")
    monkeypatch.setattr(
        github_auth,
        "_post_json",
        lambda *a: {
            "device_code": "private",
            "user_code": "ABCD-1234",
            "expires_in": 90,
            "interval": 1,
            "verification_uri": "https://github.com/login/device",
        },
    )
    pending = github_auth.start_github_sign_in("read")["pending_id"]
    monkeypatch.setattr(github_auth, "_post_json", lambda *a: {"access_token": "fake"})

    def cancel(token):
        github_auth.cancel_github_sign_in(pending)
        return "user"

    monkeypatch.setattr(github_auth, "_fetch_login", cancel)
    with pytest.raises(github_auth.GitHubAuthError, match="cancelled"):
        github_auth.complete_github_sign_in(pending)
    assert not github_auth._TOKEN_PATH.exists()


def test_vault_keeps_contents_private(ui, monkeypatch, tmp_path):
    from ultron.core import config

    monkeypatch.setattr(config, "DEFAULT_CONFIG_DIR", tmp_path)
    folder = tmp_path / "vault"
    folder.mkdir()
    note = folder / "اجتماع.md"
    note.write_text("body stays local")
    linked = ui.post(
        A + "/obsidian/connect", json={"vault_path": str(folder), "permission": "read"}
    )
    assert linked.status_code == 200
    assert ui.post(API + "check", json={"service": "obsidian"}).json() == {
        "obsidian": "ok"
    }
    res = ui.post(API + "ask", json={"text": "Obsidian"})
    assert "اجتماع.md" in res.text and "body stays local" not in res.text
    assert (
        ui.post(A + "/disconnect", json={"service_id": "obsidian"}).status_code == 200
    )
    assert note.is_file() and daybook.section("obsidian")["status"] == "disconnected"


def test_hermes_job_and_boundaries(ui, monkeypatch):
    key = "only-for-test"

    def handler(req):
        assert req.headers["authorization"] == "Bearer " + key
        assert req.url.host == "127.0.0.1" and req.url.port == 8642
        path = req.url.path
        if path == "/v1/models":
            return httpx.Response(200, json={"data": []})
        if path == "/v1/runs":
            assert req.headers["idempotency-key"]
            assert set(json.loads(req.content)) == {
                "session_id",
                "instructions",
                "input",
            }
            return httpx.Response(200, json={"run_id": "job_1"})
        if path == "/v1/runs/job_1":
            return httpx.Response(
                200, json={"pending_controls": [{"token": "private"}]}
            )
        assert path == "/v1/runs/job_1/stop"
        return httpx.Response(200, json={"status": "cancelled"})

    monkeypatch.setattr(
        eng, "client", lambda *a: httpx.Client(transport=httpx.MockTransport(handler))
    )

    def post(path, body):
        return ui.post(API + "hermes/" + path, json=body)

    task = {"session": "a" * 32, "text": "draft"}
    assert post("start", task).status_code == 422
    task["confirmed"] = True
    assert post("start", task).status_code == 409
    assert post("connect", {"key": key}).json() == {"configured": True}
    r = post("start", task)
    assert "job_1" not in r.text and key not in r.text
    assert post("start", task).status_code == 409
    job = r.json()
    assert post("status", job).json() == {"status": "waiting", "done": False}
    assert post("connect", {"key": ""}).status_code == 409
    assert post("status", {**job, "stop": True}).json()["status"] == "cancelled"
    assert post("status", job).status_code == 404
    assert post("connect", {"key": ""}).json() == {"configured": False}


def test_validate_stream_and_cloud_alias(ui, monkeypatch):
    model = eng.CHOICES[0]

    def handler(req):
        if req.url.path == "/api/tags":
            return httpx.Response(
                200,
                json={
                    "models": [{"name": "x-cloud"}, {"name": model}, {"name": "alias"}]
                },
            )
        data = json.loads(req.content)
        if req.url.path == "/api/show":
            return httpx.Response(
                200, json={"remote_host": "cloud"} if data["model"] == "alias" else {}
            )
        assert req.url.path == "/api/chat" and data["stream"] and not data["think"]
        return httpx.Response(
            200,
            text='{"message":{"content":"افتح "}}\n{"message":{"content":"الحاسبة"},"done":true}\n',
        )

    monkeypatch.setattr(
        eng, "client", lambda *a: httpx.Client(transport=httpx.MockTransport(handler))
    )
    assert eng.models()["models"] == [model, "alias"]
    assert "error" in json.loads(next(eng.chat("hello", "alias", [], [])))
    out = ui.post(API + "ask", json={"text": "ترجم"})
    assert [json.loads(line) for line in out.text.splitlines()] == [
        {"text": "افتح "},
        {"text": "افتح الحاسبة"},
        {"done": True},
    ]


def test_speech_default_and_existing_profile(ui):
    assert ui.get(API + "overview").json()["profile"]["speak"] is True
    for enabled in [False, True]:
        payload = {"name": "سيف", "speak": enabled, "routine": ["calculator"]}
        assert ui.post(API + "profile", json=payload).status_code == 200
        assert ui.get(API + "overview").json()["profile"].items() >= payload.items()


def test_speech_output_and_privacy(ui, monkeypatch):
    from ultron.server import desk_speech as voice

    calls = []
    wave = voice._wav([0.1, -0.08] * 1900, 22050)
    monkeypatch.setattr(voice, "render", lambda msg: calls.append(msg) or wave)
    result = ui.post(API + "speech", json={"text": " كيف  حالك؟ "})
    assert result.status_code == 200
    assert result.headers["content-type"] == "audio/wav"
    assert result.headers["cache-control"] == "no-store"
    assert result.content == wave and wave[:4] == b"RIFF"
    assert calls == ["كيف حالك؟"]
    for data in [
        {"text": ""},
        {"text": "    "},
        {"text": "س" * 201},
        {"text": "test" + chr(0)},
        {"text": "password=my-private-value"},
        {"text": "hi", "file": "never.wav"},
    ]:
        assert ui.post(API + "speech", json=data).status_code == 422
    for headers, status in [
        ({"X-Ultron-Desk": "wrong"}, 401),
        ({"origin": "https://example.org"}, 403),
    ]:
        assert (
            ui.post(API + "speech", json={"text": "test"}, headers=headers).status_code
            == status
        )
    assert calls == ["كيف حالك؟"]
    assert not ui.get(API + "overview").json()["items"]


def test_missing_speech_data_does_not_block_desk(ui, monkeypatch, tmp_path):
    from ultron.server import desk_speech as voice

    monkeypatch.setattr(voice, "ASSETS", tmp_path)
    assert ui.get(API + "speech/status").json()["bundled"] is False
    assert ui.post(API + "speech", json={"text": "تجربة"}).status_code == 503
    assert ui.get(API + "overview").status_code == 200


def test_output_status_is_read_only(ui, monkeypatch):
    calls = []
    monkeypatch.setattr(desk, "sys", type("Win", (), {"platform": "win32"}))
    monkeypatch.setattr(
        desk.windows, "audio", lambda: calls.append("read") or "مستوى الصوت 10% · مكتوم"
    )
    assert "مكتوم" in ui.get(API + "speech/status").json()["output"]
    assert calls == ["read"]


def test_speech_wave_volume_and_validation():
    import array
    import io
    import wave

    from ultron.server import desk_speech as voice

    with pytest.raises(ValueError):
        voice._wav([0] * 5000, voice.RATE)
    with pytest.raises(ValueError):
        voice._wav([0.4] * 5000, 0)
    with wave.open(io.BytesIO(voice._wav([0.8, -1.2] * 3000, voice.RATE))) as audio:
        assert audio.getnchannels() == 1
        assert audio.getsampwidth() == 2
        assert audio.getframerate() == voice.RATE
        pcm = array.array("h", audio.readframes(6000))
        assert 20000 < max(map(abs, pcm)) < 32000


def test_speech_engine_restart_on_worker_failure(monkeypatch):
    from io import BytesIO

    from ultron.server import desk_speech as voice

    wav = voice._wav([0.45, -0.5] * 2000, voice.RATE)

    class Process:
        def __init__(self, data):
            self.stdin = BytesIO()
            self.stdout = BytesIO(data)
            self.killed = False

        def poll(self):
            return 1 if self.killed else None

        def kill(self):
            self.killed = True

        def wait(self, timeout):
            return 0

    dead = Process(b"")
    healthy = Process(len(wav).to_bytes(4, "little") + wav)
    monkeypatch.setattr(voice, "_proc", dead)
    monkeypatch.setattr(voice, "installed", lambda: True)
    monkeypatch.setattr(voice, "_start", lambda: healthy)
    with pytest.raises(voice.Unavailable):
        voice.render("تجربة")
    assert dead.killed and voice._proc is None
    try:
        assert voice.render("اختبار") == wav
    finally:
        voice.close()
    assert healthy.killed
