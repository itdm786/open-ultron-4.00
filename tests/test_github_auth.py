import json

import pytest

from ultron.connectors import github_auth


@pytest.fixture(autouse=True)
def _isolated(tmp_path, monkeypatch):
    monkeypatch.setattr(github_auth, "_TOKEN_PATH", tmp_path / "github.json")
    monkeypatch.setattr(github_auth, "_CLIENT_ID_PATH", tmp_path / "github_oauth.json")
    monkeypatch.delenv("OPENJARVIS_GITHUB_CLIENT_ID", raising=False)
    github_auth._PENDING.clear()
    yield tmp_path


def test_scopes_by_permission():
    assert "repo" not in github_auth.scopes_for_permission("read")
    assert "repo" in github_auth.scopes_for_permission("ask")
    assert "repo" in github_auth.scopes_for_permission("write")
    with pytest.raises(github_auth.GitHubAuthError):
        github_auth.scopes_for_permission("off")


def test_missing_client_id_gives_setup_instructions():
    with pytest.raises(github_auth.GitHubAuthError) as exc:
        github_auth.start_github_sign_in("read")
    assert "Enable Device Flow" in str(exc.value)
    assert github_auth.SETUP_URL in str(exc.value)


def _fake_start(monkeypatch):
    monkeypatch.setenv("OPENJARVIS_GITHUB_CLIENT_ID", "test-client-id")
    monkeypatch.setattr(
        github_auth,
        "_post_json",
        lambda url, payload: {
            "device_code": "device-secret",
            "user_code": "ABCD-1234",
            "verification_uri": "https://github.com/login/device",
            "expires_in": 900,
            "interval": 1,
        },
    )
    return github_auth.start_github_sign_in("read")


def test_start_returns_only_user_code(monkeypatch):
    started = _fake_start(monkeypatch)
    assert started["user_code"] == "ABCD-1234"
    assert "device_code" not in started


def test_complete_stores_token_and_returns_login(monkeypatch, _isolated):
    started = _fake_start(monkeypatch)
    replies = iter(
        [
            {"error": "authorization_pending"},
            {"access_token": "gho_test", "scope": "read:user,notifications"},
        ]
    )
    monkeypatch.setattr(github_auth, "_post_json", lambda url, payload: next(replies))
    monkeypatch.setattr(github_auth, "_fetch_login", lambda token: "saif")
    result = github_auth.complete_github_sign_in(started["pending_id"], sleep=lambda s: None)
    assert result == {"login": "saif", "permission": "read"}
    stored = json.loads((_isolated / "github.json").read_text())
    assert stored["token"] == "gho_test" and stored["login"] == "saif"


def test_denial_stores_nothing(monkeypatch, _isolated):
    started = _fake_start(monkeypatch)
    monkeypatch.setattr(
        github_auth, "_post_json", lambda url, payload: {"error": "access_denied"}
    )
    with pytest.raises(github_auth.GitHubAuthError):
        github_auth.complete_github_sign_in(started["pending_id"], sleep=lambda s: None)
    assert not (_isolated / "github.json").exists()


def test_cancel_and_disconnect(monkeypatch, _isolated):
    started = _fake_start(monkeypatch)
    github_auth.cancel_github_sign_in(started["pending_id"])
    with pytest.raises(github_auth.GitHubAuthError):
        github_auth.complete_github_sign_in(started["pending_id"], sleep=lambda s: None)
    (_isolated / "github.json").write_text(json.dumps({"token": "gho_test"}))
    github_auth.disconnect_github_account()
    assert not (_isolated / "github.json").exists()
