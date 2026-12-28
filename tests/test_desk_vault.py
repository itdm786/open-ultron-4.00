"""Exercise desktop storage without requiring a personal Windows profile."""

import ctypes
import json
from types import SimpleNamespace

import pytest

from ultron.connectors import oauth
from ultron.core import credentials
from ultron.security import desk_vault as vault


@pytest.fixture
def desktop(monkeypatch):
    # A test double for the OS, mapping opaque handles to fresh data in memory.
    store = {}

    def fake(payload, context, *, decrypt):
        if decrypt:
            if (context, payload) not in store:
                raise vault.VaultError("wrong account or context")
            return store[(context, payload)]
        handle = str(len(store)).encode()
        store[(context, handle)] = payload
        return handle

    monkeypatch.setattr(vault, "_ENABLED", True)
    monkeypatch.setattr(vault, "_dpapi", fake)
    return store


def test_desktop_tokens_legacy_and_binding(desktop, tmp_path):
    p = tmp_path / "google.json"
    old = {"token": "test-token", "label": "مثال"}
    p.write_text(json.dumps(old))
    assert oauth.load_tokens(str(p)) == old
    oauth.save_tokens(str(p), old)
    assert "test-token" not in p.read_text()
    assert oauth.load_tokens(str(p)) == old
    other = tmp_path / "another.json"
    other.write_bytes(p.read_bytes())
    assert oauth.load_tokens(str(other)) is None
    vault.check()


def test_preserve_file_if_windows_fails(desktop, tmp_path, monkeypatch):
    p = tmp_path / "github.json"
    oauth.save_tokens(str(p), {"token": "first"})
    before = p.read_bytes()

    def fail(*args, **kwargs):
        raise vault.VaultError()

    monkeypatch.setattr(vault, "_dpapi", fail)
    with pytest.raises(vault.VaultError):
        oauth.save_tokens(str(p), {"token": "second"})
    assert p.read_bytes() == before
    assert oauth.load_tokens(str(p)) is None


def test_no_downgrade_on_refresh(desktop, tmp_path, monkeypatch):
    p = tmp_path / "notion.json"
    vault.write_json(p, {"token": "first"})
    monkeypatch.setattr(vault, "_ENABLED", False)
    vault.write_json(p, {"token": "second"})
    assert "second" not in p.read_text()
    assert vault.read_json(p) == {"token": "second"}


def test_selective_toml_and_deletion(desktop, tmp_path, monkeypatch):
    p = tmp_path / "credentials.toml"
    p.write_text('[email]\nEMAIL_USERNAME = "keep"\n')
    monkeypatch.setenv("TELEGRAM_BOT_TOKEN", "")
    credentials.save_credential(
        "telegram", "TELEGRAM_BOT_TOKEN", "demo-telegram", path=p
    )
    assert "demo-telegram" not in p.read_text()
    assert (
        credentials.get_tool_credential("telegram", "TELEGRAM_BOT_TOKEN", path=p)
        == "demo-telegram"
    )
    assert credentials.load_credentials(p)["email"] == {"EMAIL_USERNAME": "keep"}
    desktop.clear()
    with pytest.raises(vault.VaultError):
        credentials.load_credentials(p)
    credentials.delete_credential("telegram", "TELEGRAM_BOT_TOKEN", path=p)
    assert credentials.load_credentials(p) == {"email": {"EMAIL_USERNAME": "keep"}}


@pytest.mark.parametrize(
    "value", ["", "unknown", "jarvis:dpapi:v1:!!!", "jarvis:dpapi:v1:"]
)
def test_invalid_envelope_is_not_credential(desktop, tmp_path, value):
    p = tmp_path / "google.json"
    p.write_text(json.dumps({vault._MARKER: value, "access_token": "invalid"}))
    assert oauth.load_tokens(str(p)) is None


def test_windows_binding_calls_and_cleans_up(monkeypatch):
    # Check pointer lengths, 64-bit addresses, UI flag, paired API and cleanup.
    outputs = []
    calls = []

    def buffer(ptr):
        blob = ctypes.cast(ptr, ctypes.POINTER(vault._Blob)).contents
        return ctypes.string_at(blob.data, blob.length)

    def call(data, description, purpose, reserved, prompt, flags, result):
        assert description is reserved is prompt is None
        assert flags == 1
        assert buffer(purpose) == b"JARVIS/Desktop/v1/test"
        calls.append(buffer(data))
        out = ctypes.create_string_buffer(b"value\x00tail")
        outputs.append(out)
        box = ctypes.cast(result, ctypes.POINTER(vault._Blob)).contents
        box.length = 10
        box.data = ctypes.addressof(out)
        return True

    def free(addr):
        assert addr == ctypes.addressof(outputs[-1])
        assert ctypes.string_at(addr, 10) == bytes(10)
        outputs.pop()

    win = SimpleNamespace(
        CryptProtectData=call, CryptUnprotectData=call, LocalFree=free
    )
    monkeypatch.setattr(vault, "sys", SimpleNamespace(platform="win32"))
    monkeypatch.setattr(ctypes, "WinDLL", lambda *a, **kw: win, raising=False)
    for decrypt in (False, True):
        assert vault._dpapi(b"a\x00b", "test", decrypt=decrypt) == b"value\x00tail"
    assert calls == [b"a\x00b"] * 2
    assert outputs == []
