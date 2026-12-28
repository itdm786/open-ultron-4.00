"""Real Notion linking for the account hub, via an integration token.

Notion's public OAuth needs a registered integration with a client
secret, which this fork does not ship, so the user creates an internal
integration at notion.so/my-integrations and pastes its secret into the
Accounts page (password field). The server validates it with Notion's
GET /v1/users/me before anything is recorded; only then is the token
stored in connectors/notion.json (the file the Notion sync connector
already reads) and the workspace/bot name recorded in the hub. An
invalid token leaves Notion disconnected. The token never enters
accounts.json, the UI again, or logs. Pages must also be shared with
the integration in Notion before sync can see them.

Disconnecting deletes the stored token file. Permission meaning: the
existing Notion connector only reads (sync), so there is no write path
to gate yet; notion_write_allowed() is the boundary any future Notion
write must pass ("read" never writes, "ask" needs approval, "write"
free). New connections default to "ask". Notion integration capabilities
(read/insert/update content) are set on the integration itself and also
limit what the token can do.
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any, Callable, Dict, Optional

_TOKEN_SHAPE = re.compile(r"^(ntn_|secret_)[A-Za-z0-9_-]{20,}$")
_NOTION_VERSION = "2022-06-28"


class NotionAuthError(RuntimeError):
    """User-facing linking failure; the hub stays disconnected."""


def _get_me(token: str) -> Dict[str, Any]:
    """Call Notion users/me. Raises NotionAuthError, never echoing token."""
    import httpx

    try:
        resp = httpx.get(
            "https://api.notion.com/v1/users/me",
            headers={
                "Authorization": f"Bearer {token}",
                "Notion-Version": _NOTION_VERSION,
            },
            timeout=15.0,
        )
    except Exception:
        raise NotionAuthError(
            "Could not reach Notion to check the token. Check this PC is "
            "online, then try again. (ما قدرنا نوصل نوشن للتحقق من "
            "التوكن، اتأكد من النت وجرّب تاني.)"
        ) from None
    if resp.status_code != 200:
        raise NotionAuthError(
            "Notion rejected that integration token. Copy the Internal "
            "Integration Secret again from notion.so/my-integrations and "
            "retry. (نوشن رفض التوكن ده، انسخ سر التكامل تاني وجرّب.)"
        )
    try:
        data = resp.json()
    except Exception:
        data = {}
    if data.get("type") != "bot":
        raise NotionAuthError(
            "That token is not a Notion integration token. Create an "
            "internal integration and paste its secret. (التوكن ده ما "
            "حق تكامل نوشن.)"
        )
    return data


def _account_label(me: Dict[str, Any]) -> str:
    bot = me.get("bot") or {}
    workspace = str(bot.get("workspace_name") or "")
    name = str(me.get("name") or "")
    return " / ".join(x for x in (workspace, name) if x)


def connect_notion_account(
    token: str,
    permission: str = "ask",
    *,
    validate: Callable[[str], Dict[str, Any]] = _get_me,
    save: Optional[Callable[[str], None]] = None,
) -> Dict[str, str]:
    """Validate the token with users/me, then store it. Returns hub info."""
    if permission not in ("read", "ask", "write"):
        raise NotionAuthError("permission must be read, ask or write")
    token = (token or "").strip()
    if not _TOKEN_SHAPE.match(token):
        raise NotionAuthError(
            "That does not look like a Notion integration secret (it "
            "should start with ntn_ or secret_). Copy it from "
            "notion.so/my-integrations. (ده ما شكلو سر تكامل نوشن، "
            "لازم يبدأ بـ ntn_ أو secret_.)"
        )
    me = validate(token)
    account = _account_label(me)
    if not account:
        raise NotionAuthError(
            "Notion accepted the token but returned no workspace or bot "
            "name. Notion stays disconnected. (نوشن قبل التوكن لكن ما "
            "رجّع اسم مساحة عمل.)"
        )
    if save is None:
        from ultron.connectors.oauth import save_tokens
        from ultron.core.config import DEFAULT_CONFIG_DIR

        def save(value: str) -> None:
            save_tokens(
                str(DEFAULT_CONFIG_DIR / "connectors" / "notion.json"),
                {"token": value},
            )

    try:
        save(token)
    except Exception:
        raise NotionAuthError(
            "The Notion token is valid, but it could not be saved on "
            "this PC. Notion stays disconnected. (التوكن صاح لكن ما "
            "اتحفظ، نوشن لسه ما اتربط.)"
        ) from None
    return {"account": account, "permission": permission}


def disconnect_notion_account(
    *, delete: Optional[Callable[[], None]] = None
) -> None:
    """Delete the stored integration token file."""
    if delete is None:
        from ultron.connectors.oauth import delete_tokens
        from ultron.core.config import DEFAULT_CONFIG_DIR

        def delete() -> None:
            delete_tokens(str(DEFAULT_CONFIG_DIR / "connectors" / "notion.json"))

    delete()


def notion_write_allowed(
    metadata: Optional[Dict[str, Any]] = None,
    *,
    accounts_path: Optional[Path] = None,
) -> bool:
    """Write-boundary gate for any future Notion write path."""
    from ultron.connectors.account_hub import hub_write_allowed

    return hub_write_allowed("notion", metadata, accounts_path=accounts_path)
