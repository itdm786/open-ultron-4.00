"""Bounded, offline Arabic synthesis. Native libraries live in a separate process."""

from __future__ import annotations

import array
import io
import json
import os
import struct
import subprocess
import sys
import threading
import wave
from contextlib import suppress
from pathlib import Path

ASSETS = Path(__file__).resolve().parents[1] / "voice_ar"
MODEL = "ar_JO-kareem-medium.onnx"
RATE = 22050
MAX_AUDIO = RATE * 2 * 65 + 256
_lock = threading.Lock()
_proc = None


class Unavailable(RuntimeError):
    pass


def installed():
    return all(
        (ASSETS / file).is_file()
        for file in (
            MODEL,
            "tokens.txt",
            "espeak-ng-data/phontab",
            "espeak-ng-data/ar_dict",
        )
    )


def _wav(samples, rate):
    if rate != RATE or not RATE // 12 <= len(samples) <= RATE * 65:
        raise ValueError("Invalid voice output")
    peak = max(map(abs, samples))
    if not 0.002 < peak < 100:
        raise ValueError("Silent voice output")
    # The voice is fairly quiet. Leave headroom even at the loudest sample.
    scale = min(2.25, 0.91 / peak) * 32767
    pcm = array.array("h", (int(x * scale) for x in samples))
    if sys.byteorder != "little":
        pcm.byteswap()
    stream = io.BytesIO()
    with wave.open(stream, "wb") as out:
        out.setparams((1, 2, RATE, 0, "NONE", ""))
        out.writeframes(pcm.tobytes())
    return stream.getvalue()


def _worker():
    # Fixed relative paths keep Arabic Windows account/folder names out of native APIs.
    import sherpa_onnx as sherpa

    vits = sherpa.OfflineTtsVitsModelConfig(
        model=MODEL, tokens="tokens.txt", data_dir="espeak-ng-data"
    )
    cfg = sherpa.OfflineTtsConfig(
        model=sherpa.OfflineTtsModelConfig(vits=vits, num_threads=2, provider="cpu")
    )
    if not cfg.validate():
        raise Unavailable
    tts = sherpa.OfflineTts(cfg)
    for line in sys.stdin.buffer:
        text = json.loads(line)
        try:
            result = tts.generate(text, sid=0, speed=1.03)
            data = _wav(result.samples, result.sample_rate)
            del result
        except Exception:
            data = b""
        sys.stdout.buffer.write(struct.pack("<I", len(data)) + data)
        sys.stdout.buffer.flush()
        del text, data, line


def _start():
    exe = Path(sys.executable)
    if os.name == "nt":
        exe = exe.with_name("python.exe")
    return subprocess.Popen(
        [
            str(exe),
            *(["-I"] if sys.flags.isolated else []),
            "-B",
            str(Path(__file__).resolve()),
            "--worker",
        ],
        cwd=ASSETS,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )


def _kill(proc):
    with suppress(OSError):
        proc.kill()


def _dispose():
    global _proc
    proc, _proc = _proc, None
    if proc is None:
        return
    _kill(proc)
    with suppress(OSError, subprocess.TimeoutExpired):
        proc.wait(timeout=1)
    for pipe in (proc.stdin, proc.stdout):
        with suppress(OSError):
            pipe.close()


def close():
    with _lock:
        _dispose()


def warm():
    """Start loading in the background without turning an audio issue into a startup failure."""
    global _proc
    if installed():
        with _lock, suppress(OSError):
            if _proc is None:
                _proc = _start()


def render(text: str) -> bytes:
    global _proc
    if not text.strip() or len(text) > 200 or not installed():
        raise Unavailable
    if not _lock.acquire(timeout=12):
        raise Unavailable
    try:
        if _proc is None or _proc.poll() is not None:
            _dispose()
            _proc = _start()
        guard = threading.Timer(25, _kill, args=(_proc,))
        guard.daemon = True
        guard.start()
        try:
            _proc.stdin.write(json.dumps(text).encode("ascii") + b"\n")
            _proc.stdin.flush()
            (length,) = struct.unpack("<I", _proc.stdout.read(4))
            if not 44 < length <= MAX_AUDIO:
                raise Unavailable
            data = _proc.stdout.read(length)
            if (
                len(data) != length
                or not data.startswith(b"RIFF")
                or data[8:12] != b"WAVE"
            ):
                raise Unavailable
            return data
        finally:
            guard.cancel()
    except (OSError, ValueError, struct.error, Unavailable):
        _dispose()
        raise Unavailable from None
    finally:
        _lock.release()


if __name__ == "__main__" and sys.argv[1:] == ["--worker"]:
    _worker()
