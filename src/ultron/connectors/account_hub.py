"""Account hub: one place where the user chooses which accounts to connect.

Jarvis-style rule: the assistant is connected to everything the user chose,
and to nothing they did not. Every service starts disconnected; new connections default to "ask"
(read freely, write only after Saif's approval) and can be raised to
"write" or lowered to "read" per account at any time.
The user picks the account, the permission level, and can disconnect at any
time. This module stores choices only, never secrets: tokens and keys stay in
the existing connector credential store.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

PERMISSION_LEVELS = ("off", "read", "ask", "write")
# off: not connected. read: look only. ask: act after approval. write: act freely.


@dataclass(frozen=True)
class Service:
    id: str
    name: str
    auth: str  # oauth | api_key | qr | local
    capabilities: tuple[str, ...]
    connector: str  # existing module that does the work, "" if planned


CATALOG: tuple[Service, ...] = (
    Service("google", "Google (Gmail, Calendar, Drive, Contacts, Tasks)", "oauth",
            ("mail", "calendar", "files", "contacts", "tasks"), "ultron.connectors.google_auth"),
    Service("outlook", "Outlook / Microsoft 365", "app_password",
            ("mail", "calendar"), "ultron.connectors.outlook"),
    Service("github", "GitHub", "oauth",
            ("repos", "issues", "pull_requests", "notifications"), "ultron.connectors.github_notifications"),
    Service("whatsapp", "WhatsApp", "qr",
            ("messages",), "ultron.channels.whatsapp_baileys"),
    Service("telegram", "Telegram", "api_key",
            ("messages",), "ultron.channels.telegram"),
    Service("slack", "Slack", "api_key",
            ("messages", "channels"), "ultron.connectors.slack_connector"),
    Service("discord", "Discord", "api_key",
            ("messages", "channels"), "ultron.channels.discord_channel"),
    Service("notion", "Notion", "api_key",
            ("notes", "pages"), "ultron.connectors.notion"),
    Service("dropbox", "Dropbox", "oauth",
            ("files",), "ultron.connectors.dropbox"),
    Service("spotify", "Spotify", "oauth",
            ("music",), "ultron.connectors.spotify"),
    Service("obsidian", "Obsidian (local vault)", "local",
            ("notes",), "ultron.connectors.obsidian"),
)

_BY_ID = {s.id: s for s in CATALOG}


@dataclass
class AccountHub:
    """The user's choices, persisted as JSON. No secrets in this file."""

    path: Path
    choices: dict[str, dict[str, Any]] = field(default_factory=dict)

    @classmethod
    def load(cls, path: Path) -> "AccountHub":
        hub = cls(path=path)
        if path.exists():
            hub.choices = json.loads(path.read_text(encoding="utf-8"))
        return hub

    def save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        from ultron.security.file_utils import secure_write_json

        secure_write_json(self.path,self.choices)

    def catalog(self) -> list[dict[str, Any]]:
        out = []
        for s in CATALOG:
            c = self.choices.get(s.id, {})
            out.append({
                "id": s.id, "name": s.name, "auth": s.auth,
                "capabilities": list(s.capabilities),
                "connected": bool(c.get("connected")),
                "account": c.get("account", ""),
                "permission": c.get("permission", "off"),
            })
        return out

    def connect(self, service_id: str, account: str, permission: str = "ask") -> dict[str, Any]:
        if service_id not in _BY_ID:
            raise KeyError(f"unknown service: {service_id}")
        if permission not in PERMISSION_LEVELS or permission == "off":
            raise ValueError(f"permission must be one of {PERMISSION_LEVELS[1:]}")
        self.choices[service_id] = {"connected": True, "account": account, "permission": permission}
        self.save()
        return self.choices[service_id]

    def disconnect(self, service_id: str) -> None:
        self.choices.pop(service_id, None)
        self.save()

    def set_permission(self, service_id: str, permission: str) -> None:
        if permission not in PERMISSION_LEVELS:
            raise ValueError(f"permission must be one of {PERMISSION_LEVELS}")
        if service_id not in self.choices:
            raise KeyError(f"not connected: {service_id}")
        if permission == "off":
            self.disconnect(service_id)
            return
        self.choices[service_id]["permission"] = permission
        self.save()

    def can(self, service_id: str, action: str) -> bool:
        """action: 'read' or 'write'. 'ask' means write needs approval first."""
        c = self.choices.get(service_id)
        if not c or not c.get("connected"):
            return False
        level = c.get("permission", "off")
        if action == "read":
            return level in ("read", "ask", "write")
        if action == "write":
            return level == "write"
        raise ValueError(f"unknown action: {action}")

    def needs_approval(self, service_id: str, action: str) -> bool:
        c = self.choices.get(service_id)
        return bool(c and c.get("connected") and action == "write" and c.get("permission") == "ask")


def hub_permission(service_id: str, accounts_path: Any = None) -> str:
    """Hub permission for a service, or "" if it is not hub-managed."""
    try:
        from ultron.core.paths import get_config_dir

        path = accounts_path or (get_config_dir() / "accounts.json")
        entry = AccountHub.load(path).choices.get(service_id) or {}
        if entry.get("connected"):
            return str(entry.get("permission", "ask"))
    except Exception:
        pass
    return ""


def hub_write_allowed(
    service_id: str,
    metadata: Any = None,
    *,
    accounts_path: Any = None,
) -> bool:
    """Write-boundary gate: read never writes, ask needs approval, write free.

    Not hub-managed (legacy config/env credential) keeps the old behavior.
    """
    permission = hub_permission(service_id, accounts_path)
    if permission in ("off", "read"):
        return False
    if permission == "ask":
        return bool((metadata or {}).get("approved"))
    return True
