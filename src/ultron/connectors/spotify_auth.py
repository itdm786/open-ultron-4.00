"""Real Spotify linking for the account hub, via the shared OAuth flow.

Reuses the existing Spotify OAuth provider (browser consent + localhost
callback on port 8888, tokens in connectors/spotify.json, the file the
Spotify sync connector already reads). After consent the account is
validated with Spotify GET /v1/me before the hub records anything; if
validation fails the just-saved tokens are deleted and Spotify stays
disconnected. No shipped Spotify client exists in this fork: the user
creates an app once at developer.spotify.com/dashboard, adds redirect
URI http://127.0.0.1:8888/callback, and provides the client id/secret
via OPENJARVIS_SPOTIFY_CLIENT_ID / OPENJARVIS_SPOTIFY_CLIENT_SECRET or
the stored credential file, the same pattern as Google.

Permission mapping at the scope level: "read" requests only
user-read-recently-played (what the sync connector uses); "ask"/"write"
also request user-modify-playback-state and playlist-modify scopes,
with writes gated by the hub permission inside the app
(spotify_write_allowed; the connector itself only reads today).
Changing permission after connecting does not change granted scopes;
disconnect and reconnect to change them. Disconnecting deletes the
stored token file. New connections default to "ask".
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

READ_SCOPES: List[str] = ["user-read-recently-played"]
WRITE_SCOPES: List[str] = READ_SCOPES + [
    "user-modify-playback-state",
    "playlist-modify-public",
    "playlist-modify-private",
]


class SpotifyAuthError(RuntimeError):
    """User-facing linking failure; the hub stays disconnected."""


def _get_me(access_token: str) -> Dict[str, Any]:
    import httpx

    try:
        resp = httpx.get(
            "https://api.spotify.com/v1/me",
            headers={"Authorization": f"Bearer {access_token}"},
            timeout=15.0,
        )
    except Exception:
        raise SpotifyAuthError(
            "Could not reach Spotify to check the account. Check this "
            "PC is online, then try again. (ما قدرنا نوصل Spotify "
            "للتحقق من الحساب، اتأكد من النت وجرّب تاني.)"
        ) from None
    if resp.status_code != 200:
        raise SpotifyAuthError(
            "Spotify rejected the new sign-in. Spotify stays "
            "disconnected. (Spotify رفض تسجيل الدخول، لسه ما اتربط.)"
        )
    try:
        return resp.json()
    except Exception:
        return {}


def _account_label(me: Dict[str, Any]) -> str:
    name = str(me.get("display_name") or "")
    email = str(me.get("email") or "")
    ident = str(me.get("id") or "")
    return " / ".join(x for x in (name, email) if x) or ident


def connect_spotify_account(
    permission: str = "ask",
    *,
    run_oauth: Optional[Callable[[List[str]], Dict[str, Any]]] = None,
    validate: Callable[[str], Dict[str, Any]] = _get_me,
    delete: Optional[Callable[[], None]] = None,
) -> Dict[str, str]:
    """Run Spotify OAuth consent, validate the account, return hub info."""
    if permission not in ("read", "ask", "write"):
        raise SpotifyAuthError("permission must be read, ask or write")
    if run_oauth is None:
        from ultron.connectors.oauth import run_connector_oauth

        def run_oauth(scopes: List[str]) -> Dict[str, Any]:
            return run_connector_oauth("spotify", scopes=scopes)

    scopes = READ_SCOPES if permission == "read" else WRITE_SCOPES
    try:
        tokens = run_oauth(scopes)
    except Exception as exc:
        raise SpotifyAuthError(
            "Spotify sign-in did not complete. If this is the first "
            "time, create an app at developer.spotify.com/dashboard, "
            "add redirect URI http://127.0.0.1:8888/callback, and set "
            "OPENJARVIS_SPOTIFY_CLIENT_ID / "
            "OPENJARVIS_SPOTIFY_CLIENT_SECRET. "
            f"({exc}) (تسجيل دخول Spotify ما اكتمل.)"
        ) from None
    access_token = str((tokens or {}).get("access_token") or "")
    try:
        me = validate(access_token) if access_token else {}
        account = _account_label(me)
        if not account:
            raise SpotifyAuthError(
                "Spotify accepted the sign-in but returned no account. "
                "Spotify stays disconnected. (Spotify قبل الدخول لكن "
                "ما رجّع حساب.)"
            )
    except SpotifyAuthError:
        disconnect_spotify_account(delete=delete)
        raise
    return {"account": account, "permission": permission}


def disconnect_spotify_account(
    *, delete: Optional[Callable[[], None]] = None
) -> None:
    """Delete the stored Spotify token file."""
    if delete is None:
        from ultron.connectors.oauth import delete_tokens
        from ultron.core.config import DEFAULT_CONFIG_DIR

        def delete() -> None:
            delete_tokens(str(DEFAULT_CONFIG_DIR / "connectors" / "spotify.json"))

    delete()


def spotify_write_allowed(
    metadata: Optional[Dict[str, Any]] = None,
    *,
    accounts_path: Optional[Path] = None,
) -> bool:
    """Write-boundary gate for any Spotify write path."""
    from ultron.connectors.account_hub import hub_write_allowed

    return hub_write_allowed("spotify", metadata, accounts_path=accounts_path)
