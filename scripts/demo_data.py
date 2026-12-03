"""Fill a data folder with ~17 weeks of made-up entries (for screenshots and trying the app).

    python scripts/demo_data.py ./demo-data && JABU_DATA=./demo-data jabu
"""
import random
import sys
from datetime import date, datetime, timedelta, timezone

from jabu.app import Store

random.seed(7)
store = Store(f"{sys.argv[1] if len(sys.argv) > 1 else './demo-data'}/jabu.db")
tz = timezone(timedelta(hours=-5))
WEEKS = 17
now = datetime.now(tz)
start = (now - timedelta(weeks=WEEKS, days=-3)).replace(hour=9, minute=0, second=0, microsecond=0)
sites = ["Left thigh", "Right arm", "Left arm", "Right thigh", "Left abdomen", "Right abdomen"]
upd = datetime.now(timezone.utc).isoformat()
shot_days = []
for w in range(WEEKS):
    at = start + timedelta(weeks=w, minutes=random.randint(-40, 90))
    if at > now:
        break
    dose = [2.5, 5, 7.5, 10][min(w // 4, 3)]
    shot_days.append((at, dose, w % 4 == 0 and w > 0))
    store.put("me", f"demoshot{w:03d}", "shot", at.isoformat(),
              {"dose_mg": dose, "site": sites[w % 6], "compound": "Tirzepatide", "ml": round(dose / 20, 3)}, upd)
weight = 228.4
for d in range(0, WEEKS * 7):
    day = start + timedelta(days=d)
    if day > now:
        break
    weight -= random.uniform(0.05, 0.36)
    if d % 7 == 0:
        store.put("me", f"demowt{d:04d}", "weight", (day - timedelta(hours=1)).isoformat(),
                  {"weight": round(weight + random.uniform(-.4, .4), 1), "source": "scale"}, upd)
    if random.random() < .85:
        k = d % 7  # day after the weekly shot
        step = any(abs((day - s).days) < 7 and up for s, _, up in shot_days)  # first week after a dose step
        fx, sev = [], {}
        for name, p, base in [("Nausea", [.3, .6, .55, .3, .05, 0, 0][k], 1), ("Low appetite", [.5, .8, .8, .5, .3, .2, .1][k], 1),
                              ("Fatigue", [.3, .5, .3, .3, .05, 0, 0][k], 1), ("Reflux", [0, .3, .3, .05, 0, 0, 0][k], 1)]:
            if random.random() < p * (1.3 if step else 1):
                fx.append(name)
                sev[name] = max(1, min(3, base + (1 if step else 0) + (1 if k in (1, 2) else 0) + random.choice([-1, 0, 0, 0])))
        at = day + timedelta(hours=11)
        store.put("me", f"democi{d:04d}", "checkin", at.isoformat(),
                  {"feeling": 3 if fx else random.choice([3, 4, 4, 5]), "energy": random.choice([2, 3, 3, 4]),
                   "appetite": random.choice([1, 2, 2, 3]), "side_effects": fx, "severity": sev,
                   "protein_g": random.choice([80, 95, 110, 120])}, upd)
plan = (date.today() + timedelta(days=31)).isoformat()
store.set_settings("me", {"goal": 190, "height_in": 70, "unit": "lb", "interval": 7, "vial_mg_ml": 20,
                          "plan_dose": 12.5, "plan_date": plan, "med": "Tirzepatide"})
print("ok")
