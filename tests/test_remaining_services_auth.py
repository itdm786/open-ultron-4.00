import json

import pytest

from ultron.connectors import (
    dropbox_auth,
    obsidian_auth,
    outlook_auth,
    spotify_auth,
)
from ultron.connectors.dropbox_auth import DropboxAuthError
from ultron.connectors.obsidian_auth import ObsidianAuthError
from ultron.connectors.outlook_auth import OutlookAuthError
from ultron.connectors.spotify_auth import SpotifyAuthError


def _hub_file(tmp_path, service, permission):
    path = tmp_path / "accounts.json"
    path.write_text(json.dumps({
        service: {"connected": True, "account": "x", "permission": permission}
    }))
    return path


# --- Outlook ---------------------------------------------------------------

class _FakeOutlook:
    def __init__(self, fail=False):
        self.fail = fail
        self.calls = []

    def connect_with_credentials(self, email, password):
        self.calls.append((email, password))
        if self.fail:
            raise RuntimeError("login rejected")


def test_outlook_validates_login_then_records():
    fake = _FakeOutlook()
    result = outlook_auth.connect_outlook_account(
        "saif@outlook.com", "app-pass", connector=fake
    )
    assert result == {"account": "saif@outlook.com", "permission": "ask"}
    assert fake.calls == [("saif@outlook.com", "app-pass")]


def test_outlook_rejected_login_and_bad_input():
    with pytest.raises(OutlookAuthError):
        outlook_auth.connect_outlook_account(
            "saif@outlook.com", "wrong", connector=_FakeOutlook(fail=True)
        )
    fake = _FakeOutlook()
    with pytest.raises(OutlookAuthError):
        outlook_auth.connect_outlook_account("not-an-email", "x", connector=fake)
    with pytest.raises(OutlookAuthError):
        outlook_auth.connect_outlook_account("saif@outlook.com", "", connector=fake)
    assert fake.calls == []


def test_outlook_disconnect_and_gate(tmp_path):
    deleted = []
    outlook_auth.disconnect_outlook_account(delete=lambda: deleted.append(True))
    assert deleted == [True]
    assert not outlook_auth.outlook_write_allowed(
        accounts_path=_hub_file(tmp_path, "outlook", "read"))
    ask = _hub_file(tmp_path, "outlook", "ask")
    assert not outlook_auth.outlook_write_allowed(accounts_path=ask)
    assert outlook_auth.outlook_write_allowed({"approved": True}, accounts_path=ask)
    assert outlook_auth.outlook_write_allowed(
        accounts_path=_hub_file(tmp_path, "outlook", "write"))


# --- Dropbox ---------------------------------------------------------------

def test_dropbox_oauth_validates_account_and_scopes():
    seen = {}

    def run_oauth(scopes):
        seen["scopes"] = scopes
        return {"access_token": "tok"}

    result = dropbox_auth.connect_dropbox_account(
        "read",
        run_oauth=run_oauth,
        validate=lambda _t: {"name": {"display_name": "Saif"}, "email": "s@x.com"},
    )
    assert result == {"account": "Saif / s@x.com", "permission": "read"}
    assert "files.content.write" not in seen["scopes"]

    dropbox_auth.connect_dropbox_account(
        "ask", run_oauth=run_oauth,
        validate=lambda _t: {"email": "s@x.com"},
    )
    assert "files.content.write" in seen["scopes"]


def test_dropbox_failed_validation_deletes_tokens():
    deleted = []

    def reject(_t):
        raise DropboxAuthError("rejected")

    with pytest.raises(DropboxAuthError):
        dropbox_auth.connect_dropbox_account(
            run_oauth=lambda _s: {"access_token": "tok"},
            validate=reject,
            delete=lambda: deleted.append(True),
        )
    assert deleted == [True]
    with pytest.raises(DropboxAuthError):
        dropbox_auth.connect_dropbox_account(
            run_oauth=lambda _s: (_ for _ in ()).throw(RuntimeError("no creds")),
            validate=lambda _t: {},
        )


def test_dropbox_disconnect_and_gate(tmp_path):
    deleted = []
    dropbox_auth.disconnect_dropbox_account(delete=lambda: deleted.append(True))
    assert deleted == [True]
    assert not dropbox_auth.dropbox_write_allowed(
        accounts_path=_hub_file(tmp_path, "dropbox", "read"))
    assert dropbox_auth.dropbox_write_allowed(
        {"approved": True}, accounts_path=_hub_file(tmp_path, "dropbox", "ask"))


# --- Spotify ---------------------------------------------------------------

def test_spotify_oauth_validates_account_and_scopes():
    seen = {}

    def run_oauth(scopes):
        seen["scopes"] = scopes
        return {"access_token": "tok"}

    result = spotify_auth.connect_spotify_account(
        "read", run_oauth=run_oauth,
        validate=lambda _t: {"display_name": "Saif", "id": "saif1"},
    )
    assert result == {"account": "Saif", "permission": "read"}
    assert seen["scopes"] == ["user-read-recently-played"]

    spotify_auth.connect_spotify_account(
        "write", run_oauth=run_oauth, validate=lambda _t: {"id": "saif1"}
    )
    assert "user-modify-playback-state" in seen["scopes"]


def test_spotify_failed_validation_deletes_tokens():
    deleted = []
    with pytest.raises(SpotifyAuthError):
        spotify_auth.connect_spotify_account(
            run_oauth=lambda _s: {"access_token": "tok"},
            validate=lambda _t: {},
            delete=lambda: deleted.append(True),
        )
    assert deleted == [True]


def test_spotify_disconnect_and_gate(tmp_path):
    deleted = []
    spotify_auth.disconnect_spotify_account(delete=lambda: deleted.append(True))
    assert deleted == [True]
    assert not spotify_auth.spotify_write_allowed(
        accounts_path=_hub_file(tmp_path, "spotify", "ask"))
    assert spotify_auth.spotify_write_allowed(
        accounts_path=_hub_file(tmp_path, "spotify", "write"))


# --- Obsidian --------------------------------------------------------------

def test_obsidian_validates_vault_then_stores_path(tmp_path):
    vault = tmp_path / "MyVault"
    (vault / ".obsidian").mkdir(parents=True)
    (vault / "note.md").write_text("# hi")
    (vault / "sub").mkdir()
    (vault / "sub" / "two.txt").write_text("x")
    saved = []
    result = obsidian_auth.connect_obsidian_account(str(vault), save=saved.append)
    assert result == {"account": "MyVault (2 notes)", "permission": "ask"}
    assert saved == [str(vault.resolve())]


def test_obsidian_rejects_missing_and_non_vault(tmp_path):
    saved = []
    with pytest.raises(ObsidianAuthError):
        obsidian_auth.connect_obsidian_account(
            str(tmp_path / "nope"), save=saved.append)
    empty = tmp_path / "Empty"
    empty.mkdir()
    with pytest.raises(ObsidianAuthError):
        obsidian_auth.connect_obsidian_account(str(empty), save=saved.append)
    with pytest.raises(ObsidianAuthError):
        obsidian_auth.connect_obsidian_account("", save=saved.append)
    assert saved == []
    # A plain markdown folder without .obsidian is accepted.
    plain = tmp_path / "Plain"
    plain.mkdir()
    (plain / "a.md").write_text("x")
    assert obsidian_auth.connect_obsidian_account(
        str(plain), save=saved.append)["account"] == "Plain (1 notes)"


def test_obsidian_disconnect_and_gate(tmp_path):
    deleted = []
    obsidian_auth.disconnect_obsidian_account(delete=lambda: deleted.append(True))
    assert deleted == [True]
    assert not obsidian_auth.obsidian_write_allowed(
        accounts_path=_hub_file(tmp_path, "obsidian", "read"))
    assert obsidian_auth.obsidian_write_allowed(
        {"approved": True}, accounts_path=_hub_file(tmp_path, "obsidian", "ask"))
