"""JARVIS Desktop credential storage, scoped to the current Windows user.

Existing plaintext settings remain readable. Write credentials only after
DPAPI succeeds, then use the existing atomic file helper. Never fall back to
plaintext if a protected value cannot be opened, including on another OS.
"""

from __future__ import annotations

import base64
import ctypes
import json
import sys
from pathlib import Path

from ultron.security.file_utils import secure_write_json

_ENABLED = False
_MARKER = "_jarvis_windows_dpapi_v1"
_PREFIX = "jarvis:dpapi:v1:"


class VaultError(OSError):
    """The current Windows profile could not open or protect a credential."""


def enable_for_desktop() -> None:
    global _ENABLED
    _ENABLED = sys.platform == "win32"


class _Blob(ctypes.Structure):
    _fields_ = [("length", ctypes.c_uint32), ("data", ctypes.c_void_p)]


def _dpapi(payload: bytes, context: str, *, decrypt: bool) -> bytes:
    """Use CryptProtectData/CryptUnprotectData without machine scope or UI."""
    if sys.platform != "win32":
        raise VaultError("Windows account required")
    void = ctypes.c_void_p
    blob = ctypes.POINTER(_Blob)
    raw = ctypes.create_string_buffer(payload)
    purpose = ("JARVIS/Desktop/v1/" + context).encode("utf-8")
    entropy = ctypes.create_string_buffer(purpose)
    data = _Blob(len(payload), ctypes.addressof(raw))
    label = _Blob(len(purpose), ctypes.addressof(entropy))
    result = _Blob()
    try:
        api = ctypes.WinDLL("crypt32.dll", use_last_error=True)
        kernel = ctypes.WinDLL("kernel32.dll", use_last_error=True)
        fn = api.CryptUnprotectData if decrypt else api.CryptProtectData
        fn.argtypes = [blob, void, blob, void, void, ctypes.c_uint32, blob]
        fn.restype = ctypes.c_int
        free = kernel.LocalFree
        free.argtypes = [void]
        free.restype = void
        # CRYPTPROTECT_UI_FORBIDDEN = 1. No service or machine keys.
        if not fn(
            ctypes.byref(data),
            None,
            ctypes.byref(label),
            None,
            None,
            1,
            ctypes.byref(result),
        ):
            raise VaultError("Windows protection unavailable")
        try:
            if not result.data or not result.length:
                raise VaultError("Empty DPAPI result")
            return ctypes.string_at(result.data, result.length)
        finally:
            if result.data:
                ctypes.memset(result.data, 0, result.length)
                free(result.data)
    except (OSError, AttributeError) as exc:
        raise VaultError("Windows protection unavailable") from exc
    finally:
        ctypes.memset(ctypes.addressof(raw), 0, len(payload))


def seal(value: str, context: str) -> str:
    ciphertext = _dpapi(value.encode("utf-8"), context, decrypt=False)
    return _PREFIX + base64.b64encode(ciphertext).decode("ascii")


def unseal(value: str, context: str) -> str:
    if not isinstance(value, str) or not value.startswith(_PREFIX):
        return value
    try:
        data = base64.b64decode(value[len(_PREFIX) :], validate=True)
        if not data:
            raise ValueError
        return _dpapi(data, context, decrypt=True).decode("utf-8")
    except (ValueError, OSError):
        raise VaultError("Reopen in the original Windows profile") from None


def store_value(value: str, context: str, previous: str = "") -> str:
    if _ENABLED or (isinstance(previous, str) and previous.startswith(_PREFIX)):
        return seal(value, context)
    return value


def read_json(path: Path) -> dict:
    obj = json.loads(path.read_text(encoding="utf-8"))
    if isinstance(obj, dict) and _MARKER in obj:
        value = obj[_MARKER]
        if not isinstance(value, str) or not value.startswith(_PREFIX):
            raise VaultError("Invalid credential envelope")
        return json.loads(unseal(value, path.name.casefold()))
    return obj


def write_json(path: Path, obj: dict) -> None:
    protected = _ENABLED
    if not protected and path.exists():
        protected = _MARKER in path.read_text(encoding="utf-8", errors="replace")
    if protected:
        value = seal(json.dumps(obj, ensure_ascii=False), path.name.casefold())
        obj = {_MARKER: value}
    secure_write_json(path, obj)


def check() -> None:
    if _ENABLED:
        if unseal(seal("JARVIS عربي", "self-test"), "self-test") != "JARVIS عربي":
            raise VaultError("Credential protection check failed")
        print("Windows credential protection: OK")
