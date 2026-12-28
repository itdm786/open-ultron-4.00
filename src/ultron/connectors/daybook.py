"""Read-only live sections. External strings never enter the model or an action."""

from __future__ import annotations

import imaplib
import os
import re
import ssl
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from pathlib import Path

import httpx

from ultron.connectors import google_auth, oauth
from ultron.connectors.account_hub import AccountHub
from ultron.core.paths import get_config_dir
from ultron.server.ultron_safety import redact

google_lock = threading.RLock()
GOOGLE = {
    "inbox": "https://gmail.googleapis.com/gmail/v1/users/me",
    "calendar": "https://www.googleapis.com/calendar/v3/calendars/primary/events",
    "drive": "https://www.googleapis.com/drive/v3/files",
}
BRIEF = (*GOOGLE, "github")
EXTRA = (
    "slack",
    "discord",
    "notion",
    "whatsapp",
    "telegram",
    "spotify",
    "dropbox",
    "obsidian",
    "outlook",
)
SOURCES = BRIEF + EXTRA


def connected(service):
    return AccountHub.load(get_config_dir() / "accounts.json").can(service, "read")


def clean(value):
    return redact(
        " ".join(
            re.sub(
                r"[\x00-\x1f\u202a-\u202e\u2066-\u2069]", " ", str(value or "")
            ).split()
        )
    )[:136]


def row(title, detail=""):
    return {"title": clean(title), "detail": clean(detail)}


def _get(token, url, params):
    if not token:
        raise PermissionError
    res = httpx.get(
        url,
        params=params,
        headers={"Authorization": "Bearer " + token},
        timeout=7,
        follow_redirects=False,
    )
    res.raise_for_status()
    return res.json()


def google(source, params, suffix=""):
    if not connected("google"):
        raise PermissionError
    path = str(oauth._CONNECTORS_DIR / "google.json")
    token = google_auth.current_access_token(path)
    url = GOOGLE[source] + suffix
    try:
        result = _get(token, url, params)
    except httpx.HTTPStatusError as exc:
        if exc.response.status_code != 401:
            raise
        with google_lock:
            if not connected("google"):
                raise PermissionError from None
            new = google_auth.current_access_token(path)
            if new == token:
                new = google_auth.refresh_access_token(path)
        result = _get(new, url, params)
    if not connected("google"):
        raise PermissionError
    return result


def unread(limit=5):
    total = int(
        google("inbox", {"fields": "messagesUnread"}, "/labels/INBOX")["messagesUnread"]
    )
    if not total:
        return {"unread_total": 0, "messages": []}
    page = google(
        "inbox", {"labelIds": ["INBOX", "UNREAD"], "maxResults": limit}, "/messages"
    )

    def metadata(m):
        mid = m["id"]
        if not re.fullmatch(r"[a-zA-Z0-9_-]{1,128}", mid):
            raise ValueError
        data = google(
            "inbox",
            {
                "format": "metadata",
                "metadataHeaders": ["From", "Subject", "Date"],
                "fields": "payload/headers",
            },
            "/messages/" + mid,
        )
        h = {
            v["name"].lower(): clean(v.get("value")) for v in data["payload"]["headers"]
        }
        return {
            "from": h.get("from", ""),
            "subject": h.get("subject") or "بدون عنوان",
            "date": h.get("date", ""),
            "preview": "",
        }

    with ThreadPoolExecutor(max_workers=3) as pool:
        return {
            "unread_total": total,
            "messages": list(pool.map(metadata, page.get("messages", [])[:limit])),
        }


def calendar(start, end):
    events = google(
        "calendar",
        {
            "timeMin": start.isoformat(),
            "timeMax": end.isoformat(),
            "singleEvents": "true",
            "orderBy": "startTime",
            "maxResults": 50,
            "fields": "items(summary,start,location,status)",
        },
    )
    rows = []
    for ev in events.get("items", []):
        if ev.get("status") == "cancelled":
            continue
        dt = ev["start"]
        when = (
            datetime.fromisoformat(dt["dateTime"].replace("Z", "+00:00"))
            .astimezone()
            .strftime("%Y-%m-%d %H:%M")
            if dt.get("dateTime")
            else clean(dt.get("date")) + " طوال اليوم"
        )
        rows.append(
            {
                "title": clean(ev.get("summary")) or "موعد خاص",
                "when": when,
                "location": clean(ev.get("location")),
            }
        )
    return rows


def vault(root):
    root = Path(root)
    if not root.is_absolute() or not root.is_dir():
        raise OSError
    entries = []
    remaining = 4000
    for folder, dirs, files in os.walk(root, followlinks=False):
        dirs[:] = [
            d
            for d in dirs
            if not d.startswith(".")
            and d != "node_modules"
            and not getattr(Path(folder, d), "is_junction", lambda: False)()
        ]
        for name in files[:remaining]:
            p = Path(folder, name)
            if (
                not p.is_symlink()
                and not name.startswith(".")
                and p.suffix.lower() in (".md", ".txt", ".markdown")
            ):
                entries.append((p.stat().st_mtime, name))
        remaining -= len(dirs) + len(files) + 1
        if remaining <= 0:
            break
    return [
        row(name, datetime.fromtimestamp(ts).strftime("%d/%m %H:%M"))
        for ts, name in sorted(entries, reverse=True)[:5]
    ]


def provider(name):
    from ultron.connectors import discord_auth, telegram_auth, whatsapp_auth
    from ultron.core.credentials import load_credentials

    if name == "whatsapp":
        with whatsapp_auth._PENDING_LOCK:
            if not any(
                item.channel.link_state() == "connected"
                for item in whatsapp_auth._LINKED
            ):
                raise OSError
        return [row("جلسة واتساب نشطة", "راجع الأجهزة المرتبطة في الهاتف")]
    auth = oauth.load_tokens(str(oauth._CONNECTORS_DIR / (name + ".json"))) or {}
    if name == "obsidian":
        return vault(auth["vault_path"])
    if name == "outlook":
        with imaplib.IMAP4_SSL(
            "outlook.office365.com", ssl_context=ssl.create_default_context(), timeout=8
        ) as box:
            box.login(auth["email"], auth["password"])
            typ, data = box.status("INBOX", "(UNSEEN)")
            found = re.search(rb"UNSEEN (\d+)", data[0]) if typ == "OK" else None
            if not found:
                raise ValueError
            return [row(found[1].decode() + " رسالة غير مقروءة")]
    token = auth.get("access_token") or auth.get("token")
    if not token and name in ("telegram", "discord", "slack"):
        token = load_credentials().get(name, {}).get(name.upper() + "_BOT_TOKEN")
    if not token:
        raise PermissionError
    if name in ("telegram", "discord"):
        info = (telegram_auth if name == "telegram" else discord_auth)._get_me(token)
        return [row("@" + info["username"], "هوية البوت")]
    if name == "github":
        data = _get(
            token,
            "https://api.github.com/notifications",
            {"all": "false", "per_page": 5},
        )
        return [
            row(i["subject"]["title"], i["repository"]["full_name"]) for i in data[:5]
        ]
    if name == "spotify":
        data = _get(
            token, "https://api.spotify.com/v1/me/player/recently-played", {"limit": 5}
        )
        return [row(i["track"]["name"], i["played_at"][:10]) for i in data["items"][:5]]
    if name == "slack":
        data = _get(
            token,
            "https://slack.com/api/conversations.list",
            {"limit": 5, "exclude_archived": "true"},
        )
        if not data.get("ok"):
            raise PermissionError
        return [row("#" + i["name"]) for i in data["channels"][:5]]
    headers = {"Authorization": "Bearer " + token}
    if name == "dropbox":
        res = httpx.post(
            "https://api.dropboxapi.com/2/files/list_folder",
            headers=headers,
            json={"path": "", "limit": 5},
            timeout=7,
        )
        res.raise_for_status()
        return [row(f["name"], f.get(".tag")) for f in res.json()["entries"][:5]]
    if name == "notion":
        headers["Notion-Version"] = "2022-06-28"
        res = httpx.post(
            "https://api.notion.com/v1/search",
            headers=headers,
            json={
                "page_size": 5,
                "filter": {"property": "object", "value": "page"},
                "sort": {"direction": "descending", "timestamp": "last_edited_time"},
            },
            timeout=7,
        )
        res.raise_for_status()
        rows = []
        for page in res.json()["results"][:5]:
            title = next(
                (v for v in page["properties"].values() if v["type"] == "title"), {}
            )
            name = "".join(v.get("plain_text", "") for v in title.get("title", []))
            rows.append(row(name or "صفحة", page.get("last_edited_time", "")[:10]))
        return rows
    raise ValueError


def section(source):
    if source not in SOURCES:
        raise ValueError
    service = "google" if source in GOOGLE else source
    result = {"source": source, "status": "disconnected", "items": []}
    try:
        if not connected(service):
            return result
        if source == "inbox":
            mail = unread()
            rows = [row(m["subject"], m["from"]) for m in mail["messages"]]
            result["total"] = mail["unread_total"]
        elif source == "calendar":
            start = datetime.now().replace(hour=0, minute=0, second=0, microsecond=0)
            rows = [
                row(e["title"], e["when"][10:])
                for e in calendar(
                    start.astimezone(), (start + timedelta(days=1)).astimezone()
                )
            ]
        elif source == "drive":
            files = google(
                "drive",
                {
                    "q": "trashed = false",
                    "pageSize": 5,
                    "orderBy": "modifiedTime desc",
                    "fields": "files(name,modifiedTime)",
                },
            )
            rows = [
                row(f["name"], f.get("modifiedTime", "")[:10])
                for f in files.get("files", [])
            ]
        else:
            rows = provider(source)
        if connected(service):
            result.update(status="ok", items=rows)
    except httpx.HTTPStatusError as exc:
        result["status"] = (
            "reauth" if exc.response.status_code in (401, 403) else "unavailable"
        )
    except (PermissionError, google_auth.GoogleAuthError):
        result["status"] = "reauth"
    except (
        httpx.HTTPError,
        RuntimeError,
        ValueError,
        OSError,
        KeyError,
        AttributeError,
        TypeError,
        IndexError,
        imaplib.IMAP4.error,
    ):
        result["status"] = "unavailable"
    return result


def brief(source="all"):
    if source in SOURCES:
        return [section(source)]
    if source not in ("all", "google"):
        raise ValueError
    with ThreadPoolExecutor(max_workers=4) as pool:
        return list(pool.map(section, GOOGLE if source == "google" else BRIEF))
