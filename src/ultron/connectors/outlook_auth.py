"""Real Outlook linking for the account hub, via IMAP app password.

The existing Outlook connector reads mail over IMAP with a Microsoft app
password (no shipped Microsoft OAuth client in this fork), so the user
enters their email and an app password in the Accounts page. The server
validates with a real IMAP LOGIN + read-only INBOX select (the
connector's connect_with_credentials) before anything is recorded; only
then are the credentials stored in connectors/outlook.json, the file the
Outlook sync connector already reads. A rejected login leaves Outlook
disconnected. The app password never enters accounts.json, the UI
again, or logs. Note: Microsoft has been retiring basic IMAP auth, so
some accounts (especially work/school Microsoft 365) may refuse app
passwords entirely; the error says so.

Disconnecting deletes the stored credential file. Permission meaning:
the existing Outlook connector only reads (sync), so there is no write
path to gate yet; outlook_write_allowed() is the boundary any future
Outlook write (send/move/delete) must pass ("read" never writes, "ask"
needs approval, "write" free). New connections default to "ask".
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any, Callable, Dict, Optional

_EMAIL_SHAPE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


class OutlookAuthError(RuntimeError):
    """User-facing linking failure; the hub stays disconnected."""


def connect_outlook_account(
    email_address: str,
    app_password: str,
    permission: str = "ask",
    *,
    connector: Any = None,
) -> Dict[str, str]:
    """Validate IMAP login, then store credentials. Returns hub info."""
    if permission not in ("read", "ask", "write"):
        raise OutlookAuthError("permission must be read, ask or write")
    email_address = (email_address or "").strip()
    app_password = (app_password or "").strip()
    if not _EMAIL_SHAPE.match(email_address):
        raise OutlookAuthError(
            "Enter the Outlook email address first. "
            "(دخّل إيميل Outlook أول.)"
        )
    if not app_password:
        raise OutlookAuthError(
            "Enter a Microsoft app password (not your normal password). "
            "Create one at account.microsoft.com/security. "
            "(دخّل كلمة مرور تطبيق من مايكروسوفت، ما كلمة مرورك العادية.)"
        )
    if connector is None:
        from ultron.connectors.outlook import OutlookConnector

        connector = OutlookConnector()
    try:
        # Real LOGIN + read-only INBOX select; persists outlook.json
        # only after validation succeeds.
        connector.connect_with_credentials(email_address, app_password)
    except Exception:
        raise OutlookAuthError(
            "Outlook rejected that sign-in. Check the email and use an "
            "app password from account.microsoft.com/security (2FA must "
            "be on). Some Microsoft 365 work/school accounts block app "
            "passwords entirely. (Outlook رفض الدخول؛ اتأكد من الإيميل "
            "واستعمل كلمة مرور تطبيق، وبعض حسابات الشغل بتمنعها أصلاً.)"
        ) from None
    return {"account": email_address, "permission": permission}


def disconnect_outlook_account(
    *, delete: Optional[Callable[[], None]] = None
) -> None:
    """Delete the stored Outlook credential file."""
    if delete is None:
        from ultron.connectors.oauth import delete_tokens
        from ultron.core.config import DEFAULT_CONFIG_DIR

        def delete() -> None:
            delete_tokens(str(DEFAULT_CONFIG_DIR / "connectors" / "outlook.json"))

    delete()


def outlook_write_allowed(
    metadata: Optional[Dict[str, Any]] = None,
    *,
    accounts_path: Optional[Path] = None,
) -> bool:
    """Write-boundary gate for any future Outlook write path."""
    from ultron.connectors.account_hub import hub_write_allowed

    return hub_write_allowed("outlook", metadata, accounts_path=accounts_path)
