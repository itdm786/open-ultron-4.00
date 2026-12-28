"""Real GitHub sign-in for the account hub, via the OAuth device flow.

Device flow fits a desktop/local-first app: no client secret is shipped or
stored, the user approves in their browser with a short code, and this app
polls GitHub until they do. It needs a GitHub OAuth App client ID, created
once by the user (Settings > Developer settings > OAuth Apps, with
"Enable Device Flow" checked) and supplied via the
OPENJARVIS_GITHUB_CLIENT_ID environment variable or stored in
connectors/github_oauth.json as {"client_id": "..."}. A client ID is not a
secret; no client secret is used anywhere in this flow.

On success the access token is stored in connectors/github.json as
{"token": ...} — the same file and shape the existing GitHub notifications
connector reads — plus the login and granted scopes. The account hub file
(accounts.json) only ever holds the login label and permission choice.

Permission mapping (classic OAuth App scopes):
- "read": read:user + notifications. GitHub has no read-only scope for
  private repositories (the "repo" scope is read/write), so a read-only
  connection cannot see private repos at all.
- "ask"/"write": read:user + notifications + repo. The "repo" scope can
  write at GitHub's level; the hub permission level gates writes in-app
  ("ask" needs approval first). Changing permission after connecting does
  not change granted scopes — disconnect and reconnect to change them.
"""

from __future__ import annotations

import os
import threading
import time
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Dict, Optional

from ultron.core.config import DEFAULT_CONFIG_DIR

_CONNECTORS_DIR = DEFAULT_CONFIG_DIR / "connectors"
_TOKEN_PATH = _CONNECTORS_DIR / "github.json"
_CLIENT_ID_PATH = _CONNECTORS_DIR / "github_oauth.json"

SETUP_URL = "https://github.com/settings/developers"
_DEVICE_CODE_URL = "https://github.com/login/device/code"
_ACCESS_TOKEN_URL = "https://github.com/login/oauth/access_token"
_USER_URL = "https://api.github.com/user"

GITHUB_READ_SCOPES = ("read:user", "notifications")
GITHUB_WRITE_SCOPES = ("read:user", "notifications", "repo")


class GitHubAuthError(RuntimeError):
    """User-facing sign-in failure; the hub stays disconnected."""


def scopes_for_permission(permission: str) -> tuple[str, ...]:
    if permission == "read":
        return GITHUB_READ_SCOPES
    if permission in ("ask", "write"):
        return GITHUB_WRITE_SCOPES
    raise GitHubAuthError("permission must be read, ask or write")


def resolve_client_id() -> str:
    """OAuth App client ID: bundled with official builds (one-press),
    else the user's own from env / stored file, else ""."""
    from ultron.connectors.bundled_oauth import bundled_client_credentials

    bundled = bundled_client_credentials("github")
    if bundled is not None:
        return bundled[0]
    env = os.environ.get("OPENJARVIS_GITHUB_CLIENT_ID", "").strip()
    if env:
        return env
    try:
        import json

        data = json.loads(_CLIENT_ID_PATH.read_text(encoding="utf-8"))
        return str(data.get("client_id", "")).strip()
    except (OSError, ValueError):
        return ""


def _setup_error() -> GitHubAuthError:
    return GitHubAuthError(
        "GitHub sign-in needs a one-time setup: create an OAuth App at "
        f"{SETUP_URL} (Settings > Developer settings > OAuth Apps > New OAuth App), "
        "check \"Enable Device Flow\", then set its Client ID in the "
        "OPENJARVIS_GITHUB_CLIENT_ID environment variable or in "
        f"{_CLIENT_ID_PATH} as {{\"client_id\": \"...\"}}. No client secret is needed."
    )


@dataclass
class _Pending:
    device_code: str
    client_id: str
    permission: str
    interval: int
    expires_at: float


_PENDING: Dict[str, _Pending] = {}
_PENDING_LOCK = threading.Lock()


def _post_json(url: str, payload: Dict[str, str]) -> Dict[str, Any]:
    import httpx

    resp = httpx.post(
        url,
        json=payload,
        headers={"Accept": "application/json"},
        timeout=30.0,
    )
    resp.raise_for_status()
    return resp.json()


def start_github_sign_in(permission: str = "ask") -> Dict[str, Any]:
    """Begin device flow; return what the UI shows the user.

    The device_code stays server-side; the UI gets only the user code and
    verification URL. Raises GitHubAuthError with setup instructions when
    no client ID is configured yet.
    """
    scopes = scopes_for_permission(permission)
    client_id = resolve_client_id()
    if not client_id:
        raise _setup_error()
    try:
        data = _post_json(
            _DEVICE_CODE_URL,
            {"client_id": client_id, "scope": " ".join(scopes)},
        )
    except Exception as exc:
        raise GitHubAuthError(f"Could not reach GitHub to start sign-in: {exc}") from exc
    if not data.get("device_code") or not data.get("user_code"):
        raise GitHubAuthError(
            "GitHub did not start the sign-in. Check the OAuth App client ID "
            "and that Device Flow is enabled for it."
        )
    interval = int(data.get("interval") or 5)
    expires_in = int(data.get("expires_in") or 900)
    pending_id = uuid.uuid4().hex
    with _PENDING_LOCK:
        _PENDING[pending_id] = _Pending(
            device_code=str(data["device_code"]),
            client_id=client_id,
            permission=permission,
            interval=interval,
            expires_at=time.monotonic() + expires_in,
        )
    verification_uri = str(
        data.get("verification_uri") or "https://github.com/login/device"
    )
    try:
        from ultron.core import open_browser

        open_browser(verification_uri)
    except Exception:
        pass  # The UI shows the URL and code; browser opening is a nicety.
    return {
        "pending_id": pending_id,
        "user_code": str(data["user_code"]),
        "verification_uri": verification_uri,
        "expires_in": expires_in,
        "interval": interval,
    }


def cancel_github_sign_in(pending_id: str) -> None:
    with _PENDING_LOCK:
        _PENDING.pop(pending_id, None)


def _fetch_login(token: str) -> str:
    import httpx

    resp = httpx.get(
        _USER_URL,
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/vnd.github+json",
        },
        timeout=30.0,
    )
    resp.raise_for_status()
    return str(resp.json().get("login", ""))


def complete_github_sign_in(
    pending_id: str,
    *,
    sleep: Callable[[float], None] = time.sleep,
) -> Dict[str, str]:
    """Poll GitHub until the user approves, denies, or the code expires.

    On success, stores the token in connectors/github.json and returns
    {"login": ..., "permission": ...}. On denial/expiry/cancel raises
    GitHubAuthError and stores nothing.
    """
    with _PENDING_LOCK:
        pending = _PENDING.get(pending_id)
    if pending is None:
        raise GitHubAuthError("This GitHub sign-in attempt is no longer active. Start again.")
    interval = pending.interval
    try:
        while time.monotonic() < pending.expires_at:
            with _PENDING_LOCK:
                if pending_id not in _PENDING:
                    raise GitHubAuthError("GitHub sign-in was cancelled.")
            try:
                data = _post_json(
                    _ACCESS_TOKEN_URL,
                    {
                        "client_id": pending.client_id,
                        "device_code": pending.device_code,
                        "grant_type": "urn:ietf:params:oauth:grant-type:device-code",
                    },
                )
            except Exception as exc:
                raise GitHubAuthError(f"Could not reach GitHub during sign-in: {exc}") from exc
            token = str(data.get("access_token") or "")
            if token:
                try:
                    login = _fetch_login(token)
                except Exception as exc:
                    raise GitHubAuthError(
                        f"GitHub approved the sign-in but the account could not be read: {exc}"
                    ) from exc
                if not login:
                    raise GitHubAuthError("GitHub approved the sign-in but returned no account login.")
                from ultron.security.desk_vault import write_json

                with _PENDING_LOCK:
                    if _PENDING.get(pending_id) is not pending:
                        raise GitHubAuthError("GitHub sign-in was cancelled.")
                    if time.monotonic() >= pending.expires_at:
                        raise GitHubAuthError("The GitHub sign-in code expired. Start again.")
                    write_json(
                        _TOKEN_PATH,
                        {
                            "token": token,
                            "login": login,
                            "scope": str(data.get("scope") or ""),
                            "auth": "oauth_device_flow",
                        },
                    )
                    _PENDING.pop(pending_id, None)
                return {"login": login, "permission": pending.permission}
            error = str(data.get("error") or "")
            if error == "authorization_pending":
                sleep(interval)
                continue
            if error == "slow_down":
                interval += 5
                sleep(interval)
                continue
            if error == "access_denied":
                raise GitHubAuthError("GitHub sign-in was denied. GitHub stays disconnected.")
            if error == "expired_token":
                raise GitHubAuthError("The GitHub sign-in code expired. Start again.")
            raise GitHubAuthError(
                f"GitHub sign-in did not complete ({error or 'unexpected response'})."
            )
        raise GitHubAuthError("The GitHub sign-in code expired. Start again.")
    finally:
        cancel_github_sign_in(pending_id)


def disconnect_github_account() -> None:
    """Delete the stored GitHub token. The client ID config is kept: it is
    not a secret and keeping it makes reconnecting one step."""
    try:
        _TOKEN_PATH.unlink()
    except FileNotFoundError:
        pass
