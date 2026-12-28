"""Real WhatsApp linking for the account hub, via the Baileys QR flow.

Connecting starts the existing Baileys bridge (Node.js subprocess); the UI
shows the QR code, the user scans it with WhatsApp on their phone
(Settings > Linked devices > Link a device), and only then is the hub
choice recorded, with the linked phone number as the account label.
Timeout, cancel or bridge failure leaves WhatsApp disconnected.

Session credentials live in the bridge auth directory under the config dir
(``whatsapp_baileys_bridge/auth``); they never enter accounts.json or logs.
Disconnecting logs the linked device out and deletes that directory.

Permission meaning for WhatsApp:
- "read": receive/read messages only; sending is refused in-app.
- "ask": sending needs the user's approval first (enforced in the channel).
- "write": send freely.
New connections default to "ask".
WhatsApp itself grants a linked device full send/receive access; the levels
above are enforced inside this app, not by WhatsApp.
"""

from __future__ import annotations

import shutil
import threading
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Dict, Optional

from ultron.core.paths import get_config_dir

_RUNTIME_DIR = get_config_dir() / "whatsapp_baileys_bridge"
_AUTH_DIR = _RUNTIME_DIR / "auth"

# How long the user gets to scan before the attempt is abandoned. WhatsApp
# rotates the QR every few tens of seconds; the UI polls for the fresh one.
LINK_TIMEOUT_SECONDS = 180
# How long start waits for the first QR (or an already-linked session).
_FIRST_QR_TIMEOUT = 30


class WhatsAppAuthError(RuntimeError):
    """User-facing linking failure; the hub stays disconnected."""


@dataclass
class _Pending:
    channel: Any
    permission: str
    expires_at: float
    recorded: bool = False
    lock: threading.Lock = field(default_factory=threading.Lock)


_PENDING: Dict[str, _Pending] = {}
_CANCELLED: set[str] = set()
_PENDING_LOCK = threading.Lock()
_LINKED: list[_Pending] = []


def _new_channel() -> Any:
    from ultron.channels.whatsapp_baileys import WhatsAppBaileysChannel

    return WhatsAppBaileysChannel()


def _setup_error(detail: str) -> WhatsAppAuthError:
    return WhatsAppAuthError(
        "WhatsApp linking needs Node.js 22+ installed on this PC (the bridge "
        f"runs on Node). Install it from https://nodejs.org, then try again. ({detail})"
    )


def start_whatsapp_link(
    permission: str = "ask",
    *,
    channel_factory: Callable[[], Any] = _new_channel,
    sleep: Callable[[float], None] = time.sleep,
) -> Dict[str, Any]:
    """Start the bridge and wait for the first QR (or a live session).

    Returns {pending_id, qr_data_url, state, expires_in}. Raises
    WhatsAppAuthError with setup instructions when Node/the bridge is
    missing, so the UI shows that instead of failing silently.
    """
    if permission not in ("read", "ask", "write"):
        raise WhatsAppAuthError("permission must be read, ask or write")
    if shutil.which("node") is None:
        raise _setup_error("'node' was not found on PATH")
    channel = channel_factory()
    channel.connect()
    deadline = time.monotonic() + _FIRST_QR_TIMEOUT
    while time.monotonic() < deadline:
        if channel.link_state() in ("connected", "qr"):
            break
        if channel.link_state() == "error":
            channel.disconnect()
            raise _setup_error(channel.last_error or "bridge failed to start")
        sleep(0.25)
    else:
        channel.disconnect()
        raise WhatsAppAuthError(
            "WhatsApp bridge did not produce a QR code. Check Node.js is "
            "installed and this PC is online, then try again."
        )
    pending_id = uuid.uuid4().hex
    with _PENDING_LOCK:
        _PENDING[pending_id] = _Pending(
            channel=channel,
            permission=permission,
            expires_at=time.monotonic() + LINK_TIMEOUT_SECONDS,
        )
    return _status_payload(pending_id)


def _status_payload(pending_id: str) -> Dict[str, Any]:
    with _PENDING_LOCK:
        pending = _PENDING.get(pending_id)
    if pending is None:
        raise WhatsAppAuthError("This WhatsApp linking attempt is no longer active. Start again.")
    channel = pending.channel
    state = channel.link_state()
    if state == "connected":
        state = "connected"
    elif time.monotonic() > pending.expires_at:
        state = "expired"
    elif state == "error":
        state = "error"
    else:
        state = "waiting"
    return {
        "pending_id": pending_id,
        "state": state,
        "qr_data_url": channel.qr_data_url if state == "waiting" else "",
        "phone": channel.phone if state == "connected" else "",
        "permission": pending.permission,
        "error": channel.last_error if state == "error" else "",
        "expires_in": max(0, int(pending.expires_at - time.monotonic())),
    }


def whatsapp_link_status(pending_id: str) -> Dict[str, Any]:
    """Poll a linking attempt; on success the caller records the hub choice.

    Returns the status payload; when state is "connected" it also carries
    "phone" and "permission" for the hub record. Expired/error attempts are
    cleaned up (bridge stopped) and reported, never recorded.
    """
    with _PENDING_LOCK:
        cancelled = pending_id in _CANCELLED
        _CANCELLED.discard(pending_id)
    if cancelled:
        return {
            "pending_id": pending_id, "state": "error", "qr_data_url": "",
            "phone": "", "permission": "ask",
            "error": "WhatsApp linking was cancelled.", "expires_in": 0,
        }
    payload = _status_payload(pending_id)
    if payload["state"] in ("expired", "error"):
        _cleanup(pending_id)
        if payload["state"] == "expired":
            payload["error"] = "QR code expired before it was scanned. Start again."
    return payload


def finish_whatsapp_link(pending_id: str) -> None:
    """Drop the pending attempt after the hub recorded the connection.

    The bridge keeps running so messages can flow; only the pending
    bookkeeping goes away.
    """
    with _PENDING_LOCK:
        linked = _PENDING.pop(pending_id, None)
        if linked is not None:
            _LINKED.append(linked)


def pause_links() -> None:
    """Stop our bridge on exit without deleting its authorized session."""
    with _PENDING_LOCK:
        links = list(_PENDING.values()) + _LINKED
        _PENDING.clear()
        _LINKED.clear()
    for pending in links:
        try:
            pending.channel.disconnect()
        except Exception:
            pass


def cancel_whatsapp_link(pending_id: str) -> None:
    with _PENDING_LOCK:
        if pending_id in _PENDING:
            _CANCELLED.add(pending_id)
    _cleanup(pending_id)


def _cleanup(pending_id: str) -> None:
    with _PENDING_LOCK:
        pending = _PENDING.pop(pending_id, None)
    if pending is not None:
        try:
            pending.channel.disconnect()
        except Exception:
            pass


def disconnect_whatsapp_account(
    *, auth_dir: Optional[Path] = None
) -> None:
    """Log out the linked device and delete stored session credentials."""
    # Stop any pending/running bridge we own first so files are not in use.
    with _PENDING_LOCK:
        pendings = list(_PENDING.values()) + _LINKED
        _LINKED.clear()
        _PENDING.clear()
    for pending in pendings:
        try:
            pending.channel.logout()
        except Exception:
            try:
                pending.channel.disconnect()
            except Exception:
                pass
    target = auth_dir or _AUTH_DIR
    if target.exists():
        shutil.rmtree(target, ignore_errors=True)
