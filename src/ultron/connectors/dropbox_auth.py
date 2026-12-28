"""Real Dropbox linking for the account hub, via the shared OAuth flow.

Uses the existing connector OAuth infrastructure (browser consent +
localhost callback, tokens in connectors/dropbox.json, the file the
Dropbox sync connector already reads). After consent the account is
validated with Dropbox users/get_current_account before the hub records
anything; if validation fails the just-saved tokens are deleted and
Dropbox stays disconnected. No shipped Dropbox client exists in this
fork: the user creates an app once at dropbox.com/developers/apps,
adds redirect URI http://127.0.0.1:8789/callback, and provides the
client id/secret via OPENJARVIS_DROPBOX_CLIENT_ID /
OPENJARVIS_DROPBOX_CLIENT_SECRET or the stored credential file, the
same pattern as Google/Spotify.

Permission mapping at the scope level: "read" requests only
account_info.read + files.metadata.read + files.content.read;
"ask"/"write" also request files.content.write + files.metadata.write,
with writes gated by the hub permission inside the app
(dropbox_write_allowed). Changing permission after connecting does not
change granted scopes; disconnect and reconnect to change them.
Disconnecting deletes the stored token file. New connections default
to "ask".
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

READ_SCOPES: List[str] = [
    "account_info.read",
    "files.metadata.read",
    "files.content.read",
]
WRITE_SCOPES: List[str] = READ_SCOPES + [
    "files.content.write",
    "files.metadata.write",
]


class DropboxAuthError(RuntimeError):
    """User-facing linking failure; the hub stays disconnected."""


def _get_current_account(access_token: str) -> Dict[str, Any]:
    import httpx

    try:
        resp = httpx.post(
            "https://api.dropboxapi.com/2/users/get_current_account",
            headers={"Authorization": f"Bearer {access_token}"},
            timeout=15.0,
        )
    except Exception:
        raise DropboxAuthError(
            "Could not reach Dropbox to check the account. Check this "
            "PC is online, then try again. (ما قدرنا نوصل Dropbox "
            "للتحقق من الحساب، اتأكد من النت وجرّب تاني.)"
        ) from None
    if resp.status_code != 200:
        raise DropboxAuthError(
            "Dropbox rejected the new sign-in. Dropbox stays "
            "disconnected. (Dropbox رفض تسجيل الدخول، لسه ما اتربط.)"
        )
    try:
        return resp.json()
    except Exception:
        return {}


def _account_label(me: Dict[str, Any]) -> str:
    name = str((me.get("name") or {}).get("display_name") or "")
    email = str(me.get("email") or "")
    return " / ".join(x for x in (name, email) if x) or email


def connect_dropbox_account(
    permission: str = "ask",
    *,
    run_oauth: Optional[Callable[[List[str]], Dict[str, Any]]] = None,
    validate: Callable[[str], Dict[str, Any]] = _get_current_account,
    delete: Optional[Callable[[], None]] = None,
) -> Dict[str, str]:
    """Run Dropbox OAuth consent, validate the account, return hub info."""
    if permission not in ("read", "ask", "write"):
        raise DropboxAuthError("permission must be read, ask or write")
    if run_oauth is None:
        from ultron.connectors.oauth import run_connector_oauth

        def run_oauth(scopes: List[str]) -> Dict[str, Any]:
            return run_connector_oauth("dropbox", scopes=scopes)

    scopes = READ_SCOPES if permission == "read" else WRITE_SCOPES
    try:
        tokens = run_oauth(scopes)
    except Exception as exc:
        raise DropboxAuthError(
            "Dropbox sign-in did not complete. If this is the first "
            "time, create an app at dropbox.com/developers/apps, add "
            "redirect URI http://127.0.0.1:8789/callback, and set "
            "OPENJARVIS_DROPBOX_CLIENT_ID / "
            "OPENJARVIS_DROPBOX_CLIENT_SECRET. "
            f"({exc}) (تسجيل دخول Dropbox ما اكتمل.)"
        ) from None
    access_token = str((tokens or {}).get("access_token") or "")
    try:
        me = validate(access_token) if access_token else {}
        account = _account_label(me)
        if not account:
            raise DropboxAuthError(
                "Dropbox accepted the sign-in but returned no account. "
                "Dropbox stays disconnected. (Dropbox قبل الدخول لكن "
                "ما رجّع حساب.)"
            )
    except DropboxAuthError:
        # Tokens were saved by the OAuth flow before validation; a
        # failed validation must not leave a half-connection behind.
        disconnect_dropbox_account(delete=delete)
        raise
    return {"account": account, "permission": permission}


def disconnect_dropbox_account(
    *, delete: Optional[Callable[[], None]] = None
) -> None:
    """Delete the stored Dropbox token file."""
    if delete is None:
        from ultron.connectors.oauth import delete_tokens
        from ultron.core.config import DEFAULT_CONFIG_DIR

        def delete() -> None:
            delete_tokens(str(DEFAULT_CONFIG_DIR / "connectors" / "dropbox.json"))

    delete()


def dropbox_write_allowed(
    metadata: Optional[Dict[str, Any]] = None,
    *,
    accounts_path: Optional[Path] = None,
) -> bool:
    """Write-boundary gate for any Dropbox write path."""
    from ultron.connectors.account_hub import hub_write_allowed

    return hub_write_allowed("dropbox", metadata, accounts_path=accounts_path)
