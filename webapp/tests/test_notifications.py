"""Patient notifications: preferences, read state, filtering and access control."""

from __future__ import annotations

from smartsplint_web import service
from smartsplint_web.db import get_db

from test_app import H, app, device_token, login  # noqa: F401


def _consent_and_events(app):
    with app.app_context():
        service.give_consent("P-001")   # also logs a consent_given config event (never a notification)
    dev = device_token(app, "P-001")
    app.test_client().post("/api/ingest/events", headers=dev, json={"events": [
        {"category": "anomaly", "type": "toe_dragging"},
        {"category": "safety", "type": "low_battery"},
    ]})
    doc = login(app, "doc", "pw")
    doc.patch("/api/participants/P-001", json={"weight_bearing_limit_kg": 40, "support_level_pct": 40}, headers=H)
    doc.patch("/api/participants/P-001", json={"support_level_pct": 30}, headers=H)
    doc.patch("/api/participants/P-001", json={"body_mass_kg": 72.0}, headers=H)


def test_defaults_and_locked_safety(app):
    c = login(app, "P-001", "p1")
    prefs = c.get("/api/me/notification-preferences").get_json()
    assert prefs == {"gait_alerts": True, "care_team_updates": True, "browser": False, "safety_alerts": True}
    r = c.put("/api/me/notification-preferences", json={"safety_alerts": False}, headers=H)
    assert r.status_code == 422 and "can't be turned off" in r.get_json()["error"]
    assert c.put("/api/me/notification-preferences", json={"gait_alerts": "no"}, headers=H).status_code == 422
    assert c.put("/api/me/notification-preferences", json={"sms": True}, headers=H).status_code == 422
    prefs = c.put("/api/me/notification-preferences", json={"browser": True}, headers=H).get_json()
    assert prefs["browser"] is True and prefs["gait_alerts"] is True


def test_notifications_list_and_messages(app):
    _consent_and_events(app)
    c = login(app, "P-001", "p1")
    data = c.get("/api/me/notifications").get_json()
    types = [n["type"] for n in data["items"]]
    # consent and body mass are not notifications; limits_changed (weight-bearing) and two level changes are
    assert "consent_given" not in types and "body_mass_changed" not in types
    assert {"toe_dragging", "low_battery", "support_level_changed", "limits_changed"} <= set(types)
    assert data["unread_count"] == len(data["items"]) == 5
    lowered = next(n for n in data["items"] if n["type"] == "support_level_changed" and "40% to 30%" in n["message"])
    assert lowered["title"] == "Your support level changed"
    assert "calf is doing more of the work" in lowered["message"]
    raised = next(n for n in data["items"] if n["type"] == "support_level_changed" and "0% to 40%" in n["message"])
    assert "calf" not in raised["message"]


def test_preferences_filter_but_safety_always_comes_through(app):
    _consent_and_events(app)
    c = login(app, "P-001", "p1")
    c.put("/api/me/notification-preferences", json={"gait_alerts": False, "care_team_updates": False}, headers=H)
    data = c.get("/api/me/notifications").get_json()
    assert [n["type"] for n in data["items"]] == ["low_battery"]
    assert data["unread_count"] == 1


def test_mark_read_and_after_id_polling(app):
    _consent_and_events(app)
    c = login(app, "P-001", "p1")
    data = c.get("/api/me/notifications").get_json()
    first = data["items"][0]["id"]
    r = c.post("/api/me/notifications/read", json={"ids": [first]}, headers=H).get_json()
    assert r == {"marked": 1, "unread_count": 4}
    assert c.get("/api/me/notifications?unread=1").get_json()["unread_count"] == 4
    assert c.post("/api/me/notifications/read", json={"ids": ["x"]}, headers=H).status_code == 422
    assert c.post("/api/me/notifications/read", json={}, headers=H).status_code == 422
    assert c.post("/api/me/notifications/read", json={"all": True}, headers=H).get_json()["unread_count"] == 0

    # Polling with after_id returns only newer events.
    latest = data["latest_id"]
    dev = device_token(app, "P-001")
    app.test_client().post("/api/ingest/events", headers=dev, json={"events": [{"category": "anomaly", "type": "toe_walking"}]})
    fresh = c.get(f"/api/me/notifications?after_id={latest}").get_json()
    assert [n["type"] for n in fresh["items"]] == ["toe_walking"]
    assert fresh["unread_count"] == 1 and fresh["latest_id"] > latest


def test_read_state_is_per_participant_and_visible_to_clinician(app):
    _consent_and_events(app)
    p1 = login(app, "P-001", "p1")
    ev = next(n for n in p1.get("/api/me/notifications").get_json()["items"] if n["type"] == "low_battery")
    # Another participant can't mark P-001's notifications.
    p2 = login(app, "P-002", "p2")
    assert p2.post("/api/me/notifications/read", json={"ids": [ev["id"]]}, headers=H).get_json()["marked"] == 0
    p1.post("/api/me/notifications/read", json={"ids": [ev["id"]]}, headers=H)
    doc = login(app, "doc", "pw")
    seen = next(e for e in doc.get("/api/participants/P-001/events?category=safety").get_json() if e["id"] == ev["id"])
    assert seen["participant_read_at"] is not None and seen["acknowledged_at"] is None


def test_clinicians_have_no_personal_notifications(app):
    doc = login(app, "doc", "pw")
    assert doc.get("/api/me/notifications").status_code == 403
    assert doc.get("/api/me/notification-preferences").status_code == 403
    assert app.test_client().get("/api/me/notifications").status_code == 401


def test_migration_adds_notification_columns(tmp_path):
    import sqlite3
    from smartsplint_web import create_app
    db_path = tmp_path / "old.db"
    conn = sqlite3.connect(db_path)
    conn.executescript("""
        CREATE TABLE participants (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, body_mass_kg REAL,
            support_level_pct INTEGER NOT NULL DEFAULT 0, support_max_pct INTEGER NOT NULL DEFAULT 0,
            weight_bearing_limit_kg REAL, rom_plantar_limit_deg REAL NOT NULL DEFAULT 25,
            rom_dorsi_limit_deg REAL NOT NULL DEFAULT 15, consent_given_at TEXT, consent_version TEXT);
        CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, participant_id TEXT NOT NULL, session_id INTEGER,
            occurred_at TEXT NOT NULL, received_at TEXT NOT NULL, category TEXT NOT NULL, type TEXT NOT NULL,
            severity TEXT NOT NULL, detail TEXT, acknowledged_at TEXT, acknowledged_by TEXT);
    """)
    conn.close()
    app = create_app({"TESTING": True, "DATABASE": str(db_path), "SECRET_KEY": "t"})
    with app.app_context():
        db = get_db()
        assert "notify_prefs" in {r[1] for r in db.execute("PRAGMA table_info(participants)")}
        assert "participant_read_at" in {r[1] for r in db.execute("PRAGMA table_info(events)")}


def test_latest_event_id_for_pollers(app):
    _consent_and_events(app)
    doc = login(app, "doc", "pw")
    latest = doc.get("/api/participants/P-001/events/latest").get_json()["latest_id"]
    with app.app_context():
        assert latest == get_db().execute("SELECT MAX(id) FROM events WHERE participant_id='P-001'").fetchone()[0]
    assert login(app, "P-002", "p2").get("/api/participants/P-001/events/latest").status_code == 404
