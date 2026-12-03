"""Leve: a small self-hosted tracker for GLP-1 shots, weight and how you feel.

The browser is the main client (an installable PWA). Every entry has a client-made id, so writes
are idempotent upserts and the app can queue them while offline. The server keeps one SQLite file.

Who you are comes from a trusted proxy header (Tinyauth's Remote-User by default); with no header
the default user is used, which suits a single-person install on a private network.
"""
from __future__ import annotations

import csv
import io
import json
import os
import re
import sqlite3
import threading
from datetime import datetime, timezone
from pathlib import Path

from starlette.applications import Starlette
from starlette.middleware import Middleware
from starlette.requests import Request
from starlette.responses import FileResponse, JSONResponse, PlainTextResponse, Response
from starlette.routing import Mount, Route
from starlette.staticfiles import StaticFiles

STATIC = Path(__file__).parent / "static"
KINDS = {"shot", "weight", "checkin"}
ID_RE = re.compile(r"^[A-Za-z0-9_-]{8,64}$")
MAX_DATA = 4000  # bytes of JSON per entry
SCHEMA = """
create table if not exists entry (
  id text primary key,
  user text not null,
  kind text not null,
  at text not null,
  data text not null default '{}',
  updated text not null,
  deleted integer not null default 0
);
create index if not exists entry_user_at on entry(user, at);
create table if not exists settings (user text primary key, data text not null, updated text not null);
"""
CSP = ("default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; "
       "script-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; "
       "frame-ancestors 'none'; base-uri 'none'; form-action 'self'")


class Store:
    def __init__(self, path: str):
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(path, check_same_thread=False, isolation_level=None)
        self.db.row_factory = sqlite3.Row
        self.db.execute("pragma journal_mode=wal")
        self.db.executescript(SCHEMA)
        self.lock = threading.Lock()

    def state(self, user: str) -> dict:
        rows = self.db.execute(
            "select id, kind, at, data, updated from entry where user=? and deleted=0 order by at",
            (user,)).fetchall()
        s = self.db.execute("select data from settings where user=?", (user,)).fetchone()
        return {"user": user, "settings": json.loads(s["data"]) if s else {},
                "entries": [{**dict(r), "data": json.loads(r["data"])} for r in rows]}

    def put(self, user: str, eid: str, kind: str, at: str, data: dict, updated: str, deleted=False) -> bool:
        """Upsert, last write wins by `updated`. Returns False if a newer copy already exists."""
        with self.lock:
            row = self.db.execute("select user, updated from entry where id=?", (eid,)).fetchone()
            if row and row["user"] != user:
                raise PermissionError(eid)
            if row and row["updated"] > updated:
                return False
            self.db.execute(
                "insert into entry(id,user,kind,at,data,updated,deleted) values(?,?,?,?,?,?,?) "
                "on conflict(id) do update set kind=excluded.kind, at=excluded.at, data=excluded.data, "
                "updated=excluded.updated, deleted=excluded.deleted",
                (eid, user, kind, at, json.dumps(data, separators=(",", ":")), updated, int(deleted)))
            return True

    def delete(self, user: str, eid: str, updated: str) -> None:
        with self.lock:
            row = self.db.execute("select user from entry where id=?", (eid,)).fetchone()
            if row is None:
                # tombstone, so an offline copy that arrives later stays deleted
                self.db.execute("insert into entry(id,user,kind,at,data,updated,deleted) values(?,?,?,?,?,?,1)",
                                (eid, user, "shot", updated, "{}", updated))
                return
            if row["user"] != user:
                raise PermissionError(eid)
            self.db.execute("update entry set deleted=1, updated=? where id=?", (updated, eid))

    def set_settings(self, user: str, data: dict) -> None:
        self.db.execute("insert into settings(user,data,updated) values(?,?,?) on conflict(user) do update "
                        "set data=excluded.data, updated=excluded.updated",
                        (user, json.dumps(data), now()))


class SecurityHeaders:
    """Pure ASGI middleware: CSP and friends on every response."""
    EXTRA = [(b"content-security-policy", CSP.encode()), (b"x-content-type-options", b"nosniff"),
             (b"referrer-policy", b"same-origin")]

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)

        async def wrapped(msg):
            if msg["type"] == "http.response.start":
                msg["headers"] = list(msg.get("headers", [])) + self.EXTRA
            await send(msg)
        await self.app(scope, receive, wrapped)


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def valid_ts(s) -> bool:
    if not isinstance(s, str) or len(s) > 40:
        return False
    try:
        datetime.fromisoformat(s.replace("Z", "+00:00"))
        return True
    except ValueError:
        return False


def create_app(data_dir: str | None = None, user_header: str | None = None,
               default_user: str | None = None) -> Starlette:
    data_dir = data_dir or os.environ.get("LEVE_DATA", "./data")
    header = (user_header or os.environ.get("LEVE_USER_HEADER", "Remote-User")).lower()
    fallback = default_user or os.environ.get("LEVE_DEFAULT_USER", "me")
    store = Store(os.path.join(data_dir, "leve.db"))

    def user_of(req: Request) -> str:
        u = (req.headers.get(header) or fallback).strip().lower()
        return re.sub(r"[^a-z0-9@._-]", "", u)[:64] or fallback

    async def index(req: Request):
        return FileResponse(STATIC / "index.html", headers={"Cache-Control": "no-cache"})

    async def sw(req: Request):
        return FileResponse(STATIC / "sw.js", media_type="text/javascript",
                            headers={"Cache-Control": "no-cache", "Service-Worker-Allowed": "/"})

    async def manifest(req: Request):
        return FileResponse(STATIC / "manifest.webmanifest", media_type="application/manifest+json")

    async def state(req: Request):
        return JSONResponse(store.state(user_of(req)), headers={"Cache-Control": "no-store"})

    async def put_entry(req: Request):
        eid = req.path_params["id"]
        try:
            body = await req.json()
        except ValueError:
            return JSONResponse({"error": "bad json"}, 400)
        kind, at, data = body.get("kind"), body.get("at"), body.get("data") or {}
        updated = body.get("updated") or now()
        if not ID_RE.match(eid) or kind not in KINDS or not valid_ts(at) or not valid_ts(updated) \
                or not isinstance(data, dict) or len(json.dumps(data)) > MAX_DATA:
            return JSONResponse({"error": "invalid entry"}, 422)
        try:
            applied = store.put(user_of(req), eid, kind, at, data, updated)
        except PermissionError:
            return JSONResponse({"error": "not yours"}, 403)
        return JSONResponse({"ok": True, "applied": applied})

    async def delete_entry(req: Request):
        eid = req.path_params["id"]
        if not ID_RE.match(eid):
            return JSONResponse({"error": "invalid id"}, 422)
        upd = req.query_params.get("updated")
        try:
            store.delete(user_of(req), eid, upd if valid_ts(upd) else now())
        except PermissionError:
            return JSONResponse({"error": "not yours"}, 403)
        return JSONResponse({"ok": True})

    async def put_settings(req: Request):
        try:
            body = await req.json()
        except ValueError:
            return JSONResponse({"error": "bad json"}, 400)
        if not isinstance(body, dict) or len(json.dumps(body)) > MAX_DATA:
            return JSONResponse({"error": "invalid settings"}, 422)
        store.set_settings(user_of(req), body)
        return JSONResponse({"ok": True})

    async def export_csv(req: Request):
        st = store.state(user_of(req))
        cols = ["at", "kind", "dose_mg", "site", "weight", "feeling", "energy", "appetite",
                "side_effects", "protein_g", "water_oz", "notes"]
        buf = io.StringIO()
        w = csv.writer(buf)
        w.writerow(cols)
        for e in st["entries"]:
            d = e["data"]
            row = {"at": e["at"], "kind": e["kind"], **{k: d.get(k, "") for k in cols[2:]}}
            if isinstance(row["side_effects"], list):
                row["side_effects"] = "; ".join(row["side_effects"])
            w.writerow([row[c] for c in cols])
        stamp = datetime.now().strftime("%Y-%m-%d")
        return Response(buf.getvalue(), media_type="text/csv", headers={
            "Content-Disposition": f'attachment; filename="leve-{stamp}.csv"'})

    async def healthz(req: Request):
        store.db.execute("select 1")
        return PlainTextResponse("ok")

    app = Starlette(middleware=[Middleware(SecurityHeaders)], routes=[
        Route("/", index),
        Route("/sw.js", sw),
        Route("/manifest.webmanifest", manifest),
        Route("/healthz", healthz),
        Route("/api/state", state),
        Route("/api/entries/{id}", put_entry, methods=["PUT"]),
        Route("/api/entries/{id}", delete_entry, methods=["DELETE"]),
        Route("/api/settings", put_settings, methods=["PUT"]),
        Route("/api/export.csv", export_csv),
        Mount("/static", StaticFiles(directory=STATIC), name="static"),
    ])

    app.state.store = store
    return app


def main() -> None:
    import uvicorn
    uvicorn.run(create_app(), host=os.environ.get("LEVE_HOST", "0.0.0.0"),
                port=int(os.environ.get("LEVE_PORT", "8080")), proxy_headers=True, log_level="warning")


if __name__ == "__main__":
    main()
