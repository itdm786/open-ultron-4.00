import pytest

from ultron.connectors.account_hub import AccountHub, CATALOG


def test_everything_starts_disconnected(tmp_path):
    hub = AccountHub.load(tmp_path / "accounts.json")
    assert all(not s["connected"] and s["permission"] == "off" for s in hub.catalog())
    assert {s.id for s in CATALOG} >= {"google", "github", "whatsapp", "telegram"}


def test_user_chooses_account_and_permission(tmp_path):
    hub = AccountHub.load(tmp_path / "accounts.json")
    hub.connect("google", "saif@example.com", "read")
    assert hub.can("google", "read")
    assert not hub.can("google", "write")
    hub.set_permission("google", "ask")
    assert hub.needs_approval("google", "write")
    hub.set_permission("google", "write")
    assert hub.can("google", "write")
    hub.disconnect("google")
    assert not hub.can("google", "read")


def test_choices_persist_without_secrets(tmp_path):
    path = tmp_path / "accounts.json"
    AccountHub.load(path).connect("github", "saif", "ask")
    again = AccountHub.load(path)
    entry = [s for s in again.catalog() if s["id"] == "github"][0]
    assert entry["connected"] and entry["account"] == "saif" and entry["permission"] == "ask"
    assert "token" not in path.read_text() and "secret" not in path.read_text()


def test_unknown_service_and_bad_permission_rejected(tmp_path):
    hub = AccountHub.load(tmp_path / "accounts.json")
    with pytest.raises(KeyError):
        hub.connect("myspace", "saif")
    with pytest.raises(ValueError):
        hub.connect("google", "saif", "everything")


def test_new_connections_default_to_ask(tmp_path):
    hub = AccountHub.load(tmp_path / "accounts.json")
    hub.connect("github", "saif")
    assert hub.can("github", "read") and not hub.can("github", "write")
    assert hub.needs_approval("github", "write")
    hub.set_permission("github", "write")
    assert hub.can("github", "write")
    hub.set_permission("github", "read")
    assert hub.can("github", "read") and not hub.can("github", "write")
