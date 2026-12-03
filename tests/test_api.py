from starlette.testclient import TestClient

from jabu.app import create_app


def client(tmp_path, **kw):
    return TestClient(create_app(str(tmp_path), **kw))


def put(c, eid, at="2026-12-01T08:00:00-05:00", updated="2026-12-01T13:00:00.000+00:00", headers=None, **data):
    return c.put(f"/api/entries/{eid}", json={"kind": data.pop("kind", "shot"), "at": at, "data": data,
                                              "updated": updated}, headers=headers or {})


def test_roundtrip_and_last_write_wins(tmp_path):
    c = client(tmp_path)
    assert put(c, "abcdefgh1", dose_mg=2.5, site="Abdomen L").json()["applied"]
    # an older offline copy must not overwrite the newer one
    assert not put(c, "abcdefgh1", updated="2026-12-01T12:00:00.000+00:00", dose_mg=5).json()["applied"]
    st = c.get("/api/state").json()
    assert st["user"] == "me" and st["entries"][0]["data"]["dose_mg"] == 2.5


def test_delete_is_idempotent_and_tombstones(tmp_path):
    c = client(tmp_path)
    assert c.delete("/api/entries/neverexisted1").status_code == 200
    # an older put that arrives after the delete stays deleted
    put(c, "neverexisted1", updated="2020-01-01T00:00:00.000+00:00", dose_mg=5)
    assert c.get("/api/state").json()["entries"] == []


def test_users_are_separate(tmp_path):
    c = client(tmp_path)
    put(c, "user1entry1", headers={"Remote-User": "User 1"}, dose_mg=5)
    assert c.get("/api/state", headers={"Remote-User": "User 2"}).json()["entries"] == []
    r = put(c, "user1entry1", headers={"Remote-User": "User 2"}, updated="2030-01-01T00:00:00+00:00", dose_mg=15)
    assert r.status_code == 403
    assert c.delete("/api/entries/user1entry1", headers={"Remote-User": "User 2"}).status_code == 403


def test_validation(tmp_path):
    c = client(tmp_path)
    assert put(c, "short", dose_mg=5).status_code == 422
    assert put(c, "abcdefgh2", kind="nope").status_code == 422
    assert put(c, "abcdefgh3", at="yesterday").status_code == 422
    assert put(c, "abcdefgh4", notes="x" * 5000).status_code == 422


def test_settings_export_and_shell(tmp_path):
    c = client(tmp_path)
    assert c.put("/api/settings", json={"goal": 180, "unit": "lb"}).json()["ok"]
    put(c, "weight0001", kind="weight", weight=212.4)
    put(c, "checkin001", kind="checkin", feeling=4, side_effects=["Nausea", "Burps"])
    st = c.get("/api/state").json()
    assert st["settings"]["goal"] == 180
    csv = c.get("/api/export.csv").text
    assert "212.4" in csv and "Nausea; Burps" in csv
    r = c.get("/")
    assert "Content-Security-Policy" in r.headers and "<title>Jabu</title>" in r.text
    assert c.get("/sw.js").headers["content-type"].startswith("text/javascript")
    assert c.get("/manifest.webmanifest").json()["short_name"] == "Jabu"
    assert c.get("/healthz").text == "ok"
