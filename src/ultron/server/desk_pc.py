"""Resolve explicit desktop requests to short-lived, server-side action choices."""

from __future__ import annotations

import re
import secrets
import subprocess
import threading
import time
from dataclasses import dataclass
from functools import partial
from typing import Callable
from urllib.parse import quote_plus

from ultron.server import desk_files as files
from ultron.server import desk_windows as win
from ultron.server.desk_windows import Problem
from ultron.server.ultron_safety import _lock, db

PAGES = {
    "الاعدادات": "settings",
    "اعدادات ويندوز": "settings",
    "اعدادات الجهاز": "settings",
    "settings": "settings",
    "اعدادات الصوت": "sound",
    "اعدادات الشاشة": "display",
    "اعدادات الشاشه": "display",
    "الشاشة": "display",
    "الواي فاي": "wifi",
    "الوايفاي": "wifi",
    "اعدادات الواي فاي": "wifi",
    "wifi": "wifi",
    "البلوتوث": "bluetooth",
    "bluetooth": "bluetooth",
    "الطابعات": "printers",
    "التخزين": "storage",
    "تحديثات ويندوز": "updates",
    "اداة القص": "snip",
    "اداة تصوير الشاشة": "snip",
}
SITES = {
    "يوتيوب": ("YouTube", "https://www.youtube.com/"),
    "قوقل": ("Google", "https://www.google.com/"),
    "جوجل": ("Google", "https://www.google.com/"),
    "نسق": ("نسق", "https://naseq.org/"),
    "شات جي بي تي": ("ChatGPT", "https://chatgpt.com/"),
    "فيسبوك": ("Facebook", "https://www.facebook.com/"),
    "واتس اب": ("WhatsApp Web", "https://web.whatsapp.com/"),
}
SITES.update({v[0].casefold(): v for v in SITES.values()})
ALIASES = {
    "كروم": ("google chrome", "chrome"),
    "جوجل كروم": ("google chrome", "chrome"),
    "قوقل كروم": ("google chrome", "chrome"),
    "اكسيل": ("excel",),
    "الاكسل": ("excel",),
    "اكسل": ("excel",),
    "الاكسيل": ("excel",),
    "ورد": ("word",),
    "وورد": ("word",),
    "الوورد": ("word",),
    "بوربوينت": ("powerpoint",),
    "باور بوينت": ("powerpoint",),
    "ايدج": ("microsoft edge", "msedge"),
    "ادج": ("microsoft edge", "msedge"),
    "تيمز": ("teams",),
    "زوم": ("zoom",),
    "الرسام": ("paint", "mspaint"),
    "الحاسبة": ("calculator", "calc"),
    "الملفات": ("explorer",),
    "المفكرة": ("notepad",),
    "تيليجرام": ("telegram",),
    "تليجرام": ("telegram",),
    "واتساب": ("whatsapp",),
    "ديسكورد": ("discord",),
    "فيجوال ستوديو كود": ("visual studio code", "code"),
    "فوتوشوب": ("photoshop",),
    "فايرفوكس": ("firefox",),
}
WINDOW_VERBS = {
    "كبر": ("max", "تكبير"),
    "تكبير": ("max", "تكبير"),
    "maximize": ("max", "تكبير"),
    "صغر": ("min", "تصغير"),
    "تصغير": ("min", "تصغير"),
    "minimize": ("min", "تصغير"),
    "استرجع": ("restore", "استعادة"),
    "استعد": ("restore", "استعادة"),
    "restore": ("restore", "استعادة"),
    "انتقل الى": ("focus", "انتقال إلى"),
    "حول الى": ("focus", "انتقال إلى"),
    "وريني نافذة": ("focus", "انتقال إلى"),
    "روح ل": ("focus", "انتقال إلى"),
    "focus": ("focus", "انتقال إلى"),
    "اغلق": ("close", "طلب إغلاق"),
    "اقفل": ("close", "طلب إغلاق"),
    "قفل": ("close", "طلب إغلاق"),
    "سكر": ("close", "طلب إغلاق"),
    "close": ("close", "طلب إغلاق"),
}
AUDIO = {
    "اكتم الصوت": ("mute", "كتم الصوت"),
    "كتم الصوت": ("mute", "كتم الصوت"),
    "اكتم": ("mute", "كتم الصوت"),
    "الغ كتم الصوت": ("unmute", "إلغاء الكتم"),
    "شغل الصوت": ("unmute", "إلغاء الكتم"),
    "رجع الصوت": ("unmute", "إلغاء الكتم"),
    "افتح الصوت": ("unmute", "إلغاء الكتم"),
    "فك الكتم": ("unmute", "إلغاء الكتم"),
    "mute": ("mute", "كتم الصوت"),
    "unmute": ("unmute", "إلغاء الكتم"),
}
MEDIA = {
    "التالي": ("next", "المقطع التالي"),
    "المقطع التالي": ("next", "المقطع التالي"),
    "الاغنية التالية": ("next", "المقطع التالي"),
    "السابق": ("previous", "المقطع السابق"),
    "المقطع السابق": ("previous", "المقطع السابق"),
    "شغل او اوقف": ("play", "تشغيل أو إيقاف مؤقت"),
    "وقف مؤقت": ("play", "تشغيل أو إيقاف مؤقت"),
    "شغل الموسيقى": ("play", "تشغيل أو إيقاف مؤقت"),
    "اوقف الموسيقى": ("stop", "إيقاف الوسائط"),
    "اوقف الوسائط": ("stop", "إيقاف الوسائط"),
    "وقف الموسيقى": ("stop", "إيقاف الوسائط"),
}
POWER = {
    "اقفل الشاشة": "lock",
    "اقفل الشاشه": "lock",
    "اقفل الجهاز": "lock",
    "قفل الشاشة": "lock",
    "قفل الجهاز": "lock",
    "lock pc": "lock",
    "اطفي الجهاز": "shutdown",
    "اطفئ الجهاز": "shutdown",
    "طفي الجهاز": "shutdown",
    "ايقاف التشغيل": "shutdown",
    "اغلق الجهاز": "shutdown",
    "اطفي الكمبيوتر": "shutdown",
    "shutdown": "shutdown",
    "اعد تشغيل الجهاز": "restart",
    "اعادة التشغيل": "restart",
    "اعمل ريستارت": "restart",
    "اعد التشغيل": "restart",
    "اعد تشغيل الكمبيوتر": "restart",
    "اعادة تشغيل الجهاز": "restart",
    "restart pc": "restart",
}
TITLES = {
    "lock": "قفل شاشة الجهاز",
    "shutdown": "إيقاف تشغيل الجهاز",
    "restart": "إعادة تشغيل الجهاز",
}
QUERIES = (
    "حالة الجهاز",
    "حاله الجهاز",
    "اداء الجهاز",
    "مواصفات الجهاز",
    "البطارية",
    "حالة البطارية",
    "كم البطارية",
    "المساحة",
    "المساحة المتبقية",
    "system status",
    "حالة الكمبيوتر",
    "وريني حالة الجهاز",
)
WINDOW_LIST = (
    "النوافذ",
    "النوافذ المفتوحة",
    "اعرض النوافذ",
    "وريني النوافذ",
    "البرامج المفتوحة",
    "windows",
)
APP_LIST = (
    "البرامج",
    "التطبيقات",
    "برامجي",
    "البرامج المثبتة",
    "وريني البرامج",
    "قائمة البرامج",
    "تطبيقاتي",
    "apps",
)
OPEN = r"(?:افتح|شغل|فتح|ابدا تشغيل|open|launch)(?: لي| لى)? "
SPLIT = re.compile(
    r"\s+(?:ثم|وبعدها|بعدها|وبعدين|بعدين|and then|then)\s+|[،,]\s*(?=و?(?:افتح|شغل|ارفع|خفض|اكتم|صغر|كبر|انشئ|اضبط))|\s+و\s*(?=(?:افتح|شغل|ارفع|خفض|اكتم|صغر|كبر|انشئ|اضبط|افصل|اقفل|اغلق|أغلق|أعد|اعد|اطفي|قفل|ابحث|الغي|قلل|خلي|فك|خد|set|open)\s)",
    re.I,
)
SHORTCUTS = "CREATE TABLE IF NOT EXISTS pc_shortcuts(name TEXT PRIMARY KEY, commands TEXT NOT NULL)"


def shortcuts():
    with _lock, db() as con:
        con.execute(SHORTCUTS)
        return dict(con.execute("SELECT name,commands FROM pc_shortcuts ORDER BY name"))


def save_shortcut(name, commands, remove=False):
    with _lock, db() as con:
        con.execute(SHORTCUTS)
        if remove:
            con.execute("DELETE FROM pc_shortcuts WHERE name=?", (name,))
        else:
            if con.execute("SELECT count(*) FROM pc_shortcuts").fetchone()[0] >= 20:
                raise Problem("وصلت للحد الأقصى وهو 20 اختصاراً.")
            if not con.execute(
                "INSERT OR IGNORE INTO pc_shortcuts VALUES(?,?)", (name, commands)
            ).rowcount:
                raise Problem("الاسم موجود. اختر اسماً آخر.")
    return shortcuts()


def text(message, **kw):
    return dict(type="pc", text=message, **kw)


@dataclass(frozen=True)
class Step:
    title: str
    run: Callable[[], str]
    fast: bool = False
    phrase: str = ""
    private: bool = False


@dataclass(frozen=True)
class Ticket:
    until: float
    choices: tuple[tuple[Step, ...], ...]


class DeskController:
    """The browser chooses an existing plan. It never supplies executable arguments."""

    def __init__(self):
        self.lock = threading.Lock()
        self.pending = {}
        self.running = threading.Lock()

    def issue(self, choices, force_review=False, note=""):
        choices = tuple(tuple(c) for c in choices)
        if not choices or any(not 1 <= len(c) <= 5 for c in choices):
            raise Problem("اختر بين أمر واحد وخمسة أوامر.")
        single = len(choices) == 1 and len(choices[0]) == 1
        quick = (
            single
            and choices[0][0].fast
            and not force_review
            and not choices[0][0].phrase
        )
        group = secrets.token_urlsafe(24)
        now = time.monotonic()
        with self.lock:
            self.pending = {k: v for k, v in self.pending.items() if v.until > now}
            if len(self.pending) >= 24:
                self.pending.pop(next(iter(self.pending)))
            self.pending[group] = Ticket(now + 120, choices)
        items = [
            {"steps": [s.title for s in plan], "phrase": plan[0].phrase}
            for plan in choices
        ]
        intro = note or (
            "اختَر النتيجة المقصودة." if len(choices) > 1 else "راجع الطلب قبل التنفيذ."
        )
        return text(intro, token=group, choices=items, quick=quick)

    def cancel(self, token):
        with self.lock:
            self.pending.pop(token, None)
        return {"ok": True}

    def execute(self, token, index, phrase):
        if not self.running.acquire(blocking=False):
            raise Problem("في أمر قيد التنفيذ. انتظر النتيجة.")
        try:
            with self.lock:
                ticket = self.pending.get(token)
                if not ticket or time.monotonic() >= ticket.until:
                    self.pending.pop(token, None)
                    raise Problem(
                        "انتهت صلاحية الطلب أو تم استخدامه. اطلب الأمر من جديد."
                    )
                if not 0 <= index < len(ticket.choices):
                    raise Problem("الخيار غير موجود.")
                steps = ticket.choices[index]
                if steps[0].phrase != phrase:
                    raise Problem("عبارة التأكيد غير مطابقة.")
                del self.pending[token]
            results = []
            for step in steps:
                try:
                    message = step.run()
                except Exception as exc:
                    results.append({"ok": False, "text": friendly(exc)})
                    break
                results.append({"ok": True, "text": message})
            return {"results": results, "skipped": len(steps) - len(results)}
        finally:
            self.running.release()


def friendly(exc):
    if isinstance(exc, Problem):
        return str(exc)
    if isinstance(exc, FileExistsError):
        return "الاسم مستخدم بالفعل. اختر اسماً آخر."
    if isinstance(exc, FileNotFoundError):
        return "الملف أو البرنامج غير موجود على الجهاز."
    if isinstance(exc, PermissionError):
        return "ويندوز رفض الإذن. راجع صلاحية حسابك أو الملف."
    if isinstance(exc, subprocess.TimeoutExpired):
        return "انتهت مهلة التنفيذ. تحقق مما حدث قبل المحاولة مجدداً."
    return "تعذّر إتمام الأمر. راجع الجهاز والملفات قبل إعادة المحاولة."


def _matches(name, *values):
    keys = (name, *ALIASES.get(name, ()))
    scores = []
    for s in values:
        if not s:
            continue
        for k in keys:
            if k == s:
                scores.append(0)
            elif len(k) >= 2 and k in s:
                scores.append(1)
    return min(scores, default=2)


def installed_actions(term, normalize):
    query = re.sub(r"^(?:برنامج|تطبيق|متصفح) ", "", term)
    if not 1 <= len(query) <= 100:
        raise Problem("اكتب اسم البرنامج من قائمة ابدأ.")
    by_rank = [[], []]
    for name, code in win.installed():
        rank = _matches(query, normalize(name))
        if rank < 2:
            by_rank[rank].append((name, code))
    hits = by_rank[0] or by_rank[1]
    if not hits:
        raise Problem(
            "ما لقيت البرنامج ده في قائمة ابدأ. من «جهازي» اختر «برامجي» وتأكد من اسمه."
        )
    return [
        Step(
            "فتح " + name + " من قائمة ابدأ" + (" · " + code if len(hits) > 1 else ""),
            partial(win.dispatch_app, (name, code)),
        )
        for name, code in hits[:12]
    ]


def window_actions(term, verb, label, normalize):
    term = re.sub(r"^(?:نافذة|نافذه|برنامج|تطبيق|window) ", "", term)
    hits = []
    for w in win.windows():
        rank = (
            _matches(term, normalize(w.exe.removesuffix(".exe")), normalize(w.title))
            if term
            else 1
        )
        if rank < 2:
            hits.append((rank, w))
    if not hits:
        raise Problem("ما لقيت نافذة مطابقة. اكتب «النوافذ المفتوحة» لاختيار اسمها.")
    hits.sort(key=lambda item: item[0])
    return [
        Step(
            label + " · " + w.title[:150] + " · " + w.exe + f" (#{w.handle})",
            partial(win.window_action, w, verb),
            private=True,
        )
        for _, w in hits[:16]
    ]


def _known(name):
    from ultron.server.desk import execute

    if not execute(name):
        raise Problem("تعذّر فتح الاختصار. تأكّد من تثبيت البرنامج والمتصفح الافتراضي.")
    return "أرسلت طلب الفتح."


def _file_query(raw, key, normalize):
    # Take the name and content from the original request, preserving case and Arabic characters.
    words = raw.split()
    m = re.match(
        r"(?:انشئ|انشي|انشاء|اعمل|سوي|جهز|create) (?:لي )?(?:مجلد|فولدر|folder) (?:جديد )?(?:باسم |باسماء |اسمه )?",
        key,
    )
    if m:
        title = " ".join(words[len(m[0].split()) :])
        name, area = _destination(title, normalize, "Desktop")
        dest = files.Destination.prepare(area, name)
        return [
            Step(
                "إنشاء مجلد · " + dest.label, partial(files.create, dest), private=True
            )
        ]
    m = re.match(
        r"(?:اكتب|انشئ|انشي|سوي|اعمل) (?:لي )?ملف (?:نصي )?(?:باسم |اسمه )?", key
    )
    if m:
        rest = " ".join(words[len(m[0].split()) :])
        parts = re.split(r"\s+(?:محتواه|بداخله|فيه|يحتوي على)\s+", rest, maxsplit=1)
        name, area = _destination(parts[0], normalize, "Documents")
        content = parts[1] if len(parts) > 1 else ""
        if not name.lower().endswith(".txt"):
            name += ".txt"
        dest = files.Destination.prepare(area, name)
        return [
            Step(
                "إنشاء ملف نصي · " + dest.label + ("\n" + content if content else ""),
                partial(files.create, dest, content),
                private=True,
            )
        ]
    m = re.match(r"(انسخ|انقل|copy|move) (?:لي )?(?:ملف |الملف )?", key)
    if m:
        value = " ".join(words[len(m[0].split()) :])
        term, area = _destination(value, normalize, None)
        if not area:
            raise Problem("جرّب «انسخ ملف التقرير.pdf إلى المستندات».")
        return _file_choices(
            term, normalize, "copy" if m[1] in ("انسخ", "copy") else "move", area
        )
    m = re.match(
        r"(?:افتح|اعرض|ابحث عن|ابحث لي عن|دور على|فتش عن|فتش لي عن|وريني|find|open) (?:لي )?(?:ملف|الملف|ملفات|file) ",
        key,
    )
    if m:
        return _file_choices(
            " ".join(words[len(m[0].split()) :]),
            normalize,
            "open" if key.startswith(("افتح", "open")) else "reveal",
        )
    return None


def _destination(value, normalize, default):
    split = re.split(r"\s+(?:على|في|إلى|الى|الي|إلي|to|in|on)\s+", value, flags=re.I)
    if len(split) == 1:
        return value, default
    area = files.FOLDER_KEYS.get(normalize(split[-1]))
    if not area or len(split) != 2:
        raise Problem(
            "اختَر سطح المكتب أو المستندات أو التنزيلات أو الصور أو الموسيقى أو الفيديوهات."
        )
    return split[0], area


def _file_choices(term, normalize, verb, area=None):
    found, partial_scan = files.find(term, normalize)
    if not found:
        raise Problem(
            "ما لقيت الملف في البحث السريع ضمن المجلدات الشخصية. جرّب جزء من اسمه."
        )
    choices = []
    for src in found:
        if verb in ("copy", "move"):
            if src.relative.suffix.lower() not in files.REGULAR or src.area == area:
                continue
            try:
                dest = files.Destination.prepare(area, src.relative.name)
            except Problem:
                continue
            label = (
                ("نقل" if verb == "move" else "نسخ")
                + " · "
                + src.label
                + "\nإلى "
                + dest.label
            )
            run = partial(files.copy_or_move, src, dest, verb)
        else:
            show = verb == "reveal" or src.relative.suffix.lower() not in files.REGULAR
            label = ("تحديد في المستكشف" if show else "فتح الملف") + " · " + src.label
            run = partial(_view, src, show)
        choices.append(
            Step(label + (" · بحث محدود" if partial_scan else ""), run, private=True)
        )
    if not choices:
        raise Problem(
            "تعذّر اختيار وجهة جديدة. تأكّد من نوع الملف وتوفّر المجلد وعدم تكرار الاسم."
        )
    return choices


def _view(src, show):
    return win.view(src.validate(), show)


def _open_folder(area):
    return win.view(files.folder(area))


def _one(raw, normalize, labels):
    key = normalize(raw)
    if key in POWER:
        action = POWER[key]
        phrase = {"lock": "", "restart": "إعادة التشغيل", "shutdown": "إيقاف التشغيل"}[
            action
        ]
        return [
            Step(
                TITLES[action] + (" · احفظ شغلك قبل المتابعة" if phrase else ""),
                partial(win.power, action),
                phrase=phrase,
                private=True,
            )
        ]
    if key in AUDIO:
        action, title = AUDIO[key]
        return [Step(title, partial(win.audio, action), True)]
    if key in MEDIA:
        action, title = MEDIA[key]
        return [Step(title, partial(win.media, action), True)]
    if key in (
        "لقطة شاشة",
        "لقطة للشاشة",
        "صور الشاشة",
        "صور الشاشه",
        "خد لقطة شاشة",
        "خذ لقطة شاشة",
        "سكرين شوت",
        "screenshot",
    ):
        return [
            Step(
                "فتح أداة القص لتختار الجزء المطلوب",
                partial(win.open_page, "snip"),
                True,
            )
        ]
    match = re.fullmatch(
        r"(ارفع|علي|زود|زيد|خفض|وطي|قلل|نقص|نزل|اخفض|خلي|اجعل|اضبط|ظبط|ضبط|حدد|set|raise|lower)? ?(?:مستوى )?(?:الصوت|صوت الجهاز|صوت|volume)(?: (الى |الي |على |لـ? ?|بنسبة |بمقدار |to |by )?(\d{1,4})\s*(?:%|٪|بالمية|في المية|بالمئه|بالمئة)?)?",
        key,
    )
    if match:
        action, modifier, n = match.groups()
        value = int(n or 10)
        if value > 100:
            raise Problem("نسبة الصوت من 0 إلى 100.")
        if action in (
            "ارفع",
            "علي",
            "زود",
            "زيد",
            "خفض",
            "وطي",
            "قلل",
            "نقص",
            "نزل",
            "اخفض",
            "raise",
            "lower",
        ) and (modifier or "").strip() not in ("الى", "الي", "على", "ل", "to"):
            delta = (
                -value
                if action in ("خفض", "وطي", "قلل", "نقص", "نزل", "اخفض", "lower")
                else value
            )
            return [
                Step(
                    ("خفض" if delta < 0 else "رفع") + f" الصوت {value} نقطة",
                    partial(win.audio, "delta", delta),
                    True,
                )
            ]
        if n:
            return [
                Step(
                    f"ضبط الصوت على {value}%",
                    partial(win.audio, "set", value),
                    value <= 75,
                )
            ]
        if not action:
            return [Step("قراءة مستوى الصوت", win.audio, True)]
        raise Problem("اكتب مثلاً «خلي الصوت ٣٥٪».")
    if key in ("مستوى الصوت كام", "مستوي الصوت", "كم مستوى الصوت", "كم الصوت"):
        return [Step("قراءة مستوى الصوت", win.audio, True)]
    if key in WINDOW_LIST:
        return window_actions("", "focus", "انتقال إلى", normalize)
    for prefix, (verb, title) in WINDOW_VERBS.items():
        if key.startswith(prefix + " "):
            return window_actions(key[len(prefix) + 1 :], verb, title, normalize)
    file_steps = _file_query(raw, key, normalize)
    if file_steps is not None:
        return file_steps
    search = re.match(
        r"(?:ابحث|فتش|دور|search)(?: لي)? (?:في |on )?(يوتيوب|جوجل|قوقل|google|youtube|الانترنت|الويب) (?:عن |for )?",
        key,
    )
    if search:
        value = " ".join(raw.split()[len(search[0].split()) :])
        if not value or len(value) > 300:
            raise Problem("اكتب كلمات البحث حتى 300 حرف.")
        youtube = search[1] in ("يوتيوب", "youtube")
        url = (
            "https://www.youtube.com/results?search_query="
            if youtube
            else "https://www.google.com/search?q="
        )
        return [
            Step(
                "بحث في "
                + ("YouTube" if youtube else "Google")
                + " عن «"
                + value
                + "»",
                partial(win.open_site, url + quote_plus(value)),
                private=True,
            )
        ]
    opened = re.fullmatch(OPEN + r"(.+)", key)
    if opened:
        name = opened[1]
        if name in labels:
            return [Step("فتح " + name, partial(_known, labels[name]), True)]
        area = files.FOLDER_KEYS.get(re.sub(r"^(?:مجلد|فولدر) ", "", name))
        if area:
            return [
                Step("فتح " + files.FOLDERS[area][0], partial(_open_folder, area), True)
            ]
        if name in PAGES:
            return [Step("فتح " + name, partial(win.open_page, PAGES[name]), True)]
        short = re.sub("^موقع ", "", name)
        if short in SITES:
            site, url = SITES[short]
            return [Step("فتح " + site, partial(win.open_site, url), True)]
        if re.search(r"[/:\\<>|;&$]", name) or name.endswith(
            (".bat", ".exe", ".ps1", ".cmd", ".lnk")
        ):
            raise Problem(
                "استخدم اسم التطبيق كما يظهر في قائمة ابدأ، من غير مسارات أو شيفرة."
            )
        return installed_actions(name, normalize)
    return None


def _strip(raw):
    raw = re.sub(
        r"^(?:(?:يا|hey)\s+)?(?:جار[فڤ]يس|jarvis)[\s،,:]+", "", raw.strip(), flags=re.I
    )
    return re.sub(
        r"^(?:لو سمحت|من فضلك|ممكن|عايزك|عاوزك|please)[\s،,:]+", "", raw, flags=re.I
    ).strip()


def _split(raw, normalize):
    # A file body or a search string is data, never another instruction.
    if re.match(
        r"(?:اكتب|انشئ|انشي|سوي|اعمل) (?:لي )?ملف ", normalize(raw)
    ) or re.match(r"(?:ابحث|فتش|دور|search) ", normalize(raw)):
        return [raw]
    parts = [
        re.sub(r"^و(?=(?:افتح|شغل|ارفع|خفض|اكتم|صغر|كبر|انشئ|اضبط))", "", item.strip())
        for item in SPLIT.split(raw)
    ]
    if len(parts) > 5 or any(not item for item in parts):
        raise Problem("اكتب من أمر واحد إلى خمسة أوامر وافصلها بكلمة «ثم».")
    return parts


def resolve(raw, normalize, labels, *, shortcut=False):
    steps = []
    parts = _split(_strip(raw), normalize)
    for i, part in enumerate(parts):
        if normalize(part) in POWER and (len(parts) > 1 or shortcut):
            raise Problem("القفل والإيقاف وإعادة التشغيل تحتاج طلباً منفرداً.")
        choices = _one(part, normalize, labels)
        if not choices:
            if len(parts) == 1 and not shortcut:
                return None
            raise Problem(f"ما فهمت الخطوة رقم {i + 1}. لم يبدأ التنفيذ.")
        if len(parts) == 1 and not shortcut:
            return [[choice] for choice in choices]
        if len(choices) != 1:
            raise Problem(f"الخطوة رقم {i + 1} لها أكثر من نتيجة. حدّد الاسم بدقة.")
        if shortcut and choices[0].private:
            raise Problem(
                "الاختصارات المحفوظة للبرامج والمجلدات والصوت والإعدادات فقط."
            )
        steps.append(choices[0])
    return [steps]


def route(raw, controller, normalize, labels, *, preview=False):
    raw = _strip(raw)
    key = normalize(raw)
    # Keep note bodies, reminder titles and drafts out of the desktop command parser.
    if key.startswith(
        ("احفظ ", "سجل ", "تذكر ", "افتكر ", "ذكرني ", "نبهني ", "remember ")
    ):
        return None
    if key in QUERIES:
        return text("حالة جهازك الآن", metrics=win.status())
    if key in APP_LIST:
        return text("برامج قائمة ابدأ", apps=[n for n, _ in win.installed()][:500])
    shortcut = False
    if key.startswith(("اختصار ", "نفذ اختصار ", "شغل اختصار ")):
        title = key.split("اختصار ", 1)[1]
        raw = shortcuts().get(title)
        if raw is None:
            return text("ما لقيت الاختصار. افتح «جهازي» لإنشاء واحد.")
        shortcut = True
    elif key.startswith(
        (
            "احذف ",
            "امسح ",
            "افرمت ",
            "نفذ امر ",
            "شغل امر ",
            "نفذ كود ",
            "نفذ سكربت ",
            "غير كلمة المرور ",
            "تعطيل الحماية ",
        )
    ):
        return text("ما نفذت أي تغيير. الأمر ده خارج أدوات جارفيس الحالية.")
    elif not preview and SPLIT.search(raw):
        first = _split(raw, normalize)[0]
        if normalize(first) not in POWER and _one(first, normalize, labels) is None:
            return None
    plans = resolve(raw, normalize, labels, shortcut=shortcut)
    if not plans:
        if re.match(
            r"^(?:انشئ|انشي|انشاء|اعمل|سوي|جهز|اكتب|create) (?:لي )?(?:ملف|مجلد|فولدر|folder)(?: |$)",
            key,
        ):
            return text(
                "ما عملت أي تغيير. اكتب اسماً بسيطاً وصحيحاً للملف أو المجلد.", failed=True
            )
        if preview or key.startswith(
            (
                "افتح ",
                "شغل ",
                "انقل ",
                "انسخ ",
                "اغلق ",
                "اقفل ",
                "انشئ ",
                "اضبط ",
                "غير الصوت ",
                "ارفع الصوت ",
                "خفض الصوت ",
            )
        ):
            return text(
                "ما لقيت إجراء مطابق. لم ينفذ جارفيس شيئاً. من «جهازي» اختر أمراً أو عدّل الطلب."
            )
        return None
    result = controller.issue(
        plans,
        force_review=preview or shortcut,
        note="راجع خطوات الاختصار." if shortcut else "",
    )
    # Old clients display the legacy shortcut id. The new UI uses the one-time ticket.
    simple = re.fullmatch(OPEN + r"(.+)", key)
    if simple and simple[1] in labels:
        result["app"] = labels[simple[1]]
    return result
