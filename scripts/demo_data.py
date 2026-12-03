"""Fill a data folder with 12 weeks of made-up entries (for screenshots and trying the app).

    python scripts/demo_data.py ./demo-data && JABU_DATA=./demo-data jabu
"""
import random
import sys
from datetime import datetime, timedelta, timezone

from jabu.app import Store

random.seed(4)
store = Store(f"{sys.argv[1] if len(sys.argv) > 1 else './demo-data'}/jabu.db")
tz = timezone(timedelta(hours=-5))
start = datetime.now(tz).replace(hour=8, minute=0, second=0, microsecond=0) - timedelta(weeks=12, days=1)
sites = ["Abdomen L", "Abdomen R", "Thigh L", "Thigh R", "Arm L", "Arm R"]
upd = datetime.now(timezone.utc).isoformat()
for w in range(12):
    at = start + timedelta(weeks=w, minutes=random.randint(-40, 90))
    store.put("me", f"demoshot{w:03d}", "shot", at.isoformat(), {"dose_mg": [2.5, 5, 7.5][w // 4], "site": sites[w % 6]}, upd)
weight = 232.0
for d in range(0, 12 * 7 + 1):
    weight -= random.uniform(0.05, 0.42)
    if d % 3 == 0 or d % 7 == 6:
        at = start + timedelta(days=d, hours=-1)
        store.put("me", f"demowt{d:04d}", "weight", at.isoformat(), {"weight": round(weight + random.uniform(-.6, .6), 1)}, upd)
    if random.random() < .75:
        dayafter = d % 7 in (1, 2)
        fx = [e for e, p in [("Nausea", .45 if dayafter else .08), ("Burps", .3 if dayafter else .05),
                             ("Fatigue", .25 if dayafter else .1), ("Constipation", .15)] if random.random() < p]
        at = start + timedelta(days=d, hours=12)
        store.put("me", f"democi{d:04d}", "checkin", at.isoformat(),
                  {"feeling": 3 if fx else random.choice([3, 4, 4, 5]), "energy": random.choice([2, 3, 3, 4]),
                   "appetite": random.choice([1, 2, 2, 3]), "side_effects": fx,
                   "protein_g": random.choice([80, 95, 110, 120])}, upd)
store.set_settings("me", {"goal": 185, "height_in": 70, "unit": "lb", "interval": 7})
print("ok")
