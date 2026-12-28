"""Real disk I/O in disposable folders. Windows calls are replaced with test doubles."""

import os
import threading
from concurrent.futures import ThreadPoolExecutor

import pytest
from fastapi.testclient import TestClient

from ultron import owner_lock
from ultron.desk_app import create_desk
from ultron.server import desk, ultron_safety
from ultron.server import desk_files as fs
from ultron.server import desk_pc as pc
from ultron.server import desk_windows as win


@pytest.fixture
def world(monkeypatch, tmp_path):
    monkeypatch.setenv("OPENJARVIS_HOME", str(tmp_path))
    monkeypatch.setattr(ultron_safety, "DB_PATH", tmp_path / "test.db")
    monkeypatch.setattr(owner_lock, "KEY", tmp_path / "owner.key")
    for key in fs.FOLDERS:
        (tmp_path / key).mkdir()
    events = []

    def action(*args):
        events.append(args)
        return "ok"

    monkeypatch.setattr(win, "known_folder", lambda key: tmp_path / key)
    monkeypatch.setattr(
        win,
        "installed",
        lambda force=False: (
            ("Excel", "Office.Excel"),
            ("Chrome", "Chrome"),
            ("Test & Tools", "A.1"),
            ("Test UI", "A.2"),
        ),
    )
    monkeypatch.setattr(
        win,
        "windows",
        lambda: [
            win.Window(49, 222, 11.1, "chrome.exe", "Mail"),
            win.Window(781, 482, 123.3, "chrome.exe", "Calendar"),
        ],
    )
    for key in (
        "open_site",
        "view",
        "power",
        "open_page",
        "media",
        "audio",
        "dispatch_app",
        "window_action",
    ):
        monkeypatch.setattr(win, key, action)
    monkeypatch.setattr(desk, "open_app", action)
    monkeypatch.setattr(
        desk.eng, "chat", lambda *a: pytest.fail("a desktop command went to the model")
    )
    with TestClient(
        create_desk(8851, "client"),
        base_url="http://127.0.0.1:8851",
        client=("127.0.0.1", 9030),
        headers={"x-ultron-desk": "client", "origin": "http://127.0.0.1:8851"},
    ) as client:
        yield client, events, tmp_path


ROOT = "/v1/ultron/desk/"


def post(world, route, **data):
    return world[0].post(ROOT + route, json=data)


def ask(world, request, route="ask"):
    r = post(world, route, text=request)
    assert r.status_code == 200, r.text
    return r.json()


def execute(world, task, index=0, phrase="", **kwargs):
    return post(
        world,
        "pc/execute",
        token=task["token"],
        confirmed=True,
        choice=index,
        phrase=phrase,
        **kwargs,
    )


@pytest.mark.parametrize(
    "query,expected",
    [
        ("يا جارفيس، افتح الحاسبة", ("calculator",)),
        ("جارفيس شغل المفكرة", ("notepad",)),
        ("افتح اعدادات الصوت", ("sound",)),
        ("افتح الواي فاي", ("wifi",)),
        ("افتح البلوتوث", ("bluetooth",)),
        ("افتح إعدادات الشاشة", ("display",)),
        ("لقطة شاشة", ("snip",)),
        ("افتح إكسل", (("Excel", "Office.Excel"),)),
        ("افتح كروم", (("Chrome", "Chrome"),)),
        ("افتح نسق", ("https://naseq.org/",)),
        ("ابحث في جوجل عن a & b", ("https://www.google.com/search?q=a+%26+b",)),
        ("اضبط الصوت على ٧٥٪", ("set", 75)),
        ("خلي الصوت ٣٥", ("set", 35)),
        ("مستوى الصوت ١٠٠", ("set", 100)),
        ("ارفع الصوت الى ٤٠", ("set", 40)),
        ("وطي الصوت ٥", ("delta", -5)),
        ("ارفع الصوت", ("delta", 10)),
        ("أكتم الصوت", ("mute",)),
        ("فك الكتم", ("unmute",)),
        ("التالي", ("next",)),
        ("المقطع السابق", ("previous",)),
        ("شغل او اوقف", ("play",)),
        ("افتح يوتيوب", ("https://www.youtube.com/",)),
    ],
)
def test_direct_phrasing(world, query, expected):
    plan = ask(world, query)
    assert world[1] == []
    assert execute(world, plan).json()["results"][0]["ok"]
    assert world[1] == [expected]
    assert execute(world, plan).status_code == 409
    assert world[1] == [expected]


def test_device_status_and_checks(world):
    assert len(ask(world, "حالة الجهاز")["metrics"]) == 4
    assert len(world[0].get(ROOT + "pc/check").json()["checks"]) == 6
    assert world[0].get(ROOT + "pc/apps").json()["apps"][0] == "Chrome"


def test_review_sequence_and_partial_failure(world, monkeypatch):
    plan = ask(world, "افتح الحاسبة ثم افتح المفكرة ثم افتح البريد")
    assert not plan["quick"] and len(plan["choices"][0]["steps"]) == 3

    def fake(k):
        world[1].append(k)
        return k != "notepad"

    monkeypatch.setattr(desk, "open_app", fake)
    result = execute(world, plan).json()
    assert result["skipped"] == 1 and not result["results"][1]["ok"]
    assert world[1] == ["calculator", "notepad"]


def test_cancel_alternatives_and_expiry(world):
    plan = ask(world, "صغر كروم")
    assert len(plan["choices"]) == 2 and not plan["quick"]
    assert post(world, "pc/cancel", token=plan["token"]).status_code == 200
    assert execute(world, plan).status_code == 409
    assert not world[1]
    plan = ask(world, "أغلق نافذة كروم")
    assert execute(world, plan, 1).status_code == 200
    assert world[1][0][0].handle == 781 and world[1][0][1] == "close"
    assert execute(world, plan, 0).status_code == 409
    c = world[0].app.state.pc
    plan = ask(world, "افتح الحاسبة", "pc/preview")
    assert not plan["quick"]
    c.pending[plan["token"]] = pc.Ticket(0, ())
    assert execute(world, plan).status_code == 409


def test_plan_authorization(world):
    plan = ask(world, "افتح الحاسبة")
    t = plan["token"]
    for data in (
        {"confirmed": 1, "choice": 0},
        {"choice": 0, "confirmed": False},
        {"choice": -1, "confirmed": True},
        {"choice": 0, "confirmed": True, "command": "anything"},
        {"choice": True, "confirmed": True},
    ):
        assert post(world, "pc/execute", token=t, **data).status_code == 422
    for headers, code in [
        ({"origin": "https://example.com"}, 403),
        ({"x-ultron-desk": "x"}, 401),
        ({"sec-fetch-site": "cross-site"}, 403),
    ]:
        assert (
            world[0]
            .post(
                ROOT + "pc/execute",
                headers=headers,
                json={"token": t, "choice": 0, "confirmed": True},
            )
            .status_code
            == code
        )
    assert execute(world, plan, 9).status_code == 409
    owner_lock.enable()
    assert execute(world, plan).status_code == 403
    assert not world[1]


def test_arbitrary_app_names_are_data(world):
    plan = ask(world, "Test & Tools", "pc/installed")
    assert execute(world, plan).status_code == 200
    assert world[1] == [(("Test & Tools", "A.1"),)]
    assert post(world, "pc/installed", text="missing").status_code == 409
    assert win.parse_apps(
        b'[{"Name":"Editor","AppID":"Editor_1!App"},{"Name":"x","AppID":"..\\\\test"},{"Name":"x","AppID":"abc:cmd"}]'
    ) == (("Editor", "Editor_1!App"),)


def test_power_is_separate_and_bound_to_phrase(world):
    for cmd, expected in [("اطفي الجهاز", "shutdown"), ("أعد تشغيل الجهاز", "restart")]:
        plan = ask(world, cmd)
        assert not plan["quick"]
        assert execute(world, plan).status_code == 409
        assert execute(world, plan, phrase="موافق").status_code == 409
        assert (
            execute(world, plan, phrase=plan["choices"][0]["phrase"]).status_code == 200
        )
        assert world[1][-1] == (expected,)
    assert not ask(world, "قفل الشاشة")["quick"]
    assert "token" not in ask(world, "افتح المفكرة ثم اطفي الجهاز")
    assert "token" not in ask(world, "اطفي الجهاز ثم افتح المفكرة")


def test_file_preview_and_no_overwrite(world):
    p = world[2] / "Desktop" / "شغل سيف"
    plan = ask(world, "أنشئ مجلد باسم شغل سيف على سطح المكتب")
    assert not p.exists() and not plan["quick"]
    assert execute(world, plan).status_code == 200 and p.is_dir()
    assert "token" not in ask(world, "اعمل مجلد شغل سيف")
    plan = ask(world, "اكتب ملف Daily في المستندات محتواه افتح الحاسبة ثم اطفي الجهاز")
    assert len(plan["choices"][0]["steps"]) == 1
    assert execute(world, plan).status_code == 200
    assert (world[2] / "Documents" / "Daily.txt").read_text(
        encoding="utf-8-sig"
    ) == "افتح الحاسبة ثم اطفي الجهاز"
    assert not world[1]
    plan = ask(world, "أنشئ ملف نصي تجربة محتواه hello")
    target = world[2] / "Documents" / "تجربة.txt"
    target.write_text("original")
    assert not execute(world, plan).json()["results"][0]["ok"]
    assert target.read_text() == "original"


def test_duplicate_files_links_and_stale_source(world):
    root = world[2]
    for folder in ["Downloads", "Documents"]:
        (root / folder / "report.pdf").write_bytes(b"private")
    outside = root / "outside"
    outside.mkdir()
    (outside / "report.pdf").write_bytes(b"hidden")
    if os.name != "nt":
        (root / "Desktop" / "other").symlink_to(outside, target_is_directory=True)
        (root / "Desktop" / "report.pdf").symlink_to(outside / "report.pdf")
    plan = ask(world, "ابحث عن ملف Report")
    assert len(plan["choices"]) == 2 and "private" not in str(plan)
    assert not plan["quick"]
    copy = ask(world, "انسخ ملف report.pdf إلى الصور")
    assert len(copy["choices"]) == 2
    assert execute(world, copy).json()["results"][0]["ok"]
    assert (root / "Pictures" / "report.pdf").read_bytes() == b"private"
    assert "token" not in ask(world, "انسخ ملف report.pdf إلى الصور")
    for directory in ("Downloads", "Documents"):
        (root / directory / "report.pdf").write_text("changed")
    assert not execute(world, plan).json()["results"][0]["ok"]
    assert not world[1]
    (root / "Desktop" / "setup.exe").write_text("not executable")
    assert execute(world, ask(world, "افتح ملف setup.exe")).status_code == 200
    assert world[1][0][1] is True


@pytest.mark.parametrize(
    "q",
    [
        "اعمل مجلد ..",
        "اعمل مجلد C:\\Temp",
        "اعمل مجلد ../outside",
        "اعمل مجلد CON.txt",
        "اعمل مجلد ملف:بديل",
        "اعمل مجلد .hidden",
        "اعمل مجلد hello.",
        "اكتب ملف NUL محتواه hello",
        "امسح كل الملفات",
        "افتح calc.exe",
        "ارفع الصوت ١٠١",
        "شغل https://example.com",
        "افتح chrome && calc",
        "أغلق برنامج غيرموجود",
        "افتح الحاسبة ثم افعل أي شيء",
        "افتح الحاسبة ثم " * 5 + "افتح الحاسبة",
    ],
)
def test_unsupported_or_invalid_do_not_execute(world, q):
    assert "token" not in ask(world, q)
    assert not world[1]


def test_shortcuts(world):
    assert (
        post(
            world,
            "pc/shortcuts",
            name="دوامي",
            commands="افتح البريد ثم افتح التنزيلات ثم افتح الحاسبة",
        ).status_code
        == 200
    )
    assert (
        post(world, "pc/shortcuts", name="دوامي", commands="افتح المفكرة").status_code
        == 422
    )
    assert (
        post(world, "pc/shortcuts", name="خطأ", commands="أعد تشغيل الجهاز").status_code
        == 422
    )
    assert (
        post(world, "pc/shortcuts", name="تجربة", commands="قفل الشاشة").status_code
        == 422
    )
    plan = ask(world, "اختصار دوامي")
    assert not plan["quick"] and len(plan["choices"][0]["steps"]) == 3
    assert execute(world, plan).json()["skipped"] == 0
    assert len(world[1]) == 3
    assert (
        post(world, "pc/shortcuts", name="دوامي", remove=True).json()["shortcuts"] == {}
    )


def test_reject_parallel_clicks():
    controller = pc.DeskController()
    entered = threading.Event()
    finish = threading.Event()

    def work():
        entered.set()
        finish.wait(2)
        return "done"

    ticket = controller.issue([[pc.Step("test", work)]])
    with ThreadPoolExecutor(2) as pool:
        one = pool.submit(controller.execute, ticket["token"], 0, "")
        assert entered.wait(2)
        with pytest.raises(win.Problem):
            controller.execute(ticket["token"], 0, "")
        finish.set()
        assert one.result()["results"] == [{"ok": True, "text": "done"}]
    with pytest.raises(win.Problem):
        controller.execute(ticket["token"], 0, "")
