"""Portable JARVIS process. The HTTP surface contains only Desk and account routes."""

from __future__ import annotations

import argparse
import mimetypes
import os
import secrets
import socket
import subprocess
import sys
import threading
import time
import webbrowser
from pathlib import Path

import uvicorn
from fastapi import Depends, FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from ultron.security import desk_vault
from ultron.server import desk, desk_speech, ultron_brain
from ultron.server import desk_engines as eng
from ultron.server.desk_pc import DeskController

STATIC = Path(__file__).parent / "desk_ui"
ROOT = Path(sys.executable).resolve().parent.parent


def create_desk(port, access):
    mimetypes.add_type("text/javascript", ".js")
    mimetypes.add_type("text/css", ".css")
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    app.state.pc = DeskController()
    app.state.busy = 0
    app.state.seen = time.monotonic()
    app.state.exiting = False
    host = f"127.0.0.1:{port}"
    origin = "http://" + host
    ultron_brain._ALLOWED_ORIGINS.add(origin)

    @app.middleware("http")
    async def local_window(request: Request, call_next):
        h = request.headers
        if (
            h.get("host") != host
            or h.get("origin", origin) != origin
            or h.get("sec-fetch-site", "none") not in ("none", "same-origin")
            or "x-forwarded-for" in h
            or "tailscale-user-login" in h
        ):
            return JSONResponse({"detail": "Local only"}, 403)
        if request.url.path.startswith("/v1/"):
            if not secrets.compare_digest(
                h.get("x-ultron-desk", "").encode(), access.encode()
            ):
                return JSONResponse({"detail": "أعد فتح جارفيس من المشغّل."}, 401)
            app.state.seen = time.monotonic()
        app.state.busy += 1
        try:
            res = await call_next(request)
        finally:
            app.state.busy -= 1
        res.headers.update(
            {
                "Cache-Control": "no-store",
                "X-Frame-Options": "DENY",
                "X-Content-Type-Options": "nosniff",
                "Referrer-Policy": "no-referrer",
                "Content-Security-Policy": "default-src 'self'; connect-src 'self'; "
                "style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; "
                "object-src 'none'; base-uri 'none'; form-action 'none'",
            }
        )
        return res

    @app.exception_handler(RequestValidationError)
    async def invalid(request: Request, exc: RequestValidationError):
        return JSONResponse({"detail": "راجع البيانات المدخلة."}, 422)

    @app.exception_handler(desk_vault.VaultError)
    async def vault_error(request: Request, exc: desk_vault.VaultError):
        return JSONResponse(
            {
                "detail": "تعذّرت حماية بيانات الربط. استخدم حساب ويندوز الأصلي وشغّل فحص جارفيس."
            },
            503,
        )

    app.include_router(desk.router)
    for route in ultron_brain.ultron_router.routes:
        if route.path.startswith("/v1/ultron/accounts"):
            app.router.routes.append(route)

    @app.post("/v1/ultron/desk/quit", dependencies=[Depends(desk.guard)])
    def quit_app():
        app.state.exiting = True
        return {"ok": True}

    @app.get("/desk")
    def index():
        return FileResponse(STATIC / "index.html")

    app.mount("/ui", StaticFiles(directory=STATIC))
    return app


def open_window(url):
    if sys.platform == "win32":
        for env in ("ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"):
            if not os.getenv(env):
                continue
            edge = Path(os.environ[env]) / "Microsoft/Edge/Application/msedge.exe"
            if edge.is_file():
                try:
                    subprocess.Popen([str(edge), "--app=" + url, "--no-first-run"])
                    return
                except OSError:
                    pass
    if not webbrowser.open(url):
        raise OSError


def start_engine():
    executable = ROOT / "engine/ollama.exe"
    if not executable.is_file():
        return None
    try:
        with socket.create_connection(("127.0.0.1", 11434), timeout=0.3):
            return None
    except OSError:
        pass
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        host = "127.0.0.1:" + str(sock.getsockname()[1])
    env = {
        **os.environ,
        "OLLAMA_HOST": host,
        "OLLAMA_NO_CLOUD": "1",
        "OLLAMA_MAX_LOADED_MODELS": "1",
        "OLLAMA_NUM_PARALLEL": "1",
    }
    try:
        child = subprocess.Popen(
            [str(executable), "serve"],
            cwd=executable.parent,
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        eng.OLLAMA = "http://" + host
        return child
    except OSError:
        return None


def prime(child):
    for _ in range(25):
        if child.poll() is not None:
            break
        info = eng.models()
        if info["available"]:
            if info["models"]:
                chosen = desk.profile().model
                eng.warmup(chosen if chosen in info["models"] else info["models"][0])
            return
        time.sleep(0.5)


def shutdown(child):
    import psutil

    from ultron.connectors.whatsapp_auth import pause_links

    pause_links()
    if child is None or child.poll() is not None:
        return
    try:
        children = psutil.Process(child.pid).children(recursive=True)
    except psutil.Error:
        children = []
    for process in reversed(children):
        try:
            process.terminate()
        except psutil.Error:
            pass
    if child.poll() is None:
        child.terminate()
        try:
            child.wait(4)
        except subprocess.TimeoutExpired:
            child.kill()


def notice(msg):
    if sys.platform == "win32":
        import ctypes

        ctypes.windll.user32.MessageBoxW(None, msg, "JARVIS", 0x10)
    else:
        print(msg, file=sys.stderr)


def check():
    desk_vault.check()
    for name in (
        "index.html",
        "desk.css",
        "desk.js",
        "accounts.js",
        "computer.js",
        "voice.js",
        "speech.js",
        "jarvis.svg",
    ):
        if not (STATIC / name).is_file():
            raise RuntimeError("Missing " + name)
    create_desk(8851, secrets.token_urlsafe(32))
    if sys.platform == "win32":
        for name, detail, ok in desk.pc_checks():
            print("PASS" if ok else "CHECK", name, detail)
    try:
        wave = desk_speech.render("اختبار صوت جارفيس.")
        print("PASS Arabic voice, WAV bytes", len(wave))
    except desk_speech.Unavailable:
        print("CHECK Arabic voice. Extract the entire JARVIS folder and retry.")
    finally:
        desk_speech.close()
    print("Account providers:", len(ultron_brain._accounts_catalog()))
    print("Local database:", len(desk.items()), "records")
    if (ROOT / "node/node.exe").is_file():
        bridge = STATIC.parent / "channels/whatsapp_baileys_bridge"
        subprocess.run(
            [
                str(ROOT / "node/node.exe"),
                "-e",
                "require('@whiskeysockets/baileys');require('qrcode');console.log('QR OK')",
            ],
            cwd=bridge,
            timeout=25,
            check=True,
        )
    child = start_engine()
    try:
        for _ in range(20):
            info = eng.models()
            if info["available"] or child is None:
                break
            time.sleep(0.5)
        print(
            "Ollama:",
            "ready" if info["available"] else "not detected",
            len(info["models"]),
            "models",
        )
    finally:
        shutdown(child)
    print("OK: JARVIS Desktop")


def main():
    desk_vault.enable_for_desktop()
    if (ROOT / "node/node.exe").is_file():
        os.environ["PATH"] = str(ROOT / "node") + os.pathsep + os.getenv("PATH", "")
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    if parser.parse_args().check:
        return check()
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
        access = secrets.token_urlsafe(32)
        app = create_desk(port, access)
        server = uvicorn.Server(
            uvicorn.Config(
                app,
                host="127.0.0.1",
                port=port,
                proxy_headers=False,
                ws="none",
                access_log=False,
                log_config=None,
                log_level="error",
                timeout_graceful_shutdown=6,
            )
        )

        def watch():
            while not server.started:
                if time.monotonic() - app.state.seen > 30:
                    server.should_exit = True
                    notice("تعذر بدء خدمة جارفيس.")
                    return
                time.sleep(0.08)
            try:
                open_window(f"http://127.0.0.1:{port}/desk#access={access}")
            except OSError:
                server.should_exit = True
                notice("اختر متصفحاً افتراضياً ثم أعد تشغيل جارفيس.")
                return
            while not server.should_exit:
                if app.state.exiting or (
                    not app.state.busy and time.monotonic() - app.state.seen > 180
                ):
                    server.should_exit = True
                time.sleep(1)

        child = start_engine()
        try:
            if child is not None:
                threading.Thread(target=prime, args=(child,), daemon=True).start()
            if desk_speech.installed() and desk.profile().speak:
                desk_speech.warm()
            threading.Thread(target=watch, daemon=True).start()
            server.run(sockets=[sock])
        finally:
            shutdown(child)
            desk_speech.close()


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        if sys.stderr is not None:
            raise
        notice(f"تعذر بدء جارفيس ({type(exc).__name__}). شغّل Check JARVIS.cmd.")
        sys.exit(1)
