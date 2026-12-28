"""Local file operations for JARVIS. Never interpret a request as a shell path."""

from __future__ import annotations

import os
import re
import shutil
import stat
import time
import unicodedata
from dataclasses import dataclass
from pathlib import Path

from ultron.server import desk_windows as win
from ultron.server.desk_windows import Problem

FOLDERS = {
    "Desktop": ("سطح المكتب", "الديسكتوب", "الديسك توب", "desktop"),
    "Downloads": (
        "التنزيلات",
        "التحميلات",
        "الداونلود",
        "تحميلات",
        "تنزيلات",
        "downloads",
    ),
    "Documents": (
        "المستندات",
        "مستنداتي",
        "المستندات الخاصة بي",
        "مستندات",
        "documents",
    ),
    "Pictures": ("الصور", "صوري", "صور", "pictures"),
    "Music": ("الموسيقي", "الموسيقى", "الاغاني", "music"),
    "Videos": ("الفيديوهات", "مقاطع الفيديو", "الفيديو", "videos"),
}
FOLDER_KEYS = {v: k for k, vs in FOLDERS.items() for v in vs}
REGULAR = set(
    ".txt .csv .pdf .docx .xlsx .pptx .png .jpg .jpeg .webp .bmp .gif .mp3 .mp4 .wav .mov .m4a .mkv .webm .avi .flac".split()
)
RESERVED = re.compile(
    r"(?i)^(?:con|prn|aux|nul|conin\$|conout\$|(?:lpt|com)[0-9¹²³])(?: *\.|$)"
)


def clean_name(name: str):
    if (
        not name
        or len(name) > 110
        or name != name.strip()
        or name.startswith(".")
        or name.endswith(".")
        or ".." in name
        or RESERVED.match(name)
        or any(
            c in '<>:"/\\|?*' or unicodedata.category(c).startswith("C") for c in name
        )
    ):
        raise Problem("اكتب اسماً بسيطاً من غير مسار أو رموز خاصة.")
    return name


def _plain(path: Path, directory: bool):
    meta = path.lstat()
    if getattr(meta, "st_file_attributes", 0) & 0x400:
        raise Problem("المسار يحتوي على رابط أو نقطة تحويل.")
    if not (stat.S_ISDIR if directory else stat.S_ISREG)(meta.st_mode):
        raise Problem("الملف أو المجلد لم يعُد متاحاً.")
    return meta


def folder(key: str) -> Path:
    p = win.known_folder(key)
    _plain(p, True)
    p = p.resolve(strict=True)
    if p.drive.startswith("\\\\") or p == p.parent:
        raise Problem("اختر مجلداً محلياً من قائمة المجلدات.")
    return p


def signature(meta):
    return meta.st_dev, meta.st_ino, meta.st_size, meta.st_mtime_ns


@dataclass(frozen=True)
class Source:
    area: str
    root: Path
    relative: Path
    identity: tuple

    @property
    def label(self):
        return FOLDERS[self.area][0] + "  /  " + self.relative.as_posix()

    def validate(self):
        root = folder(self.area)
        if (
            root != self.root
            or self.relative.is_absolute()
            or ".." in self.relative.parts
        ):
            raise Problem("مسار الملف اتغيّر. ابحث عنه مرة ثانية.")
        p = root
        for name in self.relative.parts[:-1]:
            p = p / clean_name(name)
            _plain(p, True)
        p = p / clean_name(self.relative.name)
        if signature(_plain(p, False)) != self.identity or not p.resolve(
            strict=True
        ).is_relative_to(root):
            raise Problem("الملف اتغيّر بعد المعاينة. راجع النسخة الجديدة.")
        return p


def find(term: str, normalize, *, limit=12):
    key = normalize(clean_name(term))
    if len(key) < 2:
        raise Problem("اكتب حرفين على الأقل من اسم الملف.")
    deadline = time.monotonic() + 2.8
    count, matches, partial = 0, [], False
    for area in FOLDERS:
        try:
            root = folder(area)
        except (OSError, Problem):
            partial = True
            continue
        pending = [root]
        while pending:
            here = pending.pop(0)
            try:
                with os.scandir(here) as entries:
                    for entry in entries:
                        count += 1
                        if (
                            count > 12000
                            or time.monotonic() > deadline
                            or len(matches) >= 80
                        ):
                            return ranked(matches, limit), True
                        p = Path(entry.path)
                        try:
                            name = clean_name(p.name)
                            if entry.is_dir(follow_symlinks=False):
                                if (
                                    len(p.relative_to(root).parts) < 4
                                    and len(pending) < 600
                                    and name.casefold()
                                    not in {
                                        "node_modules",
                                        "__pycache__",
                                        "venv",
                                        "appdata",
                                    }
                                ):
                                    _plain(p, True)
                                    pending.append(p)
                            elif key in normalize(name):
                                meta = _plain(p, False)
                                rank = (
                                    0
                                    if key == normalize(name)
                                    else 1
                                    if key == normalize(p.stem)
                                    else 2
                                )
                                matches.append(
                                    (
                                        rank,
                                        Source(
                                            area,
                                            root,
                                            p.relative_to(root),
                                            signature(meta),
                                        ),
                                    )
                                )
                        except (OSError, Problem):
                            continue
            except OSError:
                partial = True
    return ranked(matches, limit), partial or len(matches) > limit


def ranked(matches, limit):
    return [
        s
        for _, s in sorted(
            matches, key=lambda m: (m[0], -m[1].identity[-1], m[1].label)
        )[:limit]
    ]


@dataclass(frozen=True)
class Destination:
    area: str
    root: Path
    name: str
    identity: tuple

    @classmethod
    def prepare(cls, area, name):
        clean_name(name)
        root = folder(area)
        dest = cls(area, root, name, signature(_plain(root, True))[:2])
        dest.validate()
        return dest

    @property
    def label(self):
        return FOLDERS[self.area][0] + "  /  " + self.name

    def validate(self):
        root = folder(self.area)
        if root != self.root or signature(_plain(root, True))[:2] != self.identity:
            raise Problem("مجلد الوجهة اتغيّر بعد المعاينة.")
        path = root / clean_name(self.name)
        if os.path.lexists(path):
            raise Problem("الاسم موجود بالفعل. اختَر اسماً آخر، ما استبدلت أي ملف.")
        return path


def create(dest: Destination, text=None):
    path = dest.validate()
    if text is None:
        path.mkdir()
        return "أنشأت المجلد في " + dest.label
    if path.suffix.casefold() != ".txt":
        raise Problem("الإنشاء النصي متاح لملفات TXT فقط.")
    with path.open("x", encoding="utf-8-sig") as stream:
        stream.write(text)
    return "حفظت الملف في " + dest.label


def copy_or_move(src: Source, dest: Destination, verb):
    old = src.validate()
    new = dest.validate()
    if old.suffix.lower() not in REGULAR or old.name != new.name:
        raise Problem("هذا النوع غير متاح للنسخ أو النقل.")
    if verb == "move":
        win.require_windows()
        # On Windows rename refuses to clobber an existing destination, and
        # fails across devices. Never silently replace this with copy + delete.
        old.rename(new)
        return "نقلت الملف إلى " + dest.label
    if old.stat().st_size > 100 * 1024**2:
        raise Problem("النسخ السريع متاح لملفات حتى 100 ميجابايت.")
    with old.open("rb") as read:
        if signature(os.fstat(read.fileno())) != src.identity:
            raise Problem("الملف اتغيّر. أعد البحث.")
        with new.open("xb") as out:
            shutil.copyfileobj(read, out, length=256 * 1024)
    if new.stat().st_size != src.identity[2]:
        raise Problem("النسخة غير مكتملة. راجع المجلد، الأصل موجود.")
    return "نسخت الملف إلى " + dest.label
