"""Real Slack linking for the account hub, via a Slack app token.

Slack has no shipped OAuth client in this fork (the connector's auth_url is
a placeholder), so the user creates a Slack app, installs it to their
workspace, and pastes the token into the Accounts page (password field).
Two token kinds are accepted, matching the two existing Slack paths:

- Bot token (``xoxb-...``): stored in the credential store
  (SLACK_BOT_TOKEN, the key the Slack channel already reads) so Ultron can
  post as the bot.
- User token (``xoxp-...``): stored in connectors/slack.json (the file the
  Slack sync connector reads) so sync sees what the user sees, DMs included.

The token is validated with Slack's auth.test before anything is stored,
and the workspace + user from that response are what the hub records. An
invalid token leaves Slack disconnected. The token never enters
accounts.json, the UI again, or logs.

Disconnecting deletes both stored forms. Permission meaning (enforced
in-app at the Slack channel send boundary): "read" never sends, "ask"
sends only with approval, "write" sends freely. New connections default
to "ask". Slack scopes on the app itself also limit what the token can do.
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any, Callable, Dict, Optional

_TOKEN_SHAPE = re.compile(r"^xox[pb]-[A-Za-z0-9-]{10,}$")


class SlackAuthError(RuntimeError):
    """User-facing linking failure; the hub stays disconnected."""


def _auth_test(token: str) -> Dict[str, Any]:
    """Call Slack auth.test. Raises SlackAuthError without leaking the token."""
    import httpx

    try:
        resp = httpx.post(
            "https://slack.com/api/auth.test",
            headers={"Authorization": f"Bearer {token}"},
            timeout=15.0,
        )
        data = resp.json()
    except Exception:
        raise SlackAuthError(
            "Could not reach Slack to check the token. Check this PC is "
            "online, then try again. (ما قدرنا نوصل سلاك للتحقق من "
            "التوكن، اتأكد من النت وجرّب تاني.)"
        ) from None
    if resp.status_code != 200 or not data.get("ok"):
        err = str(data.get("error", "auth_failed"))[:60]
        raise SlackAuthError(
            f"Slack rejected that token (auth.test: {err}). Copy a current "
            "Bot or User OAuth Token from your Slack app (OAuth & "
            "Permissions) and retry. (سلاك رفض التوكن ده، انسخ توكن "
            "حالي من تطبيق سلاك وجرّب تاني.)"
        )
    return data


def _save_bot_token(token: str) -> None:
    from ultron.core.credentials import save_credential

    save_credential("slack", "SLACK_BOT_TOKEN", token)


def _save_user_token(token: str) -> None:
    from ultron.connectors.oauth import save_tokens
    from ultron.core.config import DEFAULT_CONFIG_DIR

    save_tokens(str(DEFAULT_CONFIG_DIR / "connectors" / "slack.json"), {"token": token})


def connect_slack_account(
    token: str,
    permission: str = "ask",
    *,
    validate: Callable[[str], Dict[str, Any]] = _auth_test,
    save_bot: Optional[Callable[[str], None]] = None,
    save_user: Optional[Callable[[str], None]] = None,
) -> Dict[str, str]:
    """Validate the token with auth.test, then store it. Returns hub info."""
    if permission not in ("read", "ask", "write"):
        raise SlackAuthError("permission must be read, ask or write")
    token = (token or "").strip()
    if not _TOKEN_SHAPE.match(token):
        raise SlackAuthError(
            "That does not look like a Slack token (it should start with "
            "xoxb- for a bot token or xoxp- for a user token). Copy it "
            "from your Slack app's OAuth & Permissions page. (ده ما شكلو "
            "توكن سلاك، لازم يبدأ بـ xoxb- أو xoxp-.)"
        )
    auth = validate(token)
    team = str(auth.get("team") or "")
    user = str(auth.get("user") or "")
    if not team and not user:
        raise SlackAuthError(
            "Slack accepted the token but returned no workspace or user. "
            "Slack stays disconnected. (سلاك قبل التوكن لكن ما رجّع "
            "مساحة عمل أو مستخدم.)"
        )
    save = save_bot if token.startswith("xoxb-") else save_user
    if save is None:
        save = _save_bot_token if token.startswith("xoxb-") else _save_user_token
    try:
        save(token)
    except Exception:
        raise SlackAuthError(
            "The Slack token is valid, but it could not be saved on this "
            "PC. Slack stays disconnected. (التوكن صاح لكن ما اتحفظ، "
            "سلاك لسه ما اتربط.)"
        ) from None
    account = " / ".join(x for x in (team, user) if x)
    return {"account": account, "permission": permission}


def disconnect_slack_account(
    *, delete: Optional[Callable[[], None]] = None
) -> None:
    """Delete both stored Slack token forms (bot credential + user file)."""
    if delete is not None:
        delete()
        return
    from ultron.connectors.oauth import delete_tokens
    from ultron.core.config import DEFAULT_CONFIG_DIR
    from ultron.core.credentials import delete_credential

    delete_tokens(str(DEFAULT_CONFIG_DIR / "connectors" / "slack.json"))
    delete_credential("slack", "SLACK_BOT_TOKEN")


def slack_send_allowed(
    metadata: Optional[Dict[str, Any]] = None,
    *,
    accounts_path: Optional[Path] = None,
) -> bool:
    """Send-boundary gate: read never sends, ask needs approval, write sends."""
    from ultron.connectors.account_hub import hub_write_allowed

    return hub_write_allowed("slack", metadata, accounts_path=accounts_path)
