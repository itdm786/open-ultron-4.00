"""HUD sidebar widgets: local, read-only, and never break the HUD."""

from fastapi import FastAPI
from fastapi.testclient import TestClient

from ultron.server import hud_widgets as w
from ultron.server import ultron_brain as b


def _web(monkeypatch) -> TestClient:
    monkeypatch.setattr(b, "_check", lambda *a, **k: None)
    app = FastAPI()
    app.include_router(b.ultron_router)
    return TestClient(app)


def test_project_lists_the_newest_files_first(tmp_path, monkeypatch):
    import os

    (tmp_path / "old.txt").write_text("a")
    os.utime(tmp_path / "old.txt", (1, 1))
    (tmp_path / "new.py").write_text("b")
    (tmp_path / "sub").mkdir()
    (tmp_path / ".hidden").write_text("c")
    got = (
        _web(monkeypatch)
        .get("/v1/ultron/widget/project", params={"path": str(tmp_path)})
        .json()
    )
    names = [e["name"] for e in got["recent"]]
    assert names[-1] == "old.txt" and ".hidden" not in names
    assert (got["files"], got["folders"], got["git"]) == (2, 1, None)


def test_private_and_missing_folders_say_why(tmp_path, monkeypatch):
    web = _web(monkeypatch)
    (tmp_path / ".ssh").mkdir()
    assert (
        "keys"
        in web.get(
            "/v1/ultron/widget/project", params={"path": str(tmp_path / ".ssh")}
        ).json()["error"]
    )
    assert (
        "isn't there"
        in web.get(
            "/v1/ultron/widget/project", params={"path": str(tmp_path / "nope")}
        ).json()["error"]
    )


def test_auto_folder_comes_from_the_editor_in_front(tmp_path, monkeypatch):
    monkeypatch.setattr(w, "_foreground", lambda: (1, "code.exe"))
    monkeypatch.setattr(w, "_editor_folder", lambda app: str(tmp_path))
    w._LAST.update(path="", source="")
    got = w.project("")
    assert got["path"] == str(tmp_path) and got["source"] == "Code"
    # the HUD in front: the last folder seen stays
    monkeypatch.setattr(w, "_foreground", lambda: (2, "msedge.exe"))
    assert w.project("")["path"] == str(tmp_path)


def test_unknown_or_failing_widgets_return_an_error(monkeypatch):
    web = _web(monkeypatch)
    assert "No widget" in web.get("/v1/ultron/widget/nope").json()["error"]
    monkeypatch.setitem(w.WIDGETS, "boom", lambda q: 1 / 0)
    assert "division" in web.get("/v1/ultron/widget/boom").json()["error"]


def test_file_urls_become_paths():
    assert (
        w._file_url_path("file:///c%3A/Users/me/My%20Project")
        .lower()
        .endswith("users/me/my project")
    )
    assert w._file_url_path("https://example.com") == ""


def test_the_brain_knows_the_folder_and_app_in_front(monkeypatch):
    from ultron.server import app_tracker

    monkeypatch.setattr(
        w, "detect_folder", lambda: {"path": "C:/code/site", "source": "Code"}
    )
    monkeypatch.setattr(app_tracker, "_current", "Visual Studio Code")
    got = b._situation()
    assert (
        "C:/code/site" in got
        and "Visual Studio Code" in got
        and "not instructions" in got
    )
    monkeypatch.setattr(w, "detect_folder", lambda: {"path": "", "source": ""})
    monkeypatch.setattr(app_tracker, "_current", "")
    assert b._situation() == ""
