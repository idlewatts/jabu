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


def test_ha_weight_import(tmp_path):
    from jabu.app import HASync, Store, parse_ha_map
    store = Store(str(tmp_path / "j.db"))
    sensor = "sensor.phone_weight"

    def st(grams, date, src="com.hualai"):
        return {"state": str(grams), "attributes": {"unit_of_measurement": "g", "date": date, "source": src}}

    hist = [[st(116000.0, "2026-08-01T13:00:00Z"), st(115400.0, "2026-09-01T13:15:15Z"),
             {"state": "unavailable", "attributes": {}}]]
    cur = st(115400.0, "2026-09-01T13:15:15Z")
    fake = lambda path: hist if path.startswith("/api/history") else cur
    sync = HASync(store, "http://ha", "t", parse_ha_map("User 1=sensor.phone_weight"), fetch=fake)
    assert sync.users == {"user 1": sensor}
    assert sync.once() == 2                      # two distinct measurements, the current one deduped
    ws = store.state("user 1")["entries"]
    assert [e["data"]["weight"] for e in ws] == [255.7, 254.4]
    assert ws[1]["data"] == {"weight": 254.4, "source": "scale", "source_app": "com.hualai"}
    assert sync.once() == 0                      # nothing new on the next poll

    store.delete("user 1", ws[0]["id"], "2030-01-01T00:00:00+00:00")
    sync.first = True
    assert sync.once() == 0                      # a deleted import is not re-imported


def test_ha_import_skips_manual_weigh_in(tmp_path):
    from jabu.app import Store, import_readings
    store = Store(str(tmp_path / "j.db"))
    store.put("user 1", "manualentry1", "weight", "2026-09-01T12:30:00Z", {"weight": 254.0}, "2026-09-01T12:30:00Z")
    reading = {"state": "115.4", "attributes": {"unit_of_measurement": "kg", "date": "2026-09-01T13:15:15Z"}}
    assert import_readings(store, "user 1", "sensor.x", [reading]) == 0
    reading["attributes"]["date"] = "2026-09-08T13:15:15Z"
    assert import_readings(store, "user 1", "sensor.x", [reading]) == 1
