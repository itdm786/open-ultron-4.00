"""Real Obsidian linking for the account hub, via local vault path.

Obsidian is local: there is no account or token, just a vault folder
on this PC. The user pastes the vault path in the Accounts page; the
server validates that the folder exists and looks like a vault (an
.obsidian folder or at least one Markdown/text note) before anything
is recorded, then stores {"vault_path": ...} in
connectors/obsidian.json. A bad path leaves Obsidian disconnected.
The hub records the vault name and note count, not file contents.

Disconnecting deletes the stored path config only; the vault itself is
never touched. Permission meaning: the existing Obsidian connector
only reads (sync/search), so there is no write path to gate yet;
obsidian_write_allowed() is the boundary any future note write must
pass ("read" never writes, "ask" needs approval, "write" free). New
connections default to "ask".
"""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any, Callable, Dict, Optional

_TEXT_EXTENSIONS = {".md", ".markdown", ".txt"}
_SKIP_DIRS = {".obsidian", ".git", ".trash", "__pycache__", "node_modules", ".venv"}
_MAX_COUNTED = 10000


class ObsidianAuthError(RuntimeError):
    """User-facing linking failure; the hub stays disconnected."""


def _count_notes(vault: Path) -> int:
    count = 0
    for root, dirs, files in os.walk(vault):
        dirs[:] = [d for d in dirs if d not in _SKIP_DIRS and not d.startswith(".")]
        for filename in files:
            if Path(filename).suffix.lower() in _TEXT_EXTENSIONS:
                count += 1
                if count >= _MAX_COUNTED:
                    return count
    return count


def connect_obsidian_account(
    vault_path: str,
    permission: str = "ask",
    *,
    save: Optional[Callable[[str], None]] = None,
) -> Dict[str, str]:
    """Validate the vault folder, then store its path. Returns hub info."""
    if permission not in ("read", "ask", "write"):
        raise ObsidianAuthError("permission must be read, ask or write")
    raw = (vault_path or "").strip().strip('"')
    if not raw:
        raise ObsidianAuthError(
            "Paste the vault folder path first. "
            "(الصق مسار مجلد الخزنة أول.)"
        )
    vault = Path(raw).expanduser()
    if not vault.is_dir():
        raise ObsidianAuthError(
            "That folder does not exist on this PC. Copy the vault "
            "path from Obsidian (vault switcher shows its location) "
            "and retry. (المجلد ده ما موجود في الجهاز؛ انسخ مسار "
            "الخزنة من Obsidian وجرّب تاني.)"
        )
    notes = _count_notes(vault)
    if not (vault / ".obsidian").is_dir() and notes == 0:
        raise ObsidianAuthError(
            "That folder has no .obsidian settings and no Markdown "
            "notes, so it does not look like a vault. Pick the vault "
            "root folder. (المجلد ده ما شكلو خزنة Obsidian؛ اختار "
            "مجلد الخزنة الأساسي.)"
        )
    resolved = str(vault.resolve())
    if save is None:
        from ultron.connectors.oauth import save_tokens
        from ultron.core.config import DEFAULT_CONFIG_DIR

        def save(value: str) -> None:
            save_tokens(
                str(DEFAULT_CONFIG_DIR / "connectors" / "obsidian.json"),
                {"vault_path": value},
            )

    try:
        save(resolved)
    except Exception:
        raise ObsidianAuthError(
            "The vault is valid, but its path could not be saved on "
            "this PC. Obsidian stays disconnected. (الخزنة صاح لكن "
            "المسار ما اتحفظ، Obsidian لسه ما اتربط.)"
        ) from None
    label = f"{vault.resolve().name} ({notes} notes)"
    return {"account": label, "permission": permission}


def disconnect_obsidian_account(
    *, delete: Optional[Callable[[], None]] = None
) -> None:
    """Delete the stored vault-path config; never touch the vault."""
    if delete is None:
        from ultron.connectors.oauth import delete_tokens
        from ultron.core.config import DEFAULT_CONFIG_DIR

        def delete() -> None:
            delete_tokens(str(DEFAULT_CONFIG_DIR / "connectors" / "obsidian.json"))

    delete()


def obsidian_write_allowed(
    metadata: Optional[Dict[str, Any]] = None,
    *,
    accounts_path: Optional[Path] = None,
) -> bool:
    """Write-boundary gate for any future Obsidian note write."""
    from ultron.connectors.account_hub import hub_write_allowed

    return hub_write_allowed("obsidian", metadata, accounts_path=accounts_path)
