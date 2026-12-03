"""Jabu: a small self-hosted tracker for GLP-1 shots, weight and how you feel.

The browser is the main client (an installable PWA). Every entry has a client-made id, so writes
are idempotent upserts and the app can queue them while offline. The server keeps one SQLite file.

Who you are comes from a trusted proxy header (Tinyauth's Remote-User by default); with no header
the default user is used, which suits a single-person install on a private network.
"""
from __future__ import annotations

import csv
import hashlib
import io
import json
import logging
import os
import re
import sqlite3
import threading
import time
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

from starlette.applications import Starlette
from starlette.middleware import Middleware
from starlette.requests import Request
from starlette.responses import FileResponse, JSONResponse, PlainTextResponse, Response
from starlette.routing import Mount, Route
from starlette.staticfiles import StaticFiles

STATIC = Path(__file__).parent / "static"
log = logging.getLogger("jabu")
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


    def has_id(self, eid: str) -> bool:
        """True if the id exists at all, tombstones included (so a deleted import stays deleted)."""
        return self.db.execute("select 1 from entry where id=?", (eid,)).fetchone() is not None

    def manual_weight_near(self, user: str, at: str, hours: float = 3) -> bool:
        t = datetime.fromisoformat(at.replace("Z", "+00:00"))
        for r in self.db.execute("select at, data from entry where user=? and kind='weight' and deleted=0",
                                 (user,)):
            if json.loads(r["data"]).get("source"):
                continue
            if abs((datetime.fromisoformat(r["at"].replace("Z", "+00:00")) - t).total_seconds()) < hours * 3600:
                return True
        return False


# --- Weight import from Home Assistant -------------------------------------------------------------
# Health Connect lives on the phone; the HA companion app exposes it as a sensor (state = weight,
# attribute `date` = when it was measured, `source` = the app that wrote it). Jabu polls HA and turns
# each new measurement into a weight entry tagged source=scale. Ids come from (sensor, date), so a
# reading is imported once; deleting it in Jabu leaves a tombstone and it is never re-imported.
TO_LB = {"g": 0.00220462, "kg": 2.20462, "lb": 1.0, "lbs": 1.0, "st": 14.0}


def parse_ha_map(spec: str) -> dict[str, str]:
    """'me=sensor.a, partner=sensor.b' -> {'me': 'sensor.a', 'partner': 'sensor.b'}"""
    out = {}
    for part in (spec or "").split(","):
        if "=" in part:
            user, ent = (s.strip() for s in part.split("=", 1))
            if user and ent:
                out[user.lower()] = ent
    return out


def reading_from_state(st: dict) -> tuple[str, float, str] | None:
    """HA state object -> (measured_at, weight_lb, source_app) or None if unusable."""
    attrs = st.get("attributes") or {}
    factor = TO_LB.get(str(attrs.get("unit_of_measurement", "")).lower())
    when = attrs.get("date")
    try:
        value = float(st.get("state"))
    except (TypeError, ValueError):
        return None
    if not factor or not valid_ts(when) or value <= 0:
        return None
    lb = round(value * factor, 1)
    if not 50 <= lb <= 1000:
        return None
    return when, lb, str(attrs.get("source", ""))[:60]


def import_readings(store: Store, user: str, entity: str, states: list[dict]) -> int:
    added = 0
    for st in states:
        r = reading_from_state(st)
        if not r:
            continue
        when, lb, src = r
        eid = "scale-" + hashlib.sha1(f"{entity}|{when}".encode()).hexdigest()[:24]
        if store.has_id(eid) or store.manual_weight_near(user, when):
            continue
        data = {"weight": lb, "source": "scale"}
        if src:
            data["source_app"] = src
        store.put(user, eid, "weight", when, data, now())
        added += 1
    return added


class HASync:
    def __init__(self, store: Store, url: str, token: str, users: dict[str, str], interval: int = 900,
                 backfill_days: int = 400, fetch=None):
        self.store, self.url, self.token, self.users = store, url.rstrip("/"), token, users
        self.interval, self.backfill_days = interval, backfill_days
        self.fetch = fetch or self._fetch
        self.first = True
        self.last_ok: str | None = None
        self.last_error: str | None = None

    def _fetch(self, path: str):
        req = urllib.request.Request(self.url + path, headers={"Authorization": "Bearer " + self.token})
        with urllib.request.urlopen(req, timeout=20) as r:
            return json.loads(r.read())

    def once(self) -> int:
        added = 0
        days = self.backfill_days if self.first else 3
        start = urllib.parse.quote((datetime.now(timezone.utc) - timedelta(days=days)).isoformat())
        for user, ent in self.users.items():
            hist = self.fetch(f"/api/history/period/{start}?filter_entity_id={urllib.parse.quote(ent)}")
            states = [s for group in (hist or []) for s in group]
            states.append(self.fetch(f"/api/states/{urllib.parse.quote(ent)}"))
            added += import_readings(self.store, user, ent, states)
        self.first = False
        return added

    def run(self) -> None:
        while True:
            try:
                n = self.once()
                self.last_ok, self.last_error = now(), None
                if n:
                    log.warning("imported %d weight reading(s) from Home Assistant", n)
            except Exception as e:  # keep polling; surface the error on /healthz/ha
                self.last_error = f"{type(e).__name__}: {e}"[:200]
                log.warning("Home Assistant sync failed: %s", self.last_error)
            time.sleep(self.interval)

    def start(self) -> None:
        threading.Thread(target=self.run, name="ha-sync", daemon=True).start()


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
               default_user: str | None = None, ha_sync: bool = False) -> Starlette:
    data_dir = data_dir or os.environ.get("JABU_DATA", "./data")
    header = (user_header or os.environ.get("JABU_USER_HEADER", "Remote-User")).lower()
    fallback = default_user or os.environ.get("JABU_DEFAULT_USER", "me")
    store = Store(os.path.join(data_dir, "jabu.db"))
    sync = None
    if ha_sync and os.environ.get("JABU_HA_TOKEN") and os.environ.get("JABU_HA_WEIGHT"):
        sync = HASync(store, os.environ.get("JABU_HA_URL", "http://homeassistant:8123"),
                      os.environ["JABU_HA_TOKEN"], parse_ha_map(os.environ["JABU_HA_WEIGHT"]),
                      int(os.environ.get("JABU_HA_INTERVAL", "900")))
        sync.start()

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
                "side_effects", "protein_g", "water_oz", "notes", "source"]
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
            "Content-Disposition": f'attachment; filename="jabu-{stamp}.csv"'})

    async def healthz(req: Request):
        store.db.execute("select 1")
        return PlainTextResponse("ok")

    async def healthz_ha(req: Request):
        if not sync:
            return JSONResponse({"enabled": False})
        return JSONResponse({"enabled": True, "users": sorted(sync.users), "last_ok": sync.last_ok,
                             "error": sync.last_error}, 200 if not sync.last_error else 503)

    app = Starlette(middleware=[Middleware(SecurityHeaders)], routes=[
        Route("/", index),
        Route("/sw.js", sw),
        Route("/manifest.webmanifest", manifest),
        Route("/healthz", healthz),
        Route("/healthz/ha", healthz_ha),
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
    uvicorn.run(create_app(ha_sync=True), host=os.environ.get("JABU_HOST", "0.0.0.0"),
                port=int(os.environ.get("JABU_PORT", "8080")), proxy_headers=True, log_level="warning")


if __name__ == "__main__":
    main()
