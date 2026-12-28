"""Data for the HUD's sidebar widgets: the folder you're working in, the machine,
reminders, today's calendar, weather and Ultron's notes. Read-only, local, small.

Every function returns a plain dict and never raises: a widget that can't get its data
says why in an "error" field instead of breaking the HUD.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import time
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlparse

# Editors that remember the folder of their last active window, per Windows profile.
_EDITORS = {
    "code.exe": "Code",
    "cursor.exe": "Cursor",
    "kiro.exe": "Kiro",
    "windsurf.exe": "Windsurf",
    "code - insiders.exe": "Code - Insiders",
}
_LAST: dict[str, Any] = {"path": "", "source": "", "at": 0.0}
_CACHE: dict[str, tuple[float, Any]] = {}


def _cached(key: str, seconds: float, make):
    hit = _CACHE.get(key)
    if hit and time.time() - hit[0] < seconds:
        return hit[1]
    value = make()
    _CACHE[key] = (time.time(), value)
    return value


def _file_url_path(url: str) -> str:
    """'file:///c%3A/Users/me/x' -> 'c:/Users/me/x' (Windows) or '/home/me/x'."""
    u = urlparse(url)
    if u.scheme != "file":
        return ""
    p = unquote(u.path)
    if sys.platform == "win32" and len(p) > 2 and p[0] == "/" and p[2] == ":":
        p = p[1:]
    return p


def _editor_folder(app_dir: str) -> str:
    """The folder of the editor's last active window (VS Code family storage.json)."""
    base = (
        Path(os.environ.get("APPDATA", Path.home() / "AppData" / "Roaming"))
        / app_dir
        / "User"
        / "globalStorage"
        / "storage.json"
    )
    try:
        state = json.loads(base.read_text(encoding="utf-8")).get("windowsState", {})
    except (OSError, ValueError, AttributeError):
        return ""
    last = state.get("lastActiveWindow") or {}
    url = (
        last.get("folder")
        or (last.get("workspaceIdentifier") or {}).get("configURIPath")
        or ""
    )
    path = _file_url_path(url)
    return str(Path(path).parent) if path.endswith(".code-workspace") else path


def _foreground() -> tuple[int, str]:
    """(window handle, process name) of the window in front, Windows only."""
    if sys.platform != "win32":
        return 0, ""
    import ctypes
    from ctypes import wintypes

    import psutil

    user32 = ctypes.windll.user32
    hwnd = user32.GetForegroundWindow()
    pid = wintypes.DWORD()
    user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    try:
        return hwnd, psutil.Process(pid.value).name().lower()
    except psutil.Error:
        return hwnd, ""


def _explorer_folder(hwnd: int) -> str:
    """The folder a File Explorer window shows, through the Shell's own window list."""
    try:
        import comtypes.client

        shell = comtypes.client.CreateObject("Shell.Application")
        for w in shell.Windows():
            try:
                if int(w.HWND) == int(hwnd):
                    return _file_url_path(str(w.LocationURL))
            except Exception:  # a window closing while we look
                continue
    except Exception:  # no COM here: nothing to report
        return ""
    return ""


def detect_folder() -> dict[str, str]:
    """The folder you're working in now: the editor or File Explorer window in front.

    When neither is in front (you're looking at the HUD), the last one seen is
    kept, then
    the most recently used editor folder."""
    hwnd, exe = _foreground()
    path, source = "", ""
    if exe in _EDITORS:
        path, source = _editor_folder(_EDITORS[exe]), _EDITORS[exe]
    elif exe == "explorer.exe":
        path, source = _explorer_folder(hwnd), "File Explorer"
    if path and Path(path).is_dir():
        _LAST.update(path=path, source=source, at=time.time())
    if not _LAST["path"]:
        for app in _EDITORS.values():
            if (p := _editor_folder(app)) and Path(p).is_dir():
                _LAST.update(path=p, source=app, at=0.0)
                break
    return {"path": _LAST["path"], "source": _LAST["source"]}


def _git(path: Path) -> dict[str, Any] | None:
    root = next((p for p in (path, *path.parents) if (p / ".git").exists()), None)
    if root is None:
        return None
    out: dict[str, Any] = {"root": str(root)}
    try:
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        branch = subprocess.run(
            ["git", "-C", str(root), "branch", "--show-current"],
            capture_output=True,
            text=True,
            timeout=3,
            creationflags=flags,
        )
        status = subprocess.run(
            ["git", "-C", str(root), "status", "--porcelain"],
            capture_output=True,
            text=True,
            timeout=4,
            creationflags=flags,
        )
        out["branch"] = branch.stdout.strip() or "(detached)"
        lines = [ln for ln in status.stdout.splitlines() if ln.strip()]
        out["changed"] = len(lines)
        out["changes"] = [ln[3:] for ln in lines[:6]]
    except (OSError, subprocess.SubprocessError):
        pass
    return out


def project(path: str = "") -> dict[str, Any]:
    """The folder's newest files, its folders and its git branch and changes."""
    from ultron.security.file_policy import _in_private_place

    source = "Settings"
    if not path.strip():
        found = detect_folder()
        path, source = found["path"], found["source"] or "auto"
    if not path:
        return {
            "error": "Open a folder in VS Code or File Explorer, "
            "or pick one in Settings."
        }
    p = Path(os.path.expandvars(path)).expanduser()
    if not p.is_dir():
        return {"error": f"That folder isn't there: {path}"}
    if _in_private_place(p / "x"):
        return {"error": "That folder holds keys or history, so it isn't shown."}
    entries = []
    try:
        with os.scandir(p) as it:
            for e in it:
                if e.name.startswith(".") or e.name in ("node_modules", "__pycache__"):
                    continue
                try:
                    entries.append((e.stat().st_mtime, e.name, e.is_dir()))
                except OSError:
                    continue
    except OSError as exc:
        return {"error": f"Can't read that folder: {exc.strerror or exc}"}
    entries.sort(reverse=True)
    return {
        "path": str(p),
        "name": p.name or str(p),
        "source": source,
        "folders": sum(1 for e in entries if e[2]),
        "files": sum(1 for e in entries if not e[2]),
        "recent": [{"name": n, "dir": d, "ts": int(t)} for t, n, d in entries[:8]],
        "git": _git(p),
    }


def machine() -> dict[str, Any]:
    """Top apps by memory, the system disk, battery and network speed."""
    import psutil

    heavy: dict[str, float] = {}
    for proc in psutil.process_iter(["name", "memory_info"]):
        try:
            name = (proc.info["name"] or "?").removesuffix(".exe")
            heavy[name] = heavy.get(name, 0.0) + proc.info["memory_info"].rss / 2**30
        except (psutil.Error, AttributeError, TypeError):
            continue
    disk = psutil.disk_usage(
        os.environ.get("SystemDrive", "C:") + "\\" if sys.platform == "win32" else "/"
    )
    net = psutil.net_io_counters()
    now = time.time()
    prev = _CACHE.get("net")
    _CACHE["net"] = (now, (net.bytes_sent, net.bytes_recv))
    up = down = None
    if prev and now > prev[0]:
        dt = now - prev[0]
        up = max(0.0, (net.bytes_sent - prev[1][0]) / dt / 1024)
        down = max(0.0, (net.bytes_recv - prev[1][1]) / dt / 1024)
    battery = None
    try:
        b = psutil.sensors_battery()
        if b is not None:
            battery = {"pct": round(b.percent), "plugged": bool(b.power_plugged)}
    except (AttributeError, OSError):
        pass
    return {
        "top": [
            {"name": n, "gb": round(g, 1)}
            for n, g in sorted(heavy.items(), key=lambda x: -x[1])[:5]
        ],
        "disk": {
            "free_gb": round(disk.free / 2**30),
            "total_gb": round(disk.total / 2**30),
            "pct": disk.percent,
        },
        "battery": battery,
        "net_kbs": None if up is None else {"up": round(up), "down": round(down)},
    }


def reminders() -> dict[str, Any]:
    try:
        from ultron.server import assistant_tools

        return assistant_tools.run("list_reminders", {}, "")
    except Exception as exc:  # no reminders table yet, or the scheduler is off
        return {"reminders": [], "error": str(exc)[:120]}


def calendar() -> dict[str, Any]:
    def make():
        try:
            from ultron.server import assistant_tools

            return {"events": assistant_tools.calendar_events("today", 1)}
        except Exception as exc:
            return {
                "events": [],
                "error": "Connect Google Calendar in Data sources to see today here."
                if "credential" in str(exc).lower() or "token" in str(exc).lower()
                else str(exc)[:160],
            }

    return _cached("calendar", 300, make)


def weather(place: str = "") -> dict[str, Any]:
    def make():
        try:
            from ultron.server.ultron_brain import get_weather

            return get_weather(place)
        except Exception as exc:
            return {"error": str(exc)[:160]}

    return _cached(f"weather:{place}", 600, make)


def notes() -> dict[str, Any]:
    try:
        from ultron.server import assistant_tools

        return {"notes": assistant_tools.memory_facts(12)}
    except Exception as exc:
        return {"notes": [], "error": str(exc)[:120]}


WIDGETS = {
    "project": lambda q: project(q.get("path", "")),
    "machine": lambda q: machine(),
    "reminders": lambda q: reminders(),
    "calendar": lambda q: calendar(),
    "weather": lambda q: weather(q.get("place", "")),
    "notes": lambda q: notes(),
}


def widget(name: str, query: dict[str, str]) -> dict[str, Any]:
    fn = WIDGETS.get(name)
    if fn is None:
        return {"error": f"No widget called {name}"}
    try:
        return fn(query)
    except Exception as exc:  # a widget never breaks the HUD
        return {"error": str(exc)[:160]}
