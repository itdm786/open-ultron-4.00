import json

import pytest

from ultron.connectors import discord_auth, notion_auth, slack_auth
from ultron.connectors.discord_auth import DiscordAuthError
from ultron.connectors.notion_auth import NotionAuthError
from ultron.connectors.slack_auth import SlackAuthError

SLACK_BOT = "xoxb-1234567890-abcdefghij"
SLACK_USER = "xoxp-1234567890-abcdefghij"
# Built at runtime so secret scanners do not flag this fake fixture.
DISCORD = ".".join(["A" * 24, "B" * 6, "C" * 32])
NOTION = "ntn_1234567890abcdefghijklmnopqrstuv"


def _hub_file(tmp_path, service, permission):
    path = tmp_path / "accounts.json"
    path.write_text(json.dumps({
        service: {"connected": True, "account": "x", "permission": permission}
    }))
    return path


# --- Slack -----------------------------------------------------------------

def test_slack_bot_token_validates_then_stores_bot():
    saved_bot, saved_user = [], []
    result = slack_auth.connect_slack_account(
        SLACK_BOT,
        validate=lambda _t: {"ok": True, "team": "saif-ws", "user": "ultron"},
        save_bot=saved_bot.append, save_user=saved_user.append,
    )
    assert result == {"account": "saif-ws / ultron", "permission": "ask"}
    assert saved_bot == [SLACK_BOT] and saved_user == []


def test_slack_user_token_stores_user_file():
    saved_bot, saved_user = [], []
    slack_auth.connect_slack_account(
        SLACK_USER, "read",
        validate=lambda _t: {"ok": True, "team": "saif-ws", "user": "saif"},
        save_bot=saved_bot.append, save_user=saved_user.append,
    )
    assert saved_user == [SLACK_USER] and saved_bot == []


def test_slack_invalid_stores_nothing_and_malformed_skips_network():
    calls = []
    with pytest.raises(SlackAuthError):
        slack_auth.connect_slack_account(
            "nope", validate=lambda t: calls.append(t) or {},
            save_bot=lambda _v: None, save_user=lambda _v: None,
        )
    assert calls == []
    saved = []
    def reject(_t):
        raise SlackAuthError("rejected")
    with pytest.raises(SlackAuthError):
        slack_auth.connect_slack_account(
            SLACK_BOT, validate=reject,
            save_bot=saved.append, save_user=saved.append,
        )
    assert saved == []


def test_slack_disconnect_and_gate(tmp_path):
    deleted = []
    slack_auth.disconnect_slack_account(delete=lambda: deleted.append(True))
    assert deleted == [True]
    assert not slack_auth.slack_send_allowed(accounts_path=_hub_file(tmp_path, "slack", "read"))
    ask = _hub_file(tmp_path, "slack", "ask")
    assert not slack_auth.slack_send_allowed(accounts_path=ask)
    assert slack_auth.slack_send_allowed({"approved": True}, accounts_path=ask)
    assert slack_auth.slack_send_allowed(accounts_path=_hub_file(tmp_path, "slack", "write"))
    assert slack_auth.slack_send_allowed(accounts_path=tmp_path / "missing.json")


# --- Discord ---------------------------------------------------------------

def test_discord_connect_defaults_ask_and_records_username():
    saved = []
    result = discord_auth.connect_discord_account(
        DISCORD,
        validate=lambda _t: {"bot": True, "username": "jarvis"},
        save=saved.append,
    )
    assert result == {"username": "jarvis", "permission": "ask"}
    assert saved == [DISCORD]


def test_discord_invalid_and_malformed_store_nothing():
    saved = []
    with pytest.raises(DiscordAuthError):
        discord_auth.connect_discord_account(
            "short", validate=lambda _t: {"bot": True, "username": "x"},
            save=saved.append,
        )
    def reject(_t):
        raise DiscordAuthError("rejected")
    with pytest.raises(DiscordAuthError):
        discord_auth.connect_discord_account(DISCORD, validate=reject, save=saved.append)
    assert saved == []


def test_discord_disconnect_and_gate(tmp_path):
    deleted = []
    discord_auth.disconnect_discord_account(delete=lambda: deleted.append(True))
    assert deleted == [True]
    assert not discord_auth.discord_send_allowed(
        accounts_path=_hub_file(tmp_path, "discord", "read"))
    ask = _hub_file(tmp_path, "discord", "ask")
    assert not discord_auth.discord_send_allowed(accounts_path=ask)
    assert discord_auth.discord_send_allowed({"approved": True}, accounts_path=ask)
    assert discord_auth.discord_send_allowed(
        accounts_path=_hub_file(tmp_path, "discord", "write"))


# --- Notion ----------------------------------------------------------------

def test_notion_connect_records_workspace():
    saved = []
    result = notion_auth.connect_notion_account(
        NOTION,
        validate=lambda _t: {
            "type": "bot", "name": "Jarvis",
            "bot": {"workspace_name": "Saif HQ"},
        },
        save=saved.append,
    )
    assert result == {"account": "Saif HQ / Jarvis", "permission": "ask"}
    assert saved == [NOTION]


def test_notion_invalid_and_malformed_store_nothing():
    saved = []
    with pytest.raises(NotionAuthError):
        notion_auth.connect_notion_account(
            "hello", validate=lambda _t: {"type": "bot"}, save=saved.append)
    def reject(_t):
        raise NotionAuthError("rejected")
    with pytest.raises(NotionAuthError):
        notion_auth.connect_notion_account(NOTION, validate=reject, save=saved.append)
    assert saved == []


def test_notion_disconnect_and_gate(tmp_path):
    deleted = []
    notion_auth.disconnect_notion_account(delete=lambda: deleted.append(True))
    assert deleted == [True]
    assert not notion_auth.notion_write_allowed(
        accounts_path=_hub_file(tmp_path, "notion", "read"))
    ask = _hub_file(tmp_path, "notion", "ask")
    assert not notion_auth.notion_write_allowed(accounts_path=ask)
    assert notion_auth.notion_write_allowed({"approved": True}, accounts_path=ask)
    assert notion_auth.notion_write_allowed(
        accounts_path=_hub_file(tmp_path, "notion", "write"))
