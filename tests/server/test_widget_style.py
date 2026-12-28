"""Settings -> Desktop orb: the floating orb's look, kept on the PC.

The desktop app reads it from there.
"""

from fastapi import FastAPI
from fastapi.testclient import TestClient

from ultron import ultron_desktop as d
from ultron.server import ultron_brain as b


def _web(tmp_path, monkeypatch) -> TestClient:
    monkeypatch.setattr(b, "_widget_file", lambda: tmp_path / "w" / "widget.json")
    monkeypatch.setattr(b, "_check", lambda *a, **k: None)
    app = FastAPI()
    app.include_router(b.ultron_router)
    return TestClient(app)


def test_defaults_then_saved_and_validated(tmp_path, monkeypatch):
    web = _web(tmp_path, monkeypatch)
    assert web.get("/v1/ultron/widget").json() == b.WIDGET_DEFAULTS
    got = web.post(
        "/v1/ultron/widget",
        json={
            "size": "large",
            "tint": "original",
            "idle_opacity": 60,
            "accent": "#3F8CFF",
        },
    ).json()
    assert (got["size"], got["tint"], got["idle_opacity"], got["accent"]) == (
        "large",
        "original",
        60,
        "#3f8cff",
    )
    assert web.get("/v1/ultron/widget").json()["size"] == "large"
    assert web.post("/v1/ultron/widget", json={"size": "huge"}).status_code == 422
    assert web.post("/v1/ultron/widget", json={"accent": "red"}).status_code == 422
    assert web.post("/v1/ultron/widget", json={"idle_opacity": 5}).status_code == 422


def test_a_broken_file_falls_back(tmp_path, monkeypatch):
    _web(tmp_path, monkeypatch)
    (tmp_path / "w").mkdir(parents=True)
    (tmp_path / "w" / "widget.json").write_text(
        '{"size": "huge", "label": 3}', encoding="utf-8"
    )
    assert b.widget_style() == b.WIDGET_DEFAULTS


def test_the_label_is_dotted_when_short():
    assert d.widget_label("Ultron", "auto") == "U\u00b7L\u00b7T\u00b7R\u00b7O\u00b7N"
    assert d.widget_label("Ultron Prime", "auto") == "ULTRON PRIME"
    assert d.widget_label("Friday", "plain") == "Friday"
    assert d.widget_label("Friday", "caps") == "FRIDAY"


def test_tint_keeps_shape_and_changes_hue():
    from PIL import Image

    red = Image.new("RGBA", (4, 4), (220, 30, 30, 200))
    blue = d.tint_frame(red, "#3f8cff")
    r, g, bl, a = blue.getpixel((1, 1))
    assert a == 200 and bl > r
