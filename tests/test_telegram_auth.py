import json

import pytest

from ultron.connectors import telegram_auth
from ultron.connectors.telegram_auth import TelegramAuthError

GOOD = "123456789:AAEabcdefghijklmnopqrstuvwxyz0123"


def _bot(_token):
    return {"is_bot": True, "username": "saif_jarvis_bot", "first_name": "Jarvis"}


def test_connect_validates_then_stores_and_defaults_ask():
    saved = []
    result = telegram_auth.connect_telegram_account(
        GOOD, validate=_bot, save=saved.append
    )
    assert result == {"username": "@saif_jarvis_bot", "permission": "ask"}
    assert saved == [GOOD]


def test_invalid_token_stores_nothing():
    saved = []

    def reject(_token):
        raise TelegramAuthError("Telegram rejected that bot token.")

    with pytest.raises(TelegramAuthError):
        telegram_auth.connect_telegram_account(GOOD, validate=reject, save=saved.append)
    assert saved == []


def test_malformed_token_rejected_before_network():
    calls = []
    with pytest.raises(TelegramAuthError):
        telegram_auth.connect_telegram_account(
            "not-a-token", validate=lambda t: calls.append(t) or _bot(t),
            save=lambda _v: None,
        )
    assert calls == []


def test_bad_permission_rejected():
    with pytest.raises(TelegramAuthError):
        telegram_auth.connect_telegram_account(
            GOOD, "everything", validate=_bot, save=lambda _v: None
        )


def test_disconnect_deletes_stored_token():
    deleted = []
    telegram_auth.disconnect_telegram_account(delete=lambda: deleted.append(True))
    assert deleted == [True]


def _hub_file(tmp_path, permission):
    path = tmp_path / "accounts.json"
    path.write_text(json.dumps({
        "telegram": {"connected": True, "account": "@saif_jarvis_bot",
                     "permission": permission}
    }))
    return path


def test_send_gate_by_permission(tmp_path):
    assert not telegram_auth.telegram_send_allowed(
        accounts_path=_hub_file(tmp_path, "read"))
    ask = _hub_file(tmp_path, "ask")
    assert not telegram_auth.telegram_send_allowed(accounts_path=ask)
    assert telegram_auth.telegram_send_allowed(
        {"approved": True}, accounts_path=ask)
    assert telegram_auth.telegram_send_allowed(
        accounts_path=_hub_file(tmp_path, "write"))


def test_send_gate_legacy_not_hub_managed(tmp_path):
    assert telegram_auth.telegram_send_allowed(
        accounts_path=tmp_path / "missing.json")
