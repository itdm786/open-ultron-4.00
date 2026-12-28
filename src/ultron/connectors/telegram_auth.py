"""Real Telegram bot linking for the account hub, via a BotFather token.

The user creates a bot with @BotFather, pastes its token into the Accounts
page (password field), and the server validates it with Telegram's getMe
before anything is recorded. Only after validation succeeds is the token
stored, in the existing credential store (credentials.toml, owner-only,
key TELEGRAM_BOT_TOKEN — the same place the Telegram channel already reads
from), and the bot username recorded in the account hub. An invalid token
leaves Telegram disconnected. The token is never written to accounts.json,
never returned to the UI, and never logged: Telegram puts the token in the
request URL, so error paths here deliberately avoid echoing URLs or raw
exception text.

Disconnecting deletes the stored credential (and clears it from the running
process). A token the user put in config.toml or the environment themselves
is theirs to remove; it is not touched.

Permission meaning for Telegram (enforced in-app at the send boundary, in
the Telegram channel and the reminder notifier):
- "read": receive/read only; sending is refused.
- "ask": sending needs the user's approval first (metadata approved=True).
- "write": send freely.
New connections default to "ask".
Telegram itself gives a bot token full send/receive access for that bot;
these levels are enforced inside this app, not by Telegram. Note this links
a bot, not the user's personal Telegram account: the bot only sees chats
people start with it (or groups it is added to).
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any, Callable, Dict, Optional

# BotFather tokens look like "123456789:AAE..." — digits, colon, secret part.
_TOKEN_SHAPE = re.compile(r"^\d{5,}:[A-Za-z0-9_-]{20,}$")


class TelegramAuthError(RuntimeError):
    """User-facing linking failure; the hub stays disconnected."""


def _get_me(token: str) -> Dict[str, Any]:
    """Call Telegram getMe. Raises TelegramAuthError without leaking the token."""
    import httpx

    try:
        resp = httpx.get(
            f"https://api.telegram.org/bot{token}/getMe", timeout=15.0
        )
    except Exception:
        # Never include the exception: its text can carry the URL (and token).
        raise TelegramAuthError(
            "Could not reach Telegram to check the bot token. Check this PC "
            "is online, then try again. (ما قدرنا نوصل تيليجرام للتحقق من "
            "التوكن، اتأكد من النت وجرّب تاني.)"
        ) from None
    try:
        data = resp.json()
    except Exception:
        data = {}
    if resp.status_code != 200 or not data.get("ok"):
        raise TelegramAuthError(
            "Telegram rejected that bot token. Copy it again from @BotFather "
            "(send /mybots, pick your bot, API Token) and retry. "
            "(تيليجرام رفض التوكن ده، انسخو تاني من BotFather وجرّب.)"
        )
    result = data.get("result") or {}
    if not result.get("is_bot") or not result.get("username"):
        raise TelegramAuthError(
            "That token does not belong to a Telegram bot. Create one with "
            "@BotFather (/newbot) and paste its token. "
            "(التوكن ده ما حق بوت، اعمل بوت من BotFather والصق توكنو.)"
        )
    return result


def connect_telegram_account(
    bot_token: str,
    permission: str = "ask",
    *,
    validate: Callable[[str], Dict[str, Any]] = _get_me,
    save: Optional[Callable[[str], None]] = None,
) -> Dict[str, str]:
    """Validate the token with getMe, then store it. Returns hub record info.

    Nothing is stored and no hub choice is made by this function on failure;
    the caller records {"username", "permission"} in the hub only on success.
    """
    if permission not in ("read", "ask", "write"):
        raise TelegramAuthError("permission must be read, ask or write")
    token = (bot_token or "").strip()
    if not _TOKEN_SHAPE.match(token):
        raise TelegramAuthError(
            "That does not look like a BotFather bot token (it should look "
            "like 123456789:AAE...). Copy it from @BotFather and retry. "
            "(ده ما شكلو توكن بوت من BotFather، انسخو من هناك وجرّب تاني.)"
        )
    bot = validate(token)
    username = str(bot.get("username") or "")
    if save is None:
        from ultron.core.credentials import save_credential

        def save(value: str) -> None:
            save_credential("telegram", "TELEGRAM_BOT_TOKEN", value)

    try:
        save(token)
    except Exception:
        raise TelegramAuthError(
            "The bot token is valid, but it could not be saved on this PC. "
            "Telegram stays disconnected. (التوكن صاح لكن ما اتحفظ، "
            "تيليجرام لسه ما اتربط.)"
        ) from None
    return {"username": f"@{username}", "permission": permission}


def disconnect_telegram_account(
    *, delete: Optional[Callable[[], None]] = None
) -> None:
    """Delete the stored bot token (credential store + running process)."""
    if delete is None:
        from ultron.core.credentials import delete_credential

        def delete() -> None:
            delete_credential("telegram", "TELEGRAM_BOT_TOKEN")

    delete()


def telegram_hub_permission(accounts_path: Optional[Path] = None) -> str:
    """Account-hub permission for Telegram, or "" if not hub-managed."""
    try:
        from ultron.connectors.account_hub import AccountHub
        from ultron.core.paths import get_config_dir

        path = accounts_path or (get_config_dir() / "accounts.json")
        hub = AccountHub.load(path)
        entry = hub.choices.get("telegram") or {}
        if entry.get("connected"):
            return str(entry.get("permission", "ask"))
    except Exception:
        pass
    return ""


def telegram_send_allowed(
    metadata: Optional[Dict[str, Any]] = None,
    *,
    accounts_path: Optional[Path] = None,
) -> bool:
    """Send-boundary gate: read never sends, ask needs approval, write sends.

    Not hub-managed (legacy config/env token) keeps the old behavior.
    """
    permission = telegram_hub_permission(accounts_path)
    if permission in ("off", "read"):
        return False
    if permission == "ask":
        return bool((metadata or {}).get("approved"))
    return True
