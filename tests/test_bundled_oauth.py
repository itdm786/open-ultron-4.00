"""One-press connect: bundled OAuth credentials for official builds."""

import json

from ultron.connectors import bundled_oauth


def test_env_credentials(monkeypatch):
    monkeypatch.setenv("ULTRON_GOOGLE_CLIENT_ID", "gid")
    monkeypatch.setenv("ULTRON_GOOGLE_CLIENT_SECRET", "gsecret")
    assert bundled_oauth.bundled_client_credentials("google") == ("gid", "gsecret")
    assert bundled_oauth.has_bundled_credentials("google")


def test_github_needs_only_client_id(monkeypatch):
    monkeypatch.delenv("ULTRON_GITHUB_CLIENT_SECRET", raising=False)
    monkeypatch.delenv("OPENJARVIS_GITHUB_CLIENT_SECRET", raising=False)
    monkeypatch.setenv("ULTRON_GITHUB_CLIENT_ID", "ghid")
    assert bundled_oauth.bundled_client_credentials("github") == ("ghid", "")


def test_config_file_credentials(monkeypatch, tmp_path):
    cfg = tmp_path / "bundled_oauth.json"
    cfg.write_text(json.dumps({"spotify": {"client_id": "sid", "client_secret": "ss"}}))
    monkeypatch.setenv("ULTRON_BUNDLED_OAUTH_CONFIG", str(cfg))
    for var in ("ULTRON_SPOTIFY_CLIENT_ID", "OPENJARVIS_SPOTIFY_CLIENT_ID"):
        monkeypatch.delenv(var, raising=False)
    assert bundled_oauth.bundled_client_credentials("spotify") == ("sid", "ss")


def test_missing_credentials_are_none(monkeypatch, tmp_path):
    monkeypatch.setenv("ULTRON_BUNDLED_OAUTH_CONFIG", str(tmp_path / "nope.json"))
    for prefix in ("ULTRON", "OPENJARVIS"):
        monkeypatch.delenv(f"{prefix}_DROPBOX_CLIENT_ID", raising=False)
        monkeypatch.delenv(f"{prefix}_DROPBOX_CLIENT_SECRET", raising=False)
    monkeypatch.chdir(tmp_path)
    assert bundled_oauth.bundled_client_credentials("dropbox") is None
    assert not bundled_oauth.has_bundled_credentials("dropbox")


def test_unknown_service_is_none():
    assert bundled_oauth.bundled_client_credentials("whatsapp") is None
