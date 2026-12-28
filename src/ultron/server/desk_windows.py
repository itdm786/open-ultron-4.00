"""Windows adapters for user-selected actions. No command interpreter accepts user text."""

from __future__ import annotations

import ctypes as ct
import json
import os
import re
import subprocess
import sys
import threading
import time
import uuid
import webbrowser
from dataclasses import dataclass
from pathlib import Path

import psutil

WINDOWS = sys.platform == "win32"
KNOWN = {
    "Desktop": "B4BFCC3A-DB2C-424C-B029-7FE99A87C641",
    "Documents": "FDD39AD0-238F-46AF-ADB4-6C85480369C7",
    "Downloads": "374DE290-123F-4565-9164-39C4925E467B",
    "Music": "4BD8D571-6D19-48D3-BE97-422220080E43",
    "Pictures": "33E28130-4E1E-4676-835A-98395C3BC3BB",
    "Videos": "18989B1D-99B5-455B-841C-AB7C74E4DDFC",
}
PAGES = {
    "settings": "ms-settings:",
    "sound": "ms-settings:sound",
    "display": "ms-settings:display",
    "wifi": "ms-settings:network-wifi",
    "bluetooth": "ms-settings:bluetooth",
    "printers": "ms-settings:printers",
    "storage": "ms-settings:storagesense",
    "updates": "ms-settings:windowsupdate",
    "snip": "ms-screenclip:",
}
MEDIA = {"play": 0xB3, "next": 0xB0, "previous": 0xB1, "stop": 0xB2}


class Problem(Exception):
    """A message suitable for the local operator."""


def require_windows():
    if not WINDOWS:
        raise Problem("الأمر ده يحتاج تشغيل جارفيس على ويندوز.")


def _lib(name):
    return ct.WinDLL(name + ".dll", use_last_error=True)


def _bind(lib, name, result, *args):
    fn = getattr(lib, name)
    fn.argtypes, fn.restype = args, result
    return fn


def known_folder(name: str) -> Path:
    require_windows()
    guid = ct.create_string_buffer(uuid.UUID(KNOWN[name]).bytes_le)
    location = ct.c_void_p()
    get = _bind(
        _lib("shell32"),
        "SHGetKnownFolderPath",
        ct.c_long,
        ct.c_void_p,
        ct.c_uint32,
        ct.c_void_p,
        ct.POINTER(ct.c_void_p),
    )
    try:
        if get(guid, 0, None, ct.byref(location)) != 0 or not location.value:
            raise Problem("تعذّر الوصول لمجلد ويندوز. راجع توفره على الجهاز.")
        folder = Path(ct.wstring_at(location.value))
        if folder.drive.startswith("\\\\") or not folder.is_absolute():
            raise Problem("المجلد ليس على قرص محلي.")
        return folder
    finally:
        if location.value:
            _bind(_lib("ole32"), "CoTaskMemFree", None, ct.c_void_p)(location)


def status():
    def gib(value):
        return f"{value / 2**30:.1f}"

    mem = psutil.virtual_memory()
    disk = psutil.disk_usage(str(Path.home().anchor))
    try:
        battery = (
            psutil.sensors_battery() if hasattr(psutil, "sensors_battery") else None
        )
    except (OSError, psutil.Error, NotImplementedError):
        battery = None
    power = (
        "لا توجد قراءة"
        if battery is None
        else f"{battery.percent:.0f}% · "
        + ("متصل بالشاحن" if battery.power_plugged else "على البطارية")
    )
    return [
        ("المعالج", f"{psutil.cpu_percent(interval=0.12):.0f}%"),
        (
            "الذاكرة المستخدمة",
            f"{gib(mem.total - mem.available)} / {gib(mem.total)} GB",
        ),
        ("المساحة المتاحة", f"{gib(disk.free)} GB"),
        ("البطارية", power),
    ]


def _system(exe, *args, timeout=8):
    require_windows()
    target = Path(os.environ["SystemRoot"]) / "System32" / exe
    return subprocess.run(
        [str(target), *args],
        capture_output=True,
        timeout=timeout,
        check=True,
        stdin=subprocess.DEVNULL,
        creationflags=subprocess.CREATE_NO_WINDOW,
    ).stdout


# This query is constant. No spoken text, file name or program name is interpolated.
_START_QUERY = (
    "$ErrorActionPreference='Stop';"
    "[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false);"
    "Get-StartApps | Select-Object Name,AppID | ConvertTo-Json -Compress"
)
_apps_lock = threading.Lock()
_apps_cache = (0.0, ())


def parse_apps(raw: bytes):
    rows = json.loads(raw.decode("utf-8-sig"))
    if isinstance(rows, dict):
        rows = [rows]
    result = set()
    for app in rows:
        name, code = app.get("Name"), app.get("AppID")
        if not isinstance(name, str) or not isinstance(code, str):
            continue
        if not 1 <= len(name) <= 150 or not re.fullmatch(
            r"[\w.!{}() +\\-]{1,260}", code
        ):
            continue
        if (
            ".." in code
            or code.startswith(("\\", "-", "."))
            or re.search(r"[\x00-\x1f\u202a-\u202e\u2066-\u2069]", name)
        ):
            continue
        if re.search(r"uninstall|إلغاء تثبيت|إزالة التثبيت", name, re.I):
            continue
        result.add((name, code))
    return tuple(sorted(result, key=lambda a: a[0].casefold()))


def installed(force=False):
    global _apps_cache
    require_windows()
    with _apps_lock:
        if force or time.monotonic() >= _apps_cache[0]:
            try:
                raw = _system(
                    r"WindowsPowerShell\v1.0\powershell.exe",
                    "-NoLogo",
                    "-NoProfile",
                    "-NonInteractive",
                    "-Command",
                    _START_QUERY,
                    timeout=12,
                )
                apps = parse_apps(raw)
            except (
                OSError,
                ValueError,
                AttributeError,
                TypeError,
                subprocess.SubprocessError,
            ):
                raise Problem(
                    "ما قدرت أقرأ قائمة ابدأ. جرّب تحديث قائمة البرامج أو استخدم الاختصارات المباشرة."
                ) from None
            _apps_cache = (time.monotonic() + 90, apps)
        return _apps_cache[1]


def dispatch_app(item):
    # 'item' can only be a previously enumerated Start menu entry.
    if item not in installed():
        raise Problem("اتغيّرت قائمة البرامج. ابحث عن التطبيق تاني.")
    os.startfile("shell:AppsFolder\\" + item[1])
    return "أرسلت لويندوز طلب فتح " + item[0] + "."


def open_page(key):
    require_windows()
    os.startfile(PAGES[key])
    return "أرسلت طلب فتح الصفحة لويندوز."


def open_site(url):
    if not webbrowser.open_new_tab(url):
        raise Problem("ما قدرت أفتح المتصفح الافتراضي.")
    return "أرسلت طلب الفتح للمتصفح."


def view(path, reveal=False):
    require_windows()
    if reveal:
        subprocess.Popen(
            [
                str(Path(os.environ["SystemRoot"]) / "explorer.exe"),
                "/select,",
                str(path),
            ]
        )
        return "أرسلت طلب تحديد الملف في المستكشف."
    os.startfile(str(path))
    return "أرسلت لويندوز طلب فتح " + path.name + "."


@dataclass(frozen=True)
class Window:
    handle: int
    pid: int
    started: float
    exe: str
    title: str


def windows():
    require_windows()
    u = _lib("user32")
    hwnd, i, ptr = ct.c_void_p, ct.c_int, ct.c_ssize_t
    visible = _bind(u, "IsWindowVisible", i, hwnd)
    get_title = _bind(u, "GetWindowTextW", i, hwnd, ct.c_wchar_p, i)
    get_class = _bind(u, "GetClassNameW", i, hwnd, ct.c_wchar_p, i)
    get_pid = _bind(
        u, "GetWindowThreadProcessId", ct.c_uint32, hwnd, ct.POINTER(ct.c_uint32)
    )
    callback = ct.WINFUNCTYPE(i, hwnd, ptr)
    result = []
    protected = {
        "winlogon.exe",
        "csrss.exe",
        "dwm.exe",
        "sihost.exe",
        "lsass.exe",
        "startmenuexperiencehost.exe",
        "shellexperiencehost.exe",
        "securityhealthsystray.exe",
    }

    @callback
    def visit(handle, unused):
        if not visible(handle):
            return 1
        text = ct.create_unicode_buffer(1024)
        cls = ct.create_unicode_buffer(256)
        pid = ct.c_uint32()
        if not get_title(handle, text, len(text)) or not get_pid(handle, ct.byref(pid)):
            return 1
        get_class(handle, cls, len(cls))
        if cls.value in {
            "Shell_TrayWnd",
            "Progman",
            "WorkerW",
            "Shell_SecondaryTrayWnd",
        }:
            return 1
        title = text.value.strip()
        if (
            not title
            or pid.value in (0, os.getpid())
            or title.casefold().startswith("jarvis")
        ):
            return 1
        try:
            proc = psutil.Process(pid.value)
            if proc.name().casefold() not in protected:
                result.append(
                    Window(handle, pid.value, proc.create_time(), proc.name(), title)
                )
        except (psutil.Error, OSError):
            pass
        return 1

    if not _bind(u, "EnumWindows", i, callback, ptr)(visit, 0):
        raise Problem("تعذّر عرض النوافذ المفتوحة.")
    return result


def window_action(target, verb):
    if target not in windows():
        raise Problem("النافذة اتغيّرت أو اتقفلت. اطلبها تاني.")
    u = _lib("user32")
    handle = target.handle
    if verb == "close":
        post = _bind(
            u,
            "PostMessageW",
            ct.c_int,
            ct.c_void_p,
            ct.c_uint,
            ct.c_size_t,
            ct.c_ssize_t,
        )
        if not post(handle, 0x0010, 0, 0):
            raise Problem("ويندوز رفض طلب الإغلاق. اقفل النافذة يدوياً.")
        return "أرسلت طلب الإغلاق العادي. راجع النافذة لو طلبت حفظ."
    show = _bind(u, "ShowWindowAsync", ct.c_int, ct.c_void_p, ct.c_int)
    if verb == "focus":
        if _bind(u, "IsIconic", ct.c_int, ct.c_void_p)(handle):
            show(handle, 9)
            time.sleep(0.08)
        if not _bind(u, "SetForegroundWindow", ct.c_int, ct.c_void_p)(handle):
            raise Problem("ويندوز ما سمح بتحويل التركيز. اختر النافذة من شريط المهام.")
        return "انتقلت للنافذة المطلوبة."
    if not show(handle, {"min": 6, "max": 3, "restore": 9}[verb]):
        raise Problem("ويندوز رفض تعديل النافذة.")
    return "استلم ويندوز طلب تعديل النافذة."


def _level(verb, value):
    from pycaw.pycaw import AudioUtilities

    device = AudioUtilities.GetSpeakers()
    endpoint = device.EndpointVolume
    before = round(endpoint.GetMasterVolumeLevelScalar() * 100)
    if verb in ("mute", "unmute"):
        endpoint.SetMute(verb == "mute", None)
    elif verb in ("set", "delta"):
        desired = value if verb == "set" else min(100, max(0, before + value))
        endpoint.SetMasterVolumeLevelScalar(desired / 100.0, None)
    level = round(endpoint.GetMasterVolumeLevelScalar() * 100)
    return (
        "مستوى الصوت " + str(level) + "%" + (" · مكتوم" if endpoint.GetMute() else "")
    )


def audio(verb="read", value=0):
    require_windows()
    try:
        import comtypes

        comtypes.CoInitialize()
        try:
            return _level(verb, value)
        finally:
            comtypes.CoUninitialize()
    except Exception:
        raise Problem(
            "تعذّر الاتصال بمخرج الصوت. راجع إعدادات الصوت في ويندوز."
        ) from None


def media(verb):
    require_windows()

    # Two complete x64 INPUT records, a media key down followed by its release.
    # No arbitrary keyboard text, modifiers, coordinates or keys are accepted.
    class Key(ct.Structure):
        _fields_ = [
            ("kind", ct.c_uint32),
            ("pad", ct.c_uint32),
            ("vk", ct.c_uint16),
            ("scan", ct.c_uint16),
            ("flags", ct.c_uint32),
            ("time", ct.c_uint32),
            ("extra", ct.c_uint64),
            ("tail", ct.c_uint64),
        ]

    u = _lib("user32")
    pair = (Key * 2)(
        Key(kind=1, vk=MEDIA[verb], flags=1), Key(kind=1, vk=MEDIA[verb], flags=3)
    )
    send = _bind(u, "SendInput", ct.c_uint, ct.c_uint, ct.POINTER(Key), ct.c_int)
    if (
        ct.sizeof(ct.c_void_p) != 8
        or ct.sizeof(Key) != 40
        or send(2, pair, ct.sizeof(Key)) != 2
    ):
        raise Problem("تعذّر إرسال زر الوسائط.")
    return "أرسلت أمر الوسائط. يلزم مشغّل يدعم أزرار الوسائط."


def power(verb):
    require_windows()
    if verb == "lock":
        if not _bind(_lib("user32"), "LockWorkStation", ct.c_int)():
            raise Problem("تعذّر قفل الجهاز.")
        return "أرسلت طلب قفل الجهاز."
    # A positive timeout implies forced closure. Never force applications to quit.
    _system("shutdown.exe", {"restart": "/r", "shutdown": "/s"}[verb], "/t", "0")
    return "استلم ويندوز طلب الطاقة. راجع أي تنبيه لحفظ ملفاتك."
