"""JARVIS Desktop. Route explicit local commands first; generated text is never an action."""

from __future__ import annotations

import os
import re
import sys
import threading
import time
import unicodedata
import webbrowser
from datetime import datetime, timedelta
from ipaddress import ip_address
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import Response, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, SecretStr, StrictBool, StrictInt

from ultron.connectors import daybook
from ultron.server import desk_engines as eng
from ultron.server import desk_pc as pc
from ultron.server import desk_speech
from ultron.server import desk_windows as windows
from ultron.server.ultron_brain import _accounts_write_guard, _check
from ultron.server.ultron_safety import _lock, db, log_action, looks_secret, redact


def guard(request: Request):
    _check(request, json_body=request.method == "POST")
    _accounts_write_guard()
    try:
        local = request.client and ip_address(request.client.host).is_loopback
    except ValueError:
        local = False
    if not local:
        raise HTTPException(403, "Desktop only")


router = APIRouter(prefix="/v1/ultron/desk", dependencies=[Depends(guard)])
SITES = {
    "gmail": "https://mail.google.com/",
    "github": "https://github.com/",
    "calendar": "https://calendar.google.com/",
    "spotify": "https://open.spotify.com/",
    "drive": "https://drive.google.com/",
    "whatsapp": "https://web.whatsapp.com/",
}
WIN = {
    "calculator": "System32/calc.exe",
    "notepad": "System32/notepad.exe",
    "tasks": "System32/Taskmgr.exe",
    "explorer": "explorer.exe",
}
EDITORS = {"code": "Microsoft VS Code/Code.exe", "cursor": "cursor/Cursor.exe"}
APPS = {**SITES, **WIN, **EDITORS}
LABELS = {
    "الحاسبة": "calculator",
    "الالة الحاسبة": "calculator",
    "المفكرة": "notepad",
    "مدير المهام": "tasks",
    "الملفات": "explorer",
    "مستكشف الملفات": "explorer",
    "البريد": "gmail",
    "بريدي": "gmail",
    "التقويم": "calendar",
    "واتساب": "whatsapp",
    "سبوتيفاي": "spotify",
    "جيت هب": "github",
    "كورسور": "cursor",
    **{k: k for k in APPS},
}
SOURCES = {
    **{s: s for s in daybook.SOURCES},
    "ملخص اليوم": "all",
    "ملخص يومي": "all",
    "صباح الخير": "all",
    "وريني يومي": "all",
    "موجز اليوم": "all",
    "gmail": "inbox",
    "البريد": "inbox",
    "اقرا بريدي": "inbox",
    "بريدي": "inbox",
    "الايميلات": "inbox",
    "التقويم": "calendar",
    "مواعيدي": "calendar",
    "مواعيد اليوم": "calendar",
    "اجتماعاتي": "calendar",
    "اخر ملفاتي": "drive",
    "ملفاتي": "drive",
    "درايف": "drive",
    "جيت هب": "github",
    "اشعارات github": "github",
    "اشعارات جيت هب": "github",
    "واتساب": "whatsapp",
    "اوتلوك": "outlook",
    "سلاك": "slack",
    "نوشن": "notion",
    "ديسكورد": "discord",
    "دروب بوكس": "dropbox",
    "سبوتيفاي": "spotify",
    "تيليجرام": "telegram",
    "اوبسيديان": "obsidian",
}
SCHEMA = "CREATE TABLE IF NOT EXISTS desk_items(id INTEGER PRIMARY KEY AUTOINCREMENT,kind TEXT,text TEXT,due INTEGER)"


class Profile(BaseModel):
    name: str = Field(default="", max_length=36)
    speak: bool = True
    notes: bool = False
    routine: list[str] = Field(default_factory=list, max_length=6)
    sensitivity: Literal["low", "normal", "high"] = "normal"
    model: str = Field(default="", max_length=180)


class Speech(BaseModel):
    model_config = ConfigDict(extra="forbid")
    text: str = Field(min_length=1, max_length=200)


@router.get("/speech/status")
def speech_status():
    try:
        output = windows.audio() if sys.platform == "win32" else None
    except windows.Problem:
        output = "تعذّر قراءة مستوى الصوت. راجع جهاز الإخراج في ويندوز."
    return {"bundled": desk_speech.installed(), "output": output}


@router.post("/speech")
def speech(data: Speech):
    text = " ".join(data.text.split())
    if not any(c.isalnum() for c in text) or looks_secret(text) or "\x00" in text:
        raise HTTPException(422, "تجاوزت قراءة هذا النص.")
    try:
        audio = desk_speech.render(text)
    except desk_speech.Unavailable:
        raise HTTPException(503, "تعذّر تشغيل الصوت المدمج.") from None
    return Response(audio, media_type="audio/wav", headers={"Cache-Control": "no-store"})


class Entry(BaseModel):
    kind: Literal["note", "reminder"]
    text: str = Field(min_length=1, max_length=400)
    due: int | None = None


class Remove(BaseModel):
    id: int = Field(gt=0)


class Turn(BaseModel):
    role: Literal["assistant", "user"]
    content: str = Field(max_length=2000)


class Query(BaseModel):
    text: str = Field(min_length=1, max_length=4000)
    history: list[Turn] = Field(default_factory=list, max_length=8)


class Consent(BaseModel):
    confirmed: Literal[True]


class Launch(Consent):
    app: str


class Pull(Consent):
    model: str


class Service(BaseModel):
    service: str


class Key(BaseModel):
    key: SecretStr


class Task(Consent):
    text: str = Field(min_length=1, max_length=4000)
    session: str = Field(pattern="^[0-9a-f]{32}$")


class Control(BaseModel):
    handle: str = Field(min_length=15, max_length=64)
    stop: bool = False


def profile():
    with _lock, db() as con:
        value = con.execute("SELECT v FROM kv WHERE k='desk_profile'").fetchone()
    return Profile.model_validate_json(value[0]) if value else Profile()


def items():
    with _lock, db() as con:
        con.execute(SCHEMA)
        rows = con.execute(
            "SELECT id,kind,text,due FROM desk_items ORDER BY due IS NULL,due ASC,id DESC"
        )
        return [dict(id=i, kind=k, text=t, due=d) for i, k, t, d in rows]


@router.get("/overview")
def overview():
    return dict(
        items=items(),
        profile=profile(),
        hermes=bool(eng.hermes.key),
        handle=eng.hermes.handle,
        windows=sys.platform == "win32",
    )


@router.post("/profile")
def save(settings: Profile):
    if (
        any(n not in APPS for n in settings.routine)
        or looks_secret(settings.name)
        or looks_secret(settings.model)
    ):
        raise HTTPException(422, "راجع الاسم والاختيارات.")
    with _lock, db() as con:
        con.execute(
            "INSERT OR REPLACE INTO kv(k,v) VALUES('desk_profile',?)",
            (settings.model_dump_json(),),
        )
    return settings


@router.post("/items")
def add(entry: Entry):
    text = entry.text.strip()
    now = int(time.time())
    if not text or looks_secret(text):
        raise HTTPException(422, "اكتب ملاحظة خالية من المفاتيح وكلمات المرور.")
    if entry.kind == "reminder" and not (
        entry.due and now < entry.due <= now + 366 * 86400
    ):
        raise HTTPException(422, "اختر موعداً قادماً خلال سنة.")
    if entry.kind == "note" and entry.due is not None:
        raise HTTPException(422, "الملاحظة بدون موعد.")
    with _lock, db() as con:
        con.execute(SCHEMA)
        if con.execute("SELECT COUNT(*) FROM desk_items").fetchone()[0] >= 250:
            raise HTTPException(409, "أكمل بعض المهام أولاً.")
        con.execute(
            "INSERT INTO desk_items(kind,text,due) VALUES(?,?,?)",
            (entry.kind, text, entry.due),
        )
    log_action("desk", "add_" + entry.kind, {}, "ok")
    return {"ok": True}


@router.post("/remove")
def remove(entry: Remove):
    with _lock, db() as con:
        con.execute(SCHEMA)
        if not con.execute("DELETE FROM desk_items WHERE id=?", (entry.id,)).rowcount:
            raise HTTPException(404, "العنصر غير موجود.")
    return {"ok": True}


@router.get("/engines")
def engines():
    return {**eng.models(), "download": eng.download()}


@router.post("/pull")
def pull(info: Pull):
    if not eng.models()["available"]:
        raise HTTPException(503, "لم يجهز المحرك المحلي بعد.")
    return eng.download(info.model)


@router.post("/check")
def check(info: Service):
    if info.service not in ("google", "github", *daybook.EXTRA):
        raise HTTPException(422, "اختر خدمة معروفة.")
    return {s["source"]: s["status"] for s in daybook.brief(info.service)}


def open_app(app):
    if app in SITES:
        return webbrowser.open_new_tab(SITES[app])
    if sys.platform != "win32":
        return False
    if app in WIN:
        target = Path(os.environ["SystemRoot"]) / WIN[app]
    elif app in EDITORS:
        roots = [
            Path(os.environ["LOCALAPPDATA"]) / "Programs",
            Path(os.environ["ProgramFiles"]),
        ]
        target = next(
            (x / EDITORS[app] for x in roots if (x / EDITORS[app]).is_file()), None
        )
        if target is None:
            return False
    else:
        return False
    os.startfile(str(target))
    return True


def execute(name):
    if name not in APPS:
        raise HTTPException(422, "اسم برنامج غير مدعوم.")
    try:
        return bool(open_app(name))
    except (OSError, KeyError, webbrowser.Error):
        return False


@router.post("/launch")
def launch(info: Launch):
    if not execute(info.app):
        raise HTTPException(409, "تعذّر فتح البرنامج. تأكد من تثبيته.")
    return {"ok": True}


welcome_lock = threading.Lock()
next_welcome = 0


@router.post("/welcome")
def welcome(info: Consent):
    global next_welcome
    with welcome_lock:
        if time.monotonic() < next_welcome:
            raise HTTPException(429, "بدأ الترحيب للتو.")
        next_welcome = time.monotonic() + 6
    settings = profile()
    greeting = "صباح الخير" if datetime.now().hour < 12 else "مساء الخير"
    if settings.name:
        greeting += " يا " + settings.name
    n = sum(i["kind"] == "reminder" for i in items())
    return {
        "text": greeting
        + ". معاك جارفيس. "
        + (f"عندك {n} من التذكيرات." if n else "يومك خالي من التذكيرات."),
        "results": {name: execute(name) for name in dict.fromkeys(settings.routine)},
    }


def norm(text):
    text = "".join(
        c
        for c in unicodedata.normalize("NFC", text)
        if unicodedata.category(c) != "Mn" and c != "ـ"
    )
    return " ".join(
        text.lower()
        .translate(str.maketrans("أإآ٠١٢٣٤٥٦٧٨٩", "ااا0123456789"))
        .strip(" ،:،.!?؟")
        .split()
    )


def reminder(text):
    found = re.fullmatch(
        r"(?:ذكّرني|ذكرني|نبّهني|نبهني)\s+(?:بعد\s+(\d{1,4})\s+"
        r"(دقيقة|دقيقه|دقائق|دقايق|ساعة|ساعات|ساعه)|"
        r"(اليوم|بكرة|بكره|غداً|غدا)\s+(?:الساعة\s+)?(\d{1,2})[:：](\d\d))\s+(.+)",
        text,
    )
    if not found:
        return None
    number, unit, day, h, m, task = found.groups()
    now = datetime.now()
    if number:
        at = now + timedelta(minutes=int(number) * (60 if unit.startswith("س") else 1))
    else:
        try:
            at = now.replace(hour=int(h), minute=int(m), second=0, microsecond=0)
        except ValueError:
            raise HTTPException(422, "اكتب الوقت بنظام 24 ساعة.") from None
        if day != "اليوم":
            at += timedelta(days=1)
    return int(at.timestamp()), task.strip()


def local(text):
    return {"type": "local", "text": text}


def command(text):
    raw = re.sub(
        r"^(?:(?:يا|hey)\s+)?(?:جار[فڤ]يس|jarvis)[\s،,:]+", "", text.strip(), flags=re.I
    ).strip()
    key = norm(raw)
    if key in SOURCES:
        return {"type": "brief", "sections": daybook.brief(SOURCES[key])}
    if key in ("جهز المكتب", "جهز مكتبي", "وضع العمل", "ابدا يومي", "start my day"):
        return {"type": "welcome", "text": "تشغيل روتين الترحيب"}
    if key in (
        "مساعدة",
        "مرحبا",
        "السلام عليكم",
        "هلا",
        "اهلا",
        "جارفيس",
        "من انت",
        "hello",
        "hi",
        "help",
    ):
        return local("أهلاً بيك، أنا جارفيس. جرّب «ملخص اليوم» أو «احفظ رقم المكتب ٢١».")
    if key in ("الساعة كم", "كم الساعة", "الوقت", "التاريخ", "اليوم شنو", "time"):
        return local(f"حسب توقيت جهازك، الآن {datetime.now():%H:%M · %Y-%m-%d}.")
    if key in ("ملاحظاتي", "تذكيراتي", "مهامي", "ذاكرتي", "شنو عندي"):
        kind = "note" if key in ("ملاحظاتي", "ذاكرتي") else "reminder"
        lines = [
            (
                datetime.fromtimestamp(i["due"]).strftime("%d/%m %H:%M · ")
                if i["due"]
                else ""
            )
            + i["text"]
            for i in items()
            if i["kind"] == kind
        ]
        return local("\n".join(lines[:15]) or "ما في شيء مسجّل لحدي الآن.")
    app = re.fullmatch(r"(?:افتح|شغل|open) (.+)", key)
    if app:
        name = LABELS.get(app[1])
        if name:
            return {"type": "app", "text": "فتح " + app[1], "app": name}
        return local(
            "البرنامج غير موجود ضمن اختصارات الفتح. متاح الحاسبة والمفكرة والملفات وCursor وVS Code وصفحات الحسابات."
        )
    target = re.fullmatch(
        r"(?:انا )?(?:عندي|انجزت|وصلت|خلصت) (\d{1,6})(?: طلب(?:ات)?)? (?:و)?"
        r"(?:الهدف|هدفي|التارجت|محتاج|احتاج) (\d{1,6})(?: طلب(?:ات)?)?(?: باقي (?:لي )?كم)?",
        key.replace("،", "").replace(",", ""),
    )
    if target:
        done, goal = map(int, target.groups())
        if not goal:
            return local("الهدف لازم يكون أكبر من صفر.")
        delta = goal - done
        msg = (
            f"باقي ليك {delta} طلب"
            if delta > 0
            else ("حققت الهدف" if not delta else f"تجاوزت الهدف بـ {-delta} طلب")
        )
        return local(f"{msg}. أنجزت {done} من {goal} ({done / goal:.1%}).")
    note = re.fullmatch(r"(?:احفظ|تذكر|افتكر|سجّل|سجل|remember)\s+(.+)", raw, re.I)
    rem = reminder(raw)
    if note or rem:
        due, value = rem if rem else (None, note[1])
        if not 1 <= len(value) <= 400:
            raise HTTPException(422, "اكتب نصاً حتى 400 حرف.")
        add(Entry(kind="reminder" if due else "note", text=value, due=due))
        if due:
            return local(
                f"ضبطت التذكير ليوم {datetime.fromtimestamp(due):%d/%m الساعة %H:%M}. خلّي جارفيس مفتوح."
            )
        return local("حفظت الملاحظة على جهازك.")
    if key.startswith(("ذكرني", "نبهني")):
        return local("لسه ما سجلت التذكير. جرّب «ذكرني بكرة 08:30 بمراجعة البريد».")


@router.post("/ask")
def ask(data: Query, request: Request):
    text = data.text.strip()
    if not text or looks_secret(text):
        raise HTTPException(422, "احذف المفاتيح وكلمات المرور أولاً.")
    result = pc_request(request, text, False)
    if result:
        return result
    result = command(text)
    if result:
        return result
    pref = profile()
    notes = (
        [i["text"] for i in items() if i["kind"] == "note"][:10] if pref.notes else []
    )
    history = [{"role": t.role, "content": redact(t.content)} for t in data.history]
    return StreamingResponse(
        eng.chat(text, pref.model, history, notes), media_type="application/x-ndjson"
    )


@router.post("/hermes/connect")
def connect(data: Key):
    return eng.hermes.configure(data.key.get_secret_value().strip())


@router.post("/hermes/start")
def start(task: Task):
    if not task.text.strip() or looks_secret(task.text):
        raise HTTPException(422, "راجع نص المهمة.")
    return eng.hermes.start(task.text.strip(), task.session)


@router.post("/hermes/status")
def poll(job: Control):
    return eng.hermes.poll(job.handle, job.stop)


class StrictCommand(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Ticket(StrictCommand):
    token: str = Field(pattern=r"^[a-zA-Z0-9_-]{32}$")


class Choose(Ticket):
    choice: StrictInt = Field(ge=0, le=20)
    confirmed: StrictBool
    phrase: str = Field(default="", max_length=32)


class PCText(StrictCommand):
    text: str = Field(min_length=1, max_length=1500)


class Shortcut(StrictCommand):
    name: str = Field(min_length=1, max_length=36)
    commands: str = Field(default="", max_length=500)
    remove: StrictBool = False


def pc_request(request, text, preview):
    try:
        return pc.route(text, request.app.state.pc, norm, LABELS, preview=preview)
    except Exception as exc:
        return pc.text(pc.friendly(exc), failed=True)


@router.post("/pc/preview")
def pc_preview(data: PCText, request: Request):
    if not data.text.strip() or looks_secret(data.text):
        raise HTTPException(422, "اكتب طلباً بدون أي مفاتيح أو كلمات مرور.")
    return pc_request(request, data.text, True) or pc.text(
        "اختَر أمراً من «جهازي». لم يتم التنفيذ.", failed=True
    )


@router.post("/pc/execute")
def pc_execute(data: Choose, request: Request):
    if not data.confirmed:
        raise HTTPException(422, "يلزم تأكيد الأمر.")
    try:
        return request.app.state.pc.execute(data.token, data.choice, data.phrase)
    except windows.Problem as exc:
        raise HTTPException(409, str(exc)) from None


@router.post("/pc/cancel")
def pc_cancel(data: Ticket, request: Request):
    return request.app.state.pc.cancel(data.token)


@router.get("/pc/shortcuts")
def pc_shortcuts():
    return {"shortcuts": pc.shortcuts()}


@router.post("/pc/shortcuts")
def pc_save(data: Shortcut):
    name = norm(data.name)
    if (
        not re.fullmatch(r"[\w \-]{1,36}", name)
        or looks_secret(data.name)
        or looks_secret(data.commands)
    ):
        raise HTTPException(422, "اكتب اسماً قصيراً بدون رموز خاصة أو أسرار.")
    try:
        if not data.remove:
            pc.resolve(data.commands, norm, LABELS, shortcut=True)
        return {"shortcuts": pc.save_shortcut(name, data.commands.strip(), data.remove)}
    except Exception as exc:
        raise HTTPException(422, pc.friendly(exc)) from None


@router.get("/pc/apps")
def pc_apps(refresh: bool = False):
    try:
        return {
            "apps": sorted(
                set(name for name, _ in windows.installed(force=refresh)),
                key=str.casefold,
            )
        }
    except Exception as exc:
        raise HTTPException(409, pc.friendly(exc)) from None


def pc_checks():
    # Read-only diagnostics. No input events, window changes or power requests.
    probes = [
        ("system", lambda: len(windows.status())),
        ("desktop", lambda: windows.known_folder("Desktop").is_dir()),
        ("downloads", lambda: windows.known_folder("Downloads").is_dir()),
        ("windows", lambda: len(windows.windows())),
        ("audio", lambda: bool(windows.audio())),
        ("apps", lambda: len(windows.installed(force=True))),
    ]
    for name, probe in probes:
        try:
            result = probe()
            ok = bool(result) or name == "windows"
            yield name, str(result) if type(result) is int else "", ok
        except Exception:
            yield name, "", False


@router.get("/pc/check")
def pc_check():
    return {"windows": windows.WINDOWS, "checks": list(pc_checks())}


@router.post("/pc/installed")
def pc_installed(data: PCText, request: Request):
    try:
        apps = [a for a in windows.installed() if a[0] == data.text]
        if not apps:
            raise windows.Problem("تغيّرت قائمة البرامج. حدّثها وأعد الاختيار.")
        choices = [
            (
                pc.Step(
                    "فتح " + a[0] + " · " + a[1],
                    lambda item=a: windows.dispatch_app(item),
                ),
            )
            for a in apps[:12]
        ]
        return request.app.state.pc.issue(choices, force_review=True)
    except Exception as exc:
        raise HTTPException(409, pc.friendly(exc)) from None
