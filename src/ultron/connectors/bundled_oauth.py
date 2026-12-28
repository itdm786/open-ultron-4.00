"""Bundled OAuth client credentials for official Ultron builds.

One-press connect: end users of an official release should only press
"Sign in". That works when the release ships the product's own registered
OAuth app credentials (the same way every commercial app does), so the
user never creates a developer app or pastes a client ID/secret.

Where bundled credentials come from (first match wins, per service):
1. Environment: ``ULTRON_{SERVICE}_CLIENT_ID`` / ``_CLIENT_SECRET``
   (release packaging / CI injection; ``OPENJARVIS_`` prefix also honoured
   for developer builds).
2. A JSON config file injected at packaging time, never committed:
   ``$ULTRON_BUNDLED_OAUTH_CONFIG``, else ``bundled_oauth.json`` next to
   the executable / working directory, else ``configs/bundled_oauth.json``
   relative to the working directory. Shape::

       {"google":  {"client_id": "...", "client_secret": "..."},
        "github":  {"client_id": "..."},
        "dropbox": {"client_id": "...", "client_secret": "..."},
        "spotify": {"client_id": "...", "client_secret": "..."}}

   ``bundled_oauth.json`` is gitignored; see docs/product/RELEASE.md.
   Note: a desktop OAuth "secret" shipped in an installer is not truly
   secret (Google treats installed-app clients this way); the real
   protection is Google's app verification + per-user consent. Never
   commit real values to the repository.

When no bundled credentials exist (developer / source builds), the
Accounts UI falls back to the one-time manual setup fields.
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path
from typing import Optional, Tuple

_SERVICES = ("google", "github", "dropbox", "spotify")


def _config_candidates() -> list[Path]:
    candidates: list[Path] = []
    env_path = os.environ.get("ULTRON_BUNDLED_OAUTH_CONFIG", "").strip()
    if env_path:
        candidates.append(Path(env_path))
    exe_dir = Path(sys.executable).resolve().parent
    candidates.append(exe_dir / "bundled_oauth.json")
    candidates.append(Path.cwd() / "bundled_oauth.json")
    candidates.append(Path.cwd() / "configs" / "bundled_oauth.json")
    return candidates


def _load_config() -> dict:
    for path in _config_candidates():
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if isinstance(data, dict):
            return data
    return {}


def bundled_client_credentials(service: str) -> Optional[Tuple[str, str]]:
    """(client_id, client_secret) shipped with this build, or None.

    GitHub's device flow needs only a client ID, so its secret may be "".
    """
    service = service.strip().lower()
    if service not in _SERVICES:
        return None
    for prefix in ("ULTRON", "OPENJARVIS"):
        client_id = os.environ.get(f"{prefix}_{service.upper()}_CLIENT_ID", "").strip()
        client_secret = os.environ.get(
            f"{prefix}_{service.upper()}_CLIENT_SECRET", ""
        ).strip()
        if client_id and (client_secret or service == "github"):
            return client_id, client_secret
    entry = _load_config().get(service)
    if isinstance(entry, dict):
        client_id = str(entry.get("client_id", "")).strip()
        client_secret = str(entry.get("client_secret", "")).strip()
        if client_id and (client_secret or service == "github"):
            return client_id, client_secret
    return None


def has_bundled_credentials(service: str) -> bool:
    """True when this build can offer one-press sign-in for *service*."""
    return bundled_client_credentials(service) is not None
