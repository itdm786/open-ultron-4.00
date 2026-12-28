"""Real Discord bot linking for the account hub, via a bot token.

The user creates an application in the Discord Developer Portal, adds a
bot, and pastes its token into the Accounts page (password field). The
server validates it with Discord's GET /users/@me (Bot authorization)
before anything is recorded; only then is the token stored in the
existing credential store (credentials.toml, DISCORD_BOT_TOKEN — the key
the Discord channel already reads) and the bot username recorded in the
hub. An invalid token leaves Discord disconnected. The token never
enters accounts.json, the UI again, or logs.

Disconnecting deletes the stored credential. Permission meaning
(enforced in-app at the Discord channel send boundary): "read" never
sends, "ask" sends only with approval, "write" sends freely. New
connections default to "ask". Discord gives a bot token full access for
that bot in servers it joined, so these levels are enforced inside this
app, not by Discord. This links a bot, not a personal account.
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any, Callable, Dict, Optional

# Discord bot tokens are three dot-separated base64-ish segments.
_TOKEN_SHAPE = re.compile(r"^[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{20,}$")


class DiscordAuthError(RuntimeError):
    """User-facing linking failure; the hub stays disconnected."""


def _get_me(token: str) -> Dict[str, Any]:
    """Call Discord users/@me. Raises DiscordAuthError, never echoing token."""
    import httpx

    try:
        resp = httpx.get(
            "https://discord.com/api/v10/users/@me",
            headers={"Authorization": f"Bot {token}"},
            timeout=15.0,
        )
    except Exception:
        raise DiscordAuthError(
            "Could not reach Discord to check the bot token. Check this PC "
            "is online, then try again. (ما قدرنا نوصل ديسكورد للتحقق "
            "من التوكن، اتأكد من النت وجرّب تاني.)"
        ) from None
    if resp.status_code != 200:
        raise DiscordAuthError(
            "Discord rejected that bot token. Reset/copy it again in the "
            "Developer Portal (your app → Bot → Reset Token) and retry. "
            "(ديسكورد رفض التوكن ده، انسخو تاني من بوابة المطورين "
            "وجرّب.)"
        )
    try:
        data = resp.json()
    except Exception:
        data = {}
    if not data.get("bot") or not data.get("username"):
        raise DiscordAuthError(
            "That token does not belong to a Discord bot. Create an app "
            "and bot in the Developer Portal and paste the bot token. "
            "(التوكن ده ما حق بوت ديسكورد.)"
        )
    return data


def connect_discord_account(
    bot_token: str,
    permission: str = "ask",
    *,
    validate: Callable[[str], Dict[str, Any]] = _get_me,
    save: Optional[Callable[[str], None]] = None,
) -> Dict[str, str]:
    """Validate the token with users/@me, then store it. Returns hub info."""
    if permission not in ("read", "ask", "write"):
        raise DiscordAuthError("permission must be read, ask or write")
    token = (bot_token or "").strip()
    if not _TOKEN_SHAPE.match(token):
        raise DiscordAuthError(
            "That does not look like a Discord bot token. Copy it from "
            "the Developer Portal (your app → Bot) and retry. (ده ما "
            "شكلو توكن بوت ديسكورد، انسخو من بوابة المطورين.)"
        )
    bot = validate(token)
    username = str(bot.get("username") or "")
    if save is None:
        from ultron.core.credentials import save_credential

        def save(value: str) -> None:
            save_credential("discord", "DISCORD_BOT_TOKEN", value)

    try:
        save(token)
    except Exception:
        raise DiscordAuthError(
            "The bot token is valid, but it could not be saved on this "
            "PC. Discord stays disconnected. (التوكن صاح لكن ما اتحفظ، "
            "ديسكورد لسه ما اتربط.)"
        ) from None
    return {"username": username, "permission": permission}


def disconnect_discord_account(
    *, delete: Optional[Callable[[], None]] = None
) -> None:
    """Delete the stored bot token (credential store + running process)."""
    if delete is None:
        from ultron.core.credentials import delete_credential

        def delete() -> None:
            delete_credential("discord", "DISCORD_BOT_TOKEN")

    delete()


def discord_send_allowed(
    metadata: Optional[Dict[str, Any]] = None,
    *,
    accounts_path: Optional[Path] = None,
) -> bool:
    """Send-boundary gate: read never sends, ask needs approval, write sends."""
    from ultron.connectors.account_hub import hub_write_allowed

    return hub_write_allowed("discord", metadata, accounts_path=accounts_path)
