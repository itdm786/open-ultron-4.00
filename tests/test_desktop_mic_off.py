"""Listening off closes the microphone, instead of recording and dropping the sound."""

from __future__ import annotations

import sys
import threading
import time
from types import SimpleNamespace

import pytest

np = pytest.importorskip("numpy")

from ultron import ultron_desktop as d  # noqa: E402


def _until(check):
    end = time.time() + 5
    while time.time() < end and not check():
        time.sleep(0.02)
    return check()


@pytest.fixture
def ears(monkeypatch):
    """Ears on a silent stand-in microphone; ears.open says how many are open now."""
    app = SimpleNamespace(s={**d._DEFAULTS}, hud_listening=False, conversing=False)
    app.states = []
    app.set_state = app.states.append
    app.mouth = SimpleNamespace(speaking=False, last_spoke=0.0, said=[])
    e = d.Ears(app)
    e.open = e.opened = 0

    class Mic:
        def __init__(self, **_k):
            pass

        def __enter__(self):
            e.open += 1
            e.opened += 1
            return self

        def __exit__(self, *_a):
            e.open -= 1

        def read(self, n):
            time.sleep(0.01)
            return np.zeros((n, 1), np.int16), False

    fake = SimpleNamespace(InputStream=Mic, query_devices=lambda _d: {"name": "mic"})
    monkeypatch.setitem(sys.modules, "sounddevice", fake)
    monkeypatch.setattr(d, "pick_mic", lambda _wanted: 0)
    monkeypatch.setattr(d.voice_id, "ensure_model", lambda: None)
    monkeypatch.setattr(e, "_models", lambda: (None, None))
    return e


def test_listening_off_closes_the_mic_and_on_opens_it_again(ears):
    ears.app.s["listening"] = False
    threading.Thread(target=ears.run, daemon=True).start()
    assert _until(lambda: "paused" in ears.app.states)
    assert ears.opened == 0  # started with listening off: never opened
    ears.app.s["listening"] = True
    assert _until(lambda: ears.open == 1)
    ears.app.s["listening"] = False
    assert _until(lambda: ears.open == 0)


def test_switching_off_mid_sentence_drops_it(ears):
    ears.app.s["listening"] = False
    # no speech model here: writing the sentence down would fail
    ears._hear(None, None, [np.zeros(1600, np.int16)], 0.0, False)
